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
