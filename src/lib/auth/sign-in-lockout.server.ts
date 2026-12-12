import { getSql, type Sql } from "@/lib/db";
import {
  clearTeacherLoginFailures,
  credentialState,
  recordTeacherLoginFailure,
  teacherLoginState,
} from "@/lib/sbfp-accounts";
import { checkMfaCode, mfaEnabled } from "@/lib/sbfp-mfa";
import { assertSameSiteRequest } from "./isolation.server";
import { auth } from "./server";

/**
 * The SBFP sign-in gate in front of Better Auth.
 *
 * Better Auth verifies the password, but it does not know about an account's
 * hold, its cooldown, or its one-time code. This wrapper checks all three before
 * a session can exist, then records a failed password atomically. Keeping the
 * counter in `sbfp_accounts` (rather than in the per-instance in-memory rate
 * limiter) makes the cooldown survive serverless instances. Both School Portal
 * and Division Office accounts are counted; only a teacher account is ever
 * auto-disabled at the tenth failure, so a sole administrator cannot be locked
 * out permanently.
 *
 * **The one-time code.** When the account has one switched on (see
 * `@/lib/sbfp-mfa`), a correct password alone gets no session: the wrapper
 * answers `{ mfaRequired: true }` and the form asks for the six digits. The code
 * is checked *before* Better Auth creates the session, so no cookie and no
 * session row exist until both factors are right. The password is proved again
 * by the second request, so a code alone is never enough.
 */
export async function handleEmailSignIn(request: Request): Promise<Response> {
  assertSameSiteRequest();

  const body = (await request
    .clone()
    .json()
    .catch(() => null)) as {
    email?: unknown;
    password?: unknown;
    code?: unknown;
  } | null;
  const email = typeof body?.email === "string" ? body.email.trim() : "";
  if (!email) return auth.handler(request);

  const sql = await getSql();
  await ensureLoginLockSchema(sql);
  const before = await teacherLoginState(sql, email);
  if (before?.held) {
    return refusal(
      423,
      "ACCOUNT_ON_HOLD",
      "This account is on hold. Contact the Division Office to lift the hold.",
    );
  }
  if (before?.retryAfterSeconds) {
    return refusal(
      429,
      "ACCOUNT_LOCKED",
      `Too many wrong passwords. Try again in ${formatRetry(before.retryAfterSeconds)}.`,
      before.retryAfterSeconds,
    );
  }

  const code = typeof body?.code === "string" ? body.code.trim() : "";
  if (await mfaEnabled(sql, email)) {
    if (!code) {
      // Only a correct password learns that a code is needed, so this answer is
      // not a way to find out which addresses have the second factor.
      const password = typeof body?.password === "string" ? body.password : "";
      const credential = await credentialState(sql, email);
      const correctPassword =
        Boolean(password) &&
        Boolean(credential?.hasPassword) &&
        (await verifyPassword(credential?.hash ?? "", password));
      if (correctPassword) return mfaRequiredResponse();
      // Wrong or missing password: fall through to Better Auth's own 401, which
      // counts the failure exactly like a normal wrong password.
    } else {
      const method = await checkMfaCode(sql, email, code);
      if (!method) {
        const after = await recordTeacherLoginFailure(sql, email);
        if (after?.held) {
          return refusal(
            423,
            "ACCOUNT_ON_HOLD",
            "Too many wrong codes. This account is now on hold. Contact the Division Office to lift the hold.",
          );
        }
        if (after?.retryAfterSeconds) {
          return refusal(
            429,
            "ACCOUNT_LOCKED",
            `Too many wrong codes. Try again in ${formatRetry(after.retryAfterSeconds)}.`,
            after.retryAfterSeconds,
          );
        }
        return refusal(
          400,
          "INVALID_CODE",
          "That one-time code is not correct. Use the newest code in the app, or one of your backup codes.",
        );
      }
    }
  }

  // `code` is not part of Better Auth's sign-in body; strip it before handing
  // the request over, so the unknown field can never reach its validation.
  const response = await auth.handler(code ? withoutCode(request, body) : request);

  if (response.status === 401) {
    const after = await recordTeacherLoginFailure(sql, email);
    if (after?.held) {
      return refusal(
        423,
        "ACCOUNT_ON_HOLD",
        "Too many wrong passwords. This account is now on hold. Contact the Division Office to lift the hold.",
      );
    }
    if (after?.retryAfterSeconds) {
      return refusal(
        429,
        "ACCOUNT_LOCKED",
        `Too many wrong passwords. Try again in ${formatRetry(after.retryAfterSeconds)}.`,
        after.retryAfterSeconds,
      );
    }
  } else if (response.ok) {
    // A correct password starts a fresh sequence, even if the previous attempt
    // had already been put on a short cooldown.
    await clearTeacherLoginFailures(sql, email);
  }

  return response;
}

async function verifyPassword(hash: string, password: string): Promise<boolean> {
  if (!hash) return false;
  const { verifyPassword: compare } = await import("better-auth/crypto");
  return compare({ hash, password });
}

/** "The password was right, now type the code." Carries no session cookie. */
function mfaRequiredResponse(): Response {
  return new Response(JSON.stringify({ mfaRequired: true }), {
    status: 200,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

/** The same request with the `code` field removed. */
function withoutCode(request: Request, body: Record<string, unknown> | null): Request {
  const rest = { ...(body ?? {}) };
  delete rest.code;
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  return new Request(request.url, {
    method: request.method,
    headers,
    body: JSON.stringify(rest),
  });
}

let schemaReady: Promise<void> | null = null;

/**
 * The two columns are also in migration 0010. This lazy guard keeps sign-in
 * working if a deployment's build step could not reach the database and the
 * migration has not run yet; the statements are idempotent and resolve once per
 * serverless instance.
 */
function ensureLoginLockSchema(sql: Sql): Promise<void> {
  schemaReady ??= (async () => {
    await sql`
      alter table sbfp_accounts
        add column if not exists failed_login_count integer not null default 0
    `;
    await sql`
      alter table sbfp_accounts
        add column if not exists lockout_until timestamptz
    `;
  })().catch((err) => {
    schemaReady = null;
    throw err;
  });
  return schemaReady;
}

function refusal(
  status: number,
  code: string,
  message: string,
  retryAfterSeconds = 0,
): Response {
  const headers = new Headers({ "content-type": "application/json" });
  if (retryAfterSeconds > 0) headers.set("Retry-After", String(retryAfterSeconds));
  return new Response(
    JSON.stringify({ status, code, message, retryAfterSeconds }),
    { status, headers },
  );
}

function formatRetry(seconds: number): string {
  const whole = Math.max(1, Math.ceil(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  if (minutes === 0) return `${rest} second${rest === 1 ? "" : "s"}`;
  if (rest === 0) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  return `${minutes}m ${rest}s`;
}
