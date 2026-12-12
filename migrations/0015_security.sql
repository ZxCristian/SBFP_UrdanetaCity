-- Security hardening: a one-time code on sign-in, and an audit trail.
--
-- `sbfp_mfa` holds one TOTP secret per account. A row with `confirmed_at` set
-- means the Division Office has proved it can read codes from that secret, and
-- the sign-in gate then demands a code before it creates a session. `last_step`
-- is the last 30-second step used, so a code cannot be replayed.
--
-- `sbfp_mfa_backup` holds single-use recovery codes, stored only as SHA-256
-- hashes. They are the way back in when the phone is lost.
--
-- `sbfp_events` is the audit trail: who did what, in one append-only table.
-- Account changes and school-year closing write here, so a change can be
-- explained after the fact. It holds no learner data.
create table if not exists sbfp_mfa (
  email        text primary key,
  secret       text not null,
  confirmed_at timestamptz,
  last_step    bigint,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table if not exists sbfp_mfa_backup (
  email      text not null,
  code_hash  text not null,
  used_at    timestamptz,
  created_at timestamptz not null default now(),
  primary key (email, code_hash)
);

create table if not exists sbfp_events (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  actor_email text,
  actor_role  text,
  action      text not null,
  target      text,
  detail      text
);

create index if not exists sbfp_events_at_idx on sbfp_events (at desc);
