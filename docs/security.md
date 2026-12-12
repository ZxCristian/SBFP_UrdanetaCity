# Security and data operations

This note covers the five points from the security review. Each one has a short
owner action.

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
