# Operations runbook

The app is a TanStack Start server on Vercel with a Supabase Postgres database.
These are the production steps that are not obvious from the code.

## Deploys

**Production is deployed manually, on purpose.** The Vercel project is not
connected to GitHub auto-deploy: merging to `main` updates the repository and
runs CI, and the release is then published from Vercel (`vercel --prod` or
Dashboard → Deployments → Redeploy).

That means a push alone does not change the live site. Deploy only after CI
(`.github/workflows/ci.yml`) is green on the commit you intend to release, and
verify `/robots.txt` plus a signed-in page afterwards to confirm the new build
is the one serving traffic.

## Database migrations

Deploys never write to the database. Schema changes live in `migrations/*.sql`
and are applied by:

- **CI** (`.github/workflows/migrate.yml`) after a migration merges to `main`, or
  manually via _Actions → Migrate database → Run workflow_; or
- a machine with the connection string: `npm run db:migrate`.

The workflow needs a repository secret named `SUPABASE_DB_URL` (Settings →
Secrets and variables → Actions). Without it the job prints a notice and exits
successfully. `scripts/pg-connection.mjs` already trusts Supabase's bundled root
CAs, so no certificate env var is required.

## Removing the demo district

A database filled by `npm run seed` marks its learner rows with
`encoded_by = 'sample-data'`. To switch a production database from the demo to
real records without dropping schools or accounts:

```bash
npm run db:clear-sample                 # dry run: counts per school year
npm run db:clear-sample -- --confirm    # delete only the sample-marked rows
```

Take a Supabase backup first: the delete is permanent (the app's Trash only
covers soft-deleted rows).

## Error reporting

Server failures and browser crashes are written as one structured JSON line
(`[error] {...}`) to the function logs. Set `ERROR_WEBHOOK_URL` to a Slack or
Discord incoming webhook to also receive them there — the payload includes both
`text` (Slack) and `content` (Discord).

## Keep-alive

`/api/keep-alive` and `/api/keep-alive-daily` keep the free Supabase project from
being paused. Both **fail closed**: with `KEEPALIVE_SECRET` unset they answer
401 to every caller, including the timer. Set it in production (and in preview
if you run the timer there) and call the routes with `?key=<secret>` or the
`x-keepalive-key` header. `/api/keep-alive-daily` is the one that proves a write
reached the database.

Nothing in `vercel.json` schedules either route, so the timer is external: a
Vercel Cron job, a worker, or a one-line `curl` loop. Without one, the only
DB activity is from people using the app.

## Access and data protection

- **Rotate the Division Office password** if it has ever been shared. Recovery
  mail is configured; use “Forgot password” on the console sign-in.
- The Division Office account can read every learner record. It supports a
  **one-time code (TOTP)** at sign-in. Turn it on in **School Accounts →
  One-time code at sign-in**, save the backup codes, and check the status is
  **On**. See `docs/security.md` for the setup and recovery steps.
- An **audit log** records administrator changes (accounts, school list, school
  year, one-time code, bulk imports). Open **Audit log** in the console to read
  it. Learner rows keep `encoded_by` and `deleted_by`, and feedback keeps its
  author. See `docs/security.md`.
- Confirm Supabase **backups / point-in-time recovery** are enabled and test one
  restore. The database holds names, birth dates and measurements of minors.
- The Supabase Data API is not used. Migration `0016_row_level_security.sql`
  enables RLS on every public table and revokes all privileges from `anon` and
  `authenticated`. Verify the checks in `docs/security.md` section 6 and turn
  off **Enable Data API** in the Supabase dashboard.
- The portal is `Disallow: /` in `robots.txt`; keep it that way.
- CSP is set by the server with a new nonce on each request (`src/start.ts`).
  Do not add `Content-Security-Policy` back to `vercel.json`: a second static
  policy would block the nonced hydration scripts. See `docs/security.md`.

## Database integrity audit

Migration `0017_integrity_constraints.sql` adds the missing foreign keys
(`sbfp_mfa.email`, `sbfp_mfa_backup.email`, `sbfp_school_profiles_archive.school_id`)
and validates every `NOT VALID` constraint that the current rows satisfy. A
constraint with an orphan stays `NOT VALID` and the migration prints a notice.

Run this audit in the Supabase SQL editor after the migration:

```sql
-- 1. Constraints that are still NOT VALID. Fix these first.
select conrelid::regclass as table_name, conname, convalidated
from pg_constraint
where connamespace = 'public'::regnamespace
  and not convalidated
order by table_name, conname;

-- 2. Orphan rows by parent table (each count must be 0).
select 'sbfp_records.school_id' as check_name, count(*) as orphans
from sbfp_records r
where not exists (select 1 from sbfp_schools s where s.id = r.school_id)
union all
select 'sbfp_records.sy', count(*)
from sbfp_records r
where not exists (select 1 from sbfp_school_years y where y.sy = r.sy)
union all
select 'sbfp_feedback.school_id', count(*)
from sbfp_feedback f
where not exists (select 1 from sbfp_schools s where s.id = f.school_id)
union all
select 'sbfp_feedback.sy', count(*)
from sbfp_feedback f
where not exists (select 1 from sbfp_school_years y where y.sy = f.sy)
union all
select 'sbfp_summary_extras.school_id', count(*)
from sbfp_summary_extras e
where not exists (select 1 from sbfp_schools s where s.id = e.school_id)
union all
select 'sbfp_summary_extras.sy', count(*)
from sbfp_summary_extras e
where not exists (select 1 from sbfp_school_years y where y.sy = e.sy)
union all
select 'sbfp_accounts.school_id', count(*)
from sbfp_accounts a
where a.school_id is not null
  and not exists (select 1 from sbfp_schools s where s.id = a.school_id)
union all
select 'sbfp_school_profiles_archive.school_id', count(*)
from sbfp_school_profiles_archive p
where not exists (select 1 from sbfp_schools s where s.id = p.school_id);

-- 3. Duplicate learner audit (optional: decide on a unique rule later).
select school_id, sy, period, lower(name) as name, date_of_birth, sex, count(*) as rows
from sbfp_records
where deleted_at is null
 group by school_id, sy, period, lower(name), date_of_birth, sex
having count(*) > 1
order by rows desc;
```

Fix an orphan by moving it to a real school/year, or delete only after a
backup. Then validate the constraint again, for example:

```sql
begin;
alter table sbfp_records validate constraint sbfp_records_school_fk;
alter table sbfp_records validate constraint sbfp_records_sy_fk;
commit;
```

Do not add a unique learner constraint until the duplicate query returns no
rows.
