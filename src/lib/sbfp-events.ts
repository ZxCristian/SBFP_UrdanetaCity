/**
 * The audit trail.
 *
 * `sbfp_records` already records who encoded and who deleted a learner row. This
 * adds the other half: who changed an account, held it, reset its password,
 * closed the school year, or edited the school list. Every entry is one line in
 * `sbfp_events`, written through `recordEvent`.
 *
 * Writing never breaks the action it describes: a failed insert is logged to the
 * server log and swallowed, because losing an audit line is better than losing
 * the edit the Division Office just made.
 */
import type { Sql } from "./db";

/** One audit line, as the console shows it. */
export interface AuditEvent {
  id: number;
  at: string;
  actorEmail: string | null;
  actorRole: string | null;
  action: string;
  target: string | null;
  detail: string | null;
}

export interface NewAuditEvent {
  actorEmail: string | null;
  actorRole: string | null;
  /** A stable verb: "account.create", "year.close", "mfa.enable", … */
  action: string;
  /** What it acted on: an email, a school id, a school year. */
  target?: string | null;
  /** A short human-readable note. Never a password, a secret or a code. */
  detail?: string | null;
}

let schemaReady: Promise<void> | null = null;

/**
 * The table is also in migration 0015. This lazy guard makes the log work on a
 * deployment that has not run the migration yet; it is idempotent and resolves
 * once per instance.
 */
function ensureEventSchema(sql: Sql): Promise<void> {
  schemaReady ??= sql`
    create table if not exists sbfp_events (
      id bigserial primary key,
      at timestamptz not null default now(),
      actor_email text,
      actor_role text,
      action text not null,
      target text,
      detail text
    )
  `
    .then(() => undefined)
    .catch((err) => {
      schemaReady = null;
      throw err;
    });
  return schemaReady;
}

/** Append one line. Best effort — see the module note. */
export async function recordEvent(sql: Sql, event: NewAuditEvent): Promise<void> {
  try {
    await ensureEventSchema(sql);
    await sql`
      insert into sbfp_events (actor_email, actor_role, action, target, detail)
      values (
        ${event.actorEmail ?? null},
        ${event.actorRole ?? null},
        ${event.action},
        ${event.target ?? null},
        ${event.detail ?? null}
      )
    `;
  } catch (err) {
    console.error("[audit] could not record", event.action, err);
  }
}

/** The newest lines, for the console's Audit log page. */
export async function listEvents(sql: Sql, limit = 200): Promise<AuditEvent[]> {
  const rows = await sql<{
    id: number | string;
    at: string | Date;
    actor_email: string | null;
    actor_role: string | null;
    action: string;
    target: string | null;
    detail: string | null;
  }>`
    select id, at, actor_email, actor_role, action, target, detail
    from sbfp_events
    order by at desc, id desc
    limit ${limit}
  `;
  return rows.map((row) => ({
    id: Number(row.id),
    at: row.at instanceof Date ? row.at.toISOString() : String(row.at),
    actorEmail: row.actor_email,
    actorRole: row.actor_role,
    action: row.action,
    target: row.target,
    detail: row.detail,
  }));
}
