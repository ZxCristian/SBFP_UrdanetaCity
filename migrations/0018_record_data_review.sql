-- The Division Office's check of a flagged learner row.
--
-- `sbfp_records.data_review` stores the answer to "is this data correct?" for a
-- row the console marks as needing attention: '' (not checked yet), 'correct'
-- (the Division Office accepted the data) or 'not_correct' (the data must be
-- fixed). It defaults to '' so every existing row and every code path that does
-- not set it keeps working unchanged.
alter table sbfp_records
  add column if not exists data_review text not null default '';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'sbfp_records_data_review_check'
      and conrelid = 'public.sbfp_records'::regclass
  ) then
    alter table sbfp_records
      add constraint sbfp_records_data_review_check
      check (data_review in ('', 'correct', 'not_correct'));
  end if;
end
$$;
