-- Finish the integrity guardrails from 0012.
--
-- 1. Add the missing foreign keys so second-factor rows and archived school
--    profiles cannot point at deleted parents.
-- 2. Validate every NOT VALID constraint in `public` when the existing rows
--    satisfy it. A legacy orphan keeps its constraint NOT VALID and the
--    migration prints a notice instead of blocking the deploy. Repair the
--    orphan, then re-run `alter table ... validate constraint ...` (see
--    docs/operations.md, "Database integrity audit").

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'sbfp_mfa_email_fk'
      and conrelid = 'public.sbfp_mfa'::regclass
  ) then
    alter table sbfp_mfa
      add constraint sbfp_mfa_email_fk
      foreign key (email) references sbfp_accounts (email) on delete cascade not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'sbfp_mfa_backup_email_fk'
      and conrelid = 'public.sbfp_mfa_backup'::regclass
  ) then
    alter table sbfp_mfa_backup
      add constraint sbfp_mfa_backup_email_fk
      foreign key (email) references sbfp_mfa (email) on delete cascade not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'sbfp_school_profiles_archive_school_fk'
      and conrelid = 'public.sbfp_school_profiles_archive'::regclass
  ) then
    alter table sbfp_school_profiles_archive
      add constraint sbfp_school_profiles_archive_school_fk
      foreign key (school_id) references sbfp_schools (id) on delete cascade not valid;
  end if;
end
$$;

do $$
declare
  item record;
begin
  for item in
    select c.conrelid::regclass::text as table_name, c.conname
    from pg_constraint c
    join pg_namespace n on n.oid = c.connamespace
    where n.nspname = 'public'
      and not c.convalidated
      and c.contype in ('c', 'f')
    order by c.conrelid::regclass::text, c.conname
  loop
    begin
      execute format('alter table %s validate constraint %I', item.table_name, item.conname);
      raise notice 'validated % on %', item.conname, item.table_name;
    exception when others then
      -- An orphan row violates this constraint. Keep it NOT VALID so the
      -- migration and deploy still finish; the notice names the constraint
      -- and the database error.
      raise notice 'left % on % NOT VALID: %', item.conname, item.table_name, sqlerrm;
    end;
  end loop;
end
$$;
