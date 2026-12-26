-- QA of 9500 with the punch cards of 9300: the owner deletes a booking service that a card covers, after an appointment of it
-- was already punched. The treatment happened — the punch must stay. (appointments.service_id is "on delete set null", and
-- z_appointment_package_giveback runs after an update of service_id.) Every value made up; one transaction, rolled back.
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
grant execute on function pg_temp.check(boolean, text), pg_temp.as_(text, text) to authenticated, service_role;

\set A   '00000000-0000-0000-0000-00009501b001'
\set OA  '00000000-0000-0000-0000-00009501a001'
\set L   '00000000-0000-0000-0000-00009501c001'
\set S   '00000000-0000-0000-0000-00009501d001'
\set P   '00000000-0000-0000-0000-00009501e001'
\set AP  '00000000-0000-0000-0000-00009501f001'

insert into auth.users (id, email) values (:'OA', 'oa@svc-cards.example.test');
insert into public.businesses (id, name, slug) values (:'A', 'Services cards', 'sc-svc-cards');
insert into public.business_members (business_id, user_id, role, access) values (:'A', :'OA', 'owner', 'full');
update public.profiles set current_business_id = :'A' where id = :'OA';
insert into public.leads (id, user_id, business_id, name, phone) values (:'L', :'OA', :'A', 'נועה', '0500000021');
insert into public.booking_services (id, user_id, business_id, name, minutes) values (:'S', :'OA', :'A', 'לייזר', 30);
select pg_temp.as_(null, 'service_role');
select public.client_package_record_as(:'OA', :'A', :'P', :'L', 'סדרת לייזר', 6, array[:'S']::uuid[], null, '', null);
reset role;
-- the card's services were set two days ago (the punch never takes an appointment that ended before)
set local session_replication_role = replica;
update public.client_packages set services_set_at = now() - interval '2 days',
  services_added = jsonb_build_object(:'S', now() - interval '2 days') where id = :'P';
set local session_replication_role = origin;
insert into public.appointments (id, user_id, business_id, lead_id, service_id, service_name, name, start_at, end_at, status)
values (:'AP', :'OA', :'A', :'L', :'S', 'לייזר', 'נועה', now() - interval '2 hours', now() - interval '90 minutes', 'done');
select public.package_auto_punch();
select pg_temp.check((select count(*) from public.client_package_uses where package_id = :'P' and returned_at is null) = 1,
  'set-up: the finished appointment was punched');
select pg_temp.as_(:'OA');
delete from public.booking_services where id = :'S';
reset role;
select pg_temp.check((select count(*) from public.client_package_uses where package_id = :'P' and returned_at is null) = 1,
  'the owner deleted the service: a treatment already done stays punched (now: '
  || coalesce((select 'given back — ' || return_reason from public.client_package_uses where package_id = :'P' and returned_at is not null limit 1), 'no row') || ')');
rollback;
