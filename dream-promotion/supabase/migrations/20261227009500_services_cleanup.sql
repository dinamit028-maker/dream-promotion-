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
--   4. Replaces appointment_package_giveback() of 20261226009300 (the punch cards; copied as it is there, one change).
--      Deleting a service sets appointments.service_id to null, which 9300's z_appointment_package_giveback read as "the
--      service was changed" — it gave back the punches of treatments already done and cancelled their client_sessions. Now:
--      service_id became null and the old service no longer exists (deleted) → not a change of the service, nothing is given
--      back. Every other cause works as before (cancelled, no-show, another client, another service — also clearing the
--      service while it still exists — and moved to after now). Re-running 9300 after this brings back the old one — then
--      run 9500 again.
--      Also, as before (9300's package_auto_punch takes only appointments with a service): an appointment of a deleted service
--      that was not punched yet (a future one, or one that ended and was not punched) will not punch any card — its
--      service_id is empty. A punch made before the deletion stays.
-- No row changes. New objects: the function appointment_service_length() and its trigger, and the policy; one function
-- replaced (appointment_package_giveback).
-- Runs after 20261227009410 (leads_owner_only) and 20261226009300 (the punch cards) — it stops at the top without them,
-- changing nothing.
-- ============================================================================================================================
set local lock_timeout = '5s';

do $$ begin
  if to_regprocedure('public.leads_owner_only(uuid)') is null
     or to_regclass('public.booking_services') is null or to_regclass('public.appointments') is null
     or not exists (select 1 from pg_attribute where attrelid = to_regclass('public.booking_services') and attname = 'business_id' and attnum > 0)
     or not exists (select 1 from pg_attribute where attrelid = to_regclass('public.appointments') and attname = 'business_id' and attnum > 0) then
    raise exception '9500: run migration 20261227009410 (leads_owner_only) first; nothing changed';
  end if;
  if to_regprocedure('public.appointment_package_giveback()') is null or to_regclass('public.client_package_uses') is null
     or not exists (select 1 from pg_attribute where attrelid = to_regclass('public.client_sessions') and attname = 'appointment_release' and attnum > 0) then
    raise exception '9500: run migration 20261226009300 (punch cards) first; nothing changed';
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

-- ---- 4. a deleted service does not give back the punches of its appointments ------------------------------------------------
-- replaces appointment_package_giveback() of 20261226009300 (copied from it as it is there, one change — the service branch);
-- the trigger z_appointment_package_giveback is the same as 9300's. Re-running 9300 after this brings back the old one —
-- then run 9500 again.
create or replace function public.appointment_package_giveback() returns trigger
language plpgsql security definer set search_path = public as $$
declare why text; rel text; ids uuid[];
begin
  if new.status is distinct from old.status and new.status = 'cancelled' then why := 'התור בוטל'; rel := 'cancelled';
  elsif new.status is distinct from old.status and new.status = 'no_show' then why := 'לא הגיע/ה'; rel := 'no_show';
  elsif new.lead_id is distinct from old.lead_id then why := 'הלקוח/ה בתור שונה'; rel := 'client';
  -- 9500: the service itself was deleted ("on delete set null" — its row is gone by now): not a change of the service; the
  -- treatment happened as booked, so nothing is given back (a cancel / another client / a move still are, below)
  elsif new.service_id is distinct from old.service_id
        and not (new.service_id is null and old.service_id is not null
                 and not exists (select 1 from public.booking_services bs where bs.id = old.service_id)) then
    why := 'השירות שונה'; rel := 'service';
  elsif new.start_at is distinct from old.start_at and new.start_at > now() then why := 'התור הוזז'; rel := 'moved';
  else
    if new.start_at is distinct from old.start_at then
      update public.client_sessions set at = new.start_at
       where appointment_id = new.id and cancelled_at is null and at is distinct from new.start_at;
    end if;
    return null;
  end if;
  if not exists (select 1 from public.client_sessions s where s.appointment_id = new.id and s.cancelled_at is null)
     and not exists (select 1 from public.client_package_uses u where u.appointment_id = new.id and u.returned_at is null) then
    return null;
  end if;
  perform set_config('dp.package_giveback', 'on', true);
  with s as (
    update public.client_sessions set cancelled_at = now(), cancel_reason = why, appointment_release = rel
     where appointment_id = new.id and cancelled_at is null
    returning id)
  select coalesce(array_agg(id), '{}') into ids from s;
  -- (4200's trigger has returned their deductions by now — at the end of the statement above)
  update public.client_package_uses set appointment_release = rel
   where appointment_id = new.id and session_id = any (ids) and returned_at is not null and appointment_release is null;
  -- a deduction still active: its session is gone (a purged client file) — returned here
  update public.client_package_uses
     set returned_at = now(), return_reason = left('הטיפול בוטל: ' || why, 300), appointment_release = rel
   where appointment_id = new.id and returned_at is null;
  perform set_config('dp.package_giveback', '', true);
  return null;
end $$;
revoke execute on function public.appointment_package_giveback() from public, anon, authenticated;
create or replace trigger z_appointment_package_giveback after update of status, start_at, service_id, lead_id on public.appointments
  for each row
  when (old.status is distinct from new.status or old.start_at is distinct from new.start_at
        or old.service_id is distinct from new.service_id or old.lead_id is distinct from new.lead_id)
  execute function public.appointment_package_giveback();

-- ============================================================================================================================
-- Rollback (by hand, in the SQL Editor):
--   remove the policy booking_services_owner_delete from public.booking_services;
--   remove the trigger b_appointment_service_length from public.appointments, then the function appointment_service_length();
--   appointment_package_giveback(): run section 7 of 20261226009300 again (the function and its trigger) — the old one back;
--   "no length" back: only after every service has a length again (set one for each service whose minutes is null) —
--   then booking_services.minutes set not null. Nothing else to undo.
-- ============================================================================================================================
