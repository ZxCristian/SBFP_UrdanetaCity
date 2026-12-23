-- Close the Supabase Data API to the public schema.
--
-- The app reads and writes Postgres through its server-side connection string
-- (`pg`), which connects as the table owner. It does not use Supabase Auth, the
-- Data API (PostgREST), or the anon and authenticated roles. This migration
-- turns on row-level security on every table in `public` and revokes every
-- privilege from those two API roles, so the Data API cannot read the tables
-- even if the public anon key is known.
--
-- No policies are added on purpose: only the owner connection may read or
-- write. Table owners bypass RLS, so the app keeps full access.
--
-- Verify after this runs (see docs/security.md, "Close the Supabase Data API"):
--   * every public table has rowsecurity = true;
--   * anon and authenticated hold no privilege on any public table;
--   * a request to /rest/v1/<table> with the anon key gets 401/403, not rows.

do $$
declare
  tbl record;
begin
  for tbl in
    select tablename
    from pg_tables
    where schemaname = 'public'
  loop
    execute format('alter table public.%I enable row level security', tbl.tablename);
  end loop;
end
$$;

-- Revoke every privilege from both API roles, and remove the default grants so
-- tables and sequences created later are not exposed either. The roles exist
-- on Supabase; local PGLite does not have them, so this loop skips absent roles
-- instead of failing the migration.
do $$
declare
  role_name text;
begin
  for role_name in
    select rolname
    from pg_roles
    where rolname in ('anon', 'authenticated')
  loop
    execute format('revoke all privileges on all tables in schema public from %I', role_name);
    execute format('revoke all privileges on all sequences in schema public from %I', role_name);
    execute format('alter default privileges in schema public revoke all on tables from %I', role_name);
    execute format('alter default privileges in schema public revoke all on sequences from %I', role_name);
  end loop;
end
$$;
