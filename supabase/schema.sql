-- Le Council du Vin — database schema
-- Run this in the Supabase SQL editor on a fresh project.
-- Roles: 'initiate' | 'member' | 'keiser'. The Keiser is the super-admin.

create extension if not exists "pgcrypto";

-- Members ------------------------------------------------------------
create table if not exists members (
  id uuid primary key default gen_random_uuid(),
  email text unique not null,
  cult_name text not null,
  short_name text,
  role text not null default 'initiate' check (role in ('initiate','member','keiser')),
  zodiac text,
  element text,
  date_of_birth date,
  time_of_birth time,
  avatar_url text,
  venue_instructions text,
  last_hosted date,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Themes (the idea pool) --------------------------------------------
create table if not exists themes (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text,
  proposed_by uuid references members(id) on delete set null,
  status text not null default 'pool' check (status in ('pool','scheduled','used')),
  created_at timestamptz not null default now()
);

create table if not exists theme_favours (
  theme_id uuid references themes(id) on delete cascade,
  member_id uuid references members(id) on delete cascade,
  primary key (theme_id, member_id)
);

-- Gatherings (monthly wine nights) ----------------------------------
create table if not exists gatherings (
  id uuid primary key default gen_random_uuid(),
  number int not null,
  moon_label text,
  theme_id uuid references themes(id) on delete set null,
  host_id uuid references members(id) on delete set null,
  gather_date date,
  status text not null default 'upcoming' check (status in ('upcoming','scoring','revealed')),
  created_at timestamptz not null default now(),
  -- Denormalised fields the app reads/writes directly (column names match the
  -- Gathering type). For older databases, the alters below add them in place.
  theme_title text,
  theme_description text,
  theme_detail text,
  host_name text,
  gather_time text,
  wine_count int not null default 6,
  rules_text text,
  threat_text text,
  venue_instructions text,
  reveal_photos text[],
  attendees text[]
);
alter table gatherings add column if not exists theme_title text;
alter table gatherings add column if not exists theme_description text;
alter table gatherings add column if not exists theme_detail text;
alter table gatherings add column if not exists host_name text;
alter table gatherings add column if not exists gather_time text;
alter table gatherings add column if not exists wine_count int not null default 6;
alter table gatherings add column if not exists rules_text text;
alter table gatherings add column if not exists threat_text text;
alter table gatherings add column if not exists venue_instructions text;
alter table gatherings add column if not exists reveal_photos text[];
alter table gatherings add column if not exists attendees text[];
-- Explicit "no" RSVPs, so "cannot attend" is distinct from "has not answered".
alter table gatherings add column if not exists declined text[];
-- Optional co-host: both hosts get hosting-wheel credit.
alter table gatherings add column if not exists host2_id uuid;
alter table gatherings add column if not exists host2_name text;

-- Wines (numbered black cloths) -------------------------------------
create table if not exists wines (
  id uuid primary key default gen_random_uuid(),
  gathering_id uuid references gatherings(id) on delete cascade,
  cloth_number int not null,
  producer text,
  vintage text,
  region text,
  brought_by uuid references members(id) on delete set null,
  revealed boolean not null default false,
  unique (gathering_id, cloth_number)
);

-- Private bottle registrations --------------------------------------
-- Each member may log the wine they plan to bring, ahead of the night.
-- RLS intent (policies pass): only the owner may select/update their row
-- until the gathering's status is 'revealed'; then all members may read.
create table if not exists bottles (
  id uuid primary key default gen_random_uuid(),
  gathering_id uuid references gatherings(id) on delete cascade,
  member_id uuid references members(id) on delete cascade,
  title text not null,
  created_at timestamptz not null default now(),
  unique (gathering_id, member_id)
);

-- Scores (one per member per wine) ----------------------------------
create table if not exists scores (
  id uuid primary key default gen_random_uuid(),
  wine_id uuid references wines(id) on delete cascade,
  member_id uuid references members(id) on delete cascade,
  score int not null check (score between 1 and 10),
  aromas text[],
  notes text,
  created_at timestamptz not null default now(),
  unique (wine_id, member_id)
);

-- Membership applications -------------------------------------------
create table if not exists applications (
  id uuid primary key default gen_random_uuid(),
  cult_name text not null,
  email text not null,
  date_of_birth date,
  time_of_birth time,
  draw_reason text,
  if_wine text,
  wine_sin text,
  oath boolean not null default false,
  status text not null default 'pending' check (status in ('pending','anointed','cast_out')),
  created_at timestamptz not null default now(),
  anointed_at timestamptz
);
-- For databases created before birth details replaced star sign/element:
alter table applications add column if not exists date_of_birth date;
alter table applications add column if not exists time_of_birth time;
alter table applications add column if not exists anointed_at timestamptz;
-- Birth place (typed) + geocoded coordinates and IANA timezone for the chart.
alter table applications add column if not exists birth_place text;
alter table applications add column if not exists birth_lat double precision;
alter table applications add column if not exists birth_lon double precision;
alter table applications add column if not exists birth_tz text;
alter table members add column if not exists birth_place text;
alter table members add column if not exists birth_lat double precision;
alter table members add column if not exists birth_lon double precision;
alter table members add column if not exists birth_tz text;
alter table members add column if not exists title text; -- optional honorific, shown on the card in place of the moon phase

-- Counsel lives on the row itself: member id -> 'anoint'|'cast_out'|'abstain',
-- written only through the cast_counsel() function (see policies.sql).
alter table applications add column if not exists votes jsonb not null default '{}'::jsonb;

create table if not exists application_votes (
  id uuid primary key default gen_random_uuid(),
  application_id uuid references applications(id) on delete cascade,
  member_id uuid references members(id) on delete cascade,
  vote text not null check (vote in ('anoint','cast_out','abstain')),
  unique (application_id, member_id)
);

-- Theme favours (one row per member per theme) ---------------------
create table if not exists theme_favours (
  theme_id uuid references themes(id) on delete cascade,
  member_id uuid references members(id) on delete cascade,
  primary key (theme_id, member_id)
);

-- Date polls (options + voters denormalised as jsonb) ---------------
create table if not exists polls (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  status text not null default 'open',
  options jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

-- Ballots: one per member per gathering, cloth-number -> 1..10 score -
create table if not exists ballots (
  gathering_id uuid references gatherings(id) on delete cascade,
  member_id uuid references members(id) on delete cascade,
  scores jsonb not null default '{}'::jsonb,
  sealed boolean not null default false,
  aromas jsonb not null default '{}'::jsonb, -- cloth -> aromas (feeds the Nose)
  notes jsonb not null default '{}'::jsonb, -- cloth -> whispered notes
  updated_at timestamptz not null default now(),
  primary key (gathering_id, member_id)
);
alter table ballots add column if not exists aromas jsonb not null default '{}'::jsonb;
alter table ballots add column if not exists notes jsonb not null default '{}'::jsonb;

-- Offerings: each member's private bottle registration --------------
create table if not exists offerings (
  gathering_id uuid references gatherings(id) on delete cascade,
  member_id uuid references members(id) on delete cascade,
  title text,
  primary key (gathering_id, member_id)
);

-- A member's claim on the night (2026-09-24): which numbered cloth their
-- offering turned out to be. Set by the reveal page after the cloths lift,
-- never by the offering form, and never asked of a member before the night.
-- Until now a member's claim on the reveal lived only in their own browser
-- and was lost the moment the Keiser committed, which is why every hand but
-- the Keiser's came up "unclaimed" on two gatherings running.
-- One hand per bottle is the vault's rule, not the client's.
-- Price (rand) and grapes were added to the live table by hand and never
-- recorded here; a replica built from this file had neither.
alter table offerings add column if not exists price numeric;
alter table offerings add column if not exists varietals text[];
alter table offerings add column if not exists cloth int;
create unique index if not exists offerings_one_hand_per_cloth
  on offerings (gathering_id, cloth) where cloth is not null;

-- Annals: committed, locked gathering results (the codex) -----------
create table if not exists annals (
  gathering_id uuid primary key references gatherings(id) on delete cascade,
  number int,
  theme text,
  date date,
  rows jsonb not null default '[]'::jsonb,
  committed_at timestamptz not null default now()
);

-- Login events: who entered the gate, when, and from what vessel --------
-- Written ONLY by the /api/log-login route (service role), read only by the
-- Keiser (see policies.sql). Ticket #12.
create table if not exists login_events (
  id uuid primary key default gen_random_uuid(),
  member_id uuid references members(id) on delete set null,
  email text not null,
  at timestamptz not null default now(),
  user_agent text,
  ip text
);
create index if not exists login_events_at on login_events (at desc);

-- Ranking view: RETIRED 2026-07-17. It read average score per wine from the
-- legacy wines/scores tables, which no app code has touched since the annals
-- took over (the codex reckons its own ranks). Supabase flagged it Critical:
-- a Postgres view runs as its OWNER, so it read straight past row level
-- security, and once wines/scores were sealed (see policies.sql, "Three doors
-- nobody guards") it would have been the door around that seal. Dropped
-- rather than kept: nothing queried it.
--   drop view if exists wine_rankings;
-- If it is ever revived, it MUST enforce the caller's permissions, not the
-- owner's: create it, then
--   alter view wine_rankings set (security_invoker = on);

-- Seed the Keiser (edit the email to yours) --------------------------
insert into members (email, cult_name, short_name, role, active)
values ('hkdeven@gmail.com', 'The Keiser', 'KE', 'keiser', true)
on conflict (email) do update set role = 'keiser';

-- Storage: emailed natal-wheel snapshots (public read, member write) ---------
insert into storage.buckets (id, name, public) values ('charts', 'charts', true)
on conflict (id) do nothing;
drop policy if exists "charts insert" on storage.objects;
create policy "charts insert" on storage.objects
  for insert to authenticated with check (bucket_id = 'charts');
drop policy if exists "charts read" on storage.objects;
create policy "charts read" on storage.objects
  for select using (bucket_id = 'charts');
