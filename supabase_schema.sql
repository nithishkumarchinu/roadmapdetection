-- ============================================================================
-- RoadGuard India — Phase 3: Supabase Schema (Cloud Hazard Sync)
-- ----------------------------------------------------------------------------
-- How to use:
--   1. Open your Supabase project dashboard.
--   2. Go to "SQL Editor" -> "New query".
--   3. Paste this entire file and click "Run".
-- ============================================================================

-- 1. Create the shared hazards table
create table if not exists public.hazards (
  id text primary key,
  type text not null check (type in ('pothole', 'medu', 'stone')),
  severity text not null check (severity in ('Low', 'Medium', 'High')),
  lat double precision not null check (lat >= -90 and lat <= 90),
  lng double precision not null check (lng >= -180 and lng <= 180),
  peak_z double precision,
  confirmations integer not null default 1 check (confirmations >= 1),
  source text not null default 'auto' check (source in ('auto', 'manual')),
  created_at timestamptz not null default now(),
  last_confirmed_at timestamptz not null default now()
);

-- 2. Helpful indexes for fast nearby map queries and recent hazard feeds
create index if not exists hazards_lat_lng_idx
  on public.hazards (lat, lng);

create index if not exists hazards_created_at_idx
  on public.hazards (created_at desc);

-- 3. Grant table permissions to anon/authenticated roles (required on newer Supabase projects)
grant usage on schema public to anon, authenticated;
grant select, insert, update on table public.hazards to anon, authenticated;

-- 4. Enable Row Level Security (RLS)
alter table public.hazards enable row level security;

-- 5. Demo-friendly RLS policies (public read, insert, and update)
--    Re-running this script is safe thanks to DROP POLICY IF EXISTS.
drop policy if exists "Public can read hazards" on public.hazards;
create policy "Public can read hazards"
  on public.hazards
  for select
  to anon, authenticated
  using (true);

drop policy if exists "Public can insert hazards" on public.hazards;
create policy "Public can insert hazards"
  on public.hazards
  for insert
  to anon, authenticated
  with check (true);

drop policy if exists "Public can update hazard confirmations" on public.hazards;
create policy "Public can update hazard confirmations"
  on public.hazards
  for update
  to anon, authenticated
  using (true)
  with check (true);

-- Optional (disabled by default so one rider cannot wipe another rider's pins):
-- drop policy if exists "Public can delete hazards" on public.hazards;
-- create policy "Public can delete hazards"
--   on public.hazards
--   for delete
--   to anon, authenticated
--   using (true);
