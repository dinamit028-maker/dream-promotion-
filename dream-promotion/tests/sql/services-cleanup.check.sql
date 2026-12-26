-- Booking services: "no length" and only the owner deletes (migration 20261227009500) on a real Postgres (tests/sql/run.sh).
-- Two businesses; every value made up (e-mails at example.test, phones 050-00000NN). One transaction, rolled back at its end.
-- Every check raises "CHECK FAILED: …".
\set ON_ERROR_STOP 1
set client_min_messages = warning;
begin;
create or replace function pg_temp.check(ok boolean, msg text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'CHECK FAILED: %', msg; end if; end $$;
create or replace function pg_temp.as_(uid text, r text default 'authenticated') returns void language plpgsql as $$
begin
  perform set_config('role', 'none', true);
  perform set_config('role', r, true);
  perform set_config('request.jwt.claim.sub', coalesce(uid, ''), true), set_config('request.jwt.claim.role', r, true),
          set_config('request.jwt.claims', '', true);
end $$;
create or replace function pg_temp.su() returns void language plpgsql as $$
begin perform set_config('role', 'none', true); perform set_config('request.jwt.claim.sub', '', true); end $$;
-- removes one service as the current role; returns how many rows went (0 — the row-level security kept it)
create or replace function pg_temp.rm(p uuid) returns int language plpgsql as $$
declare n int; begin delete from public.booking_services where id = p; get diagnostics n = row_count; return n; end $$;
create or replace function pg_temp.refused_with(q text, expect text, msg text) returns void language plpgsql as $$
begin
  execute q;
  raise exception 'CHECK FAILED: % (it was allowed)', msg;
exception when others then
  if sqlerrm like 'CHECK FAILED%' then raise; end if;
  if position(expect in sqlerrm) = 0 then raise exception 'CHECK FAILED: % (refused, but with "%")', msg, sqlerrm; end if;
end $$;
grant execute on function pg_temp.check(boolean, text), pg_temp.as_(text, text), pg_temp.su(), pg_temp.rm(uuid),
  pg_temp.refused_with(text, text, text) to authenticated, service_role;

\set A   '00000000-0000-0000-0000-00009500b001'
\set B   '00000000-0000-0000-0000-00009500b002'
\set OA  '00000000-0000-0000-0000-00009500a001'
\set ED  '00000000-0000-0000-0000-00009500a002'
\set CAL '00000000-0000-0000-0000-00009500a003'
\set KA  '00000000-0000-0000-0000-00009500a004'
\set VA  '00000000-0000-0000-0000-00009500a005'
\set OB  '00000000-0000-0000-0000-00009500a006'
\set AG  '00000000-0000-0000-0000-00009500a007'
\set S1  '00000000-0000-0000-0000-00009500d001'
\set S2  '00000000-0000-0000-0000-00009500d002'
\set S3  '00000000-0000-0000-0000-00009500d003'
\set SB  '00000000-0000-0000-0000-00009500d009'
\set AP1 '00000000-0000-0000-0000-00009500c001'
\set APB '00000000-0000-0000-0000-00009500c009'

insert into auth.users (id, email) values
  (:'OA', 'oa@svc-a.example.test'), (:'ED', 'ed@svc-a.example.test'), (:'CAL', 'cal@svc-a.example.test'),
  (:'KA', 'ka@svc-a.example.test'), (:'VA', 'va@svc-a.example.test'), (:'OB', 'ob@svc-b.example.test'),
  (:'AG', 'ag@svc-a.example.test');
insert into public.businesses (id, name, slug) values (:'A', 'Services A', 'sc-svc-a'), (:'B', 'Services B', 'sc-svc-b');
insert into public.business_members (business_id, user_id, role, access) values
  (:'A', :'OA', 'owner', 'full'), (:'A', :'ED', 'editor', 'full'), (:'A', :'CAL', 'editor', 'calendar'),
  (:'A', :'KA', 'editor', 'register'), (:'A', :'VA', 'viewer', 'full'), (:'A', :'AG', 'editor', 'agenda'),
  (:'B', :'OB', 'owner', 'full');
-- the rows of both businesses as they are before (every one with a length)
insert into public.booking_services (id, user_id, business_id, name, minutes, price, deposit, sort) values
  (:'S1', :'OA', :'A', 'לייזר', 30, 300, 50, 1), (:'S2', :'ED', :'A', 'פנים', 45, null, null, 2),
  (:'S3', :'CAL', :'A', 'ידיים', 20, null, null, 3), (:'SB', :'OB', :'B', 'גבות', 15, 80, null, 1);
insert into public.appointments (id, user_id, business_id, service_id, service_name, name, phone, start_at, end_at, source) values
  (:'AP1', :'OA', :'A', :'S1', 'לייזר', 'רותם', '0500000011', '2026-12-28 10:00 Asia/Jerusalem', '2026-12-28 10:30 Asia/Jerusalem', 'public'),
  (:'APB', :'OB', :'B', :'SB', 'גבות', 'שירה', '0500000012', '2026-12-28 10:00 Asia/Jerusalem', '2026-12-28 10:15 Asia/Jerusalem', 'manual');
create temp table before_rows on commit drop as
  select s.*::text as row from public.booking_services s where s.id in (:'S1', :'S2', :'S3', :'SB')
  union all select a.*::text from public.appointments a where a.id in (:'AP1', :'APB');
grant select on before_rows to authenticated, service_role;

-- the migration twice more, on these rows: nothing changes, one policy, one trigger
\i supabase/migrations/20261227009500_services_cleanup.sql
\i supabase/migrations/20261227009500_services_cleanup.sql
select pg_temp.check((select count(*) from before_rows) = 6
                 and not exists (select row from before_rows except
                                 (select s.*::text from public.booking_services s where s.id in (:'S1', :'S2', :'S3', :'SB')
                                  union all select a.*::text from public.appointments a where a.id in (:'AP1', :'APB'))),
  'run twice: every row of both businesses as it was');
select pg_temp.check((select count(*) from pg_policies where schemaname = 'public' and tablename = 'booking_services'
                       and policyname = 'booking_services_owner_delete' and permissive = 'RESTRICTIVE' and cmd = 'DELETE'
                       and roles = '{authenticated}') = 1, 'the policy: one, restrictive, for removing only, to authenticated');
select pg_temp.check((select count(*) from pg_trigger where tgrelid = 'public.appointments'::regclass
                       and tgname = 'b_appointment_service_length' and not tgisinternal) = 1, 'one trigger');
select pg_temp.check((select column_default = '30' and is_nullable = 'YES' from information_schema.columns
                       where table_schema = 'public' and table_name = 'booking_services' and column_name = 'minutes'),
  'minutes: may be empty, the default still 30');

-- ---- 1. the length: empty allowed, 5..480 still --------------------------------------------------------------------------------
select pg_temp.as_(:'OA');
insert into public.booking_services (id, user_id, business_id, name, minutes) values
  ('00000000-0000-0000-0000-00009500d010', :'OA', :'A', 'ייעוץ', null);
update public.booking_services set minutes = null where id = :'S2';
select pg_temp.check((select minutes is null from public.booking_services where id = '00000000-0000-0000-0000-00009500d010')
                 and (select minutes is null from public.booking_services where id = :'S2'), 'the owner: a service without a length, new and changed');
insert into public.booking_services (id, user_id, business_id, name) values ('00000000-0000-0000-0000-00009500d011', :'OA', :'A', 'בלי משך שנשלח');
select pg_temp.check((select minutes = 30 from public.booking_services where id = '00000000-0000-0000-0000-00009500d011'),
  'an old screen that sends no length: 30, as before');
select pg_temp.refused_with(format($q$insert into public.booking_services (user_id, business_id, name, minutes) values (%L, %L, 'קצר', 4)$q$, :'OA', :'A'),
  'booking_services_minutes_check', '4 minutes — refused');
select pg_temp.refused_with(format($q$insert into public.booking_services (user_id, business_id, name, minutes) values (%L, %L, 'ארוך', 481)$q$, :'OA', :'A'),
  'booking_services_minutes_check', '481 minutes — refused');
select pg_temp.refused_with(format($q$update public.booking_services set minutes = 4 where id = %L$q$, :'S1'), 'booking_services_minutes_check', 'an update to 4 — refused');
-- a calendar member: a length may be empty too (no money rule touched)
select pg_temp.as_(:'CAL');
update public.booking_services set minutes = null where id = :'S3';
select pg_temp.check((select minutes is null and price is null from public.booking_services where id = :'S3'), 'a calendar member: no length');
select pg_temp.su();
update public.booking_services set minutes = 20 where id = :'S3';

-- ---- 2. the public page never books a service without a length ----------------------------------------------------------------
select pg_temp.as_(null, 'service_role');
select pg_temp.refused_with(format($q$insert into public.appointments (user_id, business_id, service_id, service_name, name, phone, start_at, end_at, source)
  values (%L, %L, %L, 'פנים', 'מאיה', '0500000013', '2026-12-29 10:00 Asia/Jerusalem', '2026-12-29 10:30 Asia/Jerusalem', 'public')$q$, :'OA', :'A', :'S2'),
  'service_no_length', 'the public page: a service without a length — refused');
select pg_temp.refused_with(format($q$insert into public.appointments (user_id, business_id, service_id, service_name, name, phone, start_at, end_at, source)
  values (%L, %L, %L, 'פנים', 'מאיה', '0500000013', '2026-12-29 10:00 Asia/Jerusalem', '2026-12-29 10:00 Asia/Jerusalem', 'public')$q$, :'OA', :'A', :'S2'),
  'service_no_length', 'the public page: even with end = start (the server''s null × minutes) — our code, not the check');
insert into public.appointments (user_id, business_id, service_id, service_name, name, phone, start_at, end_at, source)
  values (:'OA', :'A', :'S1', 'לייזר', 'עדי', '0500000014', '2026-12-29 11:00 Asia/Jerusalem', '2026-12-29 11:30 Asia/Jerusalem', 'public');
select pg_temp.check(exists (select 1 from public.appointments where business_id = :'A' and name = 'עדי' and source = 'public'), 'the public page: a service with a length — booked as before');
-- the dashboard books a service without a length (the length chosen there)
insert into public.appointments (user_id, business_id, service_id, service_name, name, phone, start_at, end_at, source)
  values (:'OA', :'A', :'S2', 'פנים', 'טל', '0500000015', '2026-12-29 12:00 Asia/Jerusalem', '2026-12-29 12:50 Asia/Jerusalem', 'manual');
select pg_temp.check(exists (select 1 from public.appointments where business_id = :'A' and name = 'טל' and end_at - start_at = interval '50 minutes'), 'the dashboard: a service without a length — booked, with the length chosen');
select pg_temp.as_(:'ED');
insert into public.appointments (user_id, business_id, service_id, service_name, name, phone, start_at, end_at)
  values (:'ED', :'A', :'S2', 'פנים', 'גלית', '0500000016', '2026-12-29 13:00 Asia/Jerusalem', '2026-12-29 13:20 Asia/Jerusalem');
select pg_temp.check(exists (select 1 from public.appointments where business_id = :'A' and name = 'גלית' and source = 'manual'), 'an editor in the dashboard (source manual by default) — booked');
-- an older appointment of the service (made before it lost its length) is not touched by later updates
select pg_temp.su();
update public.appointments set note = 'עודכן' where id = :'AP1';
update public.booking_services set minutes = null where id = :'S1';
update public.appointments set note = 'עודכן שוב' where id = :'AP1';
select pg_temp.check((select note = 'עודכן שוב' from public.appointments where id = :'AP1'), 'an existing public appointment still updates');
update public.booking_services set minutes = 30 where id = :'S1';

-- ---- 3. only the owner deletes ---------------------------------------------------------------------------------------------------
select pg_temp.as_(:'ED');
select pg_temp.check((select count(*) from public.booking_services where id = :'S2') = 1, 'the editor sees the service');
select pg_temp.check(pg_temp.rm(:'S2') = 0, 'a full editor does not delete (her own neither)');
select pg_temp.check(pg_temp.rm(:'S1') = 0, 'nor the owner''s');
select pg_temp.as_(:'CAL');
select pg_temp.check(pg_temp.rm(:'S3') = 0, 'a calendar member does not (her own neither)');
select pg_temp.as_(:'AG');
select pg_temp.check(pg_temp.rm(:'S3') = 0, 'an agenda member does not');
select pg_temp.as_(:'KA');
select pg_temp.check(pg_temp.rm(:'S1') = 0, 'a cashier does not');
select pg_temp.as_(:'VA');
select pg_temp.check(pg_temp.rm(:'S1') = 0, 'a viewer does not');
select pg_temp.as_(:'OB');
select pg_temp.check(pg_temp.rm(:'S1') = 0, 'another business''s owner does not');
select pg_temp.su();
select pg_temp.check((select count(*) from public.booking_services where id in (:'S1', :'S2', :'S3', :'SB')) = 4, 'every service still there');
-- an owner row without full access is not the owner here
update public.business_members set access = 'calendar' where business_id = :'A' and user_id = :'OA';
select pg_temp.as_(:'OA');
select pg_temp.check(pg_temp.rm(:'S1') = 0, 'an owner row without full access — refused');
select pg_temp.su();
update public.business_members set access = 'full' where business_id = :'A' and user_id = :'OA';
-- the owner deletes (one an editor created too); the appointments keep the service's name
select pg_temp.as_(:'OA');
select pg_temp.check(pg_temp.rm(:'S1') = 1, 'the owner deletes her service (it has appointments)');
select pg_temp.check(pg_temp.rm(:'S2') = 1, 'the owner deletes a service an editor created');
select pg_temp.check(pg_temp.rm(:'SB') = 0, 'never another business''s service');
select pg_temp.as_(:'OB');
select pg_temp.check(pg_temp.rm(:'SB') = 1, 'B''s owner deletes B''s');
select pg_temp.su();
select pg_temp.check((select service_id is null and service_name = 'לייזר' and name = 'רותם' from public.appointments where id = :'AP1')
                 and (select service_id is null and service_name = 'גבות' from public.appointments where id = :'APB')
                 and (select count(*) from public.appointments where business_id = :'A' and service_name = 'פנים' and service_id is null) = 2,
  'deleted: every appointment keeps the service''s name (service_id empty)');
-- the server (service_role) is not affected
select pg_temp.as_(null, 'service_role');
select pg_temp.check(pg_temp.rm(:'S3') = 1, 'the server deletes (it checks the owner itself)');

-- ---- 4. the punch cards (9300): a deleted service gives nothing back; every other cause still does --------------------------------
\set C   '00000000-0000-0000-0000-00009500b003'
\set OC  '00000000-0000-0000-0000-00009500a008'
\set LC  '00000000-0000-0000-0000-00009500f101'
\set SC1 '00000000-0000-0000-0000-00009500d101'
\set SC2 '00000000-0000-0000-0000-00009500d102'
\set PC  '00000000-0000-0000-0000-00009500e101'
\set AC1 '00000000-0000-0000-0000-00009500c101'
\set AC2 '00000000-0000-0000-0000-00009500c102'
\set AC3 '00000000-0000-0000-0000-00009500c103'
\set AC4 '00000000-0000-0000-0000-00009500c104'
select pg_temp.su();
insert into auth.users (id, email) values (:'OC', 'oc@svc-c.example.test');
insert into public.businesses (id, name, slug) values (:'C', 'Services C', 'sc-svc-c');
insert into public.business_members (business_id, user_id, role, access) values (:'C', :'OC', 'owner', 'full');
update public.profiles set current_business_id = :'C' where id = :'OC';
insert into public.leads (id, user_id, business_id, name, phone) values (:'LC', :'OC', :'C', 'נועה', '0500000031');
insert into public.booking_services (id, user_id, business_id, name, minutes) values
  (:'SC1', :'OC', :'C', 'לייזר', 30), (:'SC2', :'OC', :'C', 'פנים', 30);
select pg_temp.as_(null, 'service_role');
select public.client_package_record_as(:'OC', :'C', :'PC', :'LC', 'סדרה', 10, array[:'SC1', :'SC2']::uuid[], null, '', null);
select pg_temp.su();
set local session_replication_role = replica;
update public.client_packages set services_set_at = now() - interval '3 days',
  services_added = jsonb_build_object(:'SC1', now() - interval '3 days', :'SC2', now() - interval '3 days') where id = :'PC';
set local session_replication_role = origin;
-- three finished appointments (AC1, AC2 of SC1; AC3 of SC2), punched; AC4 of SC1 is still ahead
insert into public.appointments (id, user_id, business_id, lead_id, service_id, service_name, name, start_at, end_at, status) values
  (:'AC1', :'OC', :'C', :'LC', :'SC1', 'לייזר', 'נועה', now() - interval '30 hours', now() - interval '29 hours', 'done'),
  (:'AC2', :'OC', :'C', :'LC', :'SC1', 'לייזר', 'נועה', now() - interval '6 hours', now() - interval '5 hours', 'done'),
  (:'AC3', :'OC', :'C', :'LC', :'SC2', 'פנים', 'נועה', now() - interval '3 hours', now() - interval '2 hours', 'done'),
  (:'AC4', :'OC', :'C', :'LC', :'SC1', 'לייזר', 'נועה', now() + interval '1 day', now() + interval '1 day 30 minutes', 'booked');
select public.package_auto_punch();
select pg_temp.check((select count(*) from public.client_package_uses where package_id = :'PC' and returned_at is null) = 3, 'cards: three punched');
-- clearing the service of an appointment while the service exists — still "the service was changed": given back
update public.appointments set service_id = null where id = :'AC3';
select pg_temp.check((select returned_at is not null and appointment_release = 'service' from public.client_package_uses where appointment_id = :'AC3')
                 and (select cancelled_at is not null and appointment_release = 'service' from public.client_sessions where appointment_id = :'AC3'),
  'cards: the service cleared while it exists — given back as before');
-- the owner deletes SC1 (in the browser, under RLS): the punches of AC1, AC2 stay, their sessions stay active
select pg_temp.as_(:'OC');
select pg_temp.check(pg_temp.rm(:'SC1') = 1, 'cards: the owner deletes the service');
select pg_temp.su();
select pg_temp.check((select count(*) from public.appointments where id in (:'AC1', :'AC2', :'AC4') and service_id is null and service_name = 'לייזר') = 3,
  'cards: the appointments lost the service id, kept the name');
select pg_temp.check((select count(*) from public.client_package_uses where appointment_id in (:'AC1', :'AC2') and returned_at is null and appointment_release is null) = 2
                 and (select count(*) from public.client_sessions where appointment_id in (:'AC1', :'AC2') and cancelled_at is null) = 2,
  'cards: a deleted service — the treatments done stay punched, their sessions active');
-- other causes after the deletion still give back: cancelling AC2
update public.appointments set status = 'cancelled' where id = :'AC2';
select pg_temp.check((select returned_at is not null and appointment_release = 'cancelled' from public.client_package_uses where appointment_id = :'AC2'),
  'cards: cancelling after the deletion — given back as before');
-- a time corrected inside the past (AC1): no give-back, the session follows
update public.appointments set start_at = start_at - interval '10 minutes' where id = :'AC1';
select pg_temp.check((select returned_at is null from public.client_package_uses where appointment_id = :'AC1')
                 and (select s.at = a.start_at from public.client_sessions s join public.appointments a on a.id = s.appointment_id where s.appointment_id = :'AC1'),
  'cards: a time corrected in the past — still punched, the session''s time follows');
-- the appointment ahead of the deleted service, once over, punches no card (no service any more)
update public.appointments set start_at = now() - interval '2 hours', end_at = now() - interval '90 minutes', status = 'done' where id = :'AC4';
select public.package_auto_punch();
select pg_temp.check(not exists (select 1 from public.client_package_uses where appointment_id = :'AC4'),
  'cards: an appointment of a deleted service that was not punched — punches no card');
select pg_temp.su();
rollback;
