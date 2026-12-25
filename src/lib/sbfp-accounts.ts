/**
 * SBFP accounts and the data the schools send up — the server-side half.
 *
 * Everything here is a plain function over the shared `Sql` client (see
 * `@/lib/db`), with no framework in sight: the server functions in
 * `@/lib/sbfp-api` are a thin translation of a **verified session** into the
 * `SbfpAccess` these functions take, and nothing else is allowed to decide who
 * may read or write a school's rows. That keeps the authorization rules in one
 * place — and lets the PGlite-backed test in `sbfp-accounts.test.ts` exercise
 * them for real, against the same SQL the app runs.
 *
 * Who owns what:
 *  - `sbfp_accounts`        — the Division Office's own account, plus one
 *                             account per school (the email and role), issued
 *                             from `/`. This is the only authorization source.
 *  - `sbfp_school_profiles` — the school information block the SBFP forms print,
 *                             owned by the school so it survives a change of
 *                             teacher or of account.
 *  - `sbfp_records`         — learner records encoded through the School Portal.
 *  - `sbfp_feedback`        — what a school sent up, with the Division Office's
 *                             reply stored on the same row.
 *
 * A teacher may only ever touch her own school; the Division Office may touch
 * any. Neither is decided by anything the browser sends — see `SbfpAccess`.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import type { Sql } from "./db.ts";
import {
  isValidEmail,
  normalizeEmail,
  passwordProblem,
} from "./sbfp-credentials.ts";
import { FEEDBACK_CATEGORIES, FEEDBACK_STATUSES } from "./sbfp-domain.ts";
import type {
  DataReview,
  DivisionSummary,
  FeedbackCategory,
  FeedbackStatus,
  School,
  SchoolFeedback,
  SchoolFormDetails,
  SchoolRecordStats,
  Student,
  SummaryExtra,
  TrashedRecord,
} from "@/lib/sbfp-shared";
import { listSchools } from "./sbfp-schools.ts";
import { archivedSchoolStats, divisionSummary, schoolRecordStats } from "./sbfp-stats.ts";
import { currentSchoolYear, getActiveSchoolYear, SchoolYearError } from "./sbfp-years.ts";
import type { ArchivedSchoolYear } from "./sbfp-years.ts";
import { learnerProblem, normalizeHeight } from "./sbfp-validation.ts";
import { mustNotBePregnant } from "./sbfp-domain.ts";

export type AccountRole = "admin" | "teacher";
export type AccountStatus = "active" | "disabled";

/** A row of `sbfp_accounts` joined with the school's form header. */
export interface AccountRow {
  email: string;
  role: AccountRole;
  fullName: string;
  position: string;
  contact: string;
  /** The school this teacher account is for; null for the Division Office. */
  schoolId: string | null;
  status: AccountStatus;
  /** True while the password is still the one the Division Office generated. */
  tempPassword: boolean;
  createdAt: string;
  updatedAt: string;
  /** The school's SBFP form header (empty strings until someone fills it in). */
  profile: SchoolFormDetails;
}

/** A learner record may hold nothing the form fields cannot: all strings. */
export type RecordInput = Omit<Student, "schoolId">;

export type AccountErrorCode =
  | "invalid_email"
  | "weak_password"
  | "email_taken"
  | "school_taken"
  | "not_found"
  | "last_admin"
  | "reset_token_invalid"
  | "incomplete_profile"
  | "invalid_record"
  | "invalid_code"
  | "forbidden";

/** A refusal the UI can explain. Never carries SQL or a stack. */
export class AccountError extends Error {
  readonly code: AccountErrorCode;
  constructor(code: AccountErrorCode, message: string) {
    super(message);
    this.name = "AccountError";
    this.code = code;
  }
}

// ── Access ────────────────────────────────────────────────────────────────────

/**
 * What a verified session may do. Built ONLY from the server-resolved session
 * email (`@/lib/auth/verify.server`) — never from a client-supplied id.
 */
export interface SbfpAccess {
  email: string;
  account: AccountRow;
  /** `"all"` for the Division Office, otherwise the caller's one school. */
  scope: "all" | string[];
}

/** Every school id this caller may read or write. */
export function scopeIds(access: SbfpAccess): string[] {
  return access.scope === "all" ? [] : access.scope;
}

/** Throw unless the caller may write `schoolId`. */
export function assertCanWriteSchool(access: SbfpAccess, schoolId: string): void {
  if (access.scope === "all") return;
  if (!access.scope.includes(schoolId)) {
    throw new AccountError(
      "forbidden",
      "That school is not on your account. Ask the Division Office for access.",
    );
  }
}

/** Throw unless the caller may write `id`, resolving the row's real school. */
export async function assertCanWriteRecord(
  sql: Sql,
  access: SbfpAccess,
  id: string,
): Promise<void> {
  if (access.scope === "all") return;
  const rows = await sql<{ school_id: string }>`
    select school_id from sbfp_records where id = ${id}
  `;
  const schoolId = rows[0]?.school_id;
  if (schoolId) assertCanWriteSchool(access, schoolId);
}

// ── Row mapping ───────────────────────────────────────────────────────────────

interface AccountDbRow {
  email: string;
  role: string;
  full_name: string;
  position: string;
  contact: string;
  school_id: string | null;
  status: string;
  temp_password: boolean;
  created_at: string | Date;
  updated_at: string | Date;
  division: string | null;
  city_municipality_barangay: string | null;
  school_id_number: string | null;
  sped_school_id_number: string | null;
  principal: string | null;
  focal_person: string | null;
  date_start_feeding: string | null;
  last_mile_school: string | null;
  record_count?: number | string | null;
  feedback_count?: number | string | null;
}

export interface AccountListRow extends AccountRow {
  recordCount: number;
  feedbackCount: number;
}

/** timestamptz arrives as a Date on pg and as an ISO string on PGLite. */
function isoOf(value: string | Date | null | undefined): string {
  if (!value) return "";
  return value instanceof Date ? value.toISOString() : String(value);
}

function textOf(value: string | null | undefined): string {
  return value ?? "";
}

function toAccount(row: AccountDbRow): AccountRow {
  return {
    email: row.email,
    role: row.role === "admin" ? "admin" : "teacher",
    fullName: textOf(row.full_name),
    position: textOf(row.position),
    contact: textOf(row.contact),
    schoolId: row.school_id ?? null,
    status: row.status === "disabled" ? "disabled" : "active",
    tempPassword: Boolean(row.temp_password),
    createdAt: isoOf(row.created_at),
    updatedAt: isoOf(row.updated_at),
    profile: {
      division: textOf(row.division) || "Urdaneta City",
      cityMunicipalityBarangay: textOf(row.city_municipality_barangay),
      schoolIdNumber: textOf(row.school_id_number),
      spedSchoolIdNumber: textOf(row.sped_school_id_number),
      principal: textOf(row.principal),
      focalPerson: textOf(row.focal_person),
      dateStartFeeding: textOf(row.date_start_feeding),
      lastMileSchool: textOf(row.last_mile_school) as SchoolFormDetails["lastMileSchool"],
    },
  };
}

/**
 * The account row and its school's form header. Kept separate from the list
 * counts so the access check on every read/write is one light lookup instead
 * of counting all of a school's learners and feedback first.
 */
const ACCOUNT_BASE_SELECT = `
  select a.email, a.role, a.full_name, a.position, a.contact, a.school_id,
         a.status, a.temp_password, a.created_at, a.updated_at,
         p.division, p.city_municipality_barangay, p.school_id_number,
         p.sped_school_id_number, p.principal, p.focal_person, p.date_start_feeding, p.last_mile_school
  from sbfp_accounts a
  left join sbfp_school_profiles p on p.school_id = a.school_id
`;

/** The account list shape, with the learner and feedback counts the panel shows. */
const ACCOUNT_SELECT = `
  select a.email, a.role, a.full_name, a.position, a.contact, a.school_id,
         a.status, a.temp_password, a.created_at, a.updated_at,
         p.division, p.city_municipality_barangay, p.school_id_number,
         p.sped_school_id_number, p.principal, p.focal_person, p.date_start_feeding, p.last_mile_school,
         (select count(*) from sbfp_records r
            where r.school_id = a.school_id
              and r.deleted_at is null
              and r.sy = (select sy from sbfp_school_years where closed_at is null limit 1)
         ) as record_count,
         (select count(*) from sbfp_feedback f
            where f.school_id = a.school_id
              and f.sy = (select sy from sbfp_school_years where closed_at is null limit 1)
         ) as feedback_count
  from sbfp_accounts a
  left join sbfp_school_profiles p on p.school_id = a.school_id
`;

// ── Reading accounts ──────────────────────────────────────────────────────────

/** The account an email holds, or null. Matching is case-insensitive. */
export async function findAccountByEmail(
  sql: Sql,
  email: string,
): Promise<AccountRow | null> {
  const rows = await sql.query<AccountDbRow>(
    `${ACCOUNT_SELECT} where lower(a.email) = $1`,
    [normalizeEmail(email)],
  );
  return rows[0] ? toAccount(rows[0]) : null;
}

/** Light account lookup for the access check on every server function. */
async function findAccessAccountByEmail(
  sql: Sql,
  email: string,
): Promise<AccountRow | null> {
  const rows = await sql.query<AccountDbRow>(
    `${ACCOUNT_BASE_SELECT} where lower(a.email) = $1`,
    [normalizeEmail(email)],
  );
  return rows[0] ? toAccount(rows[0]) : null;
}

/**
 * Every account, newest first — the Division Office's accounts panel.
 *
 * `only` narrows the read to those school ids. The school portal only ever
 * shows one school, so without it every workspace load counted records and
 * feedback for all 58 accounts just to throw 57 away.
 */
export async function listAccounts(
  sql: Sql,
  options: { only?: string[] } = {},
): Promise<AccountListRow[]> {
  const where =
    options.only === undefined
      ? ""
      : options.only.length === 0
        ? " where false"
        : ` where a.school_id in (${options.only.map((_, i) => `$${i + 1}`).join(", ")})`;
  const rows = await sql.query<AccountDbRow>(
    `${ACCOUNT_SELECT}${where} order by a.role desc, a.school_id nulls first, a.email`,
    options.only ?? [],
  );
  return rows.map((row) => {
    const account = toAccount(row);
    return {
      ...account,
      recordCount: Number(row.record_count ?? 0),
      feedbackCount: Number(row.feedback_count ?? 0),
    };
  });
}

/** True once the Division Office has claimed its own account. */
export async function hasAdminAccount(sql: Sql): Promise<boolean> {
  const rows = await sql<{ n: number | string }>`
    select count(*) as n from sbfp_accounts where role = 'admin'
  `;
  return Number(rows[0]?.n ?? 0) > 0;
}

export async function countAdmins(sql: Sql): Promise<number> {
  const rows = await sql<{ n: number | string }>`
    select count(*) as n from sbfp_accounts where role = 'admin' and status = 'active'
  `;
  return Number(rows[0]?.n ?? 0);
}

/**
 * The caller's access, resolved from the verified session email. A signed-in
 * visitor whose email holds no account gets `null` — read as "no access yet",
 * never as "the Division Office".
 *
 * A disabled account still resolves (so the UI can say the account was put on
 * hold) but its scope is empty: every read and write of school data is refused.
 */
export async function resolveAccess(
  sql: Sql,
  email: string,
): Promise<SbfpAccess | null> {
  const account = await findAccessAccountByEmail(sql, email);
  if (!account) return null;
  if (account.status !== "active") {
    return { email: account.email, account, scope: [] };
  }
  if (account.role === "admin") {
    return { email: account.email, account, scope: "all" };
  }
  if (!account.schoolId) {
    return { email: account.email, account, scope: [] };
  }
  return { email: account.email, account, scope: [account.schoolId] };
}

// ── Writing accounts ──────────────────────────────────────────────────────────

export interface CreateAccountInput {
  email: string;
  password: string;
  role: AccountRole;
  fullName?: string;
  position?: string;
  contact?: string;
  schoolId?: string | null;
  /** The Division Office's own account is not a temporary password. */
  tempPassword?: boolean;
}

/**
 * Create the identity (a Better Auth email/password user) and the authorization
 * row together.
 *
 * The credentials are written directly rather than through Better Auth's
 * sign-up endpoint: that endpoint also signs the *current* request in as the new
 * user, which would swap the Division Office's own session for the teacher's the
 * moment she issues an account. The hash is Better Auth's own
 * (`better-auth/crypto`), so the account signs in through `/api/auth/sign-in/email`
 * exactly like any other.
 */
export async function createAccount(
  sql: Sql,
  input: CreateAccountInput,
): Promise<AccountRow> {
  const email = normalizeEmail(input.email);
  if (!isValidEmail(email)) {
    throw new AccountError("invalid_email", "That does not look like an email address.");
  }
  const problem = passwordProblem(input.password);
  if (problem) throw new AccountError("weak_password", problem);

  const schoolId = input.role === "teacher" ? (input.schoolId ?? "").trim() : null;
  if (input.role === "teacher" && !schoolId) {
    throw new AccountError("not_found", "Choose the school this account is for.");
  }

  const existing = await findAccountByEmail(sql, email);
  if (existing) {
    throw new AccountError("email_taken", `${email} already has an account.`);
  }
  if (schoolId) {
    const taken = await sql<{ email: string }>`
      select email from sbfp_accounts where school_id = ${schoolId} and role = 'teacher'
    `;
    if (taken[0]) {
      throw new AccountError(
        "school_taken",
        `That school already has an account (${taken[0].email}). Edit or remove it first.`,
      );
    }
  }

  const password = await hashPassword(input.password);
  const userId = randomUUID();
  const name = (input.fullName?.trim() || email).slice(0, 120);
  const fullName = (input.fullName?.trim() ?? "").slice(0, 120);
  const position = (input.position?.trim() ?? "").slice(0, 120);
  const contact = (input.contact?.trim() ?? "").slice(0, 160);
  // The identity, its credential, and the authorization row are one account.
  // A failure in any of the three must not leave a half-created login behind.
  await sql.transaction(async (tx) => {
    await tx`
      insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
      values (${userId}, ${name}, ${email}, true, now(), now())
    `;
    await tx`
      insert into "account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt")
      values (${randomUUID()}, ${userId}, 'credential', ${userId}, ${password}, now(), now())
    `;
    await tx`
      insert into sbfp_accounts
        (email, role, full_name, position, contact, school_id, status, temp_password, created_at, updated_at)
      values (
        ${email}, ${input.role}, ${fullName}, ${position},
        ${contact}, ${schoolId},
        'active', ${input.tempPassword ?? input.role === "teacher"}, now(), now()
      )
    `;
  });

  const created = await findAccountByEmail(sql, email);
  if (!created) throw new AccountError("not_found", "The account could not be created.");
  return created;
}

export interface AccountPatch {
  fullName?: string;
  position?: string;
  contact?: string;
  schoolId?: string | null;
  status?: AccountStatus;
}

/** Edit a teacher account: who holds it, which school, and whether it is live. */
export async function updateAccount(
  sql: Sql,
  email: string,
  patch: AccountPatch,
): Promise<AccountRow> {
  const current = await findAccountByEmail(sql, email);
  if (!current) throw new AccountError("not_found", "That account no longer exists.");

  const schoolId =
    patch.schoolId === undefined ? current.schoolId : (patch.schoolId ?? null);
  if (schoolId && schoolId !== current.schoolId) {
    const taken = await sql<{ email: string }>`
      select email from sbfp_accounts where school_id = ${schoolId} and role = 'teacher'
    `;
    if (taken[0]) {
      throw new AccountError(
        "school_taken",
        `That school already has an account (${taken[0].email}).`,
      );
    }
  }
  if (patch.status === "disabled" && current.role === "admin") {
    if ((await countAdmins(sql)) <= 1) {
      throw new AccountError(
        "last_admin",
        "This is the only Division Office account — create another before disabling it.",
      );
    }
  }

  const fullName = (patch.fullName === undefined ? current.fullName : patch.fullName.trim()).slice(0, 120);
  const position = (patch.position === undefined ? current.position : patch.position.trim()).slice(0, 120);
  const contact = (patch.contact === undefined ? current.contact : patch.contact.trim()).slice(0, 160);
  await sql`
    update sbfp_accounts set
      full_name = ${fullName},
      position = ${position},
      contact = ${contact},
      school_id = ${schoolId},
      status = ${patch.status ?? current.status},
      updated_at = now()
    where lower(email) = ${normalizeEmail(email)}
  `;
  if (patch.fullName !== undefined) {
    // The auth identity's display name is separate from `sbfp_accounts`; keep
    // them in step so the signed-in user menu does not show the old name.
    await sql`
      update "user" set "name" = ${fullName || current.email}, "updatedAt" = now()
      where lower("email") = ${normalizeEmail(email)}
    `;
  }
  if (patch.status === "active" && current.status === "disabled") {
    // Lifting a hold also clears the failed-password streak. Otherwise the next
    // typo would continue an old count and put the account straight back on hold.
    await sql`
      update sbfp_accounts set
        failed_login_count = 0,
        lockout_until = null
      where lower(email) = ${normalizeEmail(email)}
    `;
  }
  const updated = await findAccountByEmail(sql, email);
  if (!updated) throw new AccountError("not_found", "That account no longer exists.");
  return updated;
}

/** A teacher may edit her own name and contact details, but never her role or school. */
export async function updateOwnTeacherDetails(
  sql: Sql,
  email: string,
  patch: { fullName?: string; position?: string; contact?: string },
): Promise<AccountRow> {
  const current = await findAccountByEmail(sql, email);
  if (!current) throw new AccountError("not_found", "That account no longer exists.");
  if (current.role !== "teacher") {
    throw new AccountError("forbidden", "Only a School Portal account can edit these details.");
  }
  const fullName = (patch.fullName ?? current.fullName).trim();
  if (!fullName) {
    throw new AccountError("incomplete_profile", "Your name is required on the SBFP forms.");
  }
  return updateAccount(sql, email, {
    fullName: fullName.slice(0, 120),
    position: (patch.position ?? current.position).trim().slice(0, 120),
    contact: (patch.contact ?? current.contact).trim().slice(0, 160),
  });
}

/**
 * The credential behind an email: the password hash to verify against, and
 * whether there is one at all. `null` means the email holds no identity AND no
 * SBFP account.
 *
 * An account can legitimately exist without a password — one issued to a visitor
 * who already signs in through the Grok gate never needs one until the Division
 * Office (or the holder) sets it.
 */
export async function credentialState(
  sql: Sql,
  email: string,
): Promise<{ hasPassword: boolean; hash: string; userId: string | null } | null> {
  const normalized = normalizeEmail(email);
  const users = await sql<{ id: string; password: string | null }>`
    select u."id" as id, ac."password" as password
    from "user" u
    left join "account" ac on ac."userId" = u."id" and ac."providerId" = 'credential'
    where lower(u."email") = ${normalized}
  `;
  const user = users[0];
  if (user) {
    const hash = textOf(user.password);
    return { hasPassword: hash.length > 0, hash, userId: user.id };
  }
  const account = await findAccountByEmail(sql, normalized);
  return account ? { hasPassword: false, hash: "", userId: null } : null;
}

/**
 * Whether changing one's own password must prove the current one.
 *
 * The portal asks for the current password only when the holder is not still on
 * the temporary one the Division Office handed out (`needsCurrent` in
 * `teacher-app.tsx`). This is the same rule on the server, encoded once so the
 * two sides cannot drift apart.
 *
 * It matters because a temporary password *is* a password: a rule that demanded
 * proof whenever `hasPassword` is true reads correctly but refuses the one
 * action a newly-issued account is told to take.
 */
export function needsCurrentPassword(state: {
  hasPassword: boolean;
  tempPassword: boolean;
}): boolean {
  return state.hasPassword && !state.tempPassword;
}

// ── Teacher sign-in lockout ───────────────────────────────────────────────────

/** What the sign-in route needs to know before it asks Better Auth to verify. */
export interface TeacherLoginState {
  failures: number;
  /** Seconds still left on the cooldown, or 0 when the next try is allowed. */
  retryAfterSeconds: number;
  /** True when the account is on hold, including a Division Office hold. */
  held: boolean;
}

/**
 * The cooldown after a failed password. The fifth failure starts at one minute,
 * the sixth at two, and so on. The tenth failure puts the account on hold
 * instead of setting another cooldown.
 */
export function lockoutMinutesForFailure(failures: number): number {
  if (failures < 5 || failures >= 10) return 0;
  return failures - 4;
}

/** The lockout state of an SBFP account, or null when no account is issued. */
export async function teacherLoginState(
  sql: Sql,
  email: string,
): Promise<TeacherLoginState | null> {
  const rows = await sql<{
    role: AccountRole;
    status: AccountStatus;
    failed_login_count: number | string;
    lockout_until: string | Date | null;
  }>`
    select role, status, failed_login_count, lockout_until
    from sbfp_accounts
    where lower(email) = ${normalizeEmail(email)}
  `;
  const row = rows[0];
  if (!row) return null;
  return loginStateFromRow(row);
}

function loginStateFromRow(row: {
  status: AccountStatus;
  failed_login_count: number | string;
  lockout_until: string | Date | null;
}): TeacherLoginState {
  const failures = Number(row.failed_login_count ?? 0);
  const until = row.lockout_until ? new Date(row.lockout_until) : null;
  const retryAfterSeconds = until
    ? Math.max(0, Math.ceil((until.getTime() - Date.now()) / 1000))
    : 0;
  return {
    failures,
    retryAfterSeconds: row.status === "disabled" ? 0 : retryAfterSeconds,
    held: row.status === "disabled",
  };
}

/**
 * Record one wrong password, atomically. The row is the source of truth, so two
 * simultaneous guesses cannot both be the "fifth" attempt.
 */
export async function recordTeacherLoginFailure(
  sql: Sql,
  email: string,
): Promise<TeacherLoginState | null> {
  const rows = await sql<{
    role: AccountRole;
    status: AccountStatus;
    failed_login_count: number | string;
    lockout_until: string | Date | null;
  }>`
    update sbfp_accounts set
      failed_login_count = failed_login_count + 1,
      -- A teacher account is put on hold after ten wrong passwords so the
      -- Division Office can intervene. An admin account must never auto-disable
      -- this way: if it were the only admin, that would permanently lock the
      -- Division Office out of its own console. Admins keep escalating cooldowns
      -- instead, and a successful sign-in clears the streak.
      status = case
        when role = 'teacher' and failed_login_count + 1 >= 10 then 'disabled'
        else status
      end,
      lockout_until = case
        when role = 'teacher' and failed_login_count + 1 >= 10 then null
        when failed_login_count + 1 >= 5
          -- Cap the cooldown so one attacker cannot keep the console locked
          -- forever by extending an ever-growing window.
          then now() + least(failed_login_count + 1 - 4, 15) * interval '1 minute'
        else null
      end,
      updated_at = now()
    where lower(email) = ${normalizeEmail(email)}
      and role in ('teacher', 'admin')
      and status = 'active'
    returning role, status, failed_login_count, lockout_until
  `;
  return rows[0] ? loginStateFromRow(rows[0]) : null;
}

/** A successful sign-in starts the next cooldown sequence from zero. */
export async function clearTeacherLoginFailures(
  sql: Sql,
  email: string,
): Promise<void> {
  await sql`
    update sbfp_accounts set
      failed_login_count = 0,
      lockout_until = null,
      updated_at = now()
    where lower(email) = ${normalizeEmail(email)}
  `;
}

/**
 * The credential/session/account writes shared by both password-reset paths.
 * The caller supplies the transaction, so a failure on any statement rolls
 * back the password change *and* the token consumption together.
 */
async function resetPasswordTx(
  tx: Sql,
  account: AccountRow,
  hash: string,
  tempPassword: boolean,
): Promise<void> {
  const email = normalizeEmail(account.email);
  const state = await credentialState(tx, email);
  let userId = state?.userId ?? null;
  if (!userId) {
    userId = randomUUID();
    await tx`
      insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
      values (${userId}, ${account.fullName || account.email}, ${account.email}, true, now(), now())
    `;
  }
  await tx`
    update "account" set "password" = ${hash}, "updatedAt" = now()
    where "userId" = ${userId} and "providerId" = 'credential'
  `;
  // A password change has to end every session it was changed away from —
  // otherwise a stolen session, or the one on an old phone, keeps working with
  // the password that was just replaced. Sessions cascade with the identity.
  await tx`delete from "session" where "userId" = ${userId}`;
  const hasCredential = await tx<{ id: string }>`
    select "id" from "account" where "userId" = ${userId} and "providerId" = 'credential'
  `;
  if (!hasCredential[0]) {
    await tx`
      insert into "account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt")
      values (${randomUUID()}, ${userId}, 'credential', ${userId}, ${hash}, now(), now())
    `;
  }
  await tx`
    update sbfp_accounts set
      temp_password = ${tempPassword},
      failed_login_count = 0,
      lockout_until = null,
      updated_at = now()
    where lower(email) = ${email}
  `;
}

/**
 * Set a new password for an account (the "Reset password" action) and flag it as
 * temporary, so the portal prompts the teacher to choose her own.
 *
 * Every existing session for the account is deleted at the same time: the old
 * password is what those sessions were opened with, and leaving them alive would
 * let a stolen session outlive the reset that was meant to end it.
 *
 * The identity and the credential are created when they are missing — that is
 * what lets an account that only ever arrived through the Grok gate be given a
 * password as well.
 */
export async function resetPassword(
  sql: Sql,
  email: string,
  password: string,
  options: { tempPassword?: boolean } = {},
): Promise<AccountRow> {
  const problem = passwordProblem(password);
  if (problem) throw new AccountError("weak_password", problem);
  const account = await findAccountByEmail(sql, email);
  if (!account) throw new AccountError("not_found", "That account no longer exists.");
  const hash = await hashPassword(password);
  await sql.transaction(async (tx) => {
    await resetPasswordTx(tx, account, hash, options.tempPassword ?? true);
  });
  const after = await findAccountByEmail(sql, email);
  if (!after) throw new AccountError("not_found", "That account no longer exists.");
  return after;
}

/** Change one's own password (the portal's Account card). */
export async function changeOwnPassword(
  sql: Sql,
  email: string,
  password: string,
): Promise<void> {
  const problem = passwordProblem(password);
  if (problem) throw new AccountError("weak_password", problem);
  await resetPassword(sql, email, password, { tempPassword: false });
}

// ── Emailed password reset ────────────────────────────────────────────────────

/** How long an emailed reset link stays usable. */
export const RESET_LINK_MINUTES = 30;

/**
 * Hash of the token that goes in the email. The token is 256 bits from the OS
 * CSPRNG, so a fast hash is enough — and the token itself never reaches the
 * database, so a database read cannot mint a link.
 */
export function hashResetToken(token: string): string {
  return createHash("sha256").update(token.trim()).digest("hex");
}

/**
 * Mint a reset token for an active SBFP account, or null when no such account
 * exists or a link was requested less than a minute ago.
 *
 * Null is deliberately the same answer for "no such account" and "too soon" —
 * both sign-in screens show the same "if that address has an account" message
 * either way, so this endpoint cannot be used to discover an address. Asking
 * again replaces the previous token, which invalidates the older link.
 *
 * This covers both the Division Office and School Portal accounts. The table
 * predates school-account recovery and keeps its historical name; the rows are
 * keyed by email and work for either role.
 */
export async function createPasswordReset(
  sql: Sql,
  email: string,
): Promise<{ email: string; role: AccountRole; token: string; expiresAt: string } | null> {
  const normalized = normalizeEmail(email);
  const accounts = await sql<{ email: string; role: string }>`
    select email, role from sbfp_accounts
    where lower(email) = ${normalized} and status = 'active'
  `;
  const account = accounts[0];
  if (!account) return null;

  // Expired rows are dead weight; clear them as we go.
  await sql`delete from sbfp_admin_password_resets where expires_at < now()`;

  const token = randomBytes(32).toString("base64url");
  // The cooldown is part of the upsert, not a separate read-then-write: two
  // simultaneous requests must not both mint a link. The no-op update returns
  // no row, which is the same neutral answer as "no account".
  const rows = await sql<{ expires_at: string | Date }>`
    insert into sbfp_admin_password_resets (email, token_hash, expires_at, requested_at)
    values (${account.email}, ${hashResetToken(token)}, now() + interval '30 minutes', now())
    on conflict (email) do update set
      token_hash = excluded.token_hash,
      expires_at = excluded.expires_at,
      requested_at = now()
    where sbfp_admin_password_resets.requested_at <= now() - interval '60 seconds'
    returning expires_at
  `;
  if (!rows[0]) return null;
  return {
    email: account.email,
    role: account.role === "admin" ? "admin" : "teacher",
    token,
    expiresAt: isoOf(rows[0].expires_at),
  };
}

/**
 * Set a new password from an emailed token. No session is involved — this is the
 * locked-out door for either role.
 *
 * The password is validated before the token is consumed, the row is deleted as
 * it is read (so the link cannot be replayed), and the same refusal covers a
 * malformed, expired and already-used token.
 */
export async function resetPasswordWithToken(
  sql: Sql,
  token: string,
  password: string,
): Promise<{ email: string; role: AccountRole }> {
  const problem = passwordProblem(password);
  if (problem) throw new AccountError("weak_password", problem);
  const hash = await hashPassword(password);

  // Consuming the one-use token and changing the password are one transaction:
  // a database failure must not leave the visitor holding a dead link and an
  // unchanged password. Concurrent submissions still race on the same DELETE,
  // so only one can succeed.
  return sql.transaction(async (tx) => {
    const consumed = await tx<{ email: string }>`
      delete from sbfp_admin_password_resets
      where token_hash = ${hashResetToken(token)} and expires_at > now()
      returning email
    `;
    const email = consumed[0]?.email;
    if (!email) {
      throw new AccountError(
        "reset_token_invalid",
        "That reset link is invalid or has expired. Request a new one.",
      );
    }

    const account = await findAccountByEmail(tx, email);
    if (!account || account.status !== "active") {
      throw new AccountError(
        "reset_token_invalid",
        "That reset link is invalid or has expired. Request a new one.",
      );
    }

    await resetPasswordTx(tx, account, hash, false);
    return { email, role: account.role };
  });
}

/**
 * First-run setup: make a signed-in visitor's own email the Division Office
 * account. Used behind the Grok gate, where the platform has already verified
 * that identity — so no password is typed, and none is needed until they choose
 * to set one.
 */
export async function claimAdminAccountForEmail(
  sql: Sql,
  email: string,
  fullName: string,
): Promise<AccountRow> {
  const normalized = normalizeEmail(email);
  if (!isValidEmail(normalized)) {
    throw new AccountError("invalid_email", "That does not look like an email address.");
  }
  if (await hasAdminAccount(sql)) {
    throw new AccountError(
      "forbidden",
      "The Division Office account already exists. Sign in with it.",
    );
  }
  const existing = await findAccountByEmail(sql, normalized);
  if (existing) {
    throw new AccountError("email_taken", `${normalized} already has an account.`);
  }
  // The check above reads the table; this INSERT makes "exactly one first-run
  // admin" true even when two claims arrive together. A racing caller inserts
  // nothing instead of a second Division Office account.
  const inserted = await sql<{ email: string }>`
    insert into sbfp_accounts
      (email, role, full_name, position, contact, school_id, status, temp_password, created_at, updated_at)
    select ${normalized}, 'admin', ${fullName.trim()}, '', '', null, 'active', false, now(), now()
    where not exists (select 1 from sbfp_accounts where role = 'admin')
    returning email
  `;
  if (!inserted[0]) {
    throw new AccountError(
      "forbidden",
      "The Division Office account already exists. Sign in with it.",
    );
  }
  const created = await findAccountByEmail(sql, normalized);
  if (!created) throw new AccountError("not_found", "The account could not be created.");
  return created;
}

/**
 * Remove an account. The school's own work — its form header, learner records and
 * feedback — is deliberately kept, so a replacement account for the same school
 * picks the work up where it was left.
 */
export async function deleteAccount(sql: Sql, email: string): Promise<void> {
  const account = await findAccountByEmail(sql, email);
  if (!account) throw new AccountError("not_found", "That account no longer exists.");
  if (account.role === "admin" && (await countAdmins(sql)) <= 1) {
    throw new AccountError(
      "last_admin",
      "This is the only Division Office account — create another before removing it.",
    );
  }
  // Sessions and linked identities cascade with the identity row. The
  // authorization row must go with it, or a retry would see an account whose
  // login identity no longer exists.
  await sql.transaction(async (tx) => {
    await tx`delete from "user" where lower("email") = ${normalizeEmail(email)}`;
    await tx`delete from sbfp_accounts where lower(email) = ${normalizeEmail(email)}`;
  });
}

// ── School form headers ───────────────────────────────────────────────────────

export async function getSchoolProfile(
  sql: Sql,
  schoolId: string,
): Promise<SchoolFormDetails | null> {
  const rows = await sql<{
    division: string;
    city_municipality_barangay: string;
    school_id_number: string;
    sped_school_id_number: string;
    principal: string;
    focal_person: string;
    date_start_feeding: string;
    last_mile_school: string;
  }>`select * from sbfp_school_profiles where school_id = ${schoolId}`;
  const row = rows[0];
  if (!row) return null;
  return {
    division: row.division || "Urdaneta City",
    cityMunicipalityBarangay: row.city_municipality_barangay ?? "",
    schoolIdNumber: row.school_id_number ?? "",
    spedSchoolIdNumber: row.sped_school_id_number ?? "",
    principal: row.principal ?? "",
    focalPerson: row.focal_person ?? "",
    dateStartFeeding: row.date_start_feeding ?? "",
    lastMileSchool: (row.last_mile_school ?? "") as SchoolFormDetails["lastMileSchool"],
  };
}

/**
 * The four fields the SBFP forms cannot be printed without. The portal and the
 * console both check these before saving; this is the server's own copy of the
 * rule, so a cleared field cannot slip through an altered request.
 */
export const REQUIRED_PROFILE_FIELDS: [keyof SchoolFormDetails, string][] = [
  ["principal", "Name of Principal / School Head"],
  ["focalPerson", "Name of Feeding Focal Person"],
  ["schoolIdNumber", "School ID Number"],
  ["cityMunicipalityBarangay", "City/Municipality/Barangay"],
];

/**
 * Why this profile patch cannot be saved, or null. Only a required field the
 * patch is actually setting is checked: a save that touches just `division` (or
 * a legacy carry-over) must not be refused for fields it never mentioned.
 */
export function profileProblem(patch: Partial<SchoolFormDetails>): string | null {
  for (const [key, label] of REQUIRED_PROFILE_FIELDS) {
    const value = patch[key];
    if (value !== undefined && !String(value).trim()) {
      return `${label} is required — the SBFP forms cannot be printed without it.`;
    }
  }
  return null;
}

/** Upsert the school information block (either side of the app may edit it). */
export async function saveSchoolProfile(
  sql: Sql,
  schoolId: string,
  patch: Partial<SchoolFormDetails>,
  updatedBy?: string,
): Promise<void> {
  if (!schoolId) return;
  const problem = profileProblem(patch);
  if (problem) throw new AccountError("incomplete_profile", problem);
  const current = await getSchoolProfile(sql, schoolId);
  const text = (value: string | undefined, fallback: string, max: number) =>
    (value ?? fallback).trim().slice(0, max);
  const next: SchoolFormDetails = {
    division: text(patch.division, current?.division ?? "Urdaneta City", 80),
    cityMunicipalityBarangay: text(patch.cityMunicipalityBarangay, current?.cityMunicipalityBarangay ?? "", 160),
    schoolIdNumber: text(patch.schoolIdNumber, current?.schoolIdNumber ?? "", 40),
    spedSchoolIdNumber: text(patch.spedSchoolIdNumber, current?.spedSchoolIdNumber ?? "", 40),
    principal: text(patch.principal, current?.principal ?? "", 120),
    focalPerson: text(patch.focalPerson, current?.focalPerson ?? "", 120),
    dateStartFeeding: text(patch.dateStartFeeding, current?.dateStartFeeding ?? "", 20),
    lastMileSchool: text(patch.lastMileSchool, current?.lastMileSchool ?? "", 3) as SchoolFormDetails["lastMileSchool"],
  };
  await sql`
    insert into sbfp_school_profiles
      (school_id, division, city_municipality_barangay, school_id_number, sped_school_id_number,
       principal, focal_person, date_start_feeding, last_mile_school, updated_at, updated_by)
    values (
      ${schoolId}, ${next.division}, ${next.cityMunicipalityBarangay}, ${next.schoolIdNumber},
      ${next.spedSchoolIdNumber}, ${next.principal}, ${next.focalPerson}, ${next.dateStartFeeding},
      ${next.lastMileSchool}, now(), ${updatedBy ?? null}
    )
    on conflict (school_id) do update set
      division = excluded.division,
      city_municipality_barangay = excluded.city_municipality_barangay,
      school_id_number = excluded.school_id_number,
      sped_school_id_number = excluded.sped_school_id_number,
      principal = excluded.principal,
      focal_person = excluded.focal_person,
      date_start_feeding = excluded.date_start_feeding,
      last_mile_school = excluded.last_mile_school,
      updated_at = now(),
      updated_by = excluded.updated_by
  `;
}

// ── Learner records ───────────────────────────────────────────────────────────

interface RecordDbRow {
  id: string;
  school_id: string;
  period: string;
  sy: string;
  name: string;
  sex: string;
  grade_level: string;
  section: string;
  date_of_birth: string;
  date_of_weighing: string;
  age_years: string;
  age_months: string;
  weight: string;
  height: string;
  height_from_meters: boolean;
  bmi: string;
  bmi_status: string;
  hfa_status: string;
  nutritional_status: string;
  classification_of_beneficiary: string;
  pregnant: string;
  has_young_children: string;
  dewormed: string;
  parent_consent_milk: string;
  four_ps: string;
  sbfp_previous_years: string;
  data_review: string;
}

const RECORD_COLUMNS = `
  id, school_id, period, sy, name, sex, grade_level, section, date_of_birth, date_of_weighing,
  age_years, age_months, weight, height, height_from_meters, bmi, bmi_status, hfa_status, nutritional_status,
  classification_of_beneficiary, pregnant, has_young_children, dewormed,
  parent_consent_milk, four_ps, sbfp_previous_years, data_review
`;

let recordColumnsReady: Promise<void> | null = null;

/**
 * Create migration 0014's `section` column, migration 0018's `data_review`
 * column and migration 0019's `height_from_meters` column on first use.
 *
 * A release can reach production before its migration is applied: the deploy is
 * manual and `migrations/` is applied by a separate workflow. Every learner read
 * and write names these columns, so an un-migrated database would fail them all —
 * and the Division Office's whole workspace read with them. The statements are
 * idempotent and resolve once per serverless instance, so the database heals
 * itself instead. `migrations/0014_record_section.sql`,
 * `migrations/0018_record_data_review.sql` and
 * `migrations/0019_height_from_meters.sql` stay the canonical schema. Same
 * pattern as the login-lock columns in `auth/sign-in-lockout.server.ts`.
 */
function ensureRecordColumns(sql: Sql): Promise<void> {
  recordColumnsReady ??= (async () => {
    await sql`
      alter table sbfp_records
        add column if not exists section text not null default ''
    `;
    await sql`
      alter table sbfp_records
        add column if not exists data_review text not null default ''
    `;
    await sql`
      alter table sbfp_records
        add column if not exists height_from_meters boolean not null default false
    `;
  })().catch((err) => {
    recordColumnsReady = null;
    throw err;
  });
  return recordColumnsReady;
}

interface TrashedDbRow extends RecordDbRow {
  deleted_at: string | Date;
  deleted_by: string | null;
}

function toStudent(row: RecordDbRow): Student {
  return {
    id: row.id,
    schoolId: row.school_id,
    period: row.period as Student["period"],
    sy: row.sy,
    name: row.name,
    sex: row.sex as Student["sex"],
    gradeLevel: row.grade_level as Student["gradeLevel"],
    section: row.section ?? "",
    dateOfBirth: row.date_of_birth,
    dateOfWeighing: row.date_of_weighing,
    ageYears: row.age_years,
    ageMonths: row.age_months,
    weight: row.weight,
    height: row.height,
    heightFromMeters: row.height_from_meters === true,
    bmi: row.bmi,
    bmiStatus: row.bmi_status as Student["bmiStatus"],
    hfaStatus: row.hfa_status as Student["hfaStatus"],
    nutritionalStatus: row.nutritional_status,
    classificationOfBeneficiary:
      row.classification_of_beneficiary as Student["classificationOfBeneficiary"],
    pregnant: row.pregnant as Student["pregnant"],
    hasYoungChildren: row.has_young_children as Student["hasYoungChildren"],
    dewormed: row.dewormed as Student["dewormed"],
    parentConsentMilk: row.parent_consent_milk as Student["parentConsentMilk"],
    fourPs: row.four_ps as Student["fourPs"],
    sbfpPreviousYears: row.sbfp_previous_years as Student["sbfpPreviousYears"],
    dataReview: (row.data_review as DataReview) ?? "",
  };
}

function toTrashed(row: TrashedDbRow): TrashedRecord {
  return {
    ...toStudent(row),
    deletedAt: isoOf(row.deleted_at),
    deletedBy: textOf(row.deleted_by),
  };
}

/** Maximum rows accepted by one bulk import transaction. */
export const MAX_IMPORT_ROWS = 1000;

/**
 * Validate and normalize one learner row. Shared by the single-row and bulk
 * writes so the two paths cannot disagree about what is stored.
 */
function sanitizeRecord(record: RecordInput): RecordInput {
  const problem = learnerProblem(record);
  if (problem) throw new AccountError("invalid_record", problem);
  // The form fields are free text, so cap every stored string. Without this a
  // single crafted request could store megabytes in one row and make every
  // later export/read pay for it.
  const text = (value: unknown, max: number) => String(value ?? "").trim().slice(0, max);
  const id = text(record.id, 120);
  if (!id) throw new AccountError("invalid_record", "A learner record needs an id.");
  const measuredHeight = normalizeHeight(record.height);
  return {
    ...record,
    id,
    period: text(record.period, 20) as RecordInput["period"],
    sy: text(record.sy, 20),
    name: text(record.name, 120),
    sex: text(record.sex, 1) as RecordInput["sex"],
    gradeLevel: text(record.gradeLevel, 40) as RecordInput["gradeLevel"],
    section: text(record.section, 40),
    dateOfBirth: text(record.dateOfBirth, 10),
    dateOfWeighing: text(record.dateOfWeighing, 10),
    ageYears: text(record.ageYears, 3),
    ageMonths: text(record.ageMonths, 3),
    weight: text(record.weight, 10),
    height: text(measuredHeight.height, 10),
    heightFromMeters: measuredHeight.fromMeters || record.heightFromMeters === true,
    bmi: text(record.bmi, 10),
    bmiStatus: text(record.bmiStatus, 40) as RecordInput["bmiStatus"],
    hfaStatus: text(record.hfaStatus, 40) as RecordInput["hfaStatus"],
    nutritionalStatus: text(record.nutritionalStatus, 80),
    classificationOfBeneficiary: text(record.classificationOfBeneficiary, 40) as RecordInput["classificationOfBeneficiary"],
    pregnant: text(record.pregnant, 3) as RecordInput["pregnant"],
    hasYoungChildren: text(record.hasYoungChildren, 3) as RecordInput["hasYoungChildren"],
    dewormed: text(record.dewormed, 3) as RecordInput["dewormed"],
    parentConsentMilk: text(record.parentConsentMilk, 3) as RecordInput["parentConsentMilk"],
    fourPs: text(record.fourPs, 3) as RecordInput["fourPs"],
    sbfpPreviousYears: text(record.sbfpPreviousYears, 3) as RecordInput["sbfpPreviousYears"],
  };
}

/** Add or update one learner record for `schoolId` (already authorized). */
export async function upsertRecord(
  sql: Sql,
  schoolId: string,
  record: RecordInput,
  encodedBy?: string,
): Promise<void> {
  // The year is the server's, not the browser's: a record typed on the last day
  // of one school year and saved on the first day of the next belongs to the
  // year the district is working in. This also stops an edited form from moving
  // an archived row into the active year.
  const clean = sanitizeRecord(record);
  // Encoding rule, enforced server-side as well as in the forms: a male learner
  // is recorded as not pregnant. A female learner aged 10 or below defaults to
  // "No" in the form but is not locked, so an explicit "Yes" is preserved here.
  const pregnant = mustNotBePregnant(clean.sex) ? "No" : clean.pregnant;
  await ensureRecordColumns(sql);
  // Read the active year inside the insert (the same fallback as
  // getActiveSchoolYear) so a save is one round trip after the access check.
  const fallbackSy = currentSchoolYear();
  await sql`
    insert into sbfp_records (
      id, school_id, period, sy, name, sex, grade_level, section, date_of_birth, date_of_weighing,
      age_years, age_months, weight, height, height_from_meters, bmi, bmi_status, hfa_status, nutritional_status,
      classification_of_beneficiary, pregnant, has_young_children, dewormed,
      parent_consent_milk, four_ps, sbfp_previous_years, encoded_by, created_at, updated_at)
    values (
      ${clean.id}, ${schoolId}, ${clean.period},
      coalesce(
        (select sy from sbfp_school_years where closed_at is null order by sy desc limit 1),
        (select sy from sbfp_school_years order by sy desc limit 1),
        ${fallbackSy}
      ),
      ${clean.name}, ${clean.sex},
      ${clean.gradeLevel}, ${clean.section}, ${clean.dateOfBirth}, ${clean.dateOfWeighing}, ${clean.ageYears},
      ${clean.ageMonths}, ${clean.weight}, ${clean.height}, ${clean.heightFromMeters === true}, ${clean.bmi},
      ${clean.bmiStatus}, ${clean.hfaStatus}, ${clean.nutritionalStatus},
      ${clean.classificationOfBeneficiary}, ${pregnant}, ${clean.hasYoungChildren},
      ${clean.dewormed}, ${clean.parentConsentMilk}, ${clean.fourPs},
      ${clean.sbfpPreviousYears}, ${encodedBy ?? null}, now(), now()
    )
    on conflict (id) do update set
      period = excluded.period,
      sy = excluded.sy,
      name = excluded.name,
      sex = excluded.sex,
      grade_level = excluded.grade_level,
      section = excluded.section,
      date_of_birth = excluded.date_of_birth,
      date_of_weighing = excluded.date_of_weighing,
      age_years = excluded.age_years,
      age_months = excluded.age_months,
      weight = excluded.weight,
      height = excluded.height,
      height_from_meters = excluded.height_from_meters,
      bmi = excluded.bmi,
      bmi_status = excluded.bmi_status,
      hfa_status = excluded.hfa_status,
      nutritional_status = excluded.nutritional_status,
      classification_of_beneficiary = excluded.classification_of_beneficiary,
      pregnant = excluded.pregnant,
      has_young_children = excluded.has_young_children,
      dewormed = excluded.dewormed,
      parent_consent_milk = excluded.parent_consent_milk,
      four_ps = excluded.four_ps,
      sbfp_previous_years = excluded.sbfp_previous_years,
      data_review = '',
      updated_at = now()
    where sbfp_records.school_id = excluded.school_id
      and sbfp_records.deleted_at is null
  `;
}

/**
 * Save a whole imported class in one database round trip.
 *
 * The previous import path issued one server function (and one pool checkout)
 * per row. A 500-row workbook therefore created hundreds of concurrent requests
 * and could hit Supabase's connection ceiling, saving only part of the class.
 * `jsonb_to_recordset` lets PostgreSQL validate and upsert the entire batch in a
 * single atomic statement instead: one authorization check, one transaction,
 * and no partial import if any row or the connection fails.
 */
export async function upsertRecords(
  sql: Sql,
  schoolId: string,
  records: RecordInput[],
  encodedBy?: string,
): Promise<{ saved: number; activeSy: string }> {
  if (!schoolId) throw new AccountError("not_found", "No school is set for this import.");
  if (!Array.isArray(records) || records.length === 0) {
    throw new AccountError("invalid_record", "There are no learner rows to import.");
  }
  if (records.length > MAX_IMPORT_ROWS) {
    throw new AccountError(
      "invalid_record",
      `Import at most ${MAX_IMPORT_ROWS} learners at a time. Split the workbook and import it in parts.`,
    );
  }

  const seen = new Set<string>();
  const rows = records.map((record) => {
    const clean = sanitizeRecord(record);
    if (seen.has(clean.id)) {
      throw new AccountError(
        "invalid_record",
        "The import contains the same learner-record id twice. Import the file again without duplicate rows.",
      );
    }
    seen.add(clean.id);
    return {
      id: clean.id,
      period: clean.period,
      name: clean.name,
      sex: clean.sex,
      grade_level: clean.gradeLevel,
      section: clean.section,
      date_of_birth: clean.dateOfBirth,
      date_of_weighing: clean.dateOfWeighing,
      age_years: clean.ageYears,
      age_months: clean.ageMonths,
      weight: clean.weight,
      height: clean.height,
      height_from_meters: clean.heightFromMeters === true,
      bmi: clean.bmi,
      bmi_status: clean.bmiStatus,
      hfa_status: clean.hfaStatus,
      nutritional_status: clean.nutritionalStatus,
      classification_of_beneficiary: clean.classificationOfBeneficiary,
      pregnant: mustNotBePregnant(clean.sex) ? "No" : clean.pregnant,
      has_young_children: clean.hasYoungChildren,
      dewormed: clean.dewormed,
      parent_consent_milk: clean.parentConsentMilk,
      four_ps: clean.fourPs,
      sbfp_previous_years: clean.sbfpPreviousYears,
    };
  });

  const activeSy = await getActiveSchoolYear(sql);
  await ensureRecordColumns(sql);
  const saved = await sql<{ id: string }>`
    insert into sbfp_records (
      id, school_id, period, sy, name, sex, grade_level, section, date_of_birth, date_of_weighing,
      age_years, age_months, weight, height, height_from_meters, bmi, bmi_status, hfa_status, nutritional_status,
      classification_of_beneficiary, pregnant, has_young_children, dewormed,
      parent_consent_milk, four_ps, sbfp_previous_years, encoded_by, created_at, updated_at)
    select x.id, ${schoolId}, x.period, ${activeSy}, x.name, x.sex, x.grade_level, x.section,
      x.date_of_birth, x.date_of_weighing, x.age_years, x.age_months, x.weight, x.height, x.height_from_meters,
      x.bmi, x.bmi_status, x.hfa_status, x.nutritional_status,
      x.classification_of_beneficiary, x.pregnant, x.has_young_children, x.dewormed,
      x.parent_consent_milk, x.four_ps, x.sbfp_previous_years, ${encodedBy ?? null}, now(), now()
    from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as x(
      id text, period text, name text, sex text, grade_level text, section text, date_of_birth text,
      date_of_weighing text, age_years text, age_months text, weight text, height text, height_from_meters boolean,
      bmi text, bmi_status text, hfa_status text, nutritional_status text,
      classification_of_beneficiary text, pregnant text, has_young_children text,
      dewormed text, parent_consent_milk text, four_ps text, sbfp_previous_years text)
    on conflict (id) do update set
      period = excluded.period,
      sy = excluded.sy,
      name = excluded.name,
      sex = excluded.sex,
      grade_level = excluded.grade_level,
      section = excluded.section,
      date_of_birth = excluded.date_of_birth,
      date_of_weighing = excluded.date_of_weighing,
      age_years = excluded.age_years,
      age_months = excluded.age_months,
      weight = excluded.weight,
      height = excluded.height,
      height_from_meters = excluded.height_from_meters,
      bmi = excluded.bmi,
      bmi_status = excluded.bmi_status,
      hfa_status = excluded.hfa_status,
      nutritional_status = excluded.nutritional_status,
      classification_of_beneficiary = excluded.classification_of_beneficiary,
      pregnant = excluded.pregnant,
      has_young_children = excluded.has_young_children,
      dewormed = excluded.dewormed,
      parent_consent_milk = excluded.parent_consent_milk,
      four_ps = excluded.four_ps,
      sbfp_previous_years = excluded.sbfp_previous_years,
      data_review = '',
      updated_at = now()
    where sbfp_records.school_id = excluded.school_id
      and sbfp_records.deleted_at is null
    returning id
  `;
  return { saved: saved.length, activeSy };
}

/**
 * Save the Division Office's check of a flagged learner row: "correct" accepts
 * the data, "not_correct" keeps it flagged, and "" clears the check. Only the
 * data-review column changes; every measurement and date stays as it was.
 * Returns false when the id is not an active learner row.
 */
export async function setRecordReview(
  sql: Sql,
  id: string,
  review: DataReview,
): Promise<boolean> {
  const recordId = String(id ?? "").trim();
  if (!recordId) return false;
  const choice: DataReview =
    review === "correct" || review === "not_correct" ? review : "";
  await ensureRecordColumns(sql);
  const rows = await sql<{ id: string }>`
    update sbfp_records
    set data_review = ${choice}, updated_at = now()
    where id = ${recordId} and deleted_at is null
    returning id
  `;
  return rows.length > 0;
}

/**
 * The newest past school year in which this school already had a record for the
 * learner, or null. Used by Data Entry to answer "SBFP beneficiary in previous
 * years?" from the archive instead of asking the teacher to remember.
 *
 * The match is the school's own rows only, by name (case and outer-space
 * insensitive) and, when a date of birth is supplied, by that date too — a
 * namesake with a different birthday is not the same learner. Only the year is
 * returned; no past-year row leaves the server.
 */
export async function previousBeneficiaryYear(
  sql: Sql,
  schoolId: string,
  name: string,
  dateOfBirth = "",
): Promise<string | null> {
  const normalized = name.trim().replace(/\s+/g, " ").slice(0, 120);
  if (!schoolId || normalized.length < 3) return null;
  const dob = /^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth.trim()) ? dateOfBirth.trim() : "";
  const activeSy = await getActiveSchoolYear(sql);
  const rows = await sql<{ sy: string }>`
    select sy from sbfp_records
    where school_id = ${schoolId}
      and deleted_at is null
      and sy <> ${activeSy}
      and lower(trim(name)) = lower(${normalized})
      and (${dob} = '' or date_of_birth = ${dob})
    order by sy desc
    limit 1
  `;
  return rows[0]?.sy ?? null;
}

/**
 * Move one learner record to the trash. It stops appearing in the school's
 * lists but is kept (with every measurement) until the next school year starts,
 * when `startNewSchoolYear` empties the trash permanently. Refuses to cross
 * schools: an id belonging to another school updates nothing and returns false,
 * so the API can answer "not found" instead of a false success.
 */
export async function deleteRecord(
  sql: Sql,
  id: string,
  schoolId?: string,
  deletedBy?: string,
): Promise<boolean> {
  const rows = schoolId === undefined
    ? await sql<{ id: string }>`
        update sbfp_records
        set deleted_at = now(), deleted_by = ${deletedBy ?? null}, updated_at = now()
        where id = ${id} and deleted_at is null
        returning id
      `
    : await sql<{ id: string }>`
        update sbfp_records
        set deleted_at = now(), deleted_by = ${deletedBy ?? null}, updated_at = now()
        where id = ${id} and school_id = ${schoolId} and deleted_at is null
        returning id
      `;
  // The caller reports a failed delete instead of a false success: a teacher
  // passing another school's id (or an id that is already gone) must not be told
  // the record was removed.
  return rows.length > 0;
}

/** Put a trashed learner record back in the school's active list. */
export async function restoreRecord(
  sql: Sql,
  id: string,
  schoolId?: string,
): Promise<boolean> {
  const rows = schoolId === undefined
    ? await sql<{ id: string }>`
        update sbfp_records set deleted_at = null, deleted_by = null, updated_at = now()
        where id = ${id} and deleted_at is not null
        returning id
      `
    : await sql<{ id: string }>`
        update sbfp_records set deleted_at = null, deleted_by = null, updated_at = now()
        where id = ${id} and school_id = ${schoolId} and deleted_at is not null
        returning id
      `;
  return rows.length > 0;
}

// ── Form 2 manual figures ──────────────────────────────────────────────────────

interface SummaryExtraDbRow {
  school_id: string;
  sy: string;
  period: string;
  grade: string;
  sex: string;
  at_risk: number | string;
  ips: number | string;
}

function toSummaryExtra(row: SummaryExtraDbRow): SummaryExtra {
  return {
    schoolId: row.school_id,
    sy: row.sy,
    period: row.period as SummaryExtra["period"],
    grade: row.grade,
    sex: row.sex === "M" ? "M" : "F",
    atRisk: Number(row.at_risk ?? 0),
    ips: Number(row.ips ?? 0),
  };
}

/**
 * Save the two hand-encoded Form 2 columns for one grade/sex row. The school
 * year is the server's active one, so an edited form cannot write into a closed
 * year. Values are whole non-negative counts, capped so a typo cannot overflow
 * the printed form.
 */
export async function saveSummaryExtra(
  sql: Sql,
  schoolId: string,
  input: { period: string; grade: string; sex: string; atRisk: number; ips: number },
  updatedBy?: string,
): Promise<void> {
  const period = input.period;
  if (period !== "Baseline" && period !== "Midline" && period !== "Endline") {
    throw new AccountError("invalid_record", "Unknown feeding period.");
  }
  const grade = input.grade.trim().slice(0, 80);
  if (!grade) throw new AccountError("invalid_record", "A grade level is required.");
  if (input.sex !== "M" && input.sex !== "F") {
    throw new AccountError("invalid_record", "A grade/sex row is required.");
  }
  const count = (value: number) => {
    const n = Math.trunc(Number(value));
    if (!Number.isFinite(n) || n < 0 || n > 9999) {
      throw new AccountError("invalid_record", "These counts must be whole numbers from 0 to 9999.");
    }
    return n;
  };
  const atRisk = count(input.atRisk);
  const ips = count(input.ips);
  const activeSy = await getActiveSchoolYear(sql);
  await sql`
    insert into sbfp_summary_extras
      (school_id, sy, period, grade, sex, at_risk, ips, updated_at, updated_by)
    values (${schoolId}, ${activeSy}, ${period}, ${grade}, ${input.sex}, ${atRisk}, ${ips}, now(), ${updatedBy ?? null})
    on conflict (school_id, sy, period, grade, sex) do update set
      at_risk = excluded.at_risk,
      ips = excluded.ips,
      updated_at = now(),
      updated_by = excluded.updated_by
  `;
}

// ── Feedback ──────────────────────────────────────────────────────────────────

interface FeedbackDbRow {
  id: string;
  school_id: string;
  author: string;
  role: string;
  category: string;
  rating: number | string;
  message: string;
  created_at: string | Date;
  status: string;
  response: string;
  origin: string | null;
}

function toFeedback(row: FeedbackDbRow): SchoolFeedback {
  const response = textOf(row.response);
  return {
    id: row.id,
    schoolId: row.school_id,
    author: row.author,
    role: row.role,
    category: row.category as FeedbackCategory,
    rating: Number(row.rating ?? 0),
    message: row.message,
    createdAt: isoOf(row.created_at).slice(0, 10),
    status: row.status as FeedbackStatus,
    ...(response ? { response } : {}),
    ...(row.origin ? { origin: "School Portal" as const } : {}),
  };
}

export async function insertFeedback(
  sql: Sql,
  schoolId: string,
  entry: Omit<SchoolFeedback, "schoolId">,
  sentBy?: string,
): Promise<void> {
  const activeSy = await getActiveSchoolYear(sql);
  const id = entry.id.trim().slice(0, 120) || randomUUID();
  const message = entry.message.trim();
  if (!message) throw new AccountError("invalid_record", "Write a message before sending feedback.");
  const category = FEEDBACK_CATEGORIES.includes(entry.category) ? entry.category : "Other";
  const status = FEEDBACK_STATUSES.includes(entry.status) ? entry.status : "New";
  const ratingNumber = Math.trunc(Number(entry.rating));
  const rating = Number.isFinite(ratingNumber) ? Math.min(5, Math.max(0, ratingNumber)) : 0;
  const author = entry.author.trim().slice(0, 120) || "School";
  const role = entry.role.trim().slice(0, 120);
  const createdAt = /^\d{4}-\d{2}-\d{2}$/.test(entry.createdAt)
    ? entry.createdAt
    : new Date().toISOString().slice(0, 10);
  const response = (entry.response ?? "").trim().slice(0, 4000);
  await sql`
    insert into sbfp_feedback
      (id, school_id, sy, author, role, category, rating, message, created_at, status, response, origin, sent_by, updated_at)
    values (
      ${id}, ${schoolId}, ${activeSy}, ${author}, ${role}, ${category},
      ${rating}, ${message.slice(0, 4000)}, ${createdAt}, ${status},
      ${response}, ${entry.origin ?? null}, ${sentBy ?? null}, now()
    )
    on conflict (id) do nothing
  `;
}

/** The Division Office's side of the loop: acknowledge / resolve and reply. */
export async function updateFeedback(
  sql: Sql,
  id: string,
  patch: { status?: FeedbackStatus; response?: string },
): Promise<void> {
  if (patch.status && !FEEDBACK_STATUSES.includes(patch.status)) {
    throw new AccountError("invalid_record", "Choose a valid feedback status.");
  }
  const response = patch.response === undefined ? undefined : patch.response.trim().slice(0, 4000);
  // `coalesce` keeps whichever half the caller did not send: the feed updates a
  // status on its own, and the reply form writes only the response.
  await sql`
    update sbfp_feedback set
      status = coalesce(${patch.status ?? null}::text, status),
      response = coalesce(${response ?? null}::text, response),
      updated_at = now()
    where id = ${id}
  `;
}

// ── Pull ──────────────────────────────────────────────────────────────────────

/** Everything a signed-in caller may read, in one round trip. */
export interface SbfpPayload {
  /**
   * A cheap signature of everything in this payload's scope. The sites poll it
   * (see `sbfp-live.ts`) and re-read the workspace only when it changes, so a
   * record a school saves shows up on the Division Office screen seconds later.
   */
  version: string;
  /** The school year the console and the portal are working in. */
  activeSy: string;
  /** The division's schools (only her own, for a teacher), with form headers. */
  schools: School[];
  accounts: AccountListRow[];
  records: Student[];
  feedbacks: SchoolFeedback[];
  /** Deleted learner records, kept until the next school year starts. */
  trash: TrashedRecord[];
  /** Form 2's hand-entered at-risk / IP counts for the active year. */
  summaryExtras: SummaryExtra[];
  /** Small per-school totals — used instead of shipping every learner row. */
  recordStats: SchoolRecordStats[];
  /** District dashboard totals for the Division Office (null for a teacher). */
  divisionSummary: DivisionSummary | null;
}

/**
 * Read every account and school row the caller may see. The Division Office gets
 * the whole division; a teacher gets her own school and nothing else.
 *
 * Only the ACTIVE school year is returned. Closed years keep their rows in the
 * same tables, stamped with their own `sy`, and are read through
 * `getArchivedYear()` — so a new year starts with an empty console without any
 * row being deleted.
 */
export async function pullData(
  sql: Sql,
  access: SbfpAccess,
  options: { includeRecords?: boolean } = {},
): Promise<SbfpPayload> {
  const ids = scopeIds(access);
  const all = access.scope === "all";
  // The Division Office has 58 schools and can have tens of thousands of rows.
  // It reads a school's raw records only after choosing that school (see
  // `getSchoolRecords`); the dashboard is served by aggregate SQL instead.
  const includeRecords = options.includeRecords ?? true;
  await ensureRecordColumns(sql);

  // Every read is independent, so all five go out together. The school year is
  // inlined as a subquery (the same rule as `getActiveSchoolYear`) so the record
  // reads do not have to wait for it first: one pooler round trip instead of
  // four. On Supabase that is most of the page's load time.
  const activeYear = `coalesce(
    (select sy from sbfp_school_years where closed_at is null order by sy desc limit 1),
    (select sy from sbfp_school_years order by sy desc limit 1),
    '${currentSchoolYear()}')`;
  const placeholders = ids.map((_, index) => `$${index + 1}`).join(", ");
  const [activeSy, accounts, schools, records, feedbacks, trash, summaryExtras, recordStats, version, division] = await Promise.all([
    getActiveSchoolYear(sql),
    listAccounts(sql, all ? {} : { only: ids }),
    listSchools(sql, all ? {} : { only: ids }),
    !includeRecords
      ? Promise.resolve([] as RecordDbRow[])
      : all
        ? sql.query<RecordDbRow>(
            `select ${RECORD_COLUMNS} from sbfp_records
             where deleted_at is null and sy = ${activeYear} order by created_at desc`,
          )
        : ids.length === 0
          ? Promise.resolve([] as RecordDbRow[])
          : sql.query<RecordDbRow>(
              `select ${RECORD_COLUMNS} from sbfp_records
               where deleted_at is null and school_id in (${placeholders}) and sy = ${activeYear}
               order by created_at desc`,
              ids,
            ),
    all
      ? sql.query<FeedbackDbRow>(
          `select id, school_id, author, role, category, rating, message, created_at, status, response, origin
           from sbfp_feedback where sy = ${activeYear} order by created_at desc`,
        )
      : ids.length === 0
        ? Promise.resolve([] as FeedbackDbRow[])
        : sql.query<FeedbackDbRow>(
            `select id, school_id, author, role, category, rating, message, created_at, status, response, origin
             from sbfp_feedback where school_id in (${placeholders}) and sy = ${activeYear}
             order by created_at desc`,
            ids,
          ),
    all
      ? sql.query<TrashedDbRow>(
          `select ${RECORD_COLUMNS}, deleted_at, deleted_by from sbfp_records
           where deleted_at is not null order by deleted_at desc`,
        )
      : ids.length === 0
        ? Promise.resolve([] as TrashedDbRow[])
        : sql.query<TrashedDbRow>(
            `select ${RECORD_COLUMNS}, deleted_at, deleted_by from sbfp_records
             where deleted_at is not null and school_id in (${placeholders})
             order by deleted_at desc`,
            ids,
          ),
    all
      ? sql.query<SummaryExtraDbRow>(
          `select school_id, sy, period, grade, sex, at_risk, ips
           from sbfp_summary_extras where sy = ${activeYear}`,
        )
      : ids.length === 0
        ? Promise.resolve([] as SummaryExtraDbRow[])
        : sql.query<SummaryExtraDbRow>(
            `select school_id, sy, period, grade, sex, at_risk, ips
             from sbfp_summary_extras
             where school_id in (${placeholders}) and sy = ${activeYear}`,
            ids,
          ),
    all ? schoolRecordStats(sql) : Promise.resolve([]),
    dataVersion(sql, access),
    all ? divisionSummary(sql) : Promise.resolve(null),
  ]);

  return {
    version,
    activeSy,
    schools,
    accounts,
    records: records.map(toStudent),
    feedbacks: feedbacks.map(toFeedback),
    trash: trash.map(toTrashed),
    summaryExtras: summaryExtras.map(toSummaryExtra),
    recordStats,
    divisionSummary: division,
  };
}

/**
 * One school's active-year learner rows, used when the Division Office opens a
 * school. The caller has already been authorized; the school id is the scoped
 * id, never an arbitrary client choice for a teacher.
 */
export async function getSchoolRecords(
  sql: Sql,
  schoolId: string,
): Promise<{ records: Student[]; total: number }> {
  if (!schoolId) return { records: [], total: 0 };
  await ensureRecordColumns(sql);
  const activeYear = `coalesce(
    (select sy from sbfp_school_years where closed_at is null order by sy desc limit 1),
    (select sy from sbfp_school_years order by sy desc limit 1),
    '${currentSchoolYear()}')`;
  const rows = await sql.query<RecordDbRow>(
    `select ${RECORD_COLUMNS} from sbfp_records
     where deleted_at is null and school_id = $1 and sy = ${activeYear}
     order by created_at desc`,
    [schoolId],
  );
  return { records: rows.map(toStudent), total: rows.length };
}

/**
 * A single string that changes whenever anything the caller can see changes:
 * a learner record added/edited/removed, feedback sent or answered, an account
 * issued or put on hold, a school added/renamed, a form header saved, or a new
 * school year opened.
 *
 * Counts catch inserts and deletes; `max(updated_at)` catches edits. It is read
 * on every workspace load and by the live-update poll, so it stays one small
 * statement — the whole point is to avoid re-reading every row every few
 * seconds.
 */
export async function dataVersion(sql: Sql, access: SbfpAccess): Promise<string> {
  const ids = scopeIds(access);
  const all = access.scope === "all";
  const placeholders = ids.map((_, index) => `$${index + 1}`).join(", ");
  const year = `(select sy from sbfp_school_years where closed_at is null order by sy desc limit 1)`;
  const scoped =
    all ? "" : ids.length === 0 ? " and false" : ` and school_id in (${placeholders})`;
  const scopedWhere =
    all ? "" : ids.length === 0 ? " where false" : ` where school_id in (${placeholders})`;
  const schoolWhere =
    all ? "" : ids.length === 0 ? " where false" : ` where id in (${placeholders})`;
  // The caller's own account row always counts, even when it is on hold or has
  // no school yet: that row is what decides whether this site opens at all.
  const accountWhere = all
    ? ""
    : ` where ${ids.length === 0 ? "false" : `school_id in (${placeholders})`}
        or lower(email) = $${ids.length + 1}`;
  const params = all ? [] : [...ids, access.email];

  const rows = await sql.query<{ version: string }>(
    `select concat_ws('|',
       (select count(*)::text || ':' || coalesce(max(coalesce(closed_at, started_at))::text, '') from sbfp_school_years),
       (select count(*)::text || ':' || coalesce(max(updated_at)::text, '')
          from sbfp_records where deleted_at is null and sy = ${year}${scoped}),
       (select count(*)::text || ':' || coalesce(max(updated_at)::text, '')
          from sbfp_records where deleted_at is not null${scoped}),
       (select count(*)::text || ':' || coalesce(max(updated_at)::text, '')
          from sbfp_summary_extras where sy = ${year}${scoped}),
       (select count(*)::text || ':' || coalesce(max(updated_at)::text, '')
          from sbfp_feedback where sy = ${year}${scoped}),
       (select count(*)::text || ':' || coalesce(max(updated_at)::text, '') from sbfp_accounts${accountWhere}),
       (select count(*)::text || ':' || coalesce(max(updated_at)::text, '') from sbfp_schools${schoolWhere}),
       (select count(*)::text || ':' || coalesce(max(updated_at)::text, '') from sbfp_school_profiles${scopedWhere})
     ) as version`,
    params,
  );
  return rows[0]?.version ?? "";
}

// ── Archived school years ─────────────────────────────────────────────────────

interface ArchivedProfileDbRow {
  school_id: string;
  division: string | null;
  city_municipality_barangay: string | null;
  school_id_number: string | null;
  sped_school_id_number: string | null;
  principal: string | null;
  focal_person: string | null;
  date_start_feeding: string | null;
  last_mile_school: string | null;
}

function toArchivedForm(row: ArchivedProfileDbRow): SchoolFormDetails {
  return {
    division: textOf(row.division) || "Urdaneta City",
    cityMunicipalityBarangay: textOf(row.city_municipality_barangay),
    schoolIdNumber: textOf(row.school_id_number),
    spedSchoolIdNumber: textOf(row.sped_school_id_number),
    principal: textOf(row.principal),
    focalPerson: textOf(row.focal_person),
    dateStartFeeding: textOf(row.date_start_feeding),
    lastMileSchool: textOf(row.last_mile_school) as SchoolFormDetails["lastMileSchool"],
  };
}

/**
 * One closed (or still active) school year, read-only: its learner records,
 * feedback, Form 2 manual counts and the school information block as it stood
 * when the year closed. The School Years page uses this; writes never do.
 */
export async function getArchivedYear(
  sql: Sql,
  sy: string,
  schoolId?: string,
): Promise<ArchivedSchoolYear> {
  const years = await sql<{ sy: string; closed_at: string | Date | null }>`
    select sy, closed_at from sbfp_school_years where sy = ${sy}
  `;
  if (!years[0]) {
    throw new SchoolYearError("year_not_found", "That school year is not in the archive.");
  }
  const active = !years[0].closed_at;
  await ensureRecordColumns(sql);

  const [statsRows, records, feedbacks, profiles, live, summaryExtras] = await Promise.all([
    archivedSchoolStats(sql, sy),
    // A district year is far larger than one server-function response. The
    // overview sends no rows; the page asks for one school at a time.
    schoolId
      ? sql.query<RecordDbRow>(
          `select ${RECORD_COLUMNS} from sbfp_records
           where deleted_at is null and sy = $1 and school_id = $2 order by created_at desc`,
          [sy, schoolId],
        )
      : Promise.resolve([] as RecordDbRow[]),
    sql.query<FeedbackDbRow>(
      `select id, school_id, author, role, category, rating, message, created_at, status, response, origin
       from sbfp_feedback where sy = $1 order by created_at desc`,
      [sy],
    ),
    sql.query<ArchivedProfileDbRow>(
      "select school_id, division, city_municipality_barangay, school_id_number, sped_school_id_number, principal, focal_person, date_start_feeding, last_mile_school from sbfp_school_profiles_archive where sy = $1",
      [sy],
    ),
    // The active year has no archive snapshot yet (it is taken when the year
    // closes), so its Form 1A/2 exports read the live school information.
    active
      ? sql.query<ArchivedProfileDbRow>(
          "select school_id, division, city_municipality_barangay, school_id_number, sped_school_id_number, principal, focal_person, date_start_feeding, last_mile_school from sbfp_school_profiles",
        )
      : Promise.resolve([] as ArchivedProfileDbRow[]),
    sql.query<SummaryExtraDbRow>(
      `select school_id, sy, period, grade, sex, at_risk, ips
       from sbfp_summary_extras where sy = $1`,
      [sy],
    ),
  ]);

  const profileMap: Record<string, SchoolFormDetails> = {};
  for (const row of live) profileMap[row.school_id] = toArchivedForm(row);
  for (const row of profiles) profileMap[row.school_id] = toArchivedForm(row);

  return {
    sy,
    records: records.map(toStudent),
    feedbacks: feedbacks.map(toFeedback),
    stats: {
      learners: statsRows.reduce((sum, row) => sum + row.learners, 0),
      records: statsRows.reduce((sum, row) => sum + row.records, 0),
      schools: statsRows.length,
      feedback: statsRows.reduce((sum, row) => sum + row.feedback, 0),
    },
    schoolStats: statsRows,
    profiles: profileMap,
    summaryExtras: summaryExtras.map(toSummaryExtra),
  };
}

/** One school's learner rows from an archived (or the active) school year. */
export async function getArchivedSchoolRecords(
  sql: Sql,
  sy: string,
  schoolId: string,
): Promise<Student[]> {
  await ensureRecordColumns(sql);
  const rows = await sql.query<RecordDbRow>(
    `select ${RECORD_COLUMNS} from sbfp_records
     where deleted_at is null and sy = $1 and school_id = $2 order by created_at desc`,
    [sy, schoolId],
  );
  return rows.map(toStudent);
}
