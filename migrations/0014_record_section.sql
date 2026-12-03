-- The class section a learner belongs to ("Rizal", "Sampaguita", …).
--
-- Form 1A's third data column is "Grade / Section", but the app only ever
-- stored the grade, so the printed form could never show the section. It is a
-- free-text field beside the grade: optional, never part of a learner's
-- identity, and defaulting to an empty string so every existing row and every
-- code path that does not set it keeps working unchanged.
alter table sbfp_records add column if not exists section text not null default '';
