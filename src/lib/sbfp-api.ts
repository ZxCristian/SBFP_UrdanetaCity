/**
 * The app's server functions — the only way the browser talks to the database.
 *
 * Two things matter in this file, and nothing else does:
 *
 *  1. **The caller's identity is verified here.** `authMiddleware` resolves the
 *     same-origin session (cookie when deployed, bearer token in the live
 *     preview) and throws `UnauthorizedError` when nobody is signed in. The
 *     session email is then matched against `sbfp_accounts` to decide the role.
 *     No client-supplied id, email or role is ever trusted.
 *  2. **The caller's school is decided here, not sent by the browser.** A teacher
 *     call carries no usable `schoolId` — hers is read from her own account row,
 *     so an altered request cannot reach another school's learners. The Division
 *     Office may name any school, because its account is checked to be the
 *     Division Office.
 *
 * Endpoints the Division Office fills in answer with a **result** rather than an
 * exception (`{ ok: false, code, message }`), because "that school already has an
 * account" is a normal answer to show in the form, not a crash. Genuine bugs
 * still throw.
 *
 * Server-only modules (`@/lib/db`, the accounts service, `verify.server`) are
 * imported **inside** the handlers, so none of them reach the browser bundle.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import type { DataReview, FeedbackStatus, SchoolFormDetails, Student } from "@/lib/sbfp-shared";

/** The `context` shape `authMiddleware` hands a handler, plus the preview token. */
interface AuthedContext {
  userId: string;
  /** The verified session email, put on the context by `authMiddleware`. */
  userEmail?: string | null;
  bearerToken?: string;
}

/** A refusal the UI explains. `code` is `AccountErrorCode` from the service. */
export interface ApiFailure {
  ok: false;
  code: string;
  message: string;
}

export type ApiResult<T> = (T & { ok: true }) | ApiFailure;

/**
 * Run a checked operation, turning a service refusal into a return value.
 * Account operations and school-year operations both refuse with a stable
 * `code` + message the UI can explain.
 */
async function settle<T>(run: () => Promise<T>): Promise<ApiResult<T>> {
  try {
    return { ok: true, ...(await run()) };
  } catch (err) {
    const { AccountError } = await import("./sbfp-accounts");
    const { SchoolYearError } = await import("./sbfp-years");
    const { SchoolError } = await import("./sbfp-schools");
    if (
      err instanceof AccountError ||
      err instanceof SchoolYearError ||
      err instanceof SchoolError
    ) {
      return { ok: false, code: err.code, message: err.message };
    }
    // Anything that is not a deliberate, typed refusal is a bug: log it with
    // structure (and the optional webhook) before the framework turns it into a
    // generic 500 for the caller.
    const { reportServerError } = await import("@/lib/report-error.server");
    reportServerError("sbfp-api", err);
    throw err;
  }
}

/**
 * Refuse a cross-site scripted request on an endpoint that has no session to
 * protect it (first-run setup and the password-reset pair). `authMiddleware`
 * applies the same guard to every signed-in endpoint; without it here, a
 * malicious page could POST a first-run admin into a deployment that has not
 * claimed its account yet. Non-browser callers and same-origin calls pass.
 */
async function requireSameSiteRequest(): Promise<void> {
  const { assertSameSiteRequest } = await import("@/lib/auth/isolation.server");
  assertSameSiteRequest();
}

/**
 * The verified session email, or null. `null` means nobody is signed in — a
 * caller with a session but no email cannot hold an account.
 */
async function sessionEmail(context: unknown): Promise<string | null> {
  const ctx = (context ?? {}) as AuthedContext;
  // `authMiddleware` already resolved the session and passed the email along —
  // reading it again here cost a second session query on every page load.
  if (ctx.userEmail !== undefined) return ctx.userEmail;
  const { getSessionUser } = await import("@/lib/auth/verify.server");
  const user = await getSessionUser(ctx.bearerToken);
  return user?.email ?? null;
}

/**
 * The caller's access, or a refusal. Built from the verified session email only
 * (see `resolveAccess`); an account on hold resolves but can do nothing.
 */
async function requireAccess(email: string | null) {
  const { resolveAccess, AccountError } = await import("./sbfp-accounts");
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  const access = email ? await resolveAccess(sql, email) : null;
  if (!access) {
    throw new AccountError(
      "forbidden",
      "No SBFP account has been issued for your email address.",
    );
  }
  if (access.account.status !== "active") {
    throw new AccountError(
      "forbidden",
      "This account is on hold. Please contact the Division Office.",
    );
  }
  return { sql, access };
}

/** The same, for the operations only the Division Office may perform. */
async function requireAdmin(
  email: string | null,
  message = "Only the Division Office account can issue or change accounts.",
) {
  const { sql, access } = await requireAccess(email);
  const { AccountError } = await import("./sbfp-accounts");
  if (access.account.role !== "admin") {
    throw new AccountError("forbidden", message);
  }
  return { sql, access };
}

/**
 * The whole workspace for the caller: her account, plus the accounts, learner
 * records and feedback she may read. The Division Office gets the division; a
 * teacher gets her own school; an account on hold gets nothing.
 */
export const fetchWorkspace = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const email = await sessionEmail(context);
    const { dbSource, getSql } = await import("@/lib/db");
    const { resolveAccess, pullData } = await import("./sbfp-accounts");
    const sql = await getSql();
    // The preview's embedded database starts empty. Fill it with the demo
    // district before the first workspace read (once per process). A configured
    // Postgres database is never auto-seeded; `npm run seed` does that by hand.
    if (dbSource === "pglite") {
      const { ensureSampleData } = await import("./sbfp-seed");
      await ensureSampleData(sql).catch((err) => {
        console.error("[sample-data] preview seeding failed", err);
      });
    }
    const access = email ? await resolveAccess(sql, email) : null;
    if (!access) {
      const { getActiveSchoolYear } = await import("./sbfp-years");
      return {
        email,
        account: null,
        version: "",
        schools: [],
        accounts: [],
        records: [],
        feedbacks: [],
        trash: [],
        summaryExtras: [],
        recordStats: [],
        divisionSummary: null,
        activeSy: await getActiveSchoolYear(sql),
      };
    }
    // Retention is applied on the Division Office's next console load as well
    // as at the year boundary, so an archive that is already past five years is
    // removed even if nobody opens the School Years page first. Best effort: a
    // failed cleanup must not block the dashboard.
    if (access.scope === "all") {
      const { purgeExpiredSchoolYears } = await import("./sbfp-years");
      await purgeExpiredSchoolYears(sql).catch((err) => {
        console.error("[school-years] archive retention cleanup failed", err);
      });
    }
    // A teacher reads her one school's rows in the workspace. The Division
    // Office does not: at 58 schools it would ship every learner row on every
    // poll, so it receives totals and loads a school's records on selection.
    const payload = await pullData(sql, access, {
      includeRecords: access.scope !== "all",
    });
    return { email, account: access.account, ...payload };
  });

/**
 * Just the change signature for the caller's data — the live-update poll.
 *
 * This is deliberately tiny: a few counts and newest timestamps, no rows. The
 * sites call it every few seconds while the tab is visible and re-read the
 * workspace only when it differs from the version they already have.
 */
export const fetchDataVersion = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const email = await sessionEmail(context);
    const { getSql } = await import("@/lib/db");
    const { resolveAccess, dataVersion } = await import("./sbfp-accounts");
    const sql = await getSql();
    const access = email ? await resolveAccess(sql, email) : null;
    if (!access) return { version: "" };
    return { version: await dataVersion(sql, access) };
  });

export interface SchoolRecordsInput {
  /** Ignored for a teacher: her own school is always used. */
  schoolId?: string;
}

/**
 * The active-year learner rows for one school. The dashboard uses aggregate
 * totals; this is opened only when a school is selected, so a division-wide
 * workspace never has to carry 20,000 learner rows.
 */
export const fetchSchoolRecords = createServerFn({ method: "POST" })
  .validator((input: SchoolRecordsInput) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) => {
    const { sql, access } = await requireAccess(await sessionEmail(context));
    const schoolId = access.scope === "all"
      ? (typeof data.schoolId === "string" ? data.schoolId : "")
      : (access.scope[0] ?? "");
    if (!schoolId) {
      return { records: [], total: 0 };
    }
    const { getSchoolRecords } = await import("./sbfp-accounts");
    return getSchoolRecords(sql, schoolId);
  });

export interface NutsSchoolSummariesInput {
  period?: string;
  schoolType?: string;
}

/**
 * Every school's NUTS STATS summary for one period — the Division Office's
 * "Export all schools summary" workbook. Aggregated on the server so the
 * browser only receives the counts, never tens of thousands of learner rows.
 */
export const fetchNutsSchoolSummaries = createServerFn({ method: "POST" })
  .validator((input: NutsSchoolSummariesInput) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) => {
    const { sql } = await requireAdmin(
      await sessionEmail(context),
      "Only the Division Office account can export all schools' summary tables.",
    );
    const period =
      data?.period === "Midline" || data?.period === "Endline" ? data.period : "Baseline";
    const schoolType =
      data?.schoolType === "Elementary" || data?.schoolType === "High School"
        ? data.schoolType
        : undefined;
    const { getNutsSchoolSummaries } = await import("./sbfp-stats");
    return getNutsSchoolSummaries(sql, period, schoolType);
  });

export interface PreviousBeneficiaryInput {
  /** The Division Office may name a school; a teacher's own school is used. */
  schoolId?: string;
  name: string;
  dateOfBirth?: string;
}

/**
 * Did this learner already have a record in a past school year at this school?
 *
 * Data Entry asks this a moment after the name (and date of birth) are typed,
 * so "SBFP beneficiary in previous years?" can be answered from the archive.
 * Returns only the school year — never a past-year row — and is scoped exactly
 * like every other read: a teacher asks about her own school, the Division
 * Office about the school it selected.
 */
export const lookupPreviousBeneficiary = createServerFn({ method: "POST" })
  .validator((input: PreviousBeneficiaryInput) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) => {
    const { sql, access } = await requireAccess(await sessionEmail(context));
    const requested = typeof data.schoolId === "string" ? data.schoolId : "";
    const schoolId = access.scope === "all" ? requested : (access.scope[0] ?? "");
    const name = typeof data.name === "string" ? data.name : "";
    const dateOfBirth = typeof data.dateOfBirth === "string" ? data.dateOfBirth : "";
    if (!schoolId || name.trim().length < 3) return { sy: null as string | null };
    const { previousBeneficiaryYear } = await import("./sbfp-accounts");
    return { sy: await previousBeneficiaryYear(sql, schoolId, name, dateOfBirth) };
  });

// ── School years ──────────────────────────────────────────────────────────────

/** Every school year with its totals — the School Years page (Division Office only). */
export const fetchSchoolYears = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { sql } = await requireAdmin(await sessionEmail(context));
    const { listSchoolYears, purgeExpiredSchoolYears } = await import("./sbfp-years");
    // Opening this page is also a safe, administrator-authenticated moment to
    // apply the five-school-year retention rule to older archives.
    await purgeExpiredSchoolYears(sql).catch((err) => {
      console.error("[school-years] archive retention cleanup failed", err);
    });
    return { years: await listSchoolYears(sql) };
  });

/** One archived year's learners, feedback and form headers, read-only. */
export const fetchSchoolYearArchive = createServerFn({ method: "POST" })
  .validator((input: { sy: string; schoolId?: string }) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) =>
    settle(async () => {
      const { sql } = await requireAdmin(
        await sessionEmail(context),
        "Only the Division Office account can open archived school years.",
      );
      const { getArchivedYear } = await import("./sbfp-accounts");
      return { archive: await getArchivedYear(sql, data.sy, data.schoolId) };
    }),
  );

/** One school's rows from an archive; the overview itself sends only counts. */
export const fetchArchivedSchoolRecords = createServerFn({ method: "POST" })
  .validator((input: { sy: string; schoolId: string }) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) =>
    settle(async () => {
      const { sql } = await requireAdmin(
        await sessionEmail(context),
        "Only the Division Office account can open archived school years.",
      );
      const { getArchivedSchoolRecords } = await import("./sbfp-accounts");
      return { records: await getArchivedSchoolRecords(sql, data.sy, data.schoolId) };
    }),
  );

/** Close the current year and open the next one (Division Office only). */
export const startSchoolYear = createServerFn({ method: "POST" })
  .validator((input: { sy: string }) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) =>
    settle(async () => {
      const { sql, access } = await requireAdmin(await sessionEmail(context));
      const { startNewSchoolYear } = await import("./sbfp-years");
      const result = await startNewSchoolYear(sql, data.sy);
      const { recordEvent } = await import("./sbfp-events");
      await recordEvent(sql, {
        actorEmail: access.account.email,
        actorRole: access.account.role,
        action: "year.close",
        target: data.sy,
        detail: `Archived the previous year and opened ${data.sy}`,
      });
      return result;
    }),
  );

/**
 * Does the Division Office account exist yet? (Asked by the sign-in screen.)
 *
 * Read-only. The console's first-run card is the only way to create that
 * account: there is deliberately no seeded login, because a password written in
 * the source is a published password, and this account can read every school's
 * learner records.
 */
/**
 * Is this request carrying a valid session? (Read-only, no account lookup.)
 *
 * `/Admin` uses it in its SSR loader so a signed-in administrator sees a short
 * "opening the console" shell in the first HTML response instead of the public
 * sign-in form, which used to flash until the client store resolved. Signed-out
 * visitors still get the form in the first paint.
 */
export const fetchSessionPresence = createServerFn({ method: "GET" }).handler(
  async () => {
    const { getSessionUser } = await import("@/lib/auth/verify.server");
    const user = await getSessionUser();
    return { signedIn: Boolean(user) };
  },
);

export const fetchBootstrapState = createServerFn({ method: "GET" }).handler(
  async () => {
    const { dbSource, getSql } = await import("@/lib/db");
    const { hasAdminAccount, countAdmins } = await import("./sbfp-accounts");
    const sql = await getSql();
    // Start filling the preview database while the visitor reads the sign-in
    // screen. The workspace load awaits the same promise, so the console never
    // opens on a half-seeded district. Postgres deployments are left untouched.
    if (dbSource === "pglite") {
      const { ensureSampleData } = await import("./sbfp-seed");
      void ensureSampleData(sql).catch((err) => {
        console.error("[sample-data] preview seeding failed", err);
      });
    }
    return { hasAdmin: await hasAdminAccount(sql), admins: await countAdmins(sql) };
  },
);

export interface AdminBootstrapInput {
  fullName: string;
  email: string;
  password: string;
}

/**
 * First-run setup: create the Division Office account. Refused the moment one
 * exists, so it is a one-time door and not a back way in.
 */
export const bootstrapAdminAccount = createServerFn({ method: "POST" })
  .validator((input: AdminBootstrapInput) => input)
  .handler(async ({ data }) =>
    settle(async () => {
      await requireSameSiteRequest();
      const { getSql } = await import("@/lib/db");
      const { createAccount, hasAdminAccount, AccountError } = await import(
        "./sbfp-accounts"
      );
      const sql = await getSql();
      if (await hasAdminAccount(sql)) {
        throw new AccountError(
          "forbidden",
          "The Division Office account already exists. Sign in with it.",
        );
      }
      const account = await createAccount(sql, {
        email: data.email,
        password: data.password,
        role: "admin",
        fullName: data.fullName,
        tempPassword: false,
      });
      const { recordEvent } = await import("./sbfp-events");
      await recordEvent(sql, {
        actorEmail: account.email,
        actorRole: "admin",
        action: "account.create",
        target: account.email,
        detail: "First-run Division Office account",
      });
      return { account };
    }),
  );

export interface ClaimAdminInput {
  fullName: string;
}

/**
 * First-run setup for a visitor who is already signed in: behind the Grok gate
 * that identity was verified by the platform, so no password is typed. Makes the
 * signed-in email the Division Office account.
 */
export const claimAdminAccount = createServerFn({ method: "POST" })
  .validator((input: ClaimAdminInput) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) =>
    settle(async () => {
      const email = await sessionEmail(context);
      const { isValidEmail } = await import("./sbfp-credentials");
      const { AccountError } = await import("./sbfp-accounts");
      if (!email || !isValidEmail(email)) {
        throw new AccountError(
          "invalid_email",
          "Your session has no email address, so an account cannot be issued for it.",
        );
      }
      const { getSql } = await import("@/lib/db");
      const { claimAdminAccountForEmail } = await import("./sbfp-accounts");
      const sql = await getSql();
      const account = await claimAdminAccountForEmail(sql, email, data.fullName);
      const { recordEvent } = await import("./sbfp-events");
      await recordEvent(sql, {
        actorEmail: account.email,
        actorRole: "admin",
        action: "account.claim",
        target: account.email,
        detail: "First-run Division Office account",
      });
      return { account };
    }),
  );

// ── The Division Office's one-time code ───────────────────────────────────────

/** Is a one-time code on for this account, and how many backup codes are left? */
export const fetchMfaState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const email = await sessionEmail(context);
    const { sql } = await requireAdmin(
      email,
      "Only the Division Office account has a one-time code.",
    );
    const { mfaState } = await import("./sbfp-mfa");
    return mfaState(sql, email ?? "");
  });

/** Make a new key and show it. Nothing is enforced until a code confirms it. */
export const beginMfaSetup = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) =>
    settle(async () => {
      const email = await sessionEmail(context);
      const { sql } = await requireAdmin(email);
      const { beginMfaEnrolment } = await import("./sbfp-mfa");
      return beginMfaEnrolment(sql, email ?? "");
    }),
  );

/** Check one code from the new key, switch it on, and return the backup codes. */
export const confirmMfaSetup = createServerFn({ method: "POST" })
  .validator((input: { code: string }) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) =>
    settle(async () => {
      const email = await sessionEmail(context);
      const { sql, access } = await requireAdmin(email);
      const { confirmMfaEnrolment } = await import("./sbfp-mfa");
      const result = await confirmMfaEnrolment(sql, email ?? "", data.code);
      const { recordEvent } = await import("./sbfp-events");
      await recordEvent(sql, {
        actorEmail: access.account.email,
        actorRole: access.account.role,
        action: "mfa.enable",
        target: access.account.email,
      });
      return result;
    }),
  );

/** Switch the one-time code off. A current code is the proof. */
export const turnOffMfa = createServerFn({ method: "POST" })
  .validator((input: { code: string }) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) =>
    settle(async () => {
      const email = await sessionEmail(context);
      const { sql, access } = await requireAdmin(email);
      const { disableMfa } = await import("./sbfp-mfa");
      await disableMfa(sql, email ?? "", data.code);
      const { recordEvent } = await import("./sbfp-events");
      await recordEvent(sql, {
        actorEmail: access.account.email,
        actorRole: access.account.role,
        action: "mfa.disable",
        target: access.account.email,
      });
      return {};
    }),
  );

/** The newest audit lines, for the console's Audit log page. */
export const fetchAuditEvents = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { sql } = await requireAdmin(
      await sessionEmail(context),
      "Only the Division Office account can read the audit log.",
    );
    const { listEvents } = await import("./sbfp-events");
    return { events: await listEvents(sql, 200) };
  });

export interface NewTeacherAccountInput {
  email: string;
  password: string;
  fullName: string;
  position: string;
  contact: string;
  schoolId: string;
}

/** Issue a School Portal account for one school (Division Office only). */
export const createTeacherAccount = createServerFn({ method: "POST" })
  .validator((input: NewTeacherAccountInput) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) =>
    settle(async () => {
      const { sql, access } = await requireAdmin(await sessionEmail(context));
      const { createAccount } = await import("./sbfp-accounts");
      const account = await createAccount(sql, {
        email: data.email,
        password: data.password,
        role: "teacher",
        fullName: data.fullName,
        position: data.position,
        contact: data.contact,
        schoolId: data.schoolId,
      });
      const { recordEvent } = await import("./sbfp-events");
      await recordEvent(sql, {
        actorEmail: access.account.email,
        actorRole: access.account.role,
        action: "account.create",
        target: account.email,
        detail: `role=teacher school=${account.schoolId ?? ""}`,
      });
      return { account };
    }),
  );

export interface TeacherAccountPatch {
  email: string;
  fullName?: string;
  position?: string;
  contact?: string;
  schoolId?: string | null;
  status?: "active" | "disabled";
}

/** Edit an issued account: who holds it, which school, on hold or live. */
export const updateTeacherAccount = createServerFn({ method: "POST" })
  .validator((input: TeacherAccountPatch) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) =>
    settle(async () => {
      const { sql, access } = await requireAdmin(await sessionEmail(context));
      const { updateAccount } = await import("./sbfp-accounts");
      const { email: target, ...patch } = data;
      const account = await updateAccount(sql, target, patch);
      const { recordEvent } = await import("./sbfp-events");
      const changes = [
        patch.status ? `status=${patch.status}` : "",
        patch.schoolId !== undefined ? `school=${patch.schoolId ?? "none"}` : "",
        patch.fullName !== undefined ? "holder changed" : "",
        patch.position !== undefined ? "position changed" : "",
        patch.contact !== undefined ? "contact changed" : "",
      ].filter(Boolean);
      await recordEvent(sql, {
        actorEmail: access.account.email,
        actorRole: access.account.role,
        action: "account.update",
        target: account.email,
        detail: changes.join(", ") || "no field changed",
      });
      return { account };
    }),
  );

export interface ResetPasswordInput {
  email: string;
  password: string;
}

/** Hand a school a fresh temporary password (Division Office only). */
export const resetAccountPassword = createServerFn({ method: "POST" })
  .validator((input: ResetPasswordInput) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) =>
    settle(async () => {
      const { sql, access } = await requireAdmin(await sessionEmail(context));
      const { resetPassword } = await import("./sbfp-accounts");
      const account = await resetPassword(sql, data.email, data.password);
      const { recordEvent } = await import("./sbfp-events");
      await recordEvent(sql, {
        actorEmail: access.account.email,
        actorRole: access.account.role,
        action: "account.password_reset",
        target: account.email,
        detail: "Temporary password issued",
      });
      return { account };
    }),
  );

export interface ChangePasswordInput {
  currentPassword?: string;
  newPassword: string;
}

export interface OwnTeacherDetailsInput {
  fullName?: string;
  position?: string;
  contact?: string;
}

/** A teacher updates the name and contact details printed on her school's forms. */
export const saveOwnTeacherDetails = createServerFn({ method: "POST" })
  .validator((input: OwnTeacherDetailsInput) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) => {
    const { sql, access } = await requireAccess(await sessionEmail(context));
    const { updateOwnTeacherDetails, AccountError } = await import("./sbfp-accounts");
    if (access.account.role !== "teacher") {
      throw new AccountError("forbidden", "Only a School Portal account can edit these details.");
    }
    const account = await updateOwnTeacherDetails(sql, access.email, data);
    return { account };
  });

/**
 * The signed-in account changes its own password — the teacher replacing the
 * temporary one she was handed.
 *
 * The current password is proved only once the holder has settled on one of her
 * own. An account still carrying the temporary password the Division Office
 * handed over is not asked for it — that hand-over is exactly when she is meant
 * to choose her own, and the portal does not even offer the field — and one that
 * only ever arrived through the Grok gate has no password at all, so the
 * session itself is the proof.
 *
 * This rule has to match the portal's `needsCurrent` exactly. Requiring proof
 * whenever *any* password exists reads correctly but locks every teacher out of
 * the one action she is told to take: her temporary password is a password, so
 * the change was refused with "your current password is not correct" and she
 * could never set one of her own.
 */
export const changeOwnPassword = createServerFn({ method: "POST" })
  .validator((input: ChangePasswordInput) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) =>
    settle(async () => {
      const email = await sessionEmail(context);
      const { getSql } = await import("@/lib/db");
      const {
        changeOwnPassword: apply,
        credentialState,
        findAccountByEmail,
        needsCurrentPassword,
        AccountError,
      } = await import("./sbfp-accounts");
      if (!email) throw new AccountError("forbidden", "You are not signed in.");
      const sql = await getSql();
      const [credential, account] = await Promise.all([
        credentialState(sql, email),
        findAccountByEmail(sql, email),
      ]);
      if (!credential) {
        throw new AccountError("not_found", "That account no longer exists.");
      }
      if (
        needsCurrentPassword({
          hasPassword: credential.hasPassword,
          tempPassword: account?.tempPassword === true,
        })
      ) {
        const { verifyPassword } = await import("better-auth/crypto");
        const ok =
          data.currentPassword !== undefined &&
          (await verifyPassword({ hash: credential.hash, password: data.currentPassword }));
        if (!ok) {
          throw new AccountError("forbidden", "Your current password is not correct.");
        }
      }
      await apply(sql, email, data.newPassword);
      return {};
    }),
  );

// ── Emailed password reset ────────────────────────────────────────────────────

export interface RequestResetInput {
  email: string;
}

/**
 * Ask for a reset link to be emailed to an active SBFP account — either the
 * Division Office or a School Portal account.
 *
 * Deliberately open (no session): the person using it cannot sign in. The answer
 * is the same whether or not the address holds an account — the sign-in screen
 * shows a neutral "if that address holds the account…" confirmation either way,
 * so this cannot be used to find out which addresses exist.
 *
 * A delivery failure is different: the Division Office must be told that no
 * message went out, and why, instead of seeing a false "on its way" confirmation.
 * `reason` is limited to safe transport states; it never reveals whether the
 * address exists.
 *
 * `previewUrl` exists only on the in-memory preview database, where no mail
 * credentials are configured: it lets the flow be completed while building the
 * app. A deployed database never returns it.
 */
export const requestPasswordReset = createServerFn({ method: "POST" })
  .validator((input: RequestResetInput) => input)
  .handler(async ({ data }) => {
    await requireSameSiteRequest();
    const { getSql, dbSource } = await import("@/lib/db");
    const { createPasswordReset, RESET_LINK_MINUTES } = await import("./sbfp-accounts");
    const { buildResetUrl, emailConfigured, sendPasswordResetEmail } = await import(
      "./email.server"
    );
    const configured = emailConfigured();
    // There is no point minting a token that cannot be delivered. The one
    // exception is the in-memory preview database, where the reset link can be
    // opened from the screen itself while the app is being built. It also keeps
    // a deployment without mail credentials from failing on the account query
    // and leaving the Division Office with a vague "try again" message.
    if (!configured && dbSource !== "pglite") {
      return {
        ok: true as const,
        configured: false,
        delivered: false,
        reason: "not_configured" as const,
        previewUrl: null,
      };
    }

    const sql = await getSql();
    let reset: Awaited<ReturnType<typeof createPasswordReset>>;
    try {
      reset = await createPasswordReset(sql, data.email);
    } catch (err) {
      console.error("[recovery] could not read the account store", err);
      return {
        ok: true as const,
        configured,
        delivered: false,
        reason: "unavailable" as const,
        previewUrl: null,
      };
    }

    if (!reset) {
      // No account, or the one-per-minute throttle. Keep the answer neutral.
      return {
        ok: true as const,
        configured,
        delivered: false,
        reason: configured ? null : ("not_configured" as const),
        previewUrl: null,
      };
    }

    const url = buildResetUrl(reset.token, reset.role);
    const delivery = await sendPasswordResetEmail({
      to: reset.email,
      url,
      expiresMinutes: RESET_LINK_MINUTES,
      role: reset.role,
    });
    const previewUrl = dbSource === "pglite" ? url : null;
    return {
      ok: true as const,
      configured,
      delivered: delivery.delivered,
      reason: delivery.reason ?? null,
      previewUrl,
    };
  });

export interface ResetPasswordWithTokenInput {
  token: string;
  password: string;
}

/**
 * Set a new password from the emailed token. Also open: the token itself is the
 * proof. It is single-use and expires (see `resetPasswordWithToken`). Works for
 * either role; the result says which sign-in page to return to.
 */
export const resetPasswordWithToken = createServerFn({ method: "POST" })
  .validator((input: ResetPasswordWithTokenInput) => input)
  .handler(async ({ data }) =>
    settle(async () => {
      await requireSameSiteRequest();
      const { getSql } = await import("@/lib/db");
      const { resetPasswordWithToken: applyPasswordReset } = await import("./sbfp-accounts");
      const sql = await getSql();
      const account = await applyPasswordReset(sql, data.token, data.password);
      return { email: account.email, role: account.role };
    }),
  );

/** Remove an account. The school keeps its form header, learners and feedback. */
export const removeTeacherAccount = createServerFn({ method: "POST" })
  .validator((input: { email: string }) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) =>
    settle(async () => {
      const { sql, access } = await requireAdmin(await sessionEmail(context));
      const { deleteAccount } = await import("./sbfp-accounts");
      await deleteAccount(sql, data.email);
      const { recordEvent } = await import("./sbfp-events");
      await recordEvent(sql, {
        actorEmail: access.account.email,
        actorRole: access.account.role,
        action: "account.remove",
        target: data.email,
      });
      return {};
    }),
  );

// ── The division's schools (Division Office only) ─────────────────────────────

export interface NewSchoolInput {
  name: string;
  type: "Elementary" | "High School";
}

/** Add a school to the division's list. */
export const createSchoolEntry = createServerFn({ method: "POST" })
  .validator((input: NewSchoolInput) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) =>
    settle(async () => {
      const { sql, access } = await requireAdmin(await sessionEmail(context));
      const { createSchool } = await import("./sbfp-schools");
      const school = await createSchool(sql, data);
      const { recordEvent } = await import("./sbfp-events");
      await recordEvent(sql, {
        actorEmail: access.account.email,
        actorRole: access.account.role,
        action: "school.create",
        target: school.id,
        detail: `${school.name} (${school.type})`,
      });
      return { school };
    }),
  );

export interface SchoolPatchInput {
  id: string;
  name?: string;
  type?: "Elementary" | "High School";
}

/** Rename a school, or move it between the elementary and high-school lists. */
export const updateSchoolEntry = createServerFn({ method: "POST" })
  .validator((input: SchoolPatchInput) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) =>
    settle(async () => {
      const { sql, access } = await requireAdmin(await sessionEmail(context));
      const { updateSchool } = await import("./sbfp-schools");
      const { id, ...patch } = data;
      const school = await updateSchool(sql, id, patch);
      const { recordEvent } = await import("./sbfp-events");
      await recordEvent(sql, {
        actorEmail: access.account.email,
        actorRole: access.account.role,
        action: "school.update",
        target: id,
        detail: [patch.name ? `name=${patch.name}` : "", patch.type ? `type=${patch.type}` : ""]
          .filter(Boolean)
          .join(", "),
      });
      return { school };
    }),
  );

/**
 * Remove a school. Refused while it still holds an account, learners or
 * feedback — those rows are keyed by the school's id and are never deleted by a
 * list edit.
 */
export const removeSchoolEntry = createServerFn({ method: "POST" })
  .validator((input: { id: string }) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) =>
    settle(async () => {
      const { sql, access } = await requireAdmin(await sessionEmail(context));
      const { deleteSchool } = await import("./sbfp-schools");
      await deleteSchool(sql, data.id);
      const { recordEvent } = await import("./sbfp-events");
      await recordEvent(sql, {
        actorEmail: access.account.email,
        actorRole: access.account.role,
        action: "school.remove",
        target: data.id,
      });
      return {};
    }),
  );

// ── School data (either side of the app) ──────────────────────────────────────

/** Save the school information block printed on the SBFP forms. */
export const saveSchoolHeader = createServerFn({ method: "POST" })
  .validator((input: { schoolId: string; patch: Partial<SchoolFormDetails> }) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) => {
    const { sql, access } = await requireAccess(await sessionEmail(context));
    const { saveSchoolProfile, AccountError } = await import("./sbfp-accounts");
    // A teacher's school comes from her account, never from the request.
    const schoolId = access.scope === "all" ? data.schoolId : (access.scope[0] ?? "");
    if (!schoolId) throw new AccountError("not_found", "No school is set for this account.");
    await saveSchoolProfile(sql, schoolId, data.patch, access.email);
    return { ok: true as const };
  });

export interface LearnerRecordInput {
  schoolId?: string;
  /** Shaped like the form's `Student`; re-checked at runtime below. */
  record: Student;
}

/** Add or update one learner record. */
export const saveLearnerRecord = createServerFn({ method: "POST" })
  .validator((input: LearnerRecordInput) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) => {
    const { sql, access } = await requireAccess(await sessionEmail(context));
    const { upsertRecord, assertCanWriteRecord, AccountError } = await import(
      "./sbfp-accounts"
    );
    const record = data.record as unknown as { id?: unknown } | null;
    if (typeof record?.id !== "string" || !record.id) {
      throw new AccountError("not_found", "That learner record has no id.");
    }
    const schoolId = access.scope === "all" ? (data.schoolId ?? "") : (access.scope[0] ?? "");
    if (!schoolId) throw new AccountError("not_found", "No school is set for this account.");
    // An edit of an existing row is checked against the row's own school, so a
    // teacher cannot rewrite another school's record by reusing its id.
    await assertCanWriteRecord(sql, access, record.id);
    await upsertRecord(sql, schoolId, data.record, access.email);
    return { ok: true as const };
  });

export interface LearnerRecordsInput {
  schoolId: string;
  /** One imported class, validated and written together. */
  records: Student[];
}

/**
 * Save a whole imported class in one request and one transaction.
 *
 * The import dialog used to call `saveLearnerRecord` once per row, which fanned
 * out into hundreds of concurrent pool checkouts. This endpoint is the bulk
 * path; it is deliberately admin-only, because the workbook importer is the
 * Division Office's tool.
 */
export const saveLearnerRecords = createServerFn({ method: "POST" })
  .validator((input: LearnerRecordsInput) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) =>
    settle(async () => {
      const { sql, access } = await requireAdmin(await sessionEmail(context));
      const { upsertRecords, AccountError } = await import("./sbfp-accounts");
      const schoolId = typeof data.schoolId === "string" ? data.schoolId.trim() : "";
      if (!schoolId) throw new AccountError("not_found", "No school is set for this import.");
      const school = await sql<{ id: string }>`select id from sbfp_schools where id = ${schoolId}`;
      if (!school[0]) throw new AccountError("not_found", "That school is not on the list.");
      const result = await upsertRecords(sql, schoolId, data.records, access.email);
      const { recordEvent } = await import("./sbfp-events");
      await recordEvent(sql, {
        actorEmail: access.account.email,
        actorRole: access.account.role,
        action: "records.import",
        target: schoolId,
        detail: `${result.saved} learner row(s) written`,
      });
      return { saved: result.saved, activeSy: result.activeSy };
    }),
  );

/** Delete one learner record the caller may write. */
export const removeLearnerRecord = createServerFn({ method: "POST" })
  .validator((input: { id: string }) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) => {
    const { sql, access } = await requireAccess(await sessionEmail(context));
    const { deleteRecord, AccountError } = await import("./sbfp-accounts");
    let removed: boolean;
    if (access.scope === "all") {
      removed = await deleteRecord(sql, data.id, undefined, access.email);
    } else {
      const schoolId = access.scope[0];
      if (!schoolId) throw new AccountError("forbidden", "No school is set for this account.");
      removed = await deleteRecord(sql, data.id, schoolId, access.email);
    }
    // Same answer for "already gone" and "not this school's row" so a teacher
    // cannot probe another school's ids, but never a success that did nothing.
    if (!removed) {
      throw new AccountError("not_found", "That learner record was not found.");
    }
    return { ok: true as const };
  });

/** Put a trashed learner record back on the active list. */
export const restoreLearnerRecord = createServerFn({ method: "POST" })
  .validator((input: { id: string }) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) => {
    const { sql, access } = await requireAccess(await sessionEmail(context));
    const { restoreRecord, AccountError } = await import("./sbfp-accounts");
    let restored: boolean;
    if (access.scope === "all") {
      restored = await restoreRecord(sql, data.id);
    } else {
      const schoolId = access.scope[0];
      if (!schoolId) throw new AccountError("forbidden", "No school is set for this account.");
      restored = await restoreRecord(sql, data.id, schoolId);
    }
    if (!restored) {
      throw new AccountError("not_found", "That learner record was not found in the trash.");
    }
    return { ok: true as const };
  });

/**
 * Save the Division Office's check of a flagged learner row. Admin-only: the
 * teacher portal's save path clears the check whenever the data changes.
 */
export interface LearnerReviewInput {
  id: string;
  choice: DataReview;
}

export const setLearnerRecordReview = createServerFn({ method: "POST" })
  .validator((input: LearnerReviewInput) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) =>
    settle(async () => {
      const { sql } = await requireAdmin(
        await sessionEmail(context),
        "Only the Division Office account can check learner data.",
      );
      const { setRecordReview, AccountError } = await import("./sbfp-accounts");
      const id = typeof data.id === "string" ? data.id.trim() : "";
      if (!id) throw new AccountError("not_found", "That learner record has no id.");
      const choice: DataReview =
        data.choice === "correct" || data.choice === "not_correct" ? data.choice : "";
      const saved = await setRecordReview(sql, id, choice);
      if (!saved) throw new AccountError("not_found", "That learner record was not found.");
      return { id, dataReview: choice };
    }),
  );

export interface SummaryExtraInput {
  schoolId?: string;
  period: string;
  grade: string;
  sex: string;
  atRisk: number;
  ips: number;
}

/** Save the two hand-encoded Form 2 columns for one grade/sex row. */
export const saveSummaryExtra = createServerFn({ method: "POST" })
  .validator((input: SummaryExtraInput) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) => {
    const { sql, access } = await requireAccess(await sessionEmail(context));
    const { saveSummaryExtra: write, AccountError } = await import("./sbfp-accounts");
    const schoolId = access.scope === "all" ? (data.schoolId ?? "") : (access.scope[0] ?? "");
    if (!schoolId) throw new AccountError("not_found", "No school is set for this account.");
    await write(sql, schoolId, data, access.email);
    return { ok: true as const };
  });

export interface FeedbackInput {
  schoolId?: string;
  entry: {
    id: string;
    author: string;
    role: string;
    category: string;
    rating: number;
    message: string;
    createdAt: string;
    status?: FeedbackStatus;
    response?: string;
    origin?: "School Portal";
  };
}

/** Send feedback up from a school. */
export const sendSchoolFeedback = createServerFn({ method: "POST" })
  .validator((input: FeedbackInput) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) => {
    const { sql, access } = await requireAccess(await sessionEmail(context));
    const { insertFeedback, AccountError } = await import("./sbfp-accounts");
    const schoolId = access.scope === "all" ? (data.schoolId ?? "") : (access.scope[0] ?? "");
    if (!schoolId) throw new AccountError("not_found", "No school is set for this account.");
    // A school sends feedback up as "New" and as its own account holder. Only
    // the Division Office records entries on a school's behalf — and can set a
    // status or a reply as it does so.
    const entry = access.scope === "all"
      ? data.entry
      : {
          ...data.entry,
          author: access.account.fullName || access.account.email,
          role: access.account.position || "SBFP Feeding Focal Person",
          status: "New" as const,
          response: undefined,
          origin: "School Portal" as const,
        };
    await insertFeedback(sql, schoolId, entry as never, access.email);
    return { ok: true as const };
  });

export interface FeedbackReplyInput {
  id: string;
  status?: FeedbackStatus;
  response?: string;
}

/** Acknowledge, resolve, or reply — the Division Office's side of the loop. */
export const replyToFeedback = createServerFn({ method: "POST" })
  .validator((input: FeedbackReplyInput) => input)
  .middleware([authMiddleware])
  .handler(async ({ context, data }) => {
    const { sql } = await requireAdmin(await sessionEmail(context));
    const { updateFeedback } = await import("./sbfp-accounts");
    await updateFeedback(sql, data.id, { status: data.status, response: data.response });
    return { ok: true as const };
  });
