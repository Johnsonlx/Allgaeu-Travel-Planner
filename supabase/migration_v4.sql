-- =====================================================================
-- Allgäu Travel Planner – Datenbank-Update v4: Links und Teilnehmer verwaltet jeder Bearbeiter
--   Die Verwaltung (Bearbeiter-/Beobachter-Link, Teilnehmer) ist nicht mehr an einen Browser gebunden.
--   Beobachter können weiterhin nichts ändern und die Links nicht sehen.
-- Voraussetzung: migration_v3.sql. Im SQL Editor ausführen, wiederholbar, keine Daten gehen verloren.
-- =====================================================================

create or replace function public.get_invites(p_trip uuid)
returns table (role text, code text, active boolean, created_at timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  if not public.can_edit(p_trip) then raise exception 'Nur Bearbeiter dürfen das.'; end if;
  return query select i.role, i.code, i.active, i.created_at from public.trip_invites i where i.trip_id = p_trip order by i.role;
end $$;

-- Neuen Link erzeugen (der alte Code wird ungültig). Optional: Teilnehmer dieser Rolle sperren.
create or replace function public.rotate_invite(p_trip uuid, p_role text, p_remove_members boolean default false)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_edit(p_trip) then raise exception 'Nur Bearbeiter dürfen das.'; end if;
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
  if not public.can_edit(p_trip) then raise exception 'Nur Bearbeiter dürfen das.'; end if;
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
  if not public.can_edit(p_trip) then raise exception 'Nur Bearbeiter dürfen das.'; end if;
  return query select m.user_id, m.display_name, m.role, m.joined_at, m.user_id = auth.uid()
                 from public.trip_members m where m.trip_id = p_trip order by m.joined_at;
end $$;

create or replace function public.set_member_role(p_trip uuid, p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_edit(p_trip) then raise exception 'Nur Bearbeiter dürfen das.'; end if;
  if p_role not in ('editor', 'viewer') then raise exception 'Ungültige Rolle'; end if;
  update public.trip_members set role = p_role where trip_id = p_trip and user_id = p_user and role <> 'admin' and user_id <> auth.uid();
  if not found then raise exception 'Teilnehmer nicht gefunden oder Administrator.'; end if;
end $$;

create or replace function public.remove_member(p_trip uuid, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_edit(p_trip) then raise exception 'Nur Bearbeiter dürfen das.'; end if;
  delete from public.trip_members where trip_id = p_trip and user_id = p_user and role <> 'admin' and user_id <> auth.uid();
  if not found then raise exception 'Teilnehmer nicht gefunden oder Administrator.'; end if;
end $$;


revoke all on function public.get_invites(uuid), public.rotate_invite(uuid, text, boolean), public.set_invite_active(uuid, text, boolean, boolean),
  public.list_members(uuid), public.set_member_role(uuid, uuid, text), public.remove_member(uuid, uuid) from public, anon;
grant execute on function public.get_invites(uuid), public.rotate_invite(uuid, text, boolean), public.set_invite_active(uuid, text, boolean, boolean),
  public.list_members(uuid), public.set_member_role(uuid, uuid, text), public.remove_member(uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
