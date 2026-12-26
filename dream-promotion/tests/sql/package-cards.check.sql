-- Punch cards (migration 20261226009300) on a real Postgres (tests/sql/run.sh): a series recorded without money, punched by
-- itself when a covered appointment is over, given back when the appointment changes; the tracking row of a treatment.
-- Tried as the signed-in roles, the server (service_role) and the database owner (pg_cron) — the superuser only builds the world.
-- Fixtures only, every value made up (phones 050-00000NN, e-mails at example.test, a dealer number of six zeros):
--   Clinic A  owner OA, editor ED (full, NOT marked for the client file), Gal (calendar), Karin (agenda), cashier KA,
--             viewer VA            clients Noa, Dana (no appointment), Roni (opened by Karin, no appointment), Maya
--             services: laser legs (S1), laser face (S2), consultation (S3)     practitioner "שגית" (ST1)
--   Clinic B  owner OB             client Michal       service S9
-- The whole file is one transaction, rolled back at its end: the checks that run after it see nothing of it.
-- Every check raises "CHECK FAILED: …" when the database does not behave.
\set ON_ERROR_STOP 1
set client_min_messages = warning;
begin;

create or replace function pg_temp.check(ok boolean, msg text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'CHECK FAILED: %', msg; end if; end $$;
create or replace function pg_temp.refused_with(stmt text, expect text, msg text) returns void language plpgsql as $$
begin
  execute stmt;
  raise exception 'CHECK FAILED: % (it was allowed)', msg;
exception when others then
  if sqlerrm like 'CHECK FAILED%' then raise; end if;
  if position(expect in sqlerrm) = 0 then raise exception 'CHECK FAILED: % (refused, but with "%")', msg, sqlerrm; end if;
end $$;
-- who is calling: a signed-in user (authenticated), the server (service_role, no user) or the database owner (pg_cron)
create or replace function pg_temp.as_(uid text, r text default 'authenticated') returns void language plpgsql as $$
begin
  perform set_config('role', 'none', true);
  perform set_config('role', r, true);
  perform set_config('request.jwt.claim.sub', coalesce(uid, ''), true), set_config('request.jwt.claim.role', r, true),
          set_config('request.jwt.claims', '', true);
end $$;
grant execute on function pg_temp.check(boolean, text), pg_temp.refused_with(text, text, text), pg_temp.as_(text, text)
  to authenticated, service_role;

\set A   '00000000-0000-0000-0000-00009300b001'
\set B   '00000000-0000-0000-0000-00009300b002'
\set OA  '00000000-0000-0000-0000-00009300a001'
\set ED  '00000000-0000-0000-0000-00009300a002'
\set GAL '00000000-0000-0000-0000-00009300a003'
\set KAR '00000000-0000-0000-0000-00009300a004'
\set KA  '00000000-0000-0000-0000-00009300a005'
\set VA  '00000000-0000-0000-0000-00009300a006'
\set OB  '00000000-0000-0000-0000-00009300a007'
\set NOA  '00000000-0000-0000-0000-00009300c001'
\set DANA '00000000-0000-0000-0000-00009300c002'
\set RONI '00000000-0000-0000-0000-00009300c003'
\set MAYA '00000000-0000-0000-0000-00009300c004'
\set TAL  '00000000-0000-0000-0000-00009300c005'
\set MICH '00000000-0000-0000-0000-00009300c009'
\set S1 '00000000-0000-0000-0000-00009300e001'
\set S2 '00000000-0000-0000-0000-00009300e002'
\set S3 '00000000-0000-0000-0000-00009300e003'
\set S9 '00000000-0000-0000-0000-00009300e009'
\set ST1 '00000000-0000-0000-0000-00009300f001'

-- calendar-client-file.check.sql runs 6200 again (its client_files_allowed_for, without 'agenda'): the live one is 6600's —
-- put back for this file (inside its transaction)
\i supabase/migrations/20261105006600_agenda_client_card.sql

-- ---- the world (as the superuser) ----------------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  (:'OA', 'oa@clinic-a.example.test'), (:'ED', 'ed@clinic-a.example.test'), (:'GAL', 'gal@clinic-a.example.test'),
  (:'KAR', 'karin@clinic-a.example.test'), (:'KA', 'ka@clinic-a.example.test'), (:'VA', 'va@clinic-a.example.test'),
  (:'OB', 'ob@clinic-b.example.test');
insert into public.businesses (id, name, slug) values (:'A', 'Clinic A', 'pc-clinic-a'), (:'B', 'Clinic B', 'pc-clinic-b');
insert into public.business_members (business_id, user_id, role, access) values
  (:'A', :'OA', 'owner', 'full'), (:'A', :'ED', 'editor', 'full'), (:'A', :'GAL', 'editor', 'calendar'),
  (:'A', :'KAR', 'editor', 'agenda'), (:'A', :'KA', 'editor', 'register'), (:'A', :'VA', 'viewer', 'full'),
  (:'B', :'OB', 'owner', 'full');
update public.profiles set current_business_id = :'A' where id in (:'OA', :'ED', :'GAL', :'KAR', :'KA', :'VA');
update public.profiles set current_business_id = :'B' where id = :'OB';
insert into public.register_settings (user_id, business_id, business_type, vat_rate, dealer_number, legal_name, street, city, entity_type)
values (:'OA', :'A', 'licensed', 18, '000000018', 'קליניקה לדוגמה בע"מ', 'רחוב הדוגמה', 'עיר לדוגמה', 'company');
insert into public.leads (id, user_id, business_id, name, phone) values
  (:'NOA', :'OA', :'A', 'נועה', '0500000001'), (:'DANA', :'OA', :'A', 'דנה', '0500000002'),
  (:'RONI', :'KAR', :'A', 'רוני', '0500000003'), (:'MAYA', :'OA', :'A', 'מאיה', '0500000004'), (:'TAL', :'OA', :'A', 'טל', '0500000005'),
  (:'MICH', :'OB', :'B', 'מיכל', '0500000009');
insert into public.booking_services (id, user_id, business_id, name, minutes) values
  (:'S1', :'OA', :'A', 'לייזר רגליים', 30), (:'S2', :'OA', :'A', 'לייזר פנים', 30), (:'S3', :'OA', :'A', 'ייעוץ', 30),
  (:'S9', :'OB', :'B', 'לייזר', 30);
insert into public.lead_staff (id, business_id, name, phone, practitioner, color) values (:'ST1', :'A', 'שגית', null, true, 'pink');
-- Noa has an appointment in the calendar (a future one): Karin may open her card
insert into public.appointments (id, user_id, business_id, lead_id, service_id, name, start_at, end_at, staff_id)
values ('00000000-0000-0000-0000-000093001000', :'OA', :'A', :'NOA', :'S3', 'נועה', now() + interval '20 days', now() + interval '20 days 30 minutes', :'ST1');

-- an appointment that ended `ago` ago (30 minutes long)
create or replace function pg_temp.appt(p_id text, p_biz text, p_lead text, p_service text, ago interval, p_status text default 'done',
  p_staff text default null) returns uuid language sql as $$
  insert into public.appointments (id, user_id, business_id, lead_id, service_id, name, start_at, end_at, status, staff_id)
  values (p_id::uuid, (select m.user_id from public.business_members m where m.business_id = p_biz::uuid and m.role = 'owner'),
          p_biz::uuid, p_lead::uuid, p_service::uuid, 'לקוחה', now() - ago - interval '30 minutes', now() - ago, p_status, p_staff::uuid)
  returning id;
$$;
create or replace function pg_temp.used(p uuid) returns int language sql as $$
  select count(*)::int from public.client_package_uses u where u.package_id = p and u.returned_at is null;
$$;
-- as if the card's services had been set at `t` (the database sets now(); moved back here, bypassing the triggers)
create or replace function pg_temp.backdate(p uuid, t timestamptz) returns void language plpgsql as $$
begin
  perform set_config('session_replication_role', 'replica', true);
  update public.client_packages c set services_set_at = t,
    services_added = coalesce((select jsonb_object_agg(x::text, to_jsonb(t)) from unnest(c.booking_service_ids) x), '{}')
   where c.id = p;
  perform set_config('session_replication_role', 'origin', true);
end $$;
create or replace function pg_temp.punched(appt uuid) returns int language sql as $$
  select count(*)::int from public.client_sessions s where s.appointment_id = appt and s.cancelled_at is null;
$$;
grant execute on function pg_temp.used(uuid), pg_temp.punched(uuid) to authenticated, service_role;

-- rows that were there before: a sold package with its deduction and session, in both clinics — the second run of the
-- migration (below) leaves them exactly as they are
insert into public.client_treatments (id, business_id, lead_id, title) values
  ('00000000-0000-0000-0000-000093002001', :'A', :'NOA', 'טיפול קיים'), ('00000000-0000-0000-0000-000093002009', :'B', :'MICH', 'טיפול קיים');
insert into public.client_packages (id, user_id, business_id, lead_id, name, sessions_total, price) values
  ('00000000-0000-0000-0000-00009300d0a1', :'OA', :'A', :'NOA', 'חבילה קיימת', 3, 300),
  ('00000000-0000-0000-0000-00009300d0b1', :'OB', :'B', :'MICH', 'חבילה קיימת', 2, 200);
insert into public.client_sessions (id, business_id, treatment_id, lead_id, at, notes) values
  ('00000000-0000-0000-0000-000093003001', :'A', '00000000-0000-0000-0000-000093002001', :'NOA', now() - interval '30 days', 'ישן'),
  ('00000000-0000-0000-0000-000093003009', :'B', '00000000-0000-0000-0000-000093002009', :'MICH', now() - interval '30 days', 'ישן');
insert into public.client_package_uses (business_id, package_id, lead_id, session_id) values
  (:'A', '00000000-0000-0000-0000-00009300d0a1', :'NOA', '00000000-0000-0000-0000-000093003001'),
  (:'B', '00000000-0000-0000-0000-00009300d0b1', :'MICH', '00000000-0000-0000-0000-000093003009');
create or replace function pg_temp.snap() returns table (t text, r jsonb) language sql as $$
  select 'pk', to_jsonb(p) - 'booking_service_ids' - 'kind' - 'client_treatment_id' - 'services_set_at' - 'services_added' from public.client_packages p
   where p.business_id in ('00000000-0000-0000-0000-00009300b001', '00000000-0000-0000-0000-00009300b002')
  union all select 'use', to_jsonb(u) from public.client_package_uses u
   where u.business_id in ('00000000-0000-0000-0000-00009300b001', '00000000-0000-0000-0000-00009300b002')
  union all select 'session', to_jsonb(s) from public.client_sessions s
   where s.business_id in ('00000000-0000-0000-0000-00009300b001', '00000000-0000-0000-0000-00009300b002')
  union all select 'appt', to_jsonb(a) from public.appointments a
   where a.business_id in ('00000000-0000-0000-0000-00009300b001', '00000000-0000-0000-0000-00009300b002');
$$;
create temp table before_rows as select * from pg_temp.snap();
select pg_temp.check((select bool_and(kind = 'sale' and booking_service_ids = '{}' and client_treatment_id is null)
  from public.client_packages where business_id in (:'A', :'B')), 'a package of before: a sale, no services, no card treatment');

-- the migration a second time: nothing changes
\i supabase/migrations/20261226009300_package_cards.sql
select pg_temp.check((select count(*) = 0 from ((select * from before_rows except all select * from pg_temp.snap())
                                            union all (select * from pg_temp.snap() except all select * from before_rows)) z),
  'the migration run again: every row of both clinics as it was, none added');

-- ======================================================================================================================
-- 1. recording a card (no document, no money) — who may
-- ======================================================================================================================
select pg_temp.as_(:'OA');
select pg_temp.check(public.client_package_record('00000000-0000-0000-0000-00009300d001', :'NOA', ' 6 טיפולי לייזר ', 6,
  array[:'S2', :'S1', :'S1']::uuid[], null, 'נמכרה בקופה', null) = '00000000-0000-0000-0000-00009300d001', 'the owner records a card');
select pg_temp.check((select kind = 'record' and price = 0 and document_id is null and name = '6 טיפולי לייזר' and user_id = :'OA'
    and booking_service_ids = (select array_agg(x order by x) from unnest(array[:'S1', :'S2']::uuid[]) x) and sold_on = public.il_today()
  from public.client_packages where id = '00000000-0000-0000-0000-00009300d001'), 'recorded: no money, its services each once, today');
-- a retry (the answer was lost): the same card
select pg_temp.check(public.client_package_record('00000000-0000-0000-0000-00009300d001', :'NOA', '6 טיפולי לייזר', 6,
  array[:'S1']::uuid[], null, '', null) = '00000000-0000-0000-0000-00009300d001', 'a retry returns the same card');
select pg_temp.check((select count(*) = 1 from public.client_packages where id = '00000000-0000-0000-0000-00009300d001'), 'one card for one id');
select public.client_package_record('00000000-0000-0000-0000-00009300d008', :'TAL', 'של טל', 2, array[:'S1']::uuid[], null, '', null);
-- a price may be typed
select public.client_package_record('00000000-0000-0000-0000-00009300d002', :'DANA', '3 טיפולים', 3, '{}', public.il_today() + 90, '', 450);
select pg_temp.check((select price = 450 and kind = 'record' and valid_until = public.il_today() + 90
  from public.client_packages where id = '00000000-0000-0000-0000-00009300d002'), 'a recorded card may carry the price the owner typed');
select pg_temp.refused_with(format($$select public.client_package_record(gen_random_uuid(), %L, 'x', 2, array[%L]::uuid[], null, '', null)$$, :'NOA', :'S9'),
  'package_services', 'a service of another business');
select pg_temp.refused_with(format($$select public.client_package_record(null, %L, 'x', 2, '{}', null, '', null)$$, :'NOA'),
  'package_id', 'the id is fixed on the device');
select pg_temp.refused_with(format($$select public.client_package_record(gen_random_uuid(), %L, 'x', 2, '{}', null, '', -1)$$, :'NOA'),
  'package_price', 'no price below 0');
select pg_temp.check((select (a.action, a.actor_id::text, a.actor_kind, a.details ->> 'kind') = ('package.sold', :'OA', 'member', 'record')
  from public.finance_audit_log a where a.entity_id = '00000000-0000-0000-0000-00009300d001' order by a.id limit 1), 'package.sold, with its kind, by the owner');

-- Gal ("יומן ולידים"): any client of the business
select pg_temp.as_(:'GAL');
select public.client_package_record('00000000-0000-0000-0000-00009300d003', :'DANA', 'כרטיסיה', 4, array[:'S1']::uuid[], null, '', null);
select pg_temp.check(pg_temp.used('00000000-0000-0000-0000-00009300d003') = 0, 'Gal records a card');
-- a price only from who sees the money: Gal's is not kept (and a bad one is not even looked at)
select public.client_package_record('00000000-0000-0000-0000-00009300d00a', :'DANA', 'עם מחיר', 2, '{}', null, '', 300);
select public.client_package_record('00000000-0000-0000-0000-00009300d00b', :'DANA', 'מחיר רע', 2, '{}', null, '', -5);
select pg_temp.as_(null, 'postgres');
select pg_temp.check((select bool_and(price = 0) and count(*) = 2 from public.client_packages
  where id in ('00000000-0000-0000-0000-00009300d00a', '00000000-0000-0000-0000-00009300d00b')),
  'Gal (calendar): the price she sent is not kept');
-- Karin ("יומן בלבד"): a client of the calendar, or one she opened herself — never another
select pg_temp.as_(:'KAR');
select pg_temp.refused_with(format($$select public.client_package_record(gen_random_uuid(), %L, 'x', 2, '{}', null, '', null)$$, :'DANA'),
  'not allowed', 'Karin: Dana is not in the calendar');
select public.client_package_record('00000000-0000-0000-0000-00009300d004', :'NOA', 'של קרין', 2, array[:'S1']::uuid[], null, '', null);
select public.client_package_record('00000000-0000-0000-0000-00009300d005', :'RONI', 'של רוני', 2, '{}', null, '', null);
select pg_temp.check((select count(*) = 2 from public.client_packages where id in ('00000000-0000-0000-0000-00009300d004', '00000000-0000-0000-0000-00009300d005')),
  'Karin: a calendar client, and the client she opened herself');
-- never a cashier, a viewer, another business
select pg_temp.as_(:'KA');
select pg_temp.refused_with(format($$select public.client_package_record(gen_random_uuid(), %L, 'x', 2, '{}', null, '', null)$$, :'NOA'),
  'not allowed', 'a cashier does not record');
select pg_temp.as_(:'VA');
select pg_temp.refused_with(format($$select public.client_package_record(gen_random_uuid(), %L, 'x', 2, '{}', null, '', null)$$, :'NOA'),
  'not allowed', 'a viewer does not record');
select pg_temp.as_(:'OB');
select pg_temp.refused_with(format($$select public.client_package_record(gen_random_uuid(), %L, 'x', 2, '{}', null, '', null)$$, :'NOA'),
  'not allowed', 'another business''s client');
select pg_temp.refused_with(format($$select public.client_package_record('00000000-0000-0000-0000-00009300d001', %L, 'x', 2, '{}', null, '', null)$$, :'MICH'),
  'not allowed', 'an id that is another business''s card: the same answer, nothing told');
select pg_temp.refused_with(format($$select * from public.client_package_cards(%L)$$, :'NOA'), 'not allowed', 'another business''s client: no cards');
-- the server functions are not the browser's
select pg_temp.as_(:'OA');
select pg_temp.refused_with(format($$select public.client_package_record_as(%L, %L, gen_random_uuid(), %L, 'x', 1, '{}', null, '', null)$$, :'OA', :'A', :'NOA'),
  'permission denied', 'the browser does not call the server''s function');
select pg_temp.refused_with('select public.package_auto_punch()', 'permission denied', 'the browser does not punch');
select pg_temp.refused_with(format($$select * from public.client_package_sessions_as(%L, %L, '00000000-0000-0000-0000-00009300d001')$$, :'OA', :'A'),
  'permission denied', 'the sessions list (health data) — the server only');
-- the server, for Gal (her session, the business from the server): she is the actor of the audit line
select pg_temp.as_(null, 'service_role');
select public.client_package_record_as(:'GAL', :'A', '00000000-0000-0000-0000-00009300d006', :'NOA', 'מהשרת', 2, '{}', null, '', null);
select pg_temp.check((select a.actor_id::text = :'GAL' and a.actor_kind = 'member' from public.finance_audit_log a
  where a.entity_id = '00000000-0000-0000-0000-00009300d006' and a.action = 'package.sold'), 'from the server: Gal named as who recorded');
select public.client_package_record_as(:'GAL', :'A', '00000000-0000-0000-0000-00009300d00c', :'NOA', 'מהשרת עם מחיר', 2, '{}', null, '', 250);
select public.client_package_record_as(:'OA', :'A', '00000000-0000-0000-0000-00009300d00d', :'NOA', 'של הבעלים', 2, '{}', null, '', 250);
select pg_temp.as_(null, 'postgres');
select pg_temp.check((select string_agg(price::text, ',' order by id) = '0.00,250.00' from public.client_packages
  where id in ('00000000-0000-0000-0000-00009300d00c', '00000000-0000-0000-0000-00009300d00d')),
  'from the server: the price kept for the owner only, not for Gal');
select pg_temp.as_(null, 'service_role');
select pg_temp.check(auth.uid() is null, 'the server''s own identity put back after the call');
select pg_temp.refused_with(format($$select public.client_package_record_as(%L, %L, gen_random_uuid(), %L, 'x', 1, '{}', null, '', null)$$, :'KA', :'A', :'NOA'),
  'not allowed', 'the server for a cashier: refused');
select pg_temp.refused_with(format($$select public.client_package_record_as(%L, %L, gen_random_uuid(), %L, 'x', 1, '{}', null, '', null)$$, :'OB', :'A', :'NOA'),
  'not allowed', 'the server for a member of another business: refused');

-- a recorded card never gets a document; its kind never changes
select pg_temp.as_(null, 'postgres');
select pg_temp.refused_with($$update public.client_packages set kind = 'sale' where id = '00000000-0000-0000-0000-00009300d001'$$,
  'keeps its kind', 'the kind does not change');
select pg_temp.refused_with($$update public.client_packages set client_treatment_id = '00000000-0000-0000-0000-000093002001' where id = '00000000-0000-0000-0000-00009300d001'$$,
  'automatic punch only', 'the card''s treatment is the punch''s');
select pg_temp.as_(:'OA');
create or replace function pg_temp.issue(p_key text, p_lead uuid, p_total numeric) returns uuid language plpgsql as $$
declare id uuid;
begin
  insert into public.documents (user_id, doc_type, doc_number, doc_date, customer_name, lead_id, before_discount, discount, after_discount,
    vat_amount, total, vat_rate, lines, payments, idempotency_key)
  values (auth.uid(), 320, 0, public.il_today(), 'לקוחה', p_lead, round(p_total / 1.18, 2), 0, round(p_total / 1.18, 2),
    p_total - round(p_total / 1.18, 2), p_total, 18,
    jsonb_build_array(jsonb_build_object('name', 'חבילה', 'qty', 1, 'unitPriceExVat', round(p_total / 1.18, 2), 'discountExVat', 0,
      'totalExVat', round(p_total / 1.18, 2), 'vatRate', 18, 'kind', 1)),
    jsonb_build_array(jsonb_build_object('method', 1, 'amount', p_total, 'date', public.il_today())), p_key)
  returning documents.id into id;
  return id;
end $$;
grant execute on function pg_temp.issue(text, uuid, numeric) to authenticated;
select pg_temp.refused_with(format($$select pg_temp.issue('package:00000000-0000-0000-0000-00009300d002', %L, 450)$$, :'DANA'),
  'package_record_document', 'the document of a recorded card is refused (nothing issued)');
select pg_temp.check((select count(*) = 0 from public.documents where idempotency_key = 'package:00000000-0000-0000-0000-00009300d002'),
  'no document for the recorded card');
-- a sale package, exactly as before: sold, its document linked, paid
insert into public.client_packages (id, user_id, lead_id, name, sessions_total, price) values
  ('00000000-0000-0000-0000-00009300d007', :'OA', :'DANA', 'חבילה נמכרת', 3, 500);
select pg_temp.issue('package:00000000-0000-0000-0000-00009300d007', :'DANA', 500);
select pg_temp.check((select kind = 'sale' and document_id is not null and paid = 500 and doc_type = 320 and remaining = 3
  from public.client_package_status where id = '00000000-0000-0000-0000-00009300d007'), 'a sale package: its document linked and paid, as before');
-- services: a recorded card's only
select pg_temp.refused_with(format($$select public.client_package_set_services('00000000-0000-0000-0000-00009300d007', array[%L]::uuid[])$$, :'S1'),
  'package_services_sale', 'a sale package gets no services');
select pg_temp.as_(null, 'service_role');
select pg_temp.refused_with(format($$select public.client_package_set_services_as(%L, %L, '00000000-0000-0000-0000-00009300d007', array[%L]::uuid[])$$, :'OA', :'A', :'S1'),
  'package_services_sale', 'a sale package gets no services (the server)');
select pg_temp.as_(null, 'postgres');
select pg_temp.refused_with(format($$insert into public.client_packages (user_id, business_id, lead_id, name, sessions_total, price, booking_service_ids)
  values (%L, %L, %L, 'x', 2, 100, array[%L]::uuid[])$$, :'OA', :'A', :'DANA', :'S1'), 'package_services_sale', 'a sale package is sold without services');
select pg_temp.check((select booking_service_ids = '{}' from public.client_packages where id = '00000000-0000-0000-0000-00009300d007'), 'the sale package: no services');
select pg_temp.as_(:'OA');
select pg_temp.check((select kind = 'record' and document_id is null and paid = 0 from public.client_package_status
  where id = '00000000-0000-0000-0000-00009300d002'), 'the money view tells the kind (the screens leave a recorded card out of "unpaid")');

-- ======================================================================================================================
-- 2. the services of a card; the counts — never money
-- ======================================================================================================================
select pg_temp.as_(:'KAR');
select pg_temp.check(public.client_package_set_services('00000000-0000-0000-0000-00009300d004', array[:'S2', :'S1']::uuid[])
  = (select array_agg(x order by x) from unnest(array[:'S1', :'S2']::uuid[]) x), 'Karin changes the services of a calendar client''s card');
select pg_temp.refused_with($$select public.client_package_set_services('00000000-0000-0000-0000-00009300d003', '{}')$$,
  'not allowed', 'Karin: not of Dana''s card');
select pg_temp.as_(:'OA');
update public.client_packages set status = 'cancelled', cancel_reason = 'טעות' where id = '00000000-0000-0000-0000-00009300d006';
select pg_temp.refused_with(format($$select public.client_package_set_services('00000000-0000-0000-0000-00009300d006', array[%L]::uuid[])$$, :'S1'),
  'package_cancelled', 'a cancelled card''s services do not change');
select pg_temp.check((select count(*) = 1 from public.finance_audit_log where entity_id = '00000000-0000-0000-0000-00009300d004' and action = 'package.services'),
  'package.services in the audit log');
-- services_set_at: set by the database on every change of the services, kept otherwise
select pg_temp.as_(null, 'postgres');
set local session_replication_role = replica;
update public.client_packages set booking_service_ids = array[:'S1', '00000000-0000-0000-0000-00009300e0ff']::uuid[]   -- a service removed since
 where id = '00000000-0000-0000-0000-00009300d003';
set local session_replication_role = origin;
select pg_temp.backdate('00000000-0000-0000-0000-00009300d003', now() - interval '9 days');
update public.client_packages set notes = 'הערה' where id = '00000000-0000-0000-0000-00009300d003';
select pg_temp.check((select services_set_at = now() - interval '9 days' from public.client_packages where id = '00000000-0000-0000-0000-00009300d003'),
  'another change: services_set_at kept');
select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.client_package_set_services_as(:'OA', :'A', '00000000-0000-0000-0000-00009300d003',
  array[:'S1', :'S2', '00000000-0000-0000-0000-00009300e0ff']::uuid[]) @> array[:'S2']::uuid[],
  'a removed service already on the card is tolerated when adding another');
select pg_temp.as_(null, 'postgres');
select pg_temp.check((select services_set_at = now()
    and (services_added ->> :'S1')::timestamptz = now() - interval '9 days' and (services_added ->> :'S2')::timestamptz = now()
  from public.client_packages where id = '00000000-0000-0000-0000-00009300d003'),
  'the services changed: services_set_at is now; a service kept keeps its time, the one added gets now');
select pg_temp.as_(null, 'postgres');
update public.client_packages set notes = 'x', services_added = '{}', services_set_at = null where id = '00000000-0000-0000-0000-00009300d003';
select pg_temp.check((select services_added ? :'S1' and services_set_at = now() from public.client_packages where id = '00000000-0000-0000-0000-00009300d003'),
  'services_added and services_set_at are the database''s: a write of them is ignored');
select pg_temp.as_(null, 'service_role');
select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.client_package_set_services_as(:'OA', :'A', '00000000-0000-0000-0000-00009300d003', array[:'S1']::uuid[]) = array[:'S1']::uuid[],
  'a removed service taken off');
select pg_temp.refused_with(format($$select public.client_package_set_services_as(%L, %L, '00000000-0000-0000-0000-00009300d003',
  array[%L, '00000000-0000-0000-0000-00009300e0ff']::uuid[])$$, :'OA', :'A', :'S1'), 'package_services', 'a removed service is not added again');
select pg_temp.as_(:'OA');
-- the counts: Gal sees the sale package too — without its price, document or payments
select pg_temp.as_(:'GAL');
select pg_temp.check((select count(*) = 5 and bool_or(kind = 'sale') from public.client_package_cards(:'DANA')),
  'Gal: Dana''s cards, the sale package among them');
select pg_temp.check((select (sessions_total, used, remaining, state) = (3, 0, 3, 'active') from public.client_package_cards(:'DANA')
  where id = '00000000-0000-0000-0000-00009300d007'), 'the counts of a card');
select pg_temp.check((select bool_and(a not in ('price', 'document_id', 'paid', 'credited', 'doc_total', 'doc_type', 'doc_number'))
  from pg_proc p, unnest(p.proargnames) a where p.oid = 'public.client_package_cards(uuid)'::regprocedure), 'the counts carry no money column');
select pg_temp.check((select state = 'cancelled' from public.client_package_cards(:'NOA') where id = '00000000-0000-0000-0000-00009300d006'),
  'a cancelled card is told so');
select pg_temp.as_(:'KAR');
select pg_temp.refused_with(format($$select * from public.client_package_cards(%L)$$, :'DANA'), 'not allowed', 'Karin: not Dana''s cards');
select pg_temp.check((select count(*) >= 3 from public.client_package_cards(:'NOA')), 'Karin: Noa''s cards');
select pg_temp.as_(:'KA');
select pg_temp.refused_with(format($$select * from public.client_package_cards(%L)$$, :'NOA'), 'not allowed', 'a cashier: no cards');

-- ======================================================================================================================
-- 3. the automatic punch
-- ======================================================================================================================
select pg_temp.as_(null, 'postgres');
-- cards with a past sale date (the screens record today; the punch never goes back before it)
insert into public.client_packages (id, user_id, business_id, lead_id, name, sessions_total, price, kind, booking_service_ids, sold_on, valid_until) values
  ('00000000-0000-0000-0000-00009300d101', :'OA', :'A', :'MAYA', 'ישנה', 3, 0, 'record', array[:'S1', :'S2']::uuid[], public.il_today() - 10, null),
  ('00000000-0000-0000-0000-00009300d102', :'OA', :'A', :'MAYA', 'חדשה', 3, 0, 'record', array[:'S1', :'S2']::uuid[], public.il_today() - 5, null),
  ('00000000-0000-0000-0000-00009300d103', :'OA', :'A', :'RONI', 'פגה', 3, 0, 'record', array[:'S1']::uuid[], public.il_today() - 12, public.il_today() - 4),
  ('00000000-0000-0000-0000-00009300d104', :'OA', :'A', :'DANA', 'אחת', 1, 0, 'record', array[:'S2']::uuid[], public.il_today() - 12, null),
  ('00000000-0000-0000-0000-00009300d109', :'OB', :'B', :'MICH', 'של ב', 2, 0, 'record', array[:'S9']::uuid[], public.il_today() - 12, null);
-- (as if recorded on their sale day: the database sets services_set_at to now — moved back here, bypassing the triggers)
select pg_temp.backdate(id, sold_on::timestamp at time zone 'Asia/Jerusalem') from public.client_packages
 where id in ('00000000-0000-0000-0000-00009300d101', '00000000-0000-0000-0000-00009300d102', '00000000-0000-0000-0000-00009300d103',
              '00000000-0000-0000-0000-00009300d104', '00000000-0000-0000-0000-00009300d109');
select pg_temp.appt('00000000-0000-0000-0000-000093001001', :'A', :'MAYA', :'S1', interval '3 days', 'done', :'ST1');       -- punched: the oldest card
select pg_temp.appt('00000000-0000-0000-0000-000093001002', :'A', :'MAYA', :'S3', interval '3 days 2 hours');               -- a service not covered
select pg_temp.appt('00000000-0000-0000-0000-000093001003', :'A', :'MAYA', :'S1', interval '12 days');                      -- before both cards were sold
select pg_temp.appt('00000000-0000-0000-0000-000093001004', :'A', :'MAYA', :'S1', interval '5 minutes');                    -- ended 5 minutes ago: not yet
select pg_temp.appt('00000000-0000-0000-0000-000093001005', :'A', :'MAYA', :'S2', interval '2 days', 'booked');             -- booked (in the past): punched
select pg_temp.appt('00000000-0000-0000-0000-000093001006', :'A', :'MAYA', :'S1', interval '2 days 3 hours', 'cancelled');  -- cancelled: never
select pg_temp.appt('00000000-0000-0000-0000-000093001007', :'A', :'RONI', :'S1', interval '6 days');                       -- the card was valid that day
select pg_temp.appt('00000000-0000-0000-0000-000093001008', :'A', :'RONI', :'S1', interval '2 days');                       -- the card had expired
select pg_temp.appt('00000000-0000-0000-0000-000093001009', :'A', :'DANA', :'S2', interval '4 days');                       -- its one treatment
select pg_temp.appt('00000000-0000-0000-0000-000093001010', :'A', :'DANA', :'S2', interval '3 days 4 hours');               -- used up
select pg_temp.appt('00000000-0000-0000-0000-000093001019', :'B', :'MICH', :'S9', interval '1 day');                        -- clinic B's own
select pg_temp.appt('00000000-0000-0000-0000-000093001020', :'A', :'MAYA', :'S1', interval '20 days');                      -- older than 14 days
select pg_temp.appt('00000000-0000-0000-0000-000093001011', :'A', :'NOA', :'S1', interval '2 days 5 hours');                -- Noa's card: its services set today

select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.package_auto_punch() = 5, 'the punch: five appointments punched');
select pg_temp.check(public.package_auto_punch() = 0, 'a second run punches nothing');
select pg_temp.as_(null, 'postgres');
select pg_temp.check(public.package_auto_punch() = 0, 'pg_cron (the database owner): nothing left');
select pg_temp.check(pg_temp.punched('00000000-0000-0000-0000-000093001001') = 1 and pg_temp.punched('00000000-0000-0000-0000-000093001005') = 1,
  'a covered service is punched once (done, or booked and over)');
select pg_temp.check((select u.package_id = '00000000-0000-0000-0000-00009300d101' from public.client_package_uses u
  join public.client_sessions s on s.id = u.session_id where s.appointment_id = '00000000-0000-0000-0000-000093001001'), 'the oldest card first');
select pg_temp.check(pg_temp.used('00000000-0000-0000-0000-00009300d101') = 2 and pg_temp.used('00000000-0000-0000-0000-00009300d102') = 0,
  'both of Maya''s punches from the oldest card');
select pg_temp.check(pg_temp.punched('00000000-0000-0000-0000-000093001002') + pg_temp.punched('00000000-0000-0000-0000-000093001003')
  + pg_temp.punched('00000000-0000-0000-0000-000093001004') + pg_temp.punched('00000000-0000-0000-0000-000093001006')
  + pg_temp.punched('00000000-0000-0000-0000-000093001020') = 0,
  'not punched: a service not covered, before the services were set, not over 10 minutes, cancelled, older than 14 days');
select pg_temp.check(pg_temp.punched('00000000-0000-0000-0000-000093001011') = 0,
  'a card recorded today (its services set now) does not punch an appointment that ended before');
select pg_temp.check(pg_temp.punched('00000000-0000-0000-0000-000093001007') = 1 and pg_temp.punched('00000000-0000-0000-0000-000093001008') = 0,
  'an expired card: the appointment of its valid days only');
select pg_temp.check(pg_temp.punched('00000000-0000-0000-0000-000093001009') = 1 and pg_temp.punched('00000000-0000-0000-0000-000093001010') = 0,
  'a used-up card is not punched again');
select pg_temp.check(pg_temp.punched('00000000-0000-0000-0000-000093001019') = 1 and pg_temp.used('00000000-0000-0000-0000-00009300d109') = 1,
  'clinic B''s appointment from clinic B''s card');
select pg_temp.check((select s.at = a.start_at and s.by_user is null and t.title = 'ישנה' and t.business_id = :'A' and t.lead_id = :'MAYA'
    and p.client_treatment_id = t.id
  from public.client_sessions s join public.appointments a on a.id = s.appointment_id
  join public.client_treatments t on t.id = s.treatment_id
  join public.client_packages p on p.id = '00000000-0000-0000-0000-00009300d101'
  where s.appointment_id = '00000000-0000-0000-0000-000093001001'), 'the session: at the appointment''s time, under the card''s own treatment');
select pg_temp.check((select count(distinct s.treatment_id) = 1 from public.client_sessions s
  where s.appointment_id in ('00000000-0000-0000-0000-000093001001', '00000000-0000-0000-0000-000093001005')), 'one treatment per card');
select pg_temp.check((select actor_kind = 'server' and actor_id is null from public.finance_audit_log
  where entity_id = '00000000-0000-0000-0000-00009300d101' and action = 'package.used' order by id limit 1), 'package.used by the server');
-- the link is the punch's: nobody else sets it, it never changes
select pg_temp.refused_with(format($$insert into public.client_sessions (business_id, treatment_id, lead_id, appointment_id)
  values (%L, '00000000-0000-0000-0000-000093002001', %L, '00000000-0000-0000-0000-000093001002')$$, :'A', :'NOA'),
  'only the automatic punch', 'only the punch links a session to an appointment');
select pg_temp.refused_with($$update public.client_sessions set appointment_id = null where appointment_id = '00000000-0000-0000-0000-000093001001'$$,
  'keeps its appointment', 'a session keeps its appointment');
select pg_temp.refused_with($$update public.client_sessions set appointment_release = 'moved' where appointment_id = '00000000-0000-0000-0000-000093001001'$$,
  'released only', 'released only by the give-back');
-- the deduction knows its appointment too, set by the punch only
select pg_temp.check((select count(*) = 1 from public.client_package_uses where appointment_id = '00000000-0000-0000-0000-000093001001' and returned_at is null),
  'the deduction carries its appointment');
select pg_temp.refused_with($$update public.client_package_uses set appointment_id = null where appointment_id = '00000000-0000-0000-0000-000093001001'$$,
  'keeps its appointment', 'a deduction keeps its appointment');
select pg_temp.refused_with($$update public.client_package_uses set appointment_release = 'moved' where appointment_id = '00000000-0000-0000-0000-000093001001'$$,
  'released only', 'a deduction released only by the give-back');
insert into public.client_sessions (id, business_id, treatment_id, lead_id, at, notes) values
  ('00000000-0000-0000-0000-000093003002', :'A', '00000000-0000-0000-0000-000093002001', :'NOA', now() - interval '1 day', '');
select pg_temp.refused_with(format($$insert into public.client_package_uses (business_id, package_id, lead_id, session_id, appointment_id)
  values (%L, '00000000-0000-0000-0000-00009300d0a1', %L, '00000000-0000-0000-0000-000093003002', '00000000-0000-0000-0000-000093001002')$$, :'A', :'NOA'),
  'only the automatic punch', 'only the punch links a deduction to an appointment');

-- ======================================================================================================================
-- 4. the give-back: cancelled / no-show / moved / another service — whoever changes the appointment
-- ======================================================================================================================
select pg_temp.appt('00000000-0000-0000-0000-000093001021', :'A', :'MAYA', :'S1', interval '1 day');
select pg_temp.appt('00000000-0000-0000-0000-000093001022', :'A', :'MAYA', :'S1', interval '1 day 2 hours');
select pg_temp.appt('00000000-0000-0000-0000-000093001023', :'A', :'MAYA', :'S2', interval '1 day 4 hours');
select pg_temp.appt('00000000-0000-0000-0000-000093001024', :'A', :'MAYA', :'S2', interval '1 day 6 hours');
select pg_temp.appt('00000000-0000-0000-0000-000093001025', :'A', :'MAYA', :'S2', interval '1 day 8 hours');
select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.package_auto_punch() = 4, 'four more punched (the oldest card had one left, then the newer one)');
select pg_temp.check(pg_temp.used('00000000-0000-0000-0000-00009300d101') = 3 and pg_temp.used('00000000-0000-0000-0000-00009300d102') = 3,
  'both of Maya''s cards used up');
select pg_temp.check(pg_temp.punched('00000000-0000-0000-0000-000093001021') + pg_temp.punched('00000000-0000-0000-0000-000093001022')
  + pg_temp.punched('00000000-0000-0000-0000-000093001023') + pg_temp.punched('00000000-0000-0000-0000-000093001024')
  + pg_temp.punched('00000000-0000-0000-0000-000093001025') = 4, 'one of the five waits: no treatment left');
-- Gal cancels an appointment (the calendar, from the browser)
select pg_temp.as_(:'GAL');
update public.appointments set status = 'cancelled' where id = '00000000-0000-0000-0000-000093001001';
select pg_temp.as_(null, 'postgres');
select pg_temp.check((select (s.cancel_reason, s.appointment_release, s.cancelled_by::text) = ('התור בוטל', 'cancelled', :'GAL')
  and u.returned_at is not null and u.return_reason = 'הטיפול בוטל: התור בוטל'
  from public.client_sessions s join public.client_package_uses u on u.session_id = s.id
  where s.appointment_id = '00000000-0000-0000-0000-000093001001'), 'cancelled by Gal: the session cancelled, the punch returned');
-- the punch that waited takes the returned treatment
select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.package_auto_punch() = 1, 'the appointment that waited is punched now');
-- the owner marks a no-show
select pg_temp.as_(:'OA');
update public.appointments set status = 'no_show' where id = '00000000-0000-0000-0000-000093001005';
select pg_temp.as_(null, 'postgres');
select pg_temp.check(pg_temp.punched('00000000-0000-0000-0000-000093001005') = 0
  and (select cancel_reason = 'לא הגיע/ה' from public.client_sessions where appointment_id = '00000000-0000-0000-0000-000093001005'), 'no-show: given back');
-- Karin moves one to next week (a calendar client of hers)
select pg_temp.as_(:'KAR');
update public.appointments set start_at = now() + interval '7 days', end_at = now() + interval '7 days 30 minutes'
 where id = '00000000-0000-0000-0000-000093001021';
select pg_temp.as_(null, 'postgres');
select pg_temp.check(pg_temp.punched('00000000-0000-0000-0000-000093001021') = 0, 'moved to later by Karin: given back');
-- the booking page (the server) changes the service of one; another is changed to a service not covered
select pg_temp.as_(null, 'service_role');
update public.appointments set service_id = :'S1' where id = '00000000-0000-0000-0000-000093001023';
update public.appointments set service_id = :'S3' where id = '00000000-0000-0000-0000-000093001024';
-- a move inside the past (a time corrected) keeps the punch
update public.appointments set start_at = start_at - interval '1 hour', end_at = end_at - interval '1 hour'
 where id = '00000000-0000-0000-0000-000093001022';
select pg_temp.as_(null, 'postgres');
select pg_temp.check((select string_agg(cancel_reason, ',' order by appointment_id) = 'השירות שונה,השירות שונה' from public.client_sessions
  where appointment_id in ('00000000-0000-0000-0000-000093001023', '00000000-0000-0000-0000-000093001024')), 'another service: given back');
select pg_temp.check(pg_temp.punched('00000000-0000-0000-0000-000093001022') = 1, 'a time corrected inside the past keeps the punch');
select pg_temp.check((select s.at = a.start_at from public.client_sessions s join public.appointments a on a.id = s.appointment_id
  where s.appointment_id = '00000000-0000-0000-0000-000093001022' and s.cancelled_at is null), '... and the session''s time follows the appointment');
-- the moved one is over again (as if a week went by): punched again; another covered service — punched again; not covered — not
update public.appointments set start_at = now() - interval '3 hours', end_at = now() - interval '150 minutes'
 where id = '00000000-0000-0000-0000-000093001021';
select pg_temp.as_(null, 'service_role');
select public.package_auto_punch();
select pg_temp.as_(null, 'postgres');
select pg_temp.check(pg_temp.punched('00000000-0000-0000-0000-000093001021') = 1
  and (select count(*) = 2 from public.client_sessions where appointment_id = '00000000-0000-0000-0000-000093001021'),
  'a moved appointment is punched again after it ends (the first session stays, cancelled)');
select pg_temp.check(pg_temp.punched('00000000-0000-0000-0000-000093001023') = 1 and pg_temp.punched('00000000-0000-0000-0000-000093001024') = 0,
  'after a service change: punched again only for a covered service');
-- a punch cancelled by hand (the client file's "ביטול הטיפול") is a person's decision: never punched again
select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.client_session_cancel_as(:'OA', :'A',
  (select id from public.client_sessions where appointment_id = '00000000-0000-0000-0000-000093001022' and cancelled_at is null), 'טעות'), 'cancelled by hand');
select public.package_auto_punch();
select pg_temp.check(pg_temp.punched('00000000-0000-0000-0000-000093001022') = 0,
  'a session cancelled by hand: its appointment is not punched again');
-- a cancelled appointment restored: punched again
update public.appointments set status = 'done' where id = '00000000-0000-0000-0000-000093001005';
select public.package_auto_punch();
select pg_temp.check(pg_temp.punched('00000000-0000-0000-0000-000093001005') = 1, 'a no-show corrected to done: punched again');
select pg_temp.check((select bool_and(remaining >= 0) and bool_and(used <= sessions_total) from public.client_package_status
  where business_id in (:'A', :'B')), 'never beyond a card');

-- ======================================================================================================================
-- 5. the tracking row: the whitelist, who may, the log
-- ======================================================================================================================
select pg_temp.as_(null, 'service_role');
create temp table one_session as select id from public.client_sessions where appointment_id = '00000000-0000-0000-0000-000093001025' and cancelled_at is null;
grant select on one_session to service_role;
select pg_temp.check(public.client_session_details_as(:'OA', :'A', (select id from one_session),
  format('{"areas": " רגליים ", "fluence": 12.5, "energy": 3.25, "hz": 2, "signature": "%s/%s/sig.png"}', :'A', :'MAYA')::jsonb, ' טופל ')
  = format('{"areas": "רגליים", "fluence": 12.5, "energy": 3.25, "hz": 2, "signature": "%s/%s/sig.png"}', :'A', :'MAYA')::jsonb,
  'the tracking row saved (trimmed)');
select pg_temp.check((select notes = 'טופל' from public.client_sessions where id = (select id from one_session)), 'its notes');
select pg_temp.check((select user_id::text = :'OA' and fields = array['areas', 'energy', 'fluence', 'hz', 'signature', 'notes']
    and prev_params = '{}'::jsonb and prev_notes = ''
  from public.client_session_edits where session_id = (select id from one_session)), 'who and when, which fields, and the values before');
select pg_temp.refused_with(format($$select public.client_session_details_as(%L, %L, %L, '{"color": "red"}', null)$$, :'OA', :'A', (select id from one_session)),
  'session_params_key', 'an unknown field is refused');
select pg_temp.refused_with(format($$select public.client_session_details_as(%L, %L, %L, '{"fluence": 1000.5}', null)$$, :'OA', :'A', (select id from one_session)),
  'out of range', 'fluence up to 1000');
select pg_temp.refused_with(format($$select public.client_session_details_as(%L, %L, %L, '{"fluence": 12.555}', null)$$, :'OA', :'A', (select id from one_session)),
  'out of range', 'fluence with 2 decimals');
select pg_temp.refused_with(format($$select public.client_session_details_as(%L, %L, %L, '{"hz": 101}', null)$$, :'OA', :'A', (select id from one_session)),
  'out of range', 'hz up to 100');
select pg_temp.refused_with(format($$select public.client_session_details_as(%L, %L, %L, '{"energy": -1}', null)$$, :'OA', :'A', (select id from one_session)),
  'out of range', 'energy from 0');
select pg_temp.refused_with(format($$select public.client_session_details_as(%L, %L, %L, '{"fluence": "12"}', null)$$, :'OA', :'A', (select id from one_session)),
  'is a number', 'a number, not text');
select pg_temp.refused_with(format($$select public.client_session_details_as(%L, %L, %L, jsonb_build_object('areas', repeat('א', 201)), null)$$, :'OA', :'A', (select id from one_session)),
  'up to 200', 'areas up to 200 characters');
select pg_temp.refused_with(format($$select public.client_session_details_as(%L, %L, %L, jsonb_build_object('signature', %L), null)$$,
  :'OA', :'A', (select id from one_session), :'A' || '/' || :'NOA' || '/sig.png'), 'signature is a file of this client', 'a signature of another client''s folder');
select pg_temp.refused_with(format($$select public.client_session_details_as(%L, %L, %L, '[]', null)$$, :'OA', :'A', (select id from one_session)),
  'session_params', 'an object only');
-- null = unchanged; a field set to null is cleared
select pg_temp.check(public.client_session_details_as(:'GAL', :'A', (select id from one_session), null, 'גל') ? 'fluence', 'Gal: notes only, the params kept');
select pg_temp.check(not (public.client_session_details_as(:'KAR', :'A', (select id from one_session), '{"hz": null, "fluence": 10}', null) ? 'hz'),
  'Karin (a calendar client): a field cleared');
-- (the row is sent whole: what is not sent is cleared)
select pg_temp.check((select prev_params ->> 'fluence' = '12.5' and prev_params ->> 'hz' = '2' and prev_notes = 'גל'
    and fields = array['areas', 'energy', 'fluence', 'hz', 'signature']
  from public.client_session_edits where session_id = (select id from one_session) order by at desc, id desc limit 1),
  'the last change: the values before it');
-- who may not
select pg_temp.refused_with(format($$select public.client_session_details_as(%L, %L, %L, '{}', null)$$, :'ED', :'A', (select id from one_session)),
  'not allowed', 'a full editor not marked for the client file: no health data');
select pg_temp.refused_with(format($$select public.client_session_details_as(%L, %L, %L, '{}', null)$$, :'KA', :'A', (select id from one_session)),
  'not allowed', 'a cashier: no');
select pg_temp.refused_with(format($$select public.client_session_details_as(%L, %L, %L, '{}', null)$$, :'OB', :'B', (select id from one_session)),
  'not allowed', 'another business: not found, nothing told');
select pg_temp.refused_with(format($$select public.client_session_details_as(%L, %L, %L, '{}', null)$$, :'OA', :'A',
  (select id from public.client_sessions where appointment_id = '00000000-0000-0000-0000-000093001001')),
  'session_cancelled', 'a cancelled session does not change');

-- ======================================================================================================================
-- 6. the card's sessions (the tracking table)
-- ======================================================================================================================
create temp table seen as select * from public.client_package_sessions_as(:'GAL', :'A', '00000000-0000-0000-0000-00009300d101');
select pg_temp.check((select count(*) filter (where returned_at is null) = 3 and count(*) filter (where returned_at is not null) >= 1
  and array_agg(number order by at) filter (where returned_at is null) = array[1, 2, 3]
  and bool_and(number is null) filter (where returned_at is not null) from seen), 'numbered 1..3 among the active, the returned ones shown');
select pg_temp.check((select staff_id::text = :'ST1' and staff_name = 'שגית' and auto and return_reason = 'הטיפול בוטל: התור בוטל'
  from seen where appointment_id = '00000000-0000-0000-0000-000093001001'), 'the appointment''s practitioner, and why it was returned');
select pg_temp.check((select count(*) = 1 from public.client_file_views where business_id = :'A' and user_id = :'GAL' and lead_id = :'MAYA'
  and object = 'client_file'), 'the opening is logged (9100)');
select pg_temp.check((select bool_and(a not in ('price', 'document_id', 'paid')) from pg_proc p, unnest(p.proargnames) a
  where p.oid = 'public.client_package_sessions_as(uuid, uuid, uuid)'::regprocedure), 'the sessions carry no money column');
select pg_temp.check((select edited_by::text = :'KAR' and params ->> 'fluence' = '10' and not params ? 'hz' and notes = 'גל'
  from seen where session_id = (select id from one_session)), 'the last change of the row, and its params');
select pg_temp.refused_with(format($$select * from public.client_package_sessions_as(%L, %L, '00000000-0000-0000-0000-00009300d101')$$, :'ED', :'A'),
  'not allowed', 'a full editor not marked: no sessions');
select pg_temp.refused_with(format($$select * from public.client_package_sessions_as(%L, %L, '00000000-0000-0000-0000-00009300d101')$$, :'OB', :'B'),
  'not allowed', 'another business: no sessions');
select pg_temp.refused_with(format($$select * from public.client_package_sessions_as(%L, %L, '00000000-0000-0000-0000-00009300d008')$$, :'KAR', :'A'),
  'not allowed', 'Karin: Tal is not in the calendar');

-- ======================================================================================================================
-- 7. the appointment's card (the appointment sheet)
-- ======================================================================================================================
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select package_id = '00000000-0000-0000-0000-00009300d101' and returned_at is not null and number is null
    and return_reason = 'הטיפול בוטל: התור בוטל'
  from public.appointment_card_as(:'GAL', :'A', '00000000-0000-0000-0000-000093001001') limit 1), 'a cancelled appointment: its card, the punch returned');
select pg_temp.check((select package_id in ('00000000-0000-0000-0000-00009300d101', '00000000-0000-0000-0000-00009300d102')
    and returned_at is null and number between 1 and 3 and kind = 'record'
    and remaining = sessions_total - pg_temp.used(package_id)
    and number = (select n from (select v.id, row_number() over (order by coalesce(vs.at, v.used_at), v.used_at, v.id) n
                                   from public.client_package_uses v left join public.client_sessions vs on vs.id = v.session_id
                                  where v.package_id = c.package_id and v.returned_at is null) z
                   where z.id = (select u.id from public.client_package_uses u
                                  where u.appointment_id = '00000000-0000-0000-0000-000093001025' and u.returned_at is null))
  from public.appointment_card_as(:'GAL', :'A', '00000000-0000-0000-0000-000093001025') c), 'a punched appointment: the card, the punch''s number');
select pg_temp.as_(:'GAL');
select pg_temp.check((select count(*) = 1 from public.appointment_card('00000000-0000-0000-0000-000093001025')), 'Gal, from the browser');
select pg_temp.check((select bool_and(a not in ('price', 'document_id', 'paid', 'params', 'notes')) from pg_proc p, unnest(p.proargnames) a
  where p.oid = 'public.appointment_card(uuid)'::regprocedure), 'no money, no health data');
select pg_temp.as_(:'KAR');
select pg_temp.check((select count(*) = 1 from public.appointment_card('00000000-0000-0000-0000-000093001009')),
  'Karin: an appointment of the calendar (Dana is in it now)');
select pg_temp.as_(:'VA');
select pg_temp.refused_with($$select * from public.appointment_card('00000000-0000-0000-0000-000093001025')$$, 'not allowed', 'a viewer: no');
select pg_temp.as_(:'KA');
select pg_temp.refused_with($$select * from public.appointment_card('00000000-0000-0000-0000-000093001025')$$, 'not allowed', 'a cashier: no');
select pg_temp.as_(:'OB');
select pg_temp.refused_with($$select * from public.appointment_card('00000000-0000-0000-0000-000093001025')$$, 'not allowed', 'another business: no');

-- ======================================================================================================================
-- 8. a purged client file: the punch never comes again, the give-back still returns it; the previous values emptied
-- ======================================================================================================================
select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.client_file_signature_paths(:'OA', :'A', :'MAYA') = array[:'A' || '/' || :'MAYA' || '/sig.png'],
  'the signatures of the tracking rows, for the purge route (before the purge)');
select pg_temp.refused_with(format($$select public.client_file_signature_paths(%L, %L, %L)$$, :'GAL', :'A', :'MAYA'), 'not allowed',
  'the signatures: the owner only');
select pg_temp.refused_with(format($$select public.client_file_signature_paths(%L, %L, %L)$$, :'OB', :'B', :'MAYA'), 'not allowed',
  'the signatures: not another business''s client');
select public.client_file_purge(:'OA', :'A', :'MAYA');
select pg_temp.check((select count(*) = 0 from public.client_sessions where lead_id = :'MAYA'), 'Maya''s client file purged');
select pg_temp.check((select count(*) > 0 and bool_and(session_id is null) from public.client_package_uses
  where appointment_id = '00000000-0000-0000-0000-000093001025' and returned_at is null), 'the deduction stays, without its session');
select pg_temp.check(public.client_session_edits_scrub() >= 2, 'the previous values of the purged sessions emptied');
select pg_temp.check((select count(*) > 0 and bool_and(prev_params is null and prev_notes is null and scrubbed_at is not null)
  from public.client_session_edits where lead_id = :'MAYA'), '... who and when kept');
select pg_temp.check(public.client_session_edits_scrub() = 0, 'the scrub again: nothing');
select public.package_auto_punch();
select pg_temp.check((select count(*) = 1 from public.client_package_uses where appointment_id = '00000000-0000-0000-0000-000093001025' and returned_at is null)
  and (select count(*) = 0 from public.client_sessions where appointment_id = '00000000-0000-0000-0000-000093001025'),
  'after the purge: not punched again');
update public.appointments set status = 'cancelled' where id = '00000000-0000-0000-0000-000093001025';
select pg_temp.check((select returned_at is not null and return_reason = 'הטיפול בוטל: התור בוטל' and appointment_release = 'cancelled'
  from public.client_package_uses where appointment_id = '00000000-0000-0000-0000-000093001025'), 'cancelled after the purge: the punch returned');
update public.appointments set status = 'done' where id = '00000000-0000-0000-0000-000093001025';
select public.package_auto_punch();
select pg_temp.check(pg_temp.punched('00000000-0000-0000-0000-000093001025') = 1
  and (select count(*) = 1 from public.client_package_uses where appointment_id = '00000000-0000-0000-0000-000093001025' and returned_at is null),
  'restored: punched again, under a new treatment of the card');
select pg_temp.check((select count(*) = 1 from public.client_package_uses where appointment_id = '00000000-0000-0000-0000-000093001001'
  and returned_at is not null and appointment_release = 'cancelled'), 'a give-back marks the deduction too');

-- ======================================================================================================================
-- 9. a run takes only appointments a card can punch now: 501 that cannot never hide one that can
-- ======================================================================================================================
\set LIA  '00000000-0000-0000-0000-00009300c006'
\set ST2  '00000000-0000-0000-0000-00009300f002'
select pg_temp.as_(null, 'postgres');
insert into public.leads (id, user_id, business_id, name, phone) values (:'LIA', :'OA', :'A', 'ליה', '0500000006');
insert into public.lead_staff (id, business_id, name, phone, practitioner, color) values (:'ST2', :'A', 'מטפלת ב', null, true, 'blue');
insert into public.client_packages (id, user_id, business_id, lead_id, name, sessions_total, price, kind, booking_service_ids, sold_on, valid_until) values
  ('00000000-0000-0000-0000-00009300d201', :'OA', :'A', :'LIA', 'פגה', 3, 0, 'record', array[:'S3']::uuid[], public.il_today() - 13, public.il_today() - 12),
  ('00000000-0000-0000-0000-00009300d202', :'OA', :'A', :'LIA', 'בתוקף', 3, 0, 'record', array[:'S1']::uuid[], public.il_today() - 13, null);
select pg_temp.backdate(id, now() - interval '13 days') from public.client_packages
 where id in ('00000000-0000-0000-0000-00009300d201', '00000000-0000-0000-0000-00009300d202');
insert into public.appointments (user_id, business_id, lead_id, service_id, name, start_at, end_at, status, staff_id)
select :'OA', :'A', :'LIA', :'S3', 'ליה', now() - interval '11 days' + g * interval '15 minutes',
       now() - interval '11 days' + g * interval '15 minutes' + interval '10 minutes', 'done', :'ST2'
  from generate_series(0, 500) g;
select pg_temp.appt('00000000-0000-0000-0000-000093001030', :'A', :'LIA', :'S1', interval '1 day', 'done', :'ST2');
select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.package_auto_punch() = 1, 'the punchable one found behind 501 appointments of an expired card');
select pg_temp.check(pg_temp.punched('00000000-0000-0000-0000-000093001030') = 1, '... its own');

-- ======================================================================================================================
-- 10. a service added later: the services already on the card keep their time
-- ======================================================================================================================
\set ZOE  '00000000-0000-0000-0000-00009300c007'
select pg_temp.as_(null, 'postgres');
insert into public.leads (id, user_id, business_id, name, phone) values (:'ZOE', :'OA', :'A', 'זואי', '0500000007');
insert into public.client_packages (id, user_id, business_id, lead_id, name, sessions_total, price, kind, booking_service_ids) values
  ('00000000-0000-0000-0000-00009300d301', :'OA', :'A', :'ZOE', 'לייזר', 4, 0, 'record', array[:'S1']::uuid[]);
select pg_temp.backdate('00000000-0000-0000-0000-00009300d301', now() - interval '5 days');
select pg_temp.appt('00000000-0000-0000-0000-000093001041', :'A', :'ZOE', :'S1', interval '1 day 10 hours');   -- A, on the card
select pg_temp.appt('00000000-0000-0000-0000-000093001042', :'A', :'ZOE', :'S2', interval '1 day 12 hours');   -- B, before B was added
-- B is added before the next run
select pg_temp.as_(null, 'service_role');
select public.client_package_set_services_as(:'OA', :'A', '00000000-0000-0000-0000-00009300d301', array[:'S1', :'S2']::uuid[]);
select public.package_auto_punch();
select pg_temp.check(pg_temp.punched('00000000-0000-0000-0000-000093001041') = 1, 'adding a service: the appointment of a service already on the card is still punched');
select pg_temp.check(pg_temp.punched('00000000-0000-0000-0000-000093001042') = 0, '... and one of the service added, which ended before it was added, is not');

-- the old rows of both clinics, after everything: as they were
select pg_temp.as_(null, 'postgres');
select pg_temp.check((select count(*) = 0 from (select * from before_rows where t in ('use', 'session')
                                            except all select * from pg_temp.snap()) z),
  'the deductions and sessions of before: untouched by the punch and the give-back');

rollback;
