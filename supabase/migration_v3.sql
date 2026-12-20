-- =====================================================================
-- Allgäu Travel Planner – Datenbank-Update v3: Rollen und Einladungslinks
--   * Rollen: admin (Eigentümer) / editor (Bearbeiter) / viewer (Beobachter, nur lesen)
--   * Zwei getrennte Einladungslinks (Bearbeiter, Beobachter): deaktivieren, erneuern
--   * Rechte werden in der Datenbank erzwungen (Row Level Security), nicht nur in der Oberfläche
-- Voraussetzung: migration_v2.sql wurde bereits ausgeführt.
-- Im Supabase-Dashboard: SQL Editor -> New query -> alles einfügen -> Run
-- Das Skript ist wiederholbar und löscht KEINE Plan-Daten.
-- Bestehende Teilnehmer werden Bearbeiter, der erste Teilnehmer jeder Reise (= Ersteller) wird Administrator.
-- Bestehende Einladungslinks funktionieren weiter und gelten als Bearbeiter-Link.
-- =====================================================================

-- ---------- Rolle je Teilnehmer ---------------------------------------
alter table public.trip_members add column if not exists role text not null default 'editor';
alter table public.trip_members drop constraint if exists trip_members_role_check;
alter table public.trip_members add  constraint trip_members_role_check check (role in ('admin', 'editor', 'viewer'));

-- Reisen ohne Administrator: der älteste Teilnehmer (Ersteller) wird Administrator
update public.trip_members m set role = 'admin'
 where (m.trip_id, m.user_id) in (
         select distinct on (x.trip_id) x.trip_id, x.user_id
           from public.trip_members x
          where not exists (select 1 from public.trip_members a where a.trip_id = x.trip_id and a.role = 'admin')
          order by x.trip_id, x.joined_at, x.user_id);

-- pro Reise genau ein Administrator
create unique index if not exists one_admin_per_trip on public.trip_members (trip_id) where role = 'admin';

-- ---------- Einladungslinks (nur über Funktionen lesbar, nie direkt) ---
create table if not exists public.trip_invites (
  trip_id    uuid not null references public.trips(id) on delete cascade,
  role       text not null check (role in ('editor', 'viewer')),
  code       text not null unique,
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (trip_id, role)
);
alter table public.trip_invites enable row level security;       -- bewusst ohne Policy: kein direkter Zugriff
revoke all on table public.trip_invites from public, anon, authenticated;

-- bisheriger Einladungscode der Reise = Bearbeiter-Link; die Spalte wird danach entfernt,
-- damit kein Teilnehmer (auch kein Beobachter) den Code über die trips-Tabelle auslesen kann
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'trips' and column_name = 'invite_code') then
    insert into public.trip_invites (trip_id, role, code)
      select id, 'editor', invite_code from public.trips
      on conflict (trip_id, role) do nothing;
    alter table public.trips drop column invite_code;
  end if;
end $$;

-- ---------- Rollenprüfung ---------------------------------------------
create or replace function public.my_role(t uuid) returns text
language sql stable security definer set search_path = public as $$
  select m.role from public.trip_members m where m.trip_id = t and m.user_id = auth.uid();
$$;
create or replace function public.can_edit(t uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role(t) in ('admin', 'editor'), false);
$$;
create or replace function public.is_admin(t uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role(t) = 'admin', false);
$$;
revoke all on function public.my_role(uuid), public.can_edit(uuid), public.is_admin(uuid) from public, anon;
grant execute on function public.my_role(uuid), public.can_edit(uuid), public.is_admin(uuid) to authenticated;

-- ---------- Zugriffsrechte neu: lesen = Mitglied, schreiben = Admin/Bearbeiter ----------
drop policy if exists trips_select on public.trips;
drop policy if exists trips_update on public.trips;
create policy trips_select on public.trips for select to authenticated using (public.is_member(id));
create policy trips_update on public.trips for update to authenticated using (public.can_edit(id)) with check (public.can_edit(id));

do $$
declare t text;
begin
  foreach t in array array['activities', 'plan_items', 'day_meta', 'change_log'] loop
    execute format('drop policy if exists %I on public.%I', t || '_all', t);
    execute format('drop policy if exists %I on public.%I', t || '_sel', t);
    execute format('drop policy if exists %I on public.%I', t || '_ins', t);
    execute format('drop policy if exists %I on public.%I', t || '_upd', t);
    execute format('drop policy if exists %I on public.%I', t || '_del', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_member(trip_id))', t || '_sel', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.can_edit(trip_id))', t || '_ins', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.can_edit(trip_id)) with check (public.can_edit(trip_id))', t || '_upd', t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.can_edit(trip_id))', t || '_del', t);
  end loop;
end $$;

-- Änderungsverlauf: Name des Bearbeiters kommt vom Server, nicht vom Browser
create or replace function public.stamp_log() returns trigger
language plpgsql as $$
begin
  new.by_name := coalesce(public.member_name(new.trip_id), new.by_name);
  return new;
end $$;
drop trigger if exists trg_stamp_log on public.change_log;
create trigger trg_stamp_log before insert on public.change_log for each row execute function public.stamp_log();

-- ---------- Reise anlegen: Ersteller = Administrator --------------------
create or replace function public.create_trip(p_name text, p_start date)
returns public.trips language plpgsql security definer set search_path = public as $$
declare t public.trips;
begin
  if auth.uid() is null then raise exception 'Nicht angemeldet'; end if;
  insert into public.trips (name, start_date) values (left(trim(p_name), 120), p_start) returning * into t;
  insert into public.trip_members (trip_id, user_id, role) values (t.id, auth.uid(), 'admin');
  insert into public.trip_invites (trip_id, role, code)
    values (t.id, 'editor', replace(gen_random_uuid()::text, '-', '')),
           (t.id, 'viewer', replace(gen_random_uuid()::text, '-', ''));
  return t;
end $$;

-- ---------- Beitreten: Rolle ergibt sich aus dem Link (nie "admin") -------
create or replace function public.join_trip(p_code text)
returns public.trips language plpgsql security definer set search_path = public as $$
declare inv public.trip_invites; cur text; t public.trips;
begin
  if auth.uid() is null then raise exception 'Nicht angemeldet'; end if;
  select * into inv from public.trip_invites where code = lower(trim(p_code)) and active;
  if not found then raise exception 'Einladungslink ungültig oder deaktiviert'; end if;
  select role into cur from public.trip_members where trip_id = inv.trip_id and user_id = auth.uid();
  if not found then
    insert into public.trip_members (trip_id, user_id, role) values (inv.trip_id, auth.uid(), inv.role);
  elsif cur = 'viewer' and inv.role = 'editor' then
    update public.trip_members set role = 'editor' where trip_id = inv.trip_id and user_id = auth.uid();   -- nur Aufstufung, nie Herabstufung
  end if;
  select * into t from public.trips where id = inv.trip_id;
  return t;
end $$;

-- ---------- Tag löschen: nur Admin/Bearbeiter ---------------------------
create or replace function public.delete_trip_day(p_trip uuid, p_date date, p_delete_items boolean default false)
returns public.trips language plpgsql security definer set search_path = public as $$
declare t public.trips; idx int; n int;
begin
  if auth.uid() is null or not public.can_edit(p_trip) then raise exception 'Keine Berechtigung'; end if;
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

-- ---------- Verwaltung (nur Administrator) ------------------------------
create or replace function public.get_invites(p_trip uuid)
returns table (role text, code text, active boolean, created_at timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin(p_trip) then raise exception 'Nur der Administrator darf das.'; end if;
  return query select i.role, i.code, i.active, i.created_at from public.trip_invites i where i.trip_id = p_trip order by i.role;
end $$;

-- Neuen Link erzeugen (der alte Code wird ungültig). Optional: Teilnehmer dieser Rolle sperren.
create or replace function public.rotate_invite(p_trip uuid, p_role text, p_remove_members boolean default false)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin(p_trip) then raise exception 'Nur der Administrator darf das.'; end if;
  if p_role not in ('editor', 'viewer') then raise exception 'Ungültige Rolle'; end if;
  insert into public.trip_invites (trip_id, role, code, active, created_at)
    values (p_trip, p_role, replace(gen_random_uuid()::text, '-', ''), true, now())
  on conflict (trip_id, role) do update set code = excluded.code, active = true, created_at = now();
  if p_remove_members then delete from public.trip_members where trip_id = p_trip and role = p_role; end if;
end $$;

-- Link aktivieren/deaktivieren. Optional: Teilnehmer dieser Rolle beim Deaktivieren sperren.
create or replace function public.set_invite_active(p_trip uuid, p_role text, p_active boolean, p_remove_members boolean default false)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin(p_trip) then raise exception 'Nur der Administrator darf das.'; end if;
  if p_role not in ('editor', 'viewer') then raise exception 'Ungültige Rolle'; end if;
  if not exists (select 1 from public.trip_invites where trip_id = p_trip and role = p_role) then
    insert into public.trip_invites (trip_id, role, code, active) values (p_trip, p_role, replace(gen_random_uuid()::text, '-', ''), p_active);
  else
    update public.trip_invites set active = p_active where trip_id = p_trip and role = p_role;
  end if;
  if not p_active and p_remove_members then delete from public.trip_members where trip_id = p_trip and role = p_role; end if;
end $$;

create or replace function public.list_members(p_trip uuid)
returns table (user_id uuid, display_name text, role text, joined_at timestamptz, is_me boolean)
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin(p_trip) then raise exception 'Nur der Administrator darf das.'; end if;
  return query select m.user_id, m.display_name, m.role, m.joined_at, m.user_id = auth.uid()
                 from public.trip_members m where m.trip_id = p_trip order by m.joined_at;
end $$;

create or replace function public.set_member_role(p_trip uuid, p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin(p_trip) then raise exception 'Nur der Administrator darf das.'; end if;
  if p_role not in ('editor', 'viewer') then raise exception 'Ungültige Rolle'; end if;
  update public.trip_members set role = p_role where trip_id = p_trip and user_id = p_user and role <> 'admin';
  if not found then raise exception 'Teilnehmer nicht gefunden oder Administrator.'; end if;
end $$;

create or replace function public.remove_member(p_trip uuid, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin(p_trip) then raise exception 'Nur der Administrator darf das.'; end if;
  delete from public.trip_members where trip_id = p_trip and user_id = p_user and role <> 'admin';
  if not found then raise exception 'Teilnehmer nicht gefunden oder Administrator.'; end if;
end $$;

revoke all on function public.create_trip(text, date), public.join_trip(text), public.delete_trip_day(uuid, date, boolean),
  public.get_invites(uuid), public.rotate_invite(uuid, text, boolean), public.set_invite_active(uuid, text, boolean, boolean),
  public.list_members(uuid), public.set_member_role(uuid, uuid, text), public.remove_member(uuid, uuid) from public, anon;
grant execute on function public.create_trip(text, date), public.join_trip(text), public.delete_trip_day(uuid, date, boolean),
  public.get_invites(uuid), public.rotate_invite(uuid, text, boolean), public.set_invite_active(uuid, text, boolean, boolean),
  public.list_members(uuid), public.set_member_role(uuid, uuid, text), public.remove_member(uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
