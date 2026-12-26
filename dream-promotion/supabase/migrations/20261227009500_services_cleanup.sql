-- ============================================================================================================================
-- Migration 20261227009500 — booking services: "no length" and only the owner deletes (the owner's decisions, 26.12.2026).
-- Prepared only: NOT applied to the live database (needs the owner's approval). The words "drop" (drop not null) and "delete"
-- (the policy's command) are in it — run it in the SQL Editor, as ONE script; not through the MCP.
-- Tested on a local Postgres 16: tests/sql/services-cleanup.check.sql (rows of two businesses, the file run twice).
--
-- What:
--   1. booking_services.minutes may be NULL = "ללא משך" (the length is chosen when the appointment is booked). The old check
--      (booking_services_minutes_check: 5..480) stays and still holds for every length that is given (NULL passes it); the
--      default stays 30 (an old screen that sends no length still gets 30). No existing row changes.
--      No database function reads booking_services.minutes (checked in every migration up to 9410: the deposit link —
--      paylink of 4300/7100 — reads deposit and name; package cards 9300 read id / business_id; the practitioner ledger
--      9400 reads name; appointment_deposits, the calendar and sf_* functions do not read it), so nothing is replaced.
--      The public booking page computes the end time in the server (src/app/api/book/[slug]) — the database's last word:
--   2. b_appointment_service_length (BEFORE INSERT on appointments, new): an appointment from the public page
--      (source = 'public') of a service of the same business that has no length is refused — 22023 'service_no_length'.
--      Appointments made in the dashboard (source = 'manual') are not affected. Security invoker (it reads the caller's own
--      business's service, under its row-level security; the server — service_role — reads it as is).
--   3. booking_services_owner_delete: a RESTRICTIVE policy, for delete, to authenticated — the row's business is one where
--      the signed-in user is a member with role 'owner' and access 'full' (leads_owner_only(business_id) of 9410). It narrows
--      what the existing policies allow: an editor (even with full access), a calendar / agenda member, a cashier, a viewer —
--      refused (0 rows, no error). The server (service_role) is not affected. A deleted service's appointments keep their
--      service_name (appointments.service_id is "on delete set null"; service_name is a column of its own).
-- No row changes; no function replaced (two new objects: the function appointment_service_length() and its trigger, and the
-- policy).
-- Runs after 20261227009410 (leads_owner_only) — it stops at the top without it, changing nothing.
-- ============================================================================================================================
set local lock_timeout = '5s';

do $$ begin
  if to_regprocedure('public.leads_owner_only(uuid)') is null
     or to_regclass('public.booking_services') is null or to_regclass('public.appointments') is null
     or not exists (select 1 from pg_attribute where attrelid = to_regclass('public.booking_services') and attname = 'business_id' and attnum > 0)
     or not exists (select 1 from pg_attribute where attrelid = to_regclass('public.appointments') and attname = 'business_id' and attnum > 0) then
    raise exception '9500: run migration 20261227009410 (leads_owner_only) first; nothing changed';
  end if;
end $$;

-- ---- 1. a service may have no length ------------------------------------------------------------------------------------------
alter table public.booking_services alter column minutes drop not null;
comment on column public.booking_services.minutes is
  'the default length in minutes, 5..480; NULL = no length ("ללא משך") — chosen when the appointment is booked; the public page never books it (9500)';

-- ---- 2. the public page never books a service without a length -----------------------------------------------------------------
create or replace function public.appointment_service_length() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.source = 'public' and new.service_id is not null
     and exists (select 1 from public.booking_services s
                  where s.id = new.service_id and s.business_id = new.business_id and s.minutes is null) then
    raise exception 'service_no_length' using errcode = '22023',
      hint = 'a service without a length is booked only in the dashboard, where the length is chosen';
  end if;
  return new;
end $$;
revoke execute on function public.appointment_service_length() from public, anon;
create or replace trigger b_appointment_service_length before insert on public.appointments
  for each row execute function public.appointment_service_length();

-- ---- 3. only the owner deletes a service -----------------------------------------------------------------------------------------
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'booking_services' and policyname = 'booking_services_owner_delete') then
    alter policy booking_services_owner_delete on public.booking_services using (public.leads_owner_only(business_id));
  else
    create policy booking_services_owner_delete on public.booking_services as restrictive for delete to authenticated
      using (public.leads_owner_only(business_id));
  end if;
end $$;

-- ============================================================================================================================
-- Rollback (by hand, in the SQL Editor):
--   remove the policy booking_services_owner_delete from public.booking_services;
--   remove the trigger b_appointment_service_length from public.appointments, then the function appointment_service_length();
--   "no length" back: only after every service has a length again (set one for each service whose minutes is null) —
--   then booking_services.minutes set not null. Nothing else to undo.
-- ============================================================================================================================
