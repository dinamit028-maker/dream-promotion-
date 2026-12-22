-- A shared office device: who booked the appointment (2.148, migration 20261222009000) on a real Postgres (tests/sql/run.sh).
--   "Clinic" A: owner a1, the office tablet a2 (agenda, shared_desk — set by the server), Karin a3 (agenda, a person of her own).
--   "Salon" B: owner b1. The super admin s1 (a member of neither).
--   Appointments of both businesses are in place before the checks; the migration is run again at the end and they stay the same.
-- Demo data only: phones 050-00000NN, emails at example.test.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function pg_temp.check(ok boolean, msg text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'CHECK FAILED: %', msg; end if; end $$;
create or replace function pg_temp.as_user(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, true), set_config('request.jwt.claim.role', 'authenticated', true);
$$;
-- runs a statement, returns the sqlstate and the message it failed with ('' = it went through)
create or replace function pg_temp.err(stmt text) returns text language plpgsql as $$
begin
  execute stmt;
  return '';
exception when others then return sqlstate || ' ' || sqlerrm;
end $$;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000900a1', 'owner-a@clinic-90.example.test'),
  ('00000000-0000-0000-0000-0000000900a2', 'office@clinic-90.example.test'),
  ('00000000-0000-0000-0000-0000000900a3', 'karin@clinic-90.example.test'),
  ('00000000-0000-0000-0000-0000000900b1', 'owner-b@salon-90.example.test'),
  ('00000000-0000-0000-0000-0000000900f1', 'admin@dream-90.example.test');
update public.profiles set is_super_admin = true where id = '00000000-0000-0000-0000-0000000900f1';
insert into public.businesses (id, name, slug) values
  ('00000000-0000-0000-0000-00000090b00a', 'Clinic', 'clinic-90'), ('00000000-0000-0000-0000-00000090b00b', 'Salon', 'salon-90');
insert into public.business_members (business_id, user_id, role, access) values
  ('00000000-0000-0000-0000-00000090b00a', '00000000-0000-0000-0000-0000000900a1', 'owner', 'full'),
  ('00000000-0000-0000-0000-00000090b00a', '00000000-0000-0000-0000-0000000900a2', 'editor', 'agenda'),
  ('00000000-0000-0000-0000-00000090b00a', '00000000-0000-0000-0000-0000000900a3', 'editor', 'agenda'),
  ('00000000-0000-0000-0000-00000090b00b', '00000000-0000-0000-0000-0000000900b1', 'owner', 'full');

-- appointments of both businesses, in place before anything (written by the server, as the booking page)
insert into public.appointments (id, user_id, business_id, name, phone, start_at, end_at) values
  ('00000000-0000-0000-0000-00000090e0a1', '00000000-0000-0000-0000-0000000900a1', '00000000-0000-0000-0000-00000090b00a', 'מרים', '0500000001', '2031-03-02 09:00+02', '2031-03-02 10:00+02'),
  ('00000000-0000-0000-0000-00000090e0a2', '00000000-0000-0000-0000-0000000900a1', '00000000-0000-0000-0000-00000090b00a', 'שרה', '0500000002', '2031-03-02 11:00+02', '2031-03-02 12:00+02'),
  ('00000000-0000-0000-0000-00000090e0b1', '00000000-0000-0000-0000-0000000900b1', '00000000-0000-0000-0000-00000090b00b', 'רחל', '0500000003', '2031-03-02 09:00+02', '2031-03-02 10:00+02');
select pg_temp.check((select count(*) from public.appointments where business_id in ('00000000-0000-0000-0000-00000090b00a', '00000000-0000-0000-0000-00000090b00b') and booked_by_name is null) = 3, 'existing appointments: no "booked by"');
select pg_temp.check((select count(*) from public.business_members where shared_desk) = 0, 'every member: not a shared device by default');

-- the server (service role — no user) marks the office tablet
update public.business_members set shared_desk = true
 where business_id = '00000000-0000-0000-0000-00000090b00a' and user_id = '00000000-0000-0000-0000-0000000900a2';
select pg_temp.check((select shared_desk from public.business_members where user_id = '00000000-0000-0000-0000-0000000900a2'), 'the server sets shared_desk');

create temp table before_rows as
  select id, md5(row(a.id, a.user_id, a.service_id, a.lead_id, a.service_name, a.name, a.phone, a.email, a.note, a.start_at, a.end_at,
                     a.status, a.source, a.created_at, a.business_id, a.location_id, a.staff_id, a.booked_by_name)::text) h
    from public.appointments a where business_id in ('00000000-0000-0000-0000-00000090b00a', '00000000-0000-0000-0000-00000090b00b');
grant select on before_rows to authenticated;

-- ---- the office tablet: a name is required, kept trimmed -----------------------------------------------------------------------
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000900a2');
select pg_temp.check(public.my_shared_desk(), 'my_shared_desk(): the office tablet');
select pg_temp.check(pg_temp.err($q$insert into public.appointments (user_id, business_id, name, start_at, end_at)
  values (auth.uid(), '00000000-0000-0000-0000-00000090b00a', 'נועה', '2031-03-03 09:00+02', '2031-03-03 10:00+02')$q$)
  like '23514 booked_by_name_required%', 'no name — refused (23514, booked_by_name_required)');
select pg_temp.check(pg_temp.err($q$insert into public.appointments (user_id, business_id, name, start_at, end_at, booked_by_name)
  values (auth.uid(), '00000000-0000-0000-0000-00000090b00a', 'נועה', '2031-03-03 09:00+02', '2031-03-03 10:00+02', E'  \t ')$q$)
  like '23514 booked_by_name_required%', 'only spaces — refused');
select pg_temp.check(pg_temp.err($q$insert into public.appointments (user_id, business_id, name, start_at, end_at, booked_by_name)
  values (auth.uid(), '00000000-0000-0000-0000-00000090b00a', 'נועה', '2031-03-03 09:00+02', '2031-03-03 10:00+02', repeat('א', 41))$q$)
  like '23514 %appointments_booked_by_name_check%', 'longer than 40 — refused (the check)');
select pg_temp.check(pg_temp.err($q$insert into public.appointments (user_id, business_id, name, start_at, end_at, booked_by_name)
  values (auth.uid(), '00000000-0000-0000-0000-00000090b00a', 'נועה', '2031-03-03 09:00+02', '2031-03-03 10:00+02', E'דנה\nכהן')$q$)
  like '23514 %appointments_booked_by_name_check%', 'a line break inside — refused');
select pg_temp.check(pg_temp.err($q$insert into public.appointments (user_id, business_id, name, start_at, end_at, booked_by_name)
  values (auth.uid(), '00000000-0000-0000-0000-00000090b00b', 'נועה', '2031-03-03 09:00+02', '2031-03-03 10:00+02', null)$q$)
  like '42501 %', 'another business — the RLS refuses (42501), never "name required"');
insert into public.appointments (id, user_id, business_id, name, start_at, end_at, booked_by_name)
  values ('00000000-0000-0000-0000-00000090e0a3', auth.uid(), '00000000-0000-0000-0000-00000090b00a', 'נועה',
          '2031-03-03 09:00+02', '2031-03-03 10:00+02', E'  דנה \n');
insert into public.appointments (id, user_id, business_id, name, start_at, end_at, booked_by_name)
  values ('00000000-0000-0000-0000-00000090e0a4', auth.uid(), '00000000-0000-0000-0000-00000090b00a', 'ליאת',
          '2031-03-03 11:00+02', '2031-03-03 12:00+02', repeat('ב', 40));
select pg_temp.check((select booked_by_name from public.appointments where id = '00000000-0000-0000-0000-00000090e0a3') = 'דנה', 'with a name — kept, trimmed');
select pg_temp.check((select char_length(booked_by_name) from public.appointments where id = '00000000-0000-0000-0000-00000090e0a4') = 40, '40 characters — kept');
-- an update never changes it: the name sent, a move, a status
update public.appointments set booked_by_name = 'מישהי אחרת' where id = '00000000-0000-0000-0000-00000090e0a3';
update public.appointments set start_at = start_at + interval '4 hours', end_at = end_at + interval '4 hours', booked_by_name = null
 where id = '00000000-0000-0000-0000-00000090e0a3';
update public.appointments set status = 'cancelled' where id = '00000000-0000-0000-0000-00000090e0a4';
select pg_temp.check((select booked_by_name from public.appointments where id = '00000000-0000-0000-0000-00000090e0a3') = 'דנה', 'update: the name stays');
select pg_temp.check((select start_at from public.appointments where id = '00000000-0000-0000-0000-00000090e0a3') = '2031-03-03 13:00+02', 'update: the move itself went through');
select pg_temp.check((select status from public.appointments where id = '00000000-0000-0000-0000-00000090e0a4') = 'cancelled'
                     and (select char_length(booked_by_name) from public.appointments where id = '00000000-0000-0000-0000-00000090e0a4') = 40, 'update of the status: the name stays');
-- an existing appointment gets no name by an update
update public.appointments set booked_by_name = 'דנה' where id = '00000000-0000-0000-0000-00000090e0a1';
select pg_temp.check((select booked_by_name from public.appointments where id = '00000000-0000-0000-0000-00000090e0a1') is null, 'update of an old appointment: still no name');
-- the tablet cannot turn shared_desk off for itself (its own row: the RLS shows / changes nothing)
update public.business_members set shared_desk = false where user_id = auth.uid();
commit;
reset role;
select pg_temp.check((select shared_desk from public.business_members where user_id = '00000000-0000-0000-0000-0000000900a2'), 'the tablet did not change its own shared_desk');
select pg_temp.check((select string_agg(kind, ',' order by at, id) from public.appointment_events where appointment_id = '00000000-0000-0000-0000-00000090e0a3') = 'created,moved',
  'the history (z_appointment_log) as before: created, moved — no row for the name');

-- ---- a member who is not a shared device: a name sent is dropped ---------------------------------------------------------------
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000900a3');
select pg_temp.check(not public.my_shared_desk(), 'my_shared_desk(): Karin — no');
insert into public.appointments (id, user_id, business_id, name, start_at, end_at, booked_by_name)
  values ('00000000-0000-0000-0000-00000090e0a5', auth.uid(), '00000000-0000-0000-0000-00000090b00a', 'אורית',
          '2031-03-04 09:00+02', '2031-03-04 10:00+02', 'דנה');
insert into public.appointments (id, user_id, business_id, name, start_at, end_at)
  values ('00000000-0000-0000-0000-00000090e0a6', auth.uid(), '00000000-0000-0000-0000-00000090b00a', 'גלית',
          '2031-03-04 11:00+02', '2031-03-04 12:00+02');
select pg_temp.check((select booked_by_name from public.appointments where id = '00000000-0000-0000-0000-00000090e0a5') is null, 'Karin: a name sent — null (no made-up "booked by")');
select pg_temp.check((select booked_by_name from public.appointments where id = '00000000-0000-0000-0000-00000090e0a6') is null, 'Karin: no name — as before');
-- a 41-character name of a member who is not a shared device: dropped, not refused
select pg_temp.check(pg_temp.err($q$insert into public.appointments (user_id, business_id, name, start_at, end_at, booked_by_name)
  values (auth.uid(), '00000000-0000-0000-0000-00000090b00a', 'תמר', '2031-03-04 13:00+02', '2031-03-04 14:00+02', repeat('א', 41))$q$) = '',
  'Karin: whatever was sent, the appointment is booked as before');
select pg_temp.check(pg_temp.err($q$update public.business_members set shared_desk = true where user_id = auth.uid()$q$) = ''
  and not public.my_shared_desk(), 'Karin cannot make herself a shared device');
commit;

begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000900a1');
select pg_temp.check(not public.my_shared_desk(), 'my_shared_desk(): the owner — no');
insert into public.appointments (id, user_id, business_id, name, start_at, end_at, booked_by_name)
  values ('00000000-0000-0000-0000-00000090e0a7', auth.uid(), '00000000-0000-0000-0000-00000090b00a', 'יעל',
          '2031-03-05 09:00+02', '2031-03-05 10:00+02', 'אופיס');
select pg_temp.check((select booked_by_name from public.appointments where id = '00000000-0000-0000-0000-00000090e0a7') is null, 'the owner: a name sent — null');
commit;

-- ---- the server / the booking page (no user): booked as before, never a name -----------------------------------------------------
reset role;
select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', '', false);
insert into public.appointments (id, user_id, business_id, name, phone, source, start_at, end_at)
  values ('00000000-0000-0000-0000-00000090e0b2', '00000000-0000-0000-0000-0000000900b1', '00000000-0000-0000-0000-00000090b00b', 'חנה', '0500000004', 'public',
          '2031-03-05 09:00+02', '2031-03-05 10:00+02');
insert into public.appointments (id, user_id, business_id, name, phone, source, start_at, end_at, booked_by_name)
  values ('00000000-0000-0000-0000-00000090e0a8', '00000000-0000-0000-0000-0000000900a2', '00000000-0000-0000-0000-00000090b00a', 'דורית', '0500000005', 'public',
          '2031-03-06 09:00+02', '2031-03-06 10:00+02', 'דנה');
select pg_temp.check((select count(*) from public.appointments where id in ('00000000-0000-0000-0000-00000090e0b2', '00000000-0000-0000-0000-00000090e0a8') and booked_by_name is null) = 2,
  'the server: booked without a user, the name null even with the tablet''s user_id');
update public.appointments set booked_by_name = 'שינוי' where id = '00000000-0000-0000-0000-00000090e0a3';
select pg_temp.check((select booked_by_name from public.appointments where id = '00000000-0000-0000-0000-00000090e0a3') = 'דנה', 'the server: an update does not change it either');

-- ---- shared_desk from the browser: never, even the super admin's session -----------------------------------------------------------
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000900f1');
select pg_temp.check(pg_temp.err($q$update public.business_members set shared_desk = true where user_id = '00000000-0000-0000-0000-0000000900a3'$q$)
  like '42501 shared_desk_server_only%', 'the super admin''s browser: shared_desk refused (42501)');
select pg_temp.check(pg_temp.err($q$insert into public.business_members (business_id, user_id, role, access, shared_desk)
  values ('00000000-0000-0000-0000-00000090b00b', '00000000-0000-0000-0000-0000000900a3', 'editor', 'agenda', true)$q$)
  like '42501 shared_desk_server_only%', 'the super admin''s browser: a new member with shared_desk refused');
update public.business_members set access = 'calendar' where user_id = '00000000-0000-0000-0000-0000000900a3';
select pg_temp.check((select access from public.business_members where user_id = '00000000-0000-0000-0000-0000000900a3') = 'calendar', 'the super admin''s browser: other columns as before');
update public.business_members set access = 'agenda' where user_id = '00000000-0000-0000-0000-0000000900a3';
select pg_temp.check(not public.my_shared_desk(), 'my_shared_desk(): the super admin, a member of neither — no');
commit;

begin;
set local role anon;
select pg_temp.check(pg_temp.err('select public.my_shared_desk()') like '42501 %', 'anon cannot run my_shared_desk()');
commit;

-- ---- the file again: no row changes ------------------------------------------------------------------------------------------------
reset role;
\i supabase/migrations/20261222009000_shared_desk_booked_by.sql
\i supabase/migrations/20261222009000_shared_desk_booked_by.sql
select pg_temp.check(not exists (
  select 1 from before_rows b left join public.appointments a on a.id = b.id
   where b.h is distinct from md5(row(a.id, a.user_id, a.service_id, a.lead_id, a.service_name, a.name, a.phone, a.email, a.note, a.start_at, a.end_at,
                                      a.status, a.source, a.created_at, a.business_id, a.location_id, a.staff_id, a.booked_by_name)::text)
), 'run twice: the appointments in place are the same');
select pg_temp.check((select booked_by_name from public.appointments where id = '00000000-0000-0000-0000-00000090e0a3') = 'דנה', 'run twice: the name stays');
select pg_temp.check((select shared_desk from public.business_members where user_id = '00000000-0000-0000-0000-0000000900a2')
  and (select count(*) from public.business_members where shared_desk) = 1, 'run twice: shared_desk stays, only the tablet');
select pg_temp.check((select count(*) from pg_trigger where tgrelid = 'public.appointments'::regclass and tgname = 'b_appointment_booked_by') = 1
  and (select count(*) from pg_constraint where conname = 'appointments_booked_by_name_check') = 1, 'run twice: one trigger, one check');
