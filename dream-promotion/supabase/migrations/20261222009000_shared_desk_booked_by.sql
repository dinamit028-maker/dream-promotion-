-- ============================================================================================================================
-- Migration 20261222009000 — a shared office device: who booked the appointment (2.148.0).
-- Applied to the live database on 22.12.2026 (via the MCP, with the owner's approval; verified read-only). Run as ONE script,
-- lock_timeout 5s. No statement that removes a row or an object; the rollback notes at the end are in words only.
--
-- Why (the owner's decision, 22.12.2026): a business may have an internal "office" account, signed in on the office's tablet,
-- with 'agenda' access ("יומן בלבד", 6000 / 6400 / 6600). Several people sit at it. Every new appointment booked from that
-- account must name who booked it; the appointment's history shows "נקבע ע״י אופיס (דנה)". For every other member nothing
-- changes.
--
-- What:
--   1. business_members.shared_desk boolean not null default false — "a shared device". Set by the super admin only, through
--      the server (/api/admin/businesses, service role). The browser has table privileges on business_members (the super
--      admin's policy), so b_business_members_shared_desk refuses any change of it from the browser (anon / authenticated) —
--      the super admin's browser session too: only the server sets it. Every existing member stays false.
--   2. appointments.booked_by_name text, null allowed: null, or trimmed, 1–40 characters, no line break or control character
--      (appointments_booked_by_name_check). Every existing appointment stays null.
--   3. b_appointment_booked_by (BEFORE INSERT OR UPDATE on appointments, function appointment_booked_by()):
--        INSERT — the caller (auth.uid()) is a member with shared_desk of the row's business: the name is required (after
--                 trimming spaces / tabs / line breaks at the ends; else 23514 "booked_by_name_required: …") and kept trimmed.
--                 Anyone else (a member without shared_desk, the server, the booking page — no auth.uid()): the name is set
--                 to null, whatever was sent — no made-up "booked by".
--        UPDATE — the name never changes (new := old's).
--      Named "b_…": after a_fill_business_id and a_location_fill (the business is known), next to b_appointment_staff, before
--      z_appointment_log (AFTER). No a_gate_caller needed: it reads only the caller's OWN membership (user_id = auth.uid()) in
--      the row's business, so its error says nothing about another business; the RLS of appointments still decides the row.
--   4. my_shared_desk() — is the current user shared_desk in the current business (current_business_id())? For the screen.
--   z_appointment_log (5700) is NOT replaced: the screen reads booked_by_name from the appointment itself.
-- Runs after 20261018005700 (z_appointment_log, b_appointment_staff) and 20261105006400 ('agenda'): it stops at the top
-- without them, changing nothing. Additions only and idempotent; no function replaced.
-- Tested on a local Postgres 16: tests/sql/shared-desk-booked-by.check.sql (rows of two businesses in place, the file run twice).
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. after 5700 and 6400 -----------------------------------------------------------------------------------------------------
do $$ begin
  if to_regclass('public.appointments') is null or to_regclass('public.business_members') is null
     or not exists (select 1 from pg_trigger where tgname = 'z_appointment_log' and tgrelid = 'public.appointments'::regclass)
     or not exists (select 1 from pg_constraint where conname = 'business_members_access_check'
                     and pg_get_constraintdef(oid) like '%agenda%') then
    raise exception 'migration 20261222009000 runs after 20261018005700 (the calendar) and 20261105006400 (agenda access) — run them first; nothing was changed';
  end if;
end $$;

-- ---- 1. business_members.shared_desk — the server only ------------------------------------------------------------------------
alter table public.business_members add column if not exists shared_desk boolean not null default false;

create or replace function public.business_members_shared_desk() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user in ('anon', 'authenticated') then
    if (tg_op = 'INSERT' and new.shared_desk)
       or (tg_op = 'UPDATE' and new.shared_desk is distinct from old.shared_desk) then
      raise exception 'shared_desk_server_only: a shared device is set by the super admin, through the server' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.business_members_shared_desk() from public, anon, authenticated;
create or replace trigger b_business_members_shared_desk before insert or update on public.business_members
  for each row execute function public.business_members_shared_desk();

-- ---- 2. appointments.booked_by_name --------------------------------------------------------------------------------------------
alter table public.appointments add column if not exists booked_by_name text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'appointments_booked_by_name_check' and conrelid = 'public.appointments'::regclass) then
    alter table public.appointments add constraint appointments_booked_by_name_check
      check (booked_by_name is null
             or (booked_by_name = btrim(booked_by_name)
                 and char_length(booked_by_name) between 1 and 40
                 and booked_by_name !~ '[[:cntrl:]\u2028\u2029\u0085]'));
  end if;
end $$;

-- ---- 3. who booked: required on a shared device, never anyone else's, never changed ---------------------------------------------
create or replace function public.appointment_booked_by() returns trigger
language plpgsql security definer set search_path = public as $$
declare n text;
begin
  if tg_op = 'UPDATE' then
    new.booked_by_name := old.booked_by_name;
    return new;
  end if;
  if auth.uid() is not null and exists (select 1 from public.business_members m
                                          where m.user_id = auth.uid() and m.business_id = new.business_id and m.shared_desk) then
    n := btrim(coalesce(new.booked_by_name, ''), E' \t\r\n\u00a0');
    if n = '' then
      raise exception 'booked_by_name_required: on a shared device, write who booked the appointment' using errcode = '23514';
    end if;
    new.booked_by_name := n;  -- longer than 40 or a line break inside: appointments_booked_by_name_check refuses it
  else
    new.booked_by_name := null;
  end if;
  return new;
end $$;
revoke execute on function public.appointment_booked_by() from public, anon, authenticated;
-- "b_": after a_fill_business_id / a_location_fill, before z_appointment_log (AFTER)
create or replace trigger b_appointment_booked_by before insert or update on public.appointments
  for each row execute function public.appointment_booked_by();

-- ---- 4. my_shared_desk() — for the screen --------------------------------------------------------------------------------------
create or replace function public.my_shared_desk() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select m.shared_desk from public.business_members m
                    where m.user_id = auth.uid() and m.business_id = public.current_business_id()), false);
$$;
revoke execute on function public.my_shared_desk() from public, anon;
grant execute on function public.my_shared_desk() to authenticated, service_role;

-- ---- rollback (by hand, only to undo it — "booked by" names are lost) -----------------------------------------------------------
--   In the SQL Editor, with Postgres's statements for removing objects: remove the triggers b_appointment_booked_by (on
--   appointments) and b_business_members_shared_desk (on business_members), then the functions appointment_booked_by(),
--   business_members_shared_desk() and my_shared_desk(), then the constraint appointments_booked_by_name_check, then the
--   columns appointments.booked_by_name and business_members.shared_desk. No other object or row was changed by this file.
--   (Turning a shared device off without removing anything: the server sets shared_desk = false for that member.)
