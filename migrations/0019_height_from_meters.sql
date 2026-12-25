-- True when a saved height came from metres and was changed to centimetres.
--
-- Height printed as 1.45 is stored as 145 cm so BMI, HFA and the forms stay
-- correct. `sbfp_records.height_from_meters` keeps the row marked for
-- attention in Student Records until the Division Office checks the value. It
-- defaults to false so every existing row and every code path that does not
-- set it keeps working unchanged.
alter table sbfp_records
  add column if not exists height_from_meters boolean not null default false;
