-- =====================================================================
-- Allgäu Travel Planner – Supabase-Schema
-- Im Supabase-Dashboard: SQL Editor -> New query -> alles einfügen -> Run
-- Voraussetzung: Authentication -> Providers -> "Allow anonymous sign-ins" AN
-- =====================================================================

-- ---------- Tabellen -------------------------------------------------
create table if not exists public.trips (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  start_date  date not null,
  num_days    int  not null default 3 check (num_days between 1 and 30),
  invite_code text not null unique default substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
  version     int  not null default 1,
  updated_by  text,
  updated_at  timestamptz not null default now(),
  created_at  timestamptz not null default now()
);

create table if not exists public.trip_members (
  trip_id   uuid not null references public.trips(id) on delete cascade,
  user_id   uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (trip_id, user_id)
);

-- Aktivitätenbibliothek (unabhängig von Datum, wiederverwendbar)
create table if not exists public.activities (
  id           uuid primary key,
  trip_id      uuid not null references public.trips(id) on delete cascade,
  name         text not null,
  description  text,
  category     text not null default 'sonstiges',
  duration_min int  not null default 60 check (duration_min between 5 and 1440),
  price        numeric(8,2) check (price is null or price >= 0),
  price_flat   boolean not null default false,   -- true = Pauschalpreis, false = pro Person
  address      text,
  lat          double precision,
  lng          double precision,
  image_url    text,
  hours        text,
  notes        text,
  link         text,
  effort       text not null default 'leicht' check (effort in ('leicht','mittel','anstrengend')),
  weather_dep  boolean not null default false,
  indoor       boolean not null default false,
  optional     boolean not null default false,
  version      int  not null default 1,
  updated_by   text,
  updated_at   timestamptz not null default now(),
  created_at   timestamptz not null default now()
);

-- Eingeplante Aktivitäten (Zeitblöcke im Kalender)
create table if not exists public.plan_items (
  id           uuid primary key,
  trip_id      uuid not null references public.trips(id) on delete cascade,
  activity_id  uuid not null references public.activities(id) on delete cascade,
  day_date     date not null,
  start_min    int  not null check (start_min between 0 and 1439),
  duration_min int  not null check (duration_min between 5 and 1440),
  enabled      boolean not null default true,
  note         text,
  version      int  not null default 1,
  updated_by   text,
  updated_at   timestamptz not null default now(),
  created_at   timestamptz not null default now()
);

-- Tagesnotizen und flexibler Tagesstart/-ende
create table if not exists public.day_meta (
  id         uuid primary key,
  trip_id    uuid not null references public.trips(id) on delete cascade,
  day_date   date not null,
  note       text not null default '',
  start_min  int  not null default 420  check (start_min between 0 and 1439),
  end_min    int  not null default 1260 check (end_min between 1 and 1440),
  version    int  not null default 1,
  updated_by text,
  updated_at timestamptz not null default now(),
  unique (trip_id, day_date)
);

-- Änderungsverlauf
create table if not exists public.change_log (
  id      uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips(id) on delete cascade,
  at      timestamptz not null default now(),
  by_name text,
  text    text not null
);

create index if not exists idx_activities_trip on public.activities(trip_id);
create index if not exists idx_items_trip_day  on public.plan_items(trip_id, day_date);
create index if not exists idx_meta_trip       on public.day_meta(trip_id);
create index if not exists idx_log_trip_at     on public.change_log(trip_id, at desc);

-- ---------- Versionierung (optimistische Konflikterkennung) ----------
create or replace function public.bump_version() returns trigger
language plpgsql as $$
begin
  new.version    := old.version + 1;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists trg_bump_trips      on public.trips;
drop trigger if exists trg_bump_activities on public.activities;
drop trigger if exists trg_bump_items      on public.plan_items;
drop trigger if exists trg_bump_meta       on public.day_meta;
create trigger trg_bump_trips      before update on public.trips      for each row execute function public.bump_version();
create trigger trg_bump_activities before update on public.activities for each row execute function public.bump_version();
create trigger trg_bump_items      before update on public.plan_items for each row execute function public.bump_version();
create trigger trg_bump_meta       before update on public.day_meta   for each row execute function public.bump_version();

-- ---------- Zugriffsrechte (Row Level Security) ----------------------
create or replace function public.is_member(t uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.trip_members m where m.trip_id = t and m.user_id = auth.uid());
$$;

alter table public.trips        enable row level security;
alter table public.trip_members enable row level security;
alter table public.activities   enable row level security;
alter table public.plan_items   enable row level security;
alter table public.day_meta     enable row level security;
alter table public.change_log   enable row level security;

drop policy if exists trips_select on public.trips;
drop policy if exists trips_update on public.trips;
create policy trips_select on public.trips for select to authenticated using (public.is_member(id));
create policy trips_update on public.trips for update to authenticated using (public.is_member(id)) with check (public.is_member(id));

drop policy if exists members_select on public.trip_members;
create policy members_select on public.trip_members for select to authenticated using (user_id = auth.uid());

do $$
declare t text;
begin
  foreach t in array array['activities','plan_items','day_meta','change_log'] loop
    execute format('drop policy if exists %I on public.%I', t || '_all', t);
    execute format(
      'create policy %I on public.%I for all to authenticated using (public.is_member(trip_id)) with check (public.is_member(trip_id))',
      t || '_all', t);
  end loop;
end $$;

-- ---------- RPCs: Reise anlegen / per Einladungscode beitreten -------
create or replace function public.create_trip(p_name text, p_start date)
returns public.trips language plpgsql security definer set search_path = public as $$
declare t public.trips;
begin
  if auth.uid() is null then raise exception 'Nicht angemeldet'; end if;
  insert into public.trips (name, start_date) values (left(trim(p_name), 120), p_start) returning * into t;
  insert into public.trip_members (trip_id, user_id) values (t.id, auth.uid());
  return t;
end $$;

create or replace function public.join_trip(p_code text)
returns public.trips language plpgsql security definer set search_path = public as $$
declare t public.trips;
begin
  if auth.uid() is null then raise exception 'Nicht angemeldet'; end if;
  select * into t from public.trips where invite_code = lower(trim(p_code));
  if not found then raise exception 'Einladungscode ungültig'; end if;
  insert into public.trip_members (trip_id, user_id) values (t.id, auth.uid()) on conflict do nothing;
  return t;
end $$;

revoke all on function public.create_trip(text, date) from public, anon;
revoke all on function public.join_trip(text)         from public, anon;
grant execute on function public.create_trip(text, date) to authenticated;
grant execute on function public.join_trip(text)         to authenticated;

-- ---------- Realtime --------------------------------------------------
alter table public.trips      replica identity full;
alter table public.activities replica identity full;
alter table public.plan_items replica identity full;
alter table public.day_meta   replica identity full;
alter table public.change_log replica identity full;

do $$
declare t text;
begin
  foreach t in array array['trips','activities','plan_items','day_meta','change_log'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;
