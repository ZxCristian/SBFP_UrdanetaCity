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
- The portal is `Disallow: /` in `robots.txt`; keep it that way.
