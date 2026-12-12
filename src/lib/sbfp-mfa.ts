/**
 * The second factor for the Division Office account.
 *
 * The account can read every learner record in the division, so a password
 * alone is not enough for it. Once the holder turns a one-time code on, the
 * sign-in gate (`@/lib/auth/sign-in-lockout.server`) refuses to create a session
 * until it also gets a valid code. Nothing else needs to change: every read and
 * write already needs a session.
 *
 * A row exists before it is confirmed (the setup screen shows the secret), and
 * the gate only enforces a confirmed row — so an abandoned setup cannot lock the
 * account out. Turning it off asks for a current code, so a stolen session
 * cannot quietly remove the second factor.
 */
import type { Sql } from "./db";
import { AccountError } from "./sbfp-accounts";
import { normalizeEmail } from "./sbfp-credentials";
import {
  generateBackupCodes,
  generateTotpSecret,
  hashBackupCode,
  matchedTotpStep,
  otpauthUrl,
} from "./sbfp-totp";

let schemaReady: Promise<void> | null = null;

/**
 * The tables are also in migration 0015. This lazy guard keeps sign-in working
 * when a deployment has not run the migration yet: sign-in must never fail
 * because the second factor's table is absent. Idempotent, once per instance.
 */
function ensureMfaSchema(sql: Sql): Promise<void> {
  schemaReady ??= (async () => {
    await sql`
      create table if not exists sbfp_mfa (
        email text primary key,
        secret text not null,
        confirmed_at timestamptz,
        last_step bigint,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      )
    `;
    await sql`
      create table if not exists sbfp_mfa_backup (
        email text not null,
        code_hash text not null,
        used_at timestamptz,
        created_at timestamptz not null default now(),
        primary key (email, code_hash)
      )
    `;
  })().catch((err) => {
    schemaReady = null;
    throw err;
  });
  return schemaReady;
}

interface MfaRow {
  email: string;
  secret: string;
  confirmed_at: string | Date | null;
  last_step: number | string | null;
}

async function mfaRow(sql: Sql, email: string): Promise<MfaRow | null> {
  await ensureMfaSchema(sql);
  const rows = await sql<MfaRow>`
    select email, secret, confirmed_at, last_step
    from sbfp_mfa
    where lower(email) = ${normalizeEmail(email)}
  `;
  return rows[0] ?? null;
}

/** True when this email must type a code as well as a password. */
export async function mfaEnabled(sql: Sql, email: string): Promise<boolean> {
  const row = await mfaRow(sql, email);
  return Boolean(row?.confirmed_at);
}

/** What the console's card shows. */
export async function mfaState(
  sql: Sql,
  email: string,
): Promise<{ enabled: boolean; backupCodesLeft: number }> {
  const row = await mfaRow(sql, email);
  const left = await sql<{ n: number | string }>`
    select count(*) as n from sbfp_mfa_backup
    where lower(email) = ${normalizeEmail(email)} and used_at is null
  `;
  return {
    enabled: Boolean(row?.confirmed_at),
    backupCodesLeft: Number(left[0]?.n ?? 0),
  };
}

/**
 * Start (or restart) setup: make a secret and return it with its otpauth address.
 * Not enforced until `confirmMfaEnrolment` proves the holder can read a code.
 */
export async function beginMfaEnrolment(
  sql: Sql,
  email: string,
): Promise<{ secret: string; uri: string }> {
  const normalized = normalizeEmail(email);
  const row = await mfaRow(sql, normalized);
  if (row?.confirmed_at) {
    throw new AccountError("forbidden", "A one-time code is already on for this account.");
  }
  const secret = generateTotpSecret();
  await sql`
    insert into sbfp_mfa (email, secret, confirmed_at, last_step)
    values (${normalized}, ${secret}, null, null)
    on conflict (email) do update set
      secret = excluded.secret,
      confirmed_at = null,
      last_step = null,
      updated_at = now()
  `;
  await sql`delete from sbfp_mfa_backup where lower(email) = ${normalized}`;
  return { secret, uri: otpauthUrl(normalized, secret) };
}

/**
 * Finish setup: check one code from the new secret, then switch it on and hand
 * back the recovery codes. They are shown once; only hashes are stored.
 */
export async function confirmMfaEnrolment(
  sql: Sql,
  email: string,
  code: string,
): Promise<{ backupCodes: string[] }> {
  const normalized = normalizeEmail(email);
  const row = await mfaRow(sql, normalized);
  if (!row) {
    throw new AccountError("not_found", "Start the setup again: no key was waiting.");
  }
  if (row.confirmed_at) {
    throw new AccountError("forbidden", "A one-time code is already on for this account.");
  }
  const step = matchedTotpStep(row.secret, code);
  if (step === null) {
    throw new AccountError(
      "invalid_code",
      "That code is not correct yet. Wait for the next code in the app and type it.",
    );
  }
  const codes = generateBackupCodes();
  await sql.transaction(async (tx) => {
    await tx`
      update sbfp_mfa set confirmed_at = now(), last_step = ${step}, updated_at = now()
      where lower(email) = ${normalized}
    `;
    for (const backup of codes) {
      await tx`
        insert into sbfp_mfa_backup (email, code_hash)
        values (${normalized}, ${hashBackupCode(backup)})
      `;
    }
  });
  return { backupCodes: codes };
}

/**
 * Check a typed code: a six-digit code from the app, or a recovery code.
 *
 * A TOTP code is accepted once. The `last_step` update is the lock: two copies
 * of the same code cannot both pass, even if they arrive together.
 */
export async function checkMfaCode(
  sql: Sql,
  email: string,
  code: string,
): Promise<"totp" | "backup" | null> {
  const normalized = normalizeEmail(email);
  const row = await mfaRow(sql, normalized);
  if (!row?.confirmed_at) return null;

  const step = matchedTotpStep(row.secret, code);
  if (step !== null) {
    const rows = await sql<{ last_step: number | string }>`
      update sbfp_mfa set last_step = ${step}, updated_at = now()
      where lower(email) = ${normalized}
        and (last_step is null or last_step < ${step})
      returning last_step
    `;
    if (rows[0]) return "totp";
    return null;
  }

  const used = await sql<{ code_hash: string }>`
    update sbfp_mfa_backup set used_at = now()
    where lower(email) = ${normalized}
      and code_hash = ${hashBackupCode(code)}
      and used_at is null
    returning code_hash
  `;
  return used[0] ? "backup" : null;
}

/** Turn the second factor off. A current code is the proof. */
export async function disableMfa(
  sql: Sql,
  email: string,
  code: string,
): Promise<void> {
  const normalized = normalizeEmail(email);
  const method = await checkMfaCode(sql, normalized, code);
  if (!method) {
    throw new AccountError("invalid_code", "That code is not correct.");
  }
  await sql.transaction(async (tx) => {
    await tx`delete from sbfp_mfa where lower(email) = ${normalized}`;
    await tx`delete from sbfp_mfa_backup where lower(email) = ${normalized}`;
  });
}
