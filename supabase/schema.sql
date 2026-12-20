-- =====================================================================
-- Allgäu Travel Planner – Supabase-Schema
-- Im Supabase-Dashboard: SQL Editor -> New query -> alles einfügen -> Run
-- Voraussetzung: Authentication -> Providers -> "Allow anonymous sign-ins" AN
-- Enthält am Ende das Update v2 (Status, Ersteller, Tage löschen); für bestehende Projekte genügt supabase/migration_v2.sql.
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

-- ===== TEIL 2: Update v2 =====
-- =====================================================================
-- Allgäu Travel Planner – Datenbank-Update v2
--   * Aktivitätsstatus (Geplant / Pausiert / Fertig)
--   * Ersteller und letzter Bearbeiter (serverseitig, nicht überschreibbar)
--   * Zusätzliche Reisetage sicher löschen (die ersten 3 Tage sind geschützt)
-- Im Supabase-Dashboard: SQL Editor -> New query -> alles einfügen -> Run
-- Das Skript ist wiederholbar und löscht KEINE Daten. Bestehende Einträge bleiben erhalten.
-- =====================================================================

-- ---------- neue Spalten ---------------------------------------------
alter table public.plan_items   add column if not exists status       text not null default 'planned';
alter table public.plan_items   add column if not exists created_by   text;
alter table public.activities   add column if not exists created_by   text;
alter table public.trip_members add column if not exists display_name text;

alter table public.plan_items drop constraint if exists plan_items_status_check;
alter table public.plan_items add  constraint plan_items_status_check check (status in ('planned', 'paused', 'done'));

-- bisher "pausierte" Einträge (enabled = false) bekommen den Status "paused"
update public.plan_items set status = 'paused' where enabled = false and status = 'planned';

-- die ursprünglichen 3 Reisetage können nie unterschritten werden
alter table public.trips drop constraint if exists trips_min_days;
alter table public.trips add  constraint trips_min_days check (num_days >= 3);

-- ---------- Name des angemeldeten Mitreisenden (Identität = Supabase-Anmeldung) ----------
create or replace function public.member_name(t uuid) returns text
language sql stable security definer set search_path = public as $$
  select nullif(trim(m.display_name), '') from public.trip_members m where m.trip_id = t and m.user_id = auth.uid();
$$;

create or replace function public.set_member_name(p_trip uuid, p_name text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Nicht angemeldet'; end if;
  update public.trip_members set display_name = left(trim(p_name), 30)
   where trip_id = p_trip and user_id = auth.uid();
end $$;
revoke all on function public.set_member_name(uuid, text) from public, anon;
grant execute on function public.set_member_name(uuid, text) to authenticated;

-- ---------- Ersteller / Bearbeiter / Status serverseitig absichern ----------
--  * Ersteller und Erstellzeit werden beim Anlegen gesetzt und danach NIE mehr geändert.
--  * Letzter Bearbeiter = Name des angemeldeten Mitreisenden (nicht vom Browser vorgebbar).
--  * "enabled" und "status" bleiben immer konsistent (Pausiert = enabled false).
create or replace function public.stamp_row() returns trigger
language plpgsql as $$
declare nm text := public.member_name(new.trip_id);
begin
  if tg_op = 'INSERT' then
    -- ein vom Browser mitgegebener Ersteller gilt nur beim Wiederherstellen (Rückgängig nach Löschen)
    new.created_by := coalesce(nullif(new.created_by, ''), nm, new.updated_by);
    new.updated_by := coalesce(nm, new.updated_by);
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    new.updated_by := coalesce(nm, new.updated_by);
  end if;

  if tg_table_name = 'plan_items' then
    if tg_op = 'INSERT' then
      if new.status = 'planned' and new.enabled = false then new.status := 'paused'; end if;
    elsif new.status is distinct from old.status then
      null;                                            -- Status wurde direkt geändert
    elsif new.enabled is distinct from old.enabled then  -- ältere App-Version schaltet nur "enabled"
      new.status := case when new.enabled then (case when old.status = 'paused' then 'planned' else old.status end) else 'paused' end;
    end if;
    new.enabled := (new.status <> 'paused');
  end if;
  return new;
end $$;

drop trigger if exists trg_stamp_activities on public.activities;
drop trigger if exists trg_stamp_items      on public.plan_items;
create trigger trg_stamp_activities before insert or update on public.activities for each row execute function public.stamp_row();
create trigger trg_stamp_items      before insert or update on public.plan_items for each row execute function public.stamp_row();

-- ---------- Tage: kein stilles Verwaisen von Aktivitäten ---------------
create or replace function public.guard_trip_days() returns trigger
language plpgsql as $$
begin
  if new.num_days < old.num_days and exists (
       select 1 from public.plan_items where trip_id = new.id and day_date >= new.start_date + new.num_days) then
    raise exception 'An den zu entfernenden Tagen sind noch Aktivitäten eingeplant.';
  end if;
  return new;
end $$;
drop trigger if exists trg_guard_days on public.trips;
create trigger trg_guard_days before update on public.trips for each row execute function public.guard_trip_days();

-- Zusätzlichen (letzten) Tag löschen. Prüfung auf dem Server, nicht nur in der Oberfläche:
--  * Tage 1-3 (21.-23.12.) sind geschützt
--  * nur der letzte Tag kann entfernt werden (sonst entstünden Lücken im Datum)
--  * enthält der Tag Aktivitäten, wird nur mit p_delete_items = true gelöscht
create or replace function public.delete_trip_day(p_trip uuid, p_date date, p_delete_items boolean default false)
returns public.trips language plpgsql security definer set search_path = public as $$
declare t public.trips; idx int; n int;
begin
  if auth.uid() is null or not public.is_member(p_trip) then raise exception 'Kein Zugriff'; end if;
  select * into t from public.trips where id = p_trip for update;
  if not found then raise exception 'Reise nicht gefunden'; end if;
  idx := p_date - t.start_date;
  if idx < 3 then raise exception 'Die ersten drei Tage sind geschützt und können nicht gelöscht werden.'; end if;
  if idx <> t.num_days - 1 then raise exception 'Es kann nur der letzte zusätzliche Tag gelöscht werden.'; end if;
  select count(*) into n from public.plan_items where trip_id = p_trip and day_date = p_date;
  if n > 0 and not p_delete_items then raise exception 'Der Tag enthält % Aktivität(en).', n; end if;
  delete from public.plan_items where trip_id = p_trip and day_date = p_date;
  delete from public.day_meta   where trip_id = p_trip and day_date = p_date;
  update public.trips set num_days = num_days - 1 where id = p_trip returning * into t;
  return t;
end $$;
revoke all on function public.delete_trip_day(uuid, date, boolean) from public, anon;
grant execute on function public.delete_trip_day(uuid, date, boolean) to authenticated;

notify pgrst, 'reload schema';
