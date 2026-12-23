# Security and data operations

This note covers the security review points and the database access rules. Each
point has a short owner action.

## 1. One-time code on the Division Office sign-in

The Division Office account can read every learner record. It now needs a
one-time code as well as the password.

- Turn it on in the console: **School Accounts → One-time code at sign-in →
  Turn on one-time code**.
- Add the key to an authenticator app (Google Authenticator, Microsoft
  Authenticator, 1Password). Type one code to confirm.
- Save the eight backup codes. Each one works once.
- To turn it off, the console asks for a current code.

The code is checked before a session exists. A correct password alone returns
"code required" and sets no cookie. A wrong code counts as a failed sign-in.

If the phone is lost, sign in with a backup code, then turn the code off and on
again to get a new key.

## 2. Audit trail of administrator actions

Every change to an account, the school list, the school year, the one-time code
and a bulk learner import writes one line to `sbfp_events`. Open **Audit log** in
the console to read it. The table holds no learner data.

Learner rows already keep who encoded them and who deleted them.

## 3. Backups you hold

The database host keeps its own backups. Make your own copy too:

```bash
SUPABASE_DB_URL=… npm run db:backup          # one gzipped dump in backups/
npm run db:restore-check                     # load the newest dump, compare counts
```

Do this once a month. Test a restore in the same month. Keep the dump off the
database host, keep it private, and delete old copies on a schedule.

`backups/` is in `.gitignore`. A dump holds names, birth dates and weights.

## 4. Browser error reports

`/api/client-error` takes posts from anyone. One address now gets 20 reports a
minute; the rest get a 429. The route stores nothing and writes nothing to the
database.

## 5. Learner data and database access

Learner data is stored as plain text. That is normal for this kind of system.
Two rules keep it safe:

- Use one database account for the app, with access to this database only.
  Turn on TLS and keep the connection string out of source control.
- Keep disk encryption on at the database host, and limit who can open the
  database console.

Do not copy production learner data into a test database.

## 6. Close the Supabase Data API

The app connects to Postgres through the server connection string. It does not
use the Supabase Data API (the REST endpoint at `/rest/v1`), Supabase Auth, or
the `anon` and `authenticated` keys.

Migration `0016_row_level_security.sql` closes the API surface for every table
in the `public` schema:

- It turns on row-level security (RLS) with no policies.
- It revokes all privileges from `anon` and `authenticated`, including default
  privileges for new tables and sequences.

The app connects as the table owner, so it keeps full access. The API roles get
nothing. Do not add RLS policies unless a browser client is added on purpose.

### Verify after the migration runs

Run these checks in the Supabase SQL editor:

```sql
-- 1. Every public table must have RLS on. This must return 0 rows.
select schemaname, tablename, rowsecurity
from pg_tables
where schemaname = 'public'
  and rowsecurity = false;

-- 2. No table grants may remain for anon or authenticated. 0 rows expected.
select table_name, grantee, privilege_type
from information_schema.role_table_grants
where table_schema = 'public'
  and grantee in ('anon', 'authenticated');

-- 3. Direct checks must both be false.
select has_table_privilege('anon', 'public.sbfp_records', 'select') as anon_select,
       has_table_privilege('authenticated', 'public.sbfp_records', 'select') as auth_select;
```

Then test the API itself from a terminal. Use the project URL and the `anon`
(public) key from the Supabase dashboard. Do not paste the key into a report or
a commit.

```bash
curl -sS -w '\nHTTP %{http_code}\n' \
  "$SUPABASE_URL/rest/v1/sbfp_records?select=id&limit=1" \
  -H "apikey: $SUPABASE_ANON_KEY"
```

Expected result: HTTP 401 or 403 with a permission error, not a list of rows.
A 404 means the Data API is turned off, which is better.

### Turn the Data API off

The app does not need it. In the Supabase dashboard open **Project Settings →
API** (or **Integrations → Data API**) and turn **Enable Data API** off. Then
check that `/rest/v1/` no longer serves data with the `anon` key.

Keep the `service_role` key out of the browser and out of source control. It
can bypass RLS.

## 7. Inline scripts and the Content-Security-Policy

The server now sends a strict CSP with a fresh nonce on every HTML response
(`src/lib/security-headers.server.ts`, called from `src/start.ts`).

- `script-src` has `'nonce-…'` and no `'unsafe-inline'`.
- `script-src-attr 'none'` stays, so inline event handlers are blocked.
- The TanStack Start hydration scripts carry the same nonce
  (`src/router.tsx` passes it in `ssr.nonce`).
- External scripts stay allowed by origin: `self`, `https://grok.com` (the
  platform banner) and `https://va.vercel-scripts.com` (Vercel debug).

Do not put `Content-Security-Policy` back in `vercel.json`. Two policies apply
together, and the static one would block the nonced scripts.

To check a live page:

```bash
curl -sI https://sbfpurdanetacity.vercel.app/ | grep -i content-security-policy
curl -s https://sbfpurdanetacity.vercel.app/ | grep -o '<script[^>]*>'
```

Every inline `<script>` in the HTML must have a `nonce` that matches the
header. The dev server adds the Vite hot-reload socket to `connect-src` and
drops `upgrade-insecure-requests`; scripts still need a nonce.
The platform install tutorial (`?install=1`) is served by platform middleware
and is outside this policy.
