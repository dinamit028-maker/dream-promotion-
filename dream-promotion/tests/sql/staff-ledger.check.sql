-- "סגירת יום" — the practitioner's internal ledger (migration 20261227009400) on a real Postgres (tests/sql/run.sh).
-- Tried as the server (service_role — the only role with the functions), the signed-in roles (refused) and the database
-- owner (the SQL Editor — the lock holds for it too); the superuser only builds the world.
-- Fixtures only, every value made up (e-mails at example.test, phones 050-00000NN):
--   Clinic A  owner OA (owner, full), Karin KAR (calendar — linked to the practitioner STK), Gal GAL (calendar — linked to
--             STG), Dina DIN (agenda, not linked), viewer VA (viewer — linked to STV), cashier KA (register), editor ED (full)
--             practitioners STK "קרין", STG "גל", STV "ורד" (in the ledger), STX "שקד" (practitioner, not in it),
--             STN "נגה" (on the team, not a practitioner)       clients NOA "נועה כהן", DAN "דנה לוי"
--   Clinic B  owner OB, practitioner STB "בתיה" (in B's ledger), client MIC "מיכל"
--   Clinic C  owner OC, practitioner STC — no ledger settings at all
-- The whole file is one transaction, rolled back at its end. Every check raises "CHECK FAILED: …".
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
create or replace function pg_temp.as_(uid text, r text default 'authenticated') returns void language plpgsql as $$
begin
  perform set_config('role', 'none', true);
  perform set_config('role', r, true);
  perform set_config('request.jwt.claim.sub', coalesce(uid, ''), true), set_config('request.jwt.claim.role', r, true),
          set_config('request.jwt.claims', '', true);
end $$;
create or replace function pg_temp.su() returns void language plpgsql as $$
begin perform set_config('role', 'none', true); perform set_config('request.jwt.claim.sub', '', true); end $$;
grant execute on function pg_temp.check(boolean, text), pg_temp.refused_with(text, text, text), pg_temp.as_(text, text), pg_temp.su()
  to authenticated, service_role, anon;

\set A   '00000000-0000-0000-0000-00009400b001'
\set B   '00000000-0000-0000-0000-00009400b002'
\set C   '00000000-0000-0000-0000-00009400b003'
\set OA  '00000000-0000-0000-0000-00009400a001'
\set KAR '00000000-0000-0000-0000-00009400a002'
\set GAL '00000000-0000-0000-0000-00009400a003'
\set DIN '00000000-0000-0000-0000-00009400a004'
\set VA  '00000000-0000-0000-0000-00009400a005'
\set KA  '00000000-0000-0000-0000-00009400a006'
\set ED  '00000000-0000-0000-0000-00009400a007'
\set OB  '00000000-0000-0000-0000-00009400a008'
\set OC  '00000000-0000-0000-0000-00009400a009'
\set STK '00000000-0000-0000-0000-00009400f001'
\set STG '00000000-0000-0000-0000-00009400f002'
\set STV '00000000-0000-0000-0000-00009400f003'
\set STX '00000000-0000-0000-0000-00009400f004'
\set STN '00000000-0000-0000-0000-00009400f005'
\set STB '00000000-0000-0000-0000-00009400f009'
\set STC '00000000-0000-0000-0000-00009400f00c'
\set NOA '00000000-0000-0000-0000-00009400c001'
\set DAN '00000000-0000-0000-0000-00009400c002'
\set MIC '00000000-0000-0000-0000-00009400c009'
\set S1  '00000000-0000-0000-0000-00009400e001'
\set S9  '00000000-0000-0000-0000-00009400e009'
\set PK  '00000000-0000-0000-0000-00009400d001'
\set PKB '00000000-0000-0000-0000-00009400d009'
-- appointments: AK1 Karin 10.11 10:00 (Noa, laser — punched by the card), AK2 Karin 10.11 12:00 cancelled (Dana),
-- AKL Karin 10.11 23:30 Israel (no client card, "אורחת"), AKN Karin 11.11 00:30 Israel (= 10.11 22:30 UTC),
-- AKR Karin 11.11 (punched and given back), AKO Karin 5.10 (punched — October), AG1 Gal 10.11 (punched), AB1 clinic B 10.11
\set AK1 '00000000-0000-0000-0000-000094001001'
\set AK2 '00000000-0000-0000-0000-000094001002'
\set AKL '00000000-0000-0000-0000-000094001003'
\set AKN '00000000-0000-0000-0000-000094001004'
\set AKR '00000000-0000-0000-0000-000094001005'
\set AKO '00000000-0000-0000-0000-000094001006'
\set AG1 '00000000-0000-0000-0000-000094001007'
\set AB1 '00000000-0000-0000-0000-000094001009'
\set L1 '00000000-0000-0000-0000-000094002001'
\set L2 '00000000-0000-0000-0000-000094002002'
\set L3 '00000000-0000-0000-0000-000094002003'
\set L4 '00000000-0000-0000-0000-000094002004'
\set L5 '00000000-0000-0000-0000-000094002005'
\set L6 '00000000-0000-0000-0000-000094002006'
\set L7 '00000000-0000-0000-0000-000094002007'
\set L8 '00000000-0000-0000-0000-000094002008'
\set LB '00000000-0000-0000-0000-000094002009'
\set L9 '00000000-0000-0000-0000-00009400200a'
\set L10 '00000000-0000-0000-0000-00009400200b'

-- ---- the world (as the superuser) ----------------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  (:'OA', 'oa@ledger-a.example.test'), (:'KAR', 'karin@ledger-a.example.test'), (:'GAL', 'gal@ledger-a.example.test'),
  (:'DIN', 'dina@ledger-a.example.test'), (:'VA', 'va@ledger-a.example.test'), (:'KA', 'ka@ledger-a.example.test'),
  (:'ED', 'ed@ledger-a.example.test'), (:'OB', 'ob@ledger-b.example.test'), (:'OC', 'oc@ledger-c.example.test');
insert into public.businesses (id, name, slug) values
  (:'A', 'Ledger A', 'sl-ledger-a'), (:'B', 'Ledger B', 'sl-ledger-b'), (:'C', 'Ledger C', 'sl-ledger-c');
insert into public.business_members (business_id, user_id, role, access) values
  (:'A', :'OA', 'owner', 'full'), (:'A', :'KAR', 'editor', 'calendar'), (:'A', :'GAL', 'editor', 'calendar'),
  (:'A', :'DIN', 'editor', 'agenda'), (:'A', :'VA', 'viewer', 'full'), (:'A', :'KA', 'editor', 'register'),
  (:'A', :'ED', 'editor', 'full'), (:'B', :'OB', 'owner', 'full'), (:'C', :'OC', 'owner', 'full');
insert into public.lead_staff (id, business_id, name, phone, practitioner, member_user_id) values
  (:'STK', :'A', 'קרין', null, true, :'KAR'), (:'STG', :'A', 'גל', null, true, :'GAL'), (:'STV', :'A', 'ורד', null, true, :'VA'),
  (:'STX', :'A', 'שקד', null, true, null), (:'STN', :'A', 'נגה', '972500000005', false, null),
  (:'STB', :'B', 'בתיה', null, true, :'OB'), (:'STC', :'C', 'צליל', null, true, :'OC');
insert into public.leads (id, user_id, business_id, name, phone) values
  (:'NOA', :'OA', :'A', 'נועה כהן', '0500000001'), (:'DAN', :'OA', :'A', 'דנה לוי', '0500000002'),
  (:'MIC', :'OB', :'B', 'מיכל', '0500000009');
insert into public.booking_services (id, user_id, business_id, name, minutes) values
  (:'S1', :'OA', :'A', 'לייזר רגליים', 30), (:'S9', :'OB', :'B', 'לייזר', 30);
insert into public.appointments (id, user_id, business_id, lead_id, service_id, name, start_at, end_at, status, staff_id) values
  (:'AK1', :'OA', :'A', :'NOA', :'S1', 'נועה', '2026-11-10 10:00 Asia/Jerusalem', '2026-11-10 10:30 Asia/Jerusalem', 'done', :'STK'),
  (:'AK2', :'OA', :'A', :'DAN', :'S1', 'דנה', '2026-11-10 12:00 Asia/Jerusalem', '2026-11-10 12:30 Asia/Jerusalem', 'cancelled', :'STK'),
  (:'AKL', :'OA', :'A', null, null, 'אורחת', '2026-11-10 23:30 Asia/Jerusalem', '2026-11-10 23:50 Asia/Jerusalem', 'done', :'STK'),
  (:'AKN', :'OA', :'A', :'DAN', :'S1', 'דנה', '2026-11-10 22:30 UTC', '2026-11-10 22:50 UTC', 'done', :'STK'),
  (:'AKR', :'OA', :'A', :'DAN', :'S1', 'דנה', '2026-11-11 15:00 Asia/Jerusalem', '2026-11-11 15:30 Asia/Jerusalem', 'no_show', :'STK'),
  (:'AKO', :'OA', :'A', :'NOA', :'S1', 'נועה', '2026-10-05 09:00 Asia/Jerusalem', '2026-10-05 09:30 Asia/Jerusalem', 'done', :'STK'),
  (:'AG1', :'OA', :'A', :'DAN', :'S1', 'דנה', '2026-11-10 10:00 Asia/Jerusalem', '2026-11-10 10:30 Asia/Jerusalem', 'done', :'STG'),
  (:'AB1', :'OB', :'B', :'MIC', :'S9', 'מיכל', '2026-11-10 10:00 Asia/Jerusalem', '2026-11-10 10:30 Asia/Jerusalem', 'done', :'STB');
-- the cards and their punches (written as 9300's automatic punch leaves them; the triggers bypassed — fixtures only)
select set_config('session_replication_role', 'replica', true);
insert into public.client_packages (id, user_id, business_id, lead_id, name, sessions_total, price, kind, booking_service_ids) values
  (:'PK', :'OA', :'A', :'NOA', 'סדרת לייזר 6', 6, 0, 'record', array[:'S1']::uuid[]),
  ('00000000-0000-0000-0000-00009400d002', :'OA', :'A', :'DAN', 'סדרת לייזר דנה', 6, 0, 'record', array[:'S1']::uuid[]),
  (:'PKB', :'OB', :'B', :'MIC', 'סדרה ב', 6, 0, 'record', array[:'S9']::uuid[]);
insert into public.client_package_uses (business_id, package_id, lead_id, appointment_id, used_at, returned_at) values
  (:'A', :'PK', :'NOA', :'AK1', now(), null),
  (:'A', '00000000-0000-0000-0000-00009400d002', :'DAN', :'AKR', now(), now()),
  (:'A', :'PK', :'NOA', :'AKO', now(), null),
  (:'A', '00000000-0000-0000-0000-00009400d002', :'DAN', :'AG1', now(), null),
  (:'B', :'PKB', :'MIC', :'AB1', now(), null);
select set_config('session_replication_role', 'origin', true);

-- ---- rows that were there before (both ledgers): the second run of the migration leaves them exactly as they are -----------------
insert into public.staff_ledger_settings (business_id, staff_ids) values (:'A', array[:'STK', :'STG', :'STV']::uuid[]), (:'B', array[:'STB']::uuid[]);
insert into public.staff_ledger_days (business_id, staff_id, day, day_fee, note) values
  (:'A', :'STK', '2026-09-01', 350, 'ישן'), (:'B', :'STB', '2026-09-01', 300, '');
insert into public.staff_ledger_lines (id, business_id, staff_id, day, client_name, amount, method) values
  ('00000000-0000-0000-0000-0000940020a1', :'A', :'STK', '2026-09-01', 'לקוחה ישנה', 250, 'cash'),
  (:'LB', :'B', :'STB', '2026-09-01', 'לקוחה ב', 99.90, 'bit');
insert into public.staff_ledger_months (business_id, staff_id, month, approved_at) values
  (:'A', :'STK', '2026-09-01', now()), (:'B', :'STB', '2026-09-01', now());
create or replace function pg_temp.snap() returns table (t text, r jsonb) language sql as $$
  select 'settings', to_jsonb(g) from public.staff_ledger_settings g
  union all select 'day', to_jsonb(d) from public.staff_ledger_days d
  union all select 'line', to_jsonb(l) from public.staff_ledger_lines l
  union all select 'month', to_jsonb(m) from public.staff_ledger_months m
  union all select 'event', to_jsonb(e) from public.staff_ledger_events e
  union all select 'appt', to_jsonb(a) from public.appointments a
   where a.business_id in ('00000000-0000-0000-0000-00009400b001', '00000000-0000-0000-0000-00009400b002')
  union all select 'use', to_jsonb(u) from public.client_package_uses u
   where u.business_id in ('00000000-0000-0000-0000-00009400b001', '00000000-0000-0000-0000-00009400b002');
$$;
create temp table before_rows as select * from pg_temp.snap();
select pg_temp.check((select count(*) from before_rows where t = 'event') >= 8, 'the rows of before were logged (settings, days, lines, months)');

-- the migration a second time: nothing changes
\i supabase/migrations/20261227009400_staff_ledger.sql
select pg_temp.check((select count(*) from (select * from pg_temp.snap() except all select * from before_rows) x) = 0
                 and (select count(*) from (select * from before_rows except all select * from pg_temp.snap()) x) = 0,
  'the second run changed no row of the two ledgers, the appointments or the punches');
select pg_temp.check((select array_agg(day_fee order by business_id) from public.staff_ledger_days where day = '2026-09-01') = array[350.00, 300.00]::numeric[],
  'the days of before keep their fee');

-- ---- 1. the server's only ---------------------------------------------------------------------------------------------------------
select pg_temp.check((select bool_and(c.relrowsecurity) from pg_class c
                       where c.oid in ('public.staff_ledger_settings'::regclass, 'public.staff_ledger_days'::regclass, 'public.staff_ledger_lines'::regclass,
                                       'public.staff_ledger_months'::regclass, 'public.staff_ledger_events'::regclass)), 'RLS on the five tables');
select pg_temp.check(not exists (select 1 from pg_policies where tablename like 'staff\_ledger\_%' and permissive = 'PERMISSIVE'), 'no permissive policy');
select pg_temp.check(not exists (select 1 from information_schema.role_table_grants
                                  where table_name like 'staff\_ledger\_%' and grantee in ('anon', 'authenticated', 'PUBLIC')), 'no privilege to anon / authenticated');
select pg_temp.check(not exists (select 1 from information_schema.role_table_grants
                                  where table_name in ('staff_ledger_days', 'staff_ledger_lines', 'staff_ledger_months', 'staff_ledger_events')
                                    and grantee = 'service_role' and privilege_type <> 'SELECT'), 'service_role only reads the ledger (the functions write)');
select pg_temp.check(not exists (select 1 from information_schema.table_constraints
                                  where table_name like 'staff\_ledger\_%' and constraint_type = 'FOREIGN KEY'), 'no foreign keys (nothing can stop a purge)');
select pg_temp.check(not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'staff\_ledger\_%'
                                    and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))),
  'no ledger function for anon / authenticated');
select pg_temp.check((select bool_and(has_function_privilege('service_role', p.oid, 'execute')) from pg_proc p
                       where p.pronamespace = 'public'::regnamespace and p.proname like 'staff\_ledger\_%\_as'), 'every _as function for service_role');
select pg_temp.check((select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'staff\_ledger\_%\_as') = 12,
  'the twelve server functions');

select pg_temp.as_(:'KAR');
select pg_temp.refused_with('select count(*) from public.staff_ledger_lines', 'permission denied', 'a signed-in user does not read the lines');
select pg_temp.refused_with(format('select public.staff_ledger_day_as(%L, %L, %L, %L)', :'KAR', :'A', :'STK', '2026-11-10'),
  'permission denied', 'a signed-in user does not run the server''s function');
select pg_temp.as_(null, 'anon');
select pg_temp.refused_with('select count(*) from public.staff_ledger_settings', 'permission denied', 'anon reads nothing');
select pg_temp.as_(null, 'service_role');
select pg_temp.refused_with(format($q$insert into public.staff_ledger_lines (id, business_id, staff_id, day, client_name, amount, method)
  values (gen_random_uuid(), %L, %L, '2026-11-10', 'x', 1, 'cash')$q$, :'A', :'STK'), 'permission denied', 'the server writes lines only through the functions');
select pg_temp.su();

-- ---- 2. who opens a ledger --------------------------------------------------------------------------------------------------------
select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.staff_ledger_role(:'OA', :'A', :'STK') = 'owner', 'the owner — owner');
select pg_temp.check(public.staff_ledger_role(:'OA', :'A', :'STG') = 'owner', 'the owner — every ledger practitioner');
select pg_temp.check(public.staff_ledger_role(:'KAR', :'A', :'STK') = 'self', 'Karin — her own');
select pg_temp.check(public.staff_ledger_role(:'KAR', :'A', :'STG') is null, 'Karin — not Gal''s');
select pg_temp.check(public.staff_ledger_role(:'GAL', :'A', :'STG') = 'self', 'Gal — her own');
select pg_temp.check(public.staff_ledger_role(:'GAL', :'A', :'STK') is null, 'another calendar member — not Karin''s');
select pg_temp.check(public.staff_ledger_role(:'DIN', :'A', :'STK') is null, 'an agenda member not linked — none');
select pg_temp.check(public.staff_ledger_role(:'VA', :'A', :'STV') is null, 'a viewer, even linked — none');
select pg_temp.check(public.staff_ledger_role(:'KA', :'A', :'STK') is null, 'the cashier — none');
-- a cashier linked to a ledger practitioner: still none (register access never opens a ledger)
select pg_temp.su();
update public.lead_staff set member_user_id = :'KA' where id = :'STG';
select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.staff_ledger_role(:'KA', :'A', :'STG') is null, 'a cashier linked to a practitioner — none');
select pg_temp.check((public.staff_ledger_me_as(:'KA', :'A') ->> 'enabled')::boolean = false, 'me: a linked cashier — off');
select pg_temp.refused_with(format('select public.staff_ledger_day_as(%L, %L, %L, %L)', :'KA', :'A', :'STG', '2026-11-10'), 'not allowed', 'a linked cashier does not open the day');
select pg_temp.su();
update public.lead_staff set member_user_id = :'GAL' where id = :'STG';
select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.staff_ledger_role(:'ED', :'A', :'STK') is null, 'an editor with full access, not the owner — none');
select pg_temp.check(public.staff_ledger_role(:'OA', :'A', :'STX') is null, 'a practitioner not in the ledger — none, even for the owner');
select pg_temp.check(public.staff_ledger_role(:'OB', :'A', :'STK') is null, 'the owner of B — not in A');
select pg_temp.check(public.staff_ledger_role(:'OA', :'B', :'STB') is null, 'the owner of A — not in B');
select pg_temp.check(public.staff_ledger_role(:'OB', :'B', :'STB') = 'owner', 'B''s owner — owner of B''s ledger');
select pg_temp.check(public.staff_ledger_role(:'OB', :'B', :'STK') is null, 'A''s practitioner through B — none');
select pg_temp.check(public.staff_ledger_role(:'OC', :'C', :'STC') is null, 'no settings — none');

select pg_temp.check(public.staff_ledger_me_as(:'OA', :'A') = jsonb_build_object('enabled', true, 'is_owner', true, 'day_fee', 350.00, 'owner_label', 'בעלת העסק',
  'staff', jsonb_build_array(jsonb_build_object('id', :'STG', 'name', 'גל'), jsonb_build_object('id', :'STV', 'name', 'ורד'),
                             jsonb_build_object('id', :'STK', 'name', 'קרין'))), 'me: the owner — every ledger practitioner, by name');
select pg_temp.check(public.staff_ledger_me_as(:'KAR', :'A') = jsonb_build_object('enabled', true, 'is_owner', false, 'day_fee', 350.00, 'owner_label', 'בעלת העסק',
  'staff', jsonb_build_array(jsonb_build_object('id', :'STK', 'name', 'קרין'))), 'me: Karin — only herself');
select pg_temp.check((public.staff_ledger_me_as(:'DIN', :'A') ->> 'enabled')::boolean = false
                 and public.staff_ledger_me_as(:'DIN', :'A') -> 'staff' = '[]'::jsonb, 'me: a member with no ledger — off');
select pg_temp.check((public.staff_ledger_me_as(:'VA', :'A') ->> 'enabled')::boolean = false, 'me: the viewer — off');
select pg_temp.check((public.staff_ledger_me_as(:'KA', :'A') ->> 'enabled')::boolean = false, 'me: the cashier — off');
select pg_temp.check((public.staff_ledger_me_as(:'OB', :'A') ->> 'enabled')::boolean = false, 'me: another business''s owner — off');
select pg_temp.check((public.staff_ledger_me_as(:'OC', :'C') ->> 'enabled')::boolean = false, 'me: no settings — off');
select pg_temp.check(public.staff_ledger_me_as(:'OB', :'B') -> 'staff' = jsonb_build_array(jsonb_build_object('id', :'STB', 'name', 'בתיה')),
  'me: B''s owner — B''s practitioner only');
select pg_temp.check(public.staff_ledger_me_as(null, :'A') ->> 'enabled' = 'false', 'me: no user — off');

-- ---- 3. the day: appointments by the Israel day, the card mark, nothing yet ---------------------------------------------------------
create temp table r (k text primary key, v jsonb);
grant all on r to service_role;
insert into r select 'd1', public.staff_ledger_day_as(:'KAR', :'A', :'STK', '2026-11-10');
select pg_temp.check((select jsonb_agg(x ->> 'id') from r, jsonb_array_elements(v -> 'appointments') x where k = 'd1')
                     = jsonb_build_array(:'AK1', :'AK2', :'AKL'),
  'the day: Karin''s three appointments of 10.11 by Israel time, in order (not 00:30 of 11.11, not Gal''s, not clinic B''s)');
select pg_temp.check((select v -> 'appointments' -> 0 from r where k = 'd1') = jsonb_build_object(
    'id', :'AK1', 'start_at', '2026-11-10 10:00 Asia/Jerusalem'::timestamptz, 'end_at', '2026-11-10 10:30 Asia/Jerusalem'::timestamptz,
    'status', 'done', 'lead_id', :'NOA', 'client_name', 'נועה כהן', 'service_name', 'לייזר רגליים',
    'card', jsonb_build_object('package_id', :'PK', 'name', 'סדרת לייזר 6')),
  'the day: an appointment — times, status, the client card''s Hebrew name, the service, the card that punched it ("סדרה")');
select pg_temp.check((select v -> 'appointments' -> 1 ->> 'status' = 'cancelled' and v -> 'appointments' -> 1 -> 'card' = 'null'::jsonb
                        and v -> 'appointments' -> 2 ->> 'client_name' = 'אורחת' and v -> 'appointments' -> 2 -> 'lead_id' = 'null'::jsonb
                        and v -> 'appointments' -> 2 ->> 'service_name' = '' from r where k = 'd1'),
  'the day: a cancelled one keeps its status (the screen greys it), no card; one without a client card — the appointment''s name');
select pg_temp.check((select v -> 'lines' = '[]'::jsonb and (v -> 'day' ->> 'worked')::boolean = false and (v ->> 'locked')::boolean = false
                        and v ->> 'role' = 'self' and v ->> 'staff_name' = 'קרין' and v ->> 'date' = '2026-11-10'
                        and v -> 'totals' = '{"cash": 0, "bit": 0, "paybox": 0, "credit": 0, "transfer": 0, "total": 0, "count": 0,
                          "by_receiver": {"staff": {"cash": 0, "bit": 0, "paybox": 0, "credit": 0, "transfer": 0, "total": 0, "count": 0},
                                          "owner": {"cash": 0, "bit": 0, "paybox": 0, "credit": 0, "transfer": 0, "total": 0, "count": 0}}}'::jsonb
                        and v ->> 'owner_label' = 'בעלת העסק'
                        from r where k = 'd1'), 'the day: nothing yet — not worked, no line, zero totals (every key, both sides); the owner''s label');
select pg_temp.check((public.staff_ledger_day_as(:'KAR', :'A', :'STK', '2026-11-11') -> 'appointments' -> 0 ->> 'id') = :'AKN',
  'the day: 22:30 UTC of 10.11 is 00:30 of 11.11 in Israel');
select pg_temp.check((public.staff_ledger_day_as(:'KAR', :'A', :'STK', '2026-11-11') -> 'appointments' -> 1 -> 'card') = 'null'::jsonb,
  'the day: a punch given back is no "סדרה"');
select pg_temp.check(public.staff_ledger_day_as(:'OA', :'A', :'STK', '2026-11-10') ->> 'role' = 'owner', 'the owner opens Karin''s day');
select pg_temp.refused_with(format('select public.staff_ledger_day_as(%L, %L, %L, %L)', :'GAL', :'A', :'STK', '2026-11-10'), 'not allowed', 'Gal does not open Karin''s day');
select pg_temp.refused_with(format('select public.staff_ledger_day_as(%L, %L, %L, %L)', :'KA', :'A', :'STK', '2026-11-10'), 'not allowed', 'the cashier does not');
select pg_temp.refused_with(format('select public.staff_ledger_day_as(%L, %L, %L, %L)', :'VA', :'A', :'STV', '2026-11-10'), 'not allowed', 'the viewer does not (her own neither)');
select pg_temp.refused_with(format('select public.staff_ledger_day_as(%L, %L, %L, %L)', :'OB', :'B', :'STK', '2026-11-10'), 'not allowed', 'never through another business');
select pg_temp.refused_with(format('select public.staff_ledger_day_as(%L, %L, %L, %L)', :'OB', :'A', :'STK', '2026-11-10'), 'not allowed', 'B''s owner does not open A');
select pg_temp.refused_with(format('select public.staff_ledger_day_as(%L, %L, %L, %L)', :'OC', :'C', :'STC', '2026-11-10'), 'not allowed', 'no settings — refused');
select pg_temp.refused_with(format('select public.staff_ledger_day_as(%L, %L, %L, null)', :'KAR', :'A', :'STK'), 'not allowed', 'no day — refused');

-- ---- 4. worked days and their fee ------------------------------------------------------------------------------------------------
select pg_temp.check(public.staff_ledger_day_set_as(:'KAR', :'A', :'STK', '2026-11-10', true, null, 'יום לייזר') @>
  '{"worked": true, "day_fee": 350.00, "note": "יום לייזר"}'::jsonb, 'Karin marks 10.11 worked — the fee of the settings (350), a Hebrew note');
select pg_temp.check((public.staff_ledger_day_set_as(:'KAR', :'A', :'STK', '2026-11-10', true) ->> 'note') = 'יום לייזר',
  'marking it again changes nothing (the note kept when none is sent)');
select pg_temp.check((select count(*) from public.staff_ledger_days where business_id = :'A' and staff_id = :'STK' and day = '2026-11-10') = 1, 'one row a day');
select pg_temp.refused_with(format('select public.staff_ledger_settings_as(%L, %L, 400, null)', :'KAR', :'A'), 'not allowed', 'Karin does not set the fee');
select pg_temp.check(public.staff_ledger_settings_as(:'OA', :'A', 400, null) @> '{"day_fee": 400.00, "enabled": true}'::jsonb, 'the owner sets the fee to 400');
select pg_temp.check((public.staff_ledger_day_as(:'KAR', :'A', :'STK', '2026-11-10') -> 'day' ->> 'day_fee')::numeric = 350, 'a marked day keeps its snapshot (350)');
select pg_temp.check((public.staff_ledger_day_set_as(:'KAR', :'A', :'STK', '2026-11-11', true) ->> 'day_fee')::numeric = 400, 'a day marked after it — 400');
select pg_temp.refused_with(format('select public.staff_ledger_day_fee_as(%L, %L, %L, %L, 300, %L)', :'KAR', :'A', :'STK', '2026-11-10', 'x'), 'not allowed', 'Karin does not change a day''s fee');
select pg_temp.check((public.staff_ledger_day_fee_as(:'OA', :'A', :'STK', '2026-11-10', 380, 'סוכם עם קרין') ->> 'day_fee')::numeric = 380, 'the owner corrects the day''s fee');
select pg_temp.check(exists (select 1 from public.staff_ledger_events e where e.entity = 'day' and e.action = 'fee' and e.actor = :'OA'
                                and e.reason = 'סוכם עם קרין' and e.day = '2026-11-10'), 'the correction is logged with who and why');
select pg_temp.refused_with(format('select public.staff_ledger_day_fee_as(%L, %L, %L, %L, 1.234, null)', :'OA', :'A', :'STK', '2026-11-10'), 'ledger_fee', 'a fee is to the agora');
select pg_temp.refused_with(format('select public.staff_ledger_day_fee_as(%L, %L, %L, %L, 100001, null)', :'OA', :'A', :'STK', '2026-11-10'), 'ledger_fee', 'a fee up to 100000');
select pg_temp.refused_with(format('select public.staff_ledger_day_fee_as(%L, %L, %L, %L, 300, null)', :'OA', :'A', :'STK', '2026-11-12'), 'ledger_day_not_worked', 'no fee for a day not worked');
select pg_temp.refused_with(format('select public.staff_ledger_day_set_as(%L, %L, %L, public.il_today() + 1, true)', :'KAR', :'A', :'STK'), 'ledger_day_future', 'not a day after today');
select pg_temp.refused_with(format('select public.staff_ledger_day_set_as(%L, %L, %L, %L, true, null, repeat(%L, 501))', :'KAR', :'A', :'STK', '2026-11-12', 'א'), 'ledger_note', 'a note up to 500');
select pg_temp.refused_with(format('select public.staff_ledger_day_set_as(%L, %L, %L, %L, true)', :'GAL', :'A', :'STK', '2026-11-12'), 'not allowed', 'Gal does not mark Karin''s day');
-- un-mark (a reason), mark again (a new snapshot)
select pg_temp.check(public.staff_ledger_day_set_as(:'KAR', :'A', :'STK', '2026-11-11', false, 'לא עבדתי בסוף') @>
  '{"worked": false, "cancel_reason": "לא עבדתי בסוף"}'::jsonb, 'Karin un-marks 11.11 with a reason');
select pg_temp.check((select cancelled_at is not null and cancelled_by = :'KAR' from public.staff_ledger_days where staff_id = :'STK' and day = '2026-11-11'),
  'un-marked = cancelled, the row stays');
select pg_temp.check(public.staff_ledger_day_set_as(:'KAR', :'A', :'STK', '2026-11-12', false) ->> 'worked' = 'false'
                 and not exists (select 1 from public.staff_ledger_days where staff_id = :'STK' and day = '2026-11-12'), 'un-marking a day never marked — nothing');
select pg_temp.check(public.staff_ledger_settings_as(:'OA', :'A', 420, null) ->> 'day_fee' = '420.00', 'the fee moves to 420');
select pg_temp.check(public.staff_ledger_day_set_as(:'KAR', :'A', :'STK', '2026-11-11', true) @> '{"worked": true, "day_fee": 420.00, "cancelled_at": null}'::jsonb,
  'marked again — worked, the fee of now');
select pg_temp.check((select array_agg(action order by id) from public.staff_ledger_events where entity = 'day' and staff_id = :'STK' and day = '2026-11-11')
                     = array['worked', 'unmarked', 'remarked'], 'the day''s log: worked, unmarked, remarked');
select pg_temp.check((select reason from public.staff_ledger_events where entity = 'day' and day = '2026-11-11' and action = 'unmarked' and staff_id = :'STK') = 'לא עבדתי בסוף',
  'the reason is in the log');

-- ---- 5. lines -----------------------------------------------------------------------------------------------------------------
select pg_temp.check(public.staff_ledger_line_add_as(:'KAR', :'A', :'L1', :'STK', '2026-11-10', :'AK1', null, null, 600, 'credit', 'פנים') = :'L1'::uuid,
  'a line on an appointment: its client card');
select pg_temp.check((select lead_id = :'NOA' and client_name = 'נועה כהן' and amount = 600.00 and created_by = :'KAR' from public.staff_ledger_lines where id = :'L1'),
  'the client card from the appointment, the name from the card');
select pg_temp.check(public.staff_ledger_line_add_as(:'KAR', :'A', :'L2', :'STK', '2026-11-10', :'AK1', :'NOA', 'משהו אחר', 160, 'cash', 'לייזר') = :'L2'::uuid,
  'a second line on the same appointment');
select pg_temp.check((select client_name from public.staff_ledger_lines where id = :'L2') = 'נועה כהן', 'with a client card the card''s name wins');
select pg_temp.check(public.staff_ledger_line_add_as(:'KAR', :'A', :'L3', :'STK', '2026-11-10', null, null, '  יוסי לוי  ', 200, 'bit', '') = :'L3'::uuid,
  'a client not in the calendar — a name only');
select pg_temp.check((select client_name = 'יוסי לוי' and lead_id is null and appointment_id is null from public.staff_ledger_lines where id = :'L3'), 'the name trimmed');
select pg_temp.check(public.staff_ledger_line_add_as(:'KAR', :'A', :'L4', :'STK', '2026-11-10', :'AKL', null, null, 120, 'cash', null) = :'L4'::uuid,
  'an appointment of 23:30 Israel — the same day');
select pg_temp.check((select client_name from public.staff_ledger_lines where id = :'L4') = 'אורחת', 'no client card — the appointment''s name');
select pg_temp.check(public.staff_ledger_line_add_as(:'OA', :'A', :'L5', :'STK', '2026-11-10', null, :'DAN', null, 50, 'paybox', 'רשמה שגית', 'owner') = :'L5'::uuid,
  'the owner adds a line to Karin''s day (a client card without an appointment), money the owner received');
select pg_temp.check((select client_name = 'דנה לוי' and created_by = :'OA' and received_by = 'owner' from public.staff_ledger_lines where id = :'L5'), 'the owner''s line');
select pg_temp.check((select bool_and(received_by = 'staff') from public.staff_ledger_lines where id in (:'L1', :'L2', :'L3', :'L4')),
  'without p_received_by — the practitioner received it');
select pg_temp.check((select details = '{"received_by": "owner"}'::jsonb from public.staff_ledger_events where entity = 'line' and row_id = :'L5' and action = 'added'),
  'the log names who received it');
-- the same id again: the same line, nothing else written
select pg_temp.check(public.staff_ledger_line_add_as(:'KAR', :'A', :'L1', :'STK', '2026-11-10', null, null, 'אחר', 999, 'cash', '') = :'L1'::uuid,
  'a retry with the same id returns it');
select pg_temp.check((select count(*) = 1 and min(amount) = 600 from public.staff_ledger_lines where id = :'L1'), 'one line, as first written');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, %L, %L, %L, null, null, %L, 1, %L, null)', :'GAL', :'A', :'L1', :'STG', '2026-11-10', 'x', 'cash'),
  'not allowed', 'another staff''s retry with that id — refused');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, %L, %L, %L, null, null, %L, 1, %L, null)', :'OA', :'A', :'LB', :'STK', '2026-11-10', 'x', 'cash'),
  'not allowed', 'the id of a line of clinic B — refused');
-- what is refused
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, %L, null, null, 10, %L, null)', :'KAR', :'A', :'STK', '2026-11-10', :'AG1', 'cash'),
  'ledger_appointment', 'another practitioner''s appointment');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, %L, null, null, 10, %L, null)', :'KAR', :'A', :'STK', '2026-11-10', :'AKN', 'cash'),
  'ledger_appointment', 'her appointment of another Israel day (00:30 of 11.11)');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, %L, null, null, 10, %L, null)', :'OA', :'A', :'STK', '2026-11-10', :'AB1', 'cash'),
  'ledger_appointment', 'an appointment of another business');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, %L, %L, null, 10, %L, null)', :'KAR', :'A', :'STK', '2026-11-10', :'AK1', :'DAN', 'cash'),
  'ledger_lead', 'a client card that is not the appointment''s');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, null, %L, null, 10, %L, null)', :'KAR', :'A', :'STK', '2026-11-10', :'MIC', 'cash'),
  'ledger_lead', 'a client card of another business');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, null, null, %L, 10, %L, null)', :'KAR', :'A', :'STK', '2026-11-10', '   ', 'cash'),
  'ledger_client_name', 'no client — a name is required');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, null, null, repeat(%L, 121), 10, %L, null)', :'KAR', :'A', :'STK', '2026-11-10', 'א', 'cash'),
  'ledger_client_name', 'a name up to 120');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, null, null, %L, 0, %L, null)', :'KAR', :'A', :'STK', '2026-11-10', 'x', 'cash'), 'ledger_amount', 'amount 0');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, null, null, %L, -5, %L, null)', :'KAR', :'A', :'STK', '2026-11-10', 'x', 'cash'), 'ledger_amount', 'a negative amount');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, null, null, %L, 10.005, %L, null)', :'KAR', :'A', :'STK', '2026-11-10', 'x', 'cash'), 'ledger_amount', 'an amount below the agora');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, null, null, %L, 1000000.01, %L, null)', :'KAR', :'A', :'STK', '2026-11-10', 'x', 'cash'), 'ledger_amount', 'above 1,000,000');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, null, null, %L, null, %L, null)', :'KAR', :'A', :'STK', '2026-11-10', 'x', 'cash'), 'ledger_amount', 'no amount');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, null, null, %L, 10, %L, null)', :'KAR', :'A', :'STK', '2026-11-10', 'x', 'other'), 'ledger_method', 'an unknown method');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, null, null, %L, 10, %L, repeat(%L, 301))', :'KAR', :'A', :'STK', '2026-11-10', 'x', 'cash', 'א'), 'ledger_note', 'a note up to 300');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, public.il_today() + 1, null, null, %L, 10, %L, null)', :'KAR', :'A', :'STK', 'x', 'cash'), 'ledger_day_future', 'not a day after today');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, null, %L, %L, null, null, %L, 10, %L, null)', :'KAR', :'A', :'STK', '2026-11-10', 'x', 'cash'), 'ledger_id', 'the id is fixed on the device');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, null, null, %L, 10, %L, null)', :'GAL', :'A', :'STK', '2026-11-10', 'x', 'cash'), 'not allowed', 'Gal does not write Karin''s ledger');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, null, null, %L, 10, %L, null)', :'KA', :'A', :'STK', '2026-11-10', 'x', 'cash'), 'not allowed', 'the cashier does not');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, null, null, %L, 10, %L, null)', :'OB', :'B', :'STK', '2026-11-10', 'x', 'cash'), 'not allowed', 'not through another business');
-- the largest amount, on 11.11, then cancelled
select pg_temp.check(public.staff_ledger_line_add_as(:'KAR', :'A', :'L6', :'STK', '2026-11-11', null, null, 'בדיקה', 1000000, 'transfer', null) = :'L6'::uuid, '1,000,000 — allowed');
-- the owner's example: one appointment, 200 to the owner by PayBox and 800 to Karin in cash — two lines, Karin writes both
select pg_temp.check(public.staff_ledger_line_add_as(:'KAR', :'A', :'L9', :'STK', '2026-11-11', :'AKN', null, null, 200, 'paybox', null, 'owner') = :'L9'::uuid
                 and public.staff_ledger_line_add_as(:'KAR', :'A', :'L10', :'STK', '2026-11-11', :'AKN', null, null, 800, 'cash', null, 'staff') = :'L10'::uuid,
  'one appointment, two receivers — the practitioner records both sides');
select pg_temp.check(public.staff_ledger_line_add_as(:'KAR', :'A', :'L9', :'STK', '2026-11-11', :'AKN', null, null, 200, 'paybox', null, 'staff') = :'L9'::uuid
                 and (select received_by from public.staff_ledger_lines where id = :'L9') = 'owner', 'a retry keeps who received it');
select pg_temp.check(public.staff_ledger_line_add_as(:'KAR', :'A', gen_random_uuid(), :'STK', '2026-10-05', null, null, 'בדיקת null', 1, 'cash', null, null) is not null, 'received_by null — written');
select pg_temp.check((select received_by from public.staff_ledger_lines where client_name = 'בדיקת null') = 'staff', 'received_by null — the practitioner');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, null, null, %L, 10, %L, null, %L)', :'KAR', :'A', :'STK', '2026-11-10', 'x', 'cash', 'sagit'),
  'ledger_received_by', 'only staff or owner');
select pg_temp.check(public.staff_ledger_day_as(:'OA', :'A', :'STK', '2026-11-11') -> 'totals' -> 'by_receiver' =
  '{"staff": {"cash": 800.00, "bit": 0, "paybox": 0, "credit": 0, "transfer": 1000000.00, "total": 1000800.00, "count": 2},
    "owner": {"cash": 0, "bit": 0, "paybox": 200.00, "credit": 0, "transfer": 0, "total": 200.00, "count": 1}}'::jsonb,
  'the day by receiver: Karin 800 cash (+ the large line, still active here), the owner 200 PayBox');
select pg_temp.check((public.staff_ledger_day_as(:'OA', :'A', :'STK', '2026-11-11') -> 'lines' -> 1 ->> 'received_by') is not null, 'a line says who received it');
-- cancelling
select pg_temp.refused_with(format('select public.staff_ledger_line_cancel_as(%L, %L, %L, null)', :'GAL', :'A', :'L2'), 'not allowed', 'Gal does not cancel Karin''s line');
select pg_temp.refused_with(format('select public.staff_ledger_line_cancel_as(%L, %L, %L, null)', :'OB', :'B', :'L2'), 'not allowed', 'not through another business');
select pg_temp.refused_with(format('select public.staff_ledger_line_cancel_as(%L, %L, %L, null)', :'KAR', :'A', :'LB'), 'not allowed', 'a line of clinic B — refused');
select public.staff_ledger_line_cancel_as(:'KAR', :'A', :'L2', 'נרשם פעמיים');
select public.staff_ledger_line_cancel_as(:'OA', :'A', :'L6', null);
create temp table c1 as select cancelled_at from public.staff_ledger_lines where id = :'L2';
grant all on c1 to service_role;
select public.staff_ledger_line_cancel_as(:'KAR', :'A', :'L2', 'שוב');
select pg_temp.check((select l.cancelled_at = c.cancelled_at and l.cancel_reason = 'נרשם פעמיים' and l.cancelled_by = :'KAR' from public.staff_ledger_lines l, c1 c where l.id = :'L2'),
  'cancelling again changes nothing');
select pg_temp.check((select cancel_reason is null and cancelled_by = :'OA' from public.staff_ledger_lines where id = :'L6'), 'a cancel without a reason');
insert into r select 'd1b', public.staff_ledger_day_as(:'KAR', :'A', :'STK', '2026-11-10');
select pg_temp.check((select (v -> 'totals') - 'by_receiver' from r where k = 'd1b') = '{"cash": 120.00, "bit": 200.00, "paybox": 50.00, "credit": 600.00, "transfer": 0, "total": 970.00, "count": 4}'::jsonb,
  'the day''s totals by method — active lines only, to the agora');
select pg_temp.check((select v -> 'totals' -> 'by_receiver' from r where k = 'd1b') =
  '{"staff": {"cash": 120.00, "bit": 200.00, "paybox": 0, "credit": 600.00, "transfer": 0, "total": 920.00, "count": 3},
    "owner": {"cash": 0, "bit": 0, "paybox": 50.00, "credit": 0, "transfer": 0, "total": 50.00, "count": 1}}'::jsonb,
  'the day''s totals by who received the money (a cancelled line out of both)');
select pg_temp.check((select jsonb_agg(x ->> 'id') from r, jsonb_array_elements(v -> 'lines') x where k = 'd1b') = jsonb_build_array(:'L1', :'L2', :'L3', :'L4', :'L5'),
  'the day''s lines — the cancelled one too');
select pg_temp.check((select x @> '{"cancelled": true, "cancel_reason": "נרשם פעמיים", "method": "cash", "received_by": "staff"}'::jsonb and x ->> 'amount' = '160.00'
                        from r, jsonb_array_elements(v -> 'lines') x where k = 'd1b' and x ->> 'id' = :'L2'), 'a cancelled line is marked');
select pg_temp.check((select bool_and((x -> 'moved')::boolean = false) from r, jsonb_array_elements(v -> 'lines') x where k = 'd1b'),
  'moved: false on every line whose appointment is still in the day (and on lines with no appointment)');
-- the appointment of L4 moved to another day, then given to Gal: its line stays on 10.11, marked moved
select pg_temp.su();
update public.appointments set start_at = '2026-11-11 12:00 Asia/Jerusalem', end_at = '2026-11-11 12:20 Asia/Jerusalem' where id = :'AKL';
select pg_temp.as_(null, 'service_role');
insert into r select 'dmv', public.staff_ledger_day_as(:'KAR', :'A', :'STK', '2026-11-10');
select pg_temp.check((select jsonb_agg(x ->> 'id') from r, jsonb_array_elements(v -> 'appointments') x where k = 'dmv') = jsonb_build_array(:'AK1', :'AK2'),
  'moved: the appointment left the day''s list');
select pg_temp.check((select jsonb_object_agg(x ->> 'id', x -> 'moved') from r, jsonb_array_elements(v -> 'lines') x where k = 'dmv')
                     = jsonb_build_object(:'L1', false, :'L2', false, :'L3', false, :'L4', true, :'L5', false),
  'moved: only its line is marked, still in the day''s lines');
select pg_temp.check((select v -> 'totals' from r where k = 'dmv') = (select v -> 'totals' from r where k = 'd1b'), 'moved: the day''s totals unchanged');
select pg_temp.su();
update public.appointments set start_at = '2026-11-10 23:30 Asia/Jerusalem', end_at = '2026-11-10 23:50 Asia/Jerusalem', staff_id = :'STG' where id = :'AKL';
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select x -> 'moved' from jsonb_array_elements(public.staff_ledger_day_as(:'OA', :'A', :'STK', '2026-11-10') -> 'lines') x
                       where x ->> 'id' = :'L4') = 'true'::jsonb, 'moved: given to another practitioner on the same day — marked too');
select pg_temp.su();
update public.appointments set staff_id = :'STK' where id = :'AKL';
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select x -> 'moved' from jsonb_array_elements(public.staff_ledger_day_as(:'OA', :'A', :'STK', '2026-11-10') -> 'lines') x
                       where x ->> 'id' = :'L4') = 'false'::jsonb, 'moved: back — not marked');
select pg_temp.su();
-- never edited — not even by the database owner
select pg_temp.refused_with(format('update public.staff_ledger_lines set amount = 1 where id = %L', :'L1'), 'ledger_line', 'a line is never edited');
select pg_temp.refused_with(format('update public.staff_ledger_lines set cancel_reason = %L where id = %L', 'x', :'L2'), 'ledger_line', 'a cancelled line never changes again');
select pg_temp.refused_with(format('update public.staff_ledger_days set day = %L where business_id = %L and staff_id = %L and day = %L', '2026-11-20', :'A', :'STK', '2026-11-10'),
  'ledger_day', 'a day never moves');
select pg_temp.refused_with('update public.staff_ledger_events set reason = ''x''', 'ledger_events', 'the log is never edited');
select pg_temp.check((select array_agg(action order by id) from public.staff_ledger_events where entity = 'line' and row_id = :'L2') = array['added', 'cancelled']
                 and (select actor from public.staff_ledger_events where entity = 'line' and row_id = :'L2' and action = 'added') = :'KAR',
  'the line''s log: added, cancelled — by whom');

-- ---- 6. the month: days, fees, money, punches ---------------------------------------------------------------------------------
select pg_temp.as_(null, 'service_role');
insert into r select 'm11', public.staff_ledger_month_as(:'KAR', :'A', :'STK', '2026-11-17');
select pg_temp.check((select v -> 'days' = jsonb_build_array(jsonb_build_object('date', '2026-11-10', 'day_fee', 380.00, 'note', 'יום לייזר'),
                                                       jsonb_build_object('date', '2026-11-11', 'day_fee', 420.00, 'note', ''))
                        and (v ->> 'days_count')::int = 2 and v ->> 'day_fees_total' = '800.00' and v ->> 'month' = '2026-11-01' from r where k = 'm11'),
  'the month: the worked days with their fee, their count and the sum of the fees');
select pg_temp.check((select (v -> 'totals') - 'by_receiver' from r where k = 'm11') = '{"cash": 920.00, "bit": 200.00, "paybox": 250.00, "credit": 600.00, "transfer": 0, "total": 1970.00, "count": 6}'::jsonb,
  'the month''s money by method and in all (cancelled lines out)');
select pg_temp.check((select v -> 'totals' -> 'by_receiver' from r where k = 'm11') =
  '{"staff": {"cash": 920.00, "bit": 200.00, "paybox": 0, "credit": 600.00, "transfer": 0, "total": 1720.00, "count": 4},
    "owner": {"cash": 0, "bit": 0, "paybox": 250.00, "credit": 0, "transfer": 0, "total": 250.00, "count": 2}}'::jsonb
                 and (select v ->> 'owner_label' from r where k = 'm11') = 'בעלת העסק',
  'the month by who received it: Karin 1720, the owner 250; the owner''s label');
select pg_temp.check((select jsonb_array_length(v -> 'lines') from r where k = 'm11') = 8, 'the month''s lines (the cancelled too)');
select pg_temp.check((select v -> 'punches' from r where k = 'm11') = jsonb_build_array(jsonb_build_object('date', '2026-11-10', 'appointment_id', :'AK1',
                        'start_at', '2026-11-10 10:00 Asia/Jerusalem'::timestamptz, 'lead_id', :'NOA', 'client_name', 'נועה כהן',
                        'service_name', 'לייזר רגליים', 'package_id', :'PK', 'card_name', 'סדרת לייזר 6')),
  'the month''s punches: her appointments only, active only (not the given back, not Gal''s, not October''s)');
select pg_temp.check((select v -> 'approval' @> '{"locked": false, "approved_at": null}'::jsonb from r where k = 'm11'), 'the month is open');
select pg_temp.check(jsonb_array_length(public.staff_ledger_month_as(:'OA', :'A', :'STK', '2026-10-01') -> 'punches') = 1, 'October''s punch in October');
select pg_temp.check(public.staff_ledger_month_as(:'OB', :'B', :'STB', '2026-09-01') @> '{"days_count": 1, "day_fees_total": 300.00}'::jsonb
                 and public.staff_ledger_month_as(:'OB', :'B', :'STB', '2026-09-01') -> 'totals' ->> 'total' = '99.90'
                 and (public.staff_ledger_month_as(:'OB', :'B', :'STB', '2026-09-01') -> 'approval' ->> 'locked')::boolean, 'clinic B''s month — its own rows only');
select pg_temp.check(jsonb_array_length(public.staff_ledger_month_as(:'OB', :'B', :'STB', '2026-11-01') -> 'punches') = 1
                 and jsonb_array_length(public.staff_ledger_month_as(:'OB', :'B', :'STB', '2026-11-01') -> 'lines') = 0, 'clinic B — its punch, none of A''s lines');
select pg_temp.refused_with(format('select public.staff_ledger_month_as(%L, %L, %L, %L)', :'GAL', :'A', :'STK', '2026-11-01'), 'not allowed', 'Gal does not open Karin''s month');
select pg_temp.refused_with(format('select public.staff_ledger_month_as(%L, %L, %L, %L)', :'DIN', :'A', :'STK', '2026-11-01'), 'not allowed', 'nor Dina');

-- ---- 7. approval locks the month; reopening with a reason opens it; approving again locks it again ---------------------------------
select pg_temp.refused_with(format('select public.staff_ledger_month_approve_as(%L, %L, %L, %L)', :'KAR', :'A', :'STK', '2026-11-01'), 'not allowed', 'Karin does not approve');
select pg_temp.refused_with(format('select public.staff_ledger_month_approve_as(%L, %L, %L, %L)', :'OA', :'A', :'STK', (date_trunc('month', public.il_today()) + interval '1 month')::date),
  'ledger_month_future', 'not a month after this one');
select pg_temp.check((public.staff_ledger_month_approve_as(:'OA', :'A', :'STK', '2026-11-30') ->> 'locked')::boolean, 'the owner approves November — locked');
create temp table ap as select approved_at from public.staff_ledger_months where business_id = :'A' and staff_id = :'STK' and month = '2026-11-01';
grant all on ap to service_role;
select pg_temp.check((public.staff_ledger_month_approve_as(:'OA', :'A', :'STK', '2026-11-01') ->> 'approved_at')::timestamptz = (select approved_at from ap),
  'approving a locked month again changes nothing');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, null, null, %L, 10, %L, null)', :'KAR', :'A', :'STK', '2026-11-10', 'x', 'cash'),
  'ledger_month_locked', 'locked: no new line');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, null, null, %L, 10, %L, null)', :'OA', :'A', :'STK', '2026-11-10', 'x', 'cash'),
  'ledger_month_locked', 'locked: not for the owner either');
select pg_temp.check(public.staff_ledger_line_add_as(:'KAR', :'A', :'L1', :'STK', '2026-11-10', null, null, 'x', 1, 'cash', null) = :'L1'::uuid,
  'locked: a retry of a line written before still answers its id');
select pg_temp.refused_with(format('select public.staff_ledger_line_cancel_as(%L, %L, %L, null)', :'KAR', :'A', :'L1'), 'ledger_month_locked', 'locked: no cancel');
select pg_temp.refused_with(format('select public.staff_ledger_day_set_as(%L, %L, %L, %L, false, %L)', :'KAR', :'A', :'STK', '2026-11-10', 'x'), 'ledger_month_locked', 'locked: no un-mark');
select pg_temp.refused_with(format('select public.staff_ledger_day_set_as(%L, %L, %L, %L, true)', :'KAR', :'A', :'STK', '2026-11-20'), 'ledger_month_locked', 'locked: no new day');
select pg_temp.refused_with(format('select public.staff_ledger_day_set_as(%L, %L, %L, %L, true, null, %L)', :'KAR', :'A', :'STK', '2026-11-10', 'שינוי'), 'ledger_month_locked', 'locked: no note change');
select pg_temp.refused_with(format('select public.staff_ledger_day_fee_as(%L, %L, %L, %L, 1, null)', :'OA', :'A', :'STK', '2026-11-10'), 'ledger_month_locked', 'locked: no fee change');
select pg_temp.su();
select pg_temp.refused_with(format($q$insert into public.staff_ledger_lines (id, business_id, staff_id, day, client_name, amount, method)
  values (gen_random_uuid(), %L, %L, '2026-11-15', 'x', 1, 'cash')$q$, :'A', :'STK'), 'ledger_month_locked', 'locked: the SQL Editor too');
select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.staff_ledger_line_add_as(:'KAR', :'A', :'L7', :'STK', '2026-10-05', :'AKO', null, null, 75.50, 'bit', null) = :'L7'::uuid,
  'another month stays open');
select pg_temp.check(public.staff_ledger_line_add_as(:'GAL', :'A', :'L8', :'STG', '2026-11-10', :'AG1', null, null, 300, 'cash', null) = :'L8'::uuid,
  'another practitioner''s November stays open');
select pg_temp.refused_with(format('select public.staff_ledger_month_reopen_as(%L, %L, %L, %L, %L)', :'KAR', :'A', :'STK', '2026-11-01', 'טעות'), 'not allowed', 'Karin does not reopen');
select pg_temp.refused_with(format('select public.staff_ledger_month_reopen_as(%L, %L, %L, %L, %L)', :'OA', :'A', :'STK', '2026-11-01', ' '), 'ledger_reason', 'reopening needs a reason');
select pg_temp.refused_with(format('select public.staff_ledger_month_reopen_as(%L, %L, %L, %L, null)', :'OA', :'A', :'STK', '2026-11-01'), 'ledger_reason', 'reopening needs a reason (null)');
select pg_temp.refused_with(format('select public.staff_ledger_month_reopen_as(%L, %L, %L, %L, %L)', :'OA', :'A', :'STK', '2026-12-01', 'טעות'), 'ledger_not_approved', 'a month not approved is not reopened');
select pg_temp.check(public.staff_ledger_month_reopen_as(:'OA', :'A', :'STK', '2026-11-05', 'שורה חסרה') @> '{"locked": false, "reopen_reason": "שורה חסרה"}'::jsonb,
  'the owner reopens with a reason — open');
select pg_temp.check(public.staff_ledger_line_add_as(:'KAR', :'A', gen_random_uuid(), :'STK', '2026-11-10', null, null, 'שורה חסרה', 40, 'cash', null) is not null,
  'reopened: a line may be added');
select pg_temp.check(public.staff_ledger_day_fee_as(:'OA', :'A', :'STK', '2026-11-11', 400, 'תיקון') ->> 'day_fee' = '400.00', 'reopened: the fee may be corrected');
select pg_temp.check((public.staff_ledger_month_approve_as(:'OA', :'A', :'STK', '2026-11-01') ->> 'locked')::boolean, 'approved again — locked again');
select pg_temp.check((select approved_at > (select approved_at from ap) and reopened_at < approved_at from public.staff_ledger_months
                       where business_id = :'A' and staff_id = :'STK' and month = '2026-11-01'), 'the new approval is after the reopening');
select pg_temp.refused_with(format('select public.staff_ledger_line_add_as(%L, %L, gen_random_uuid(), %L, %L, null, null, %L, 10, %L, null)', :'KAR', :'A', :'STK', '2026-11-10', 'x', 'cash'),
  'ledger_month_locked', 'locked again: no new line');
select pg_temp.check(public.staff_ledger_month_as(:'KAR', :'A', :'STK', '2026-11-01') -> 'totals' ->> 'total' = '2010.00'
                 and public.staff_ledger_month_as(:'KAR', :'A', :'STK', '2026-11-01') ->> 'day_fees_total' = '780.00', 'the month after reopening: 1970 + 40, fees 380 + 400');
select pg_temp.check((select array_agg(action order by id) from public.staff_ledger_events where entity = 'month' and staff_id = :'STK' and day = '2026-11-01')
                     = array['approved', 'reopened', 'approved'], 'the month''s log: approved, reopened, approved');
select pg_temp.check((select reason = 'שורה חסרה' and actor = :'OA' from public.staff_ledger_events where entity = 'month' and action = 'reopened' and staff_id = :'STK'),
  'the reopening''s reason and who');

-- ---- 7b. the owner removes a client "from everyone": the names go, the money stays (an approved month too) ---------------
create temp table money_before as select id, amount, method, received_by, day, appointment_id, cancelled_at, cancelled_by, cancel_reason, staff_id
  from public.staff_ledger_lines where business_id = :'A';
grant all on money_before to service_role;
select pg_temp.refused_with(format('select public.staff_ledger_client_scrub_as(%L, %L, %L)', :'KAR', :'A', :'NOA'), 'not allowed', 'Karin does not remove a client');
select pg_temp.refused_with(format('select public.staff_ledger_client_scrub_as(%L, %L, %L)', :'GAL', :'A', :'NOA'), 'not allowed', 'nor another calendar member');
select pg_temp.refused_with(format('select public.staff_ledger_client_scrub_as(%L, %L, %L)', :'ED', :'A', :'NOA'), 'not allowed', 'nor an editor');
select pg_temp.refused_with(format('select public.staff_ledger_client_scrub_as(%L, %L, %L)', :'OB', :'A', :'NOA'), 'not allowed', 'nor another business''s owner');
select pg_temp.check(public.staff_ledger_client_scrub_as(:'OB', :'B', :'NOA') = 0, 'through B: none of A''s lines');
select pg_temp.check((public.staff_ledger_month_as(:'OA', :'A', :'STK', '2026-11-01') -> 'approval' ->> 'locked')::boolean, 'November is approved (locked)');
-- the guest's appointment (AKL, line L4 "אורחת", no client card) was later tied to Noa's card: L4 goes too, by its appointment
select pg_temp.su();
update public.appointments set lead_id = :'NOA', phone = '0500000001', email = 'noa@ledger-a.example.test' where id = :'AKL';
update public.appointments set name = 'נועה כהן' where id = :'AK1';
select pg_temp.check((select count(*) from public.appointment_events where appointment_id in (:'AK1', :'AKL') and kind = 'edited'
                       and (before::text ~ '(נועה|0500000001|noa@)' or after::text ~ '(נועה|0500000001|noa@)')) = 2,
  'before the removal, her history holds her name, phone and e-mail');
create temp table appt_before as select id, start_at, end_at, staff_id, status, service_id, service_name, lead_id, location_id, note, user_id, business_id
  from public.appointments where business_id in (:'A', :'B');
create temp table ev_before as select * from public.appointment_events where business_id in (:'A', :'B');
grant all on appt_before, ev_before to service_role;
select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.staff_ledger_client_scrub_as(:'OA', :'A', :'NOA') = 7,
  'the owner removes Noa: 4 lines (her card''s three — October, the locked November, the cancelled too — and L4 by its appointment) + her 3 appointments');
select pg_temp.check(not exists (select 1 from public.staff_ledger_lines where business_id = :'A' and (lead_id = :'NOA' or client_name like '%נועה%')),
  'no line names Noa or keeps her card');
select pg_temp.check((select count(*) from public.staff_ledger_lines where id in (:'L1', :'L2', :'L7', :'L4') and client_name = 'לקוח/ה שנמחק/ה' and lead_id is null) = 4, 'their name is "לקוח/ה שנמחק/ה"');
select pg_temp.check((select count(*) from public.appointments where id in (:'AK1', :'AKO', :'AKL') and name = 'לקוח/ה שנמחק/ה' and phone = '' and email = '') = 3,
  'her appointments: the removed name, no phone, no e-mail');
select pg_temp.check((select count(*) from (select id, start_at, end_at, staff_id, status, service_id, service_name, lead_id, location_id, note, user_id, business_id
                        from public.appointments where business_id in (:'A', :'B') except select * from appt_before) x) = 0,
  'the appointments: times, practitioner, status, service, client card, location, note — unchanged (the card goes only with the card itself)');
select pg_temp.check((select name from public.appointments where id = :'AG1') = 'דנה' and (select name from public.appointments where id = :'AB1') = 'מיכל',
  'another client''s appointments, another business''s — untouched');
select pg_temp.check((select count(*) from public.appointment_events where business_id in (:'A', :'B'))
                     = (select count(*) from ev_before), 'the appointments'' history: no row for the removal');
select pg_temp.check(not exists (select 1 from public.appointment_events e where e.business_id = :'A' and e.appointment_id in (:'AK1', :'AKO', :'AKL')
                        and e::text ~ '(נועה|0500000001|noa@)'), 'her history''s earlier rows: no name, phone or e-mail left');
select pg_temp.check((select before = '{"name": "לקוח/ה שנמחק/ה"}'::jsonb and after = '{"name": "לקוח/ה שנמחק/ה"}'::jsonb
                        from public.appointment_events where appointment_id = :'AK1' and kind = 'edited')
                 and (select before ->> 'phone' = '' and after ->> 'phone' = '' and after ->> 'email' = '' and after ->> 'lead_id' = :'NOA'
                        from public.appointment_events where appointment_id = :'AKL' and kind = 'edited'),
  'only the keys name / phone / email change in them (the card''s id, the kind, the rest stay)');
select pg_temp.check((select count(*) from (select * from ev_before where appointment_id not in (:'AK1', :'AKO', :'AKL')
                        except all select * from public.appointment_events where business_id in (:'A', :'B')) x) = 0
                 and (select count(*) from (select id, business_id, appointment_id, at, actor, actor_name, kind from ev_before
                        except all select id, business_id, appointment_id, at, actor, actor_name, kind from public.appointment_events) x) = 0,
  'every other history row unchanged; hers keep who / when / what');
select pg_temp.check((select details ->> 'events' from public.staff_ledger_events where action = 'client_scrub' and business_id = :'A') = '2',
  'the log counts the history rows (no name)');
-- the punches and the day name the client from the card while it exists, else from the appointment: before the card is removed
-- they read the card's name (removed with it); once it is removed (appointments.lead_id goes null — imitated here) the day
-- reads "לקוח/ה שנמחק/ה" and 9300 gives the punches back (the client changed) — no name is left in either
select pg_temp.check((select string_agg(x ->> 'client_name', ',') from jsonb_array_elements(public.staff_ledger_month_as(:'OA', :'A', :'STK', '2026-11-01') -> 'punches') x
                       where x ->> 'appointment_id' = :'AK1') = 'נועה כהן', 'the punch: the card''s name while the card exists');
select pg_temp.su();
update public.appointments set lead_id = null where id in (:'AK1', :'AKO', :'AKL');
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select string_agg(x ->> 'client_name', ',') from jsonb_array_elements(public.staff_ledger_day_as(:'OA', :'A', :'STK', '2026-11-10') -> 'appointments') x
                       where x ->> 'id' = :'AK1') = 'לקוח/ה שנמחק/ה'
                 and not exists (select 1 from jsonb_array_elements(public.staff_ledger_month_as(:'OA', :'A', :'STK', '2026-11-01') -> 'punches') x
                                  where x::text like '%נועה%'),
  'after the card is removed: the day reads "לקוח/ה שנמחק/ה", no punch names her');
select pg_temp.check((select count(*) from (select id, amount, method, received_by, day, appointment_id, cancelled_at, cancelled_by, cancel_reason, staff_id
                        from public.staff_ledger_lines where business_id = :'A' except select * from money_before) x) = 0
                 and (select appointment_id from public.staff_ledger_lines where id = :'L1') = :'AK1'::uuid,
  'amounts, methods, receivers, days, appointments and cancellations unchanged');
select pg_temp.check(public.staff_ledger_month_as(:'OA', :'A', :'STK', '2026-11-01') -> 'totals' ->> 'total' = '2010.00', 'the month''s money unchanged');
select pg_temp.check((select details -> 'line_ids' = to_jsonb(array(select unnest(array[:'L1', :'L2', :'L7', :'L4']::uuid[]) x order by x))
                         and details -> 'appointment_ids' = to_jsonb(array(select unnest(array[:'AK1', :'AKO', :'AKL']::uuid[]) x order by x))
                         and details ->> 'lines' = '4' and details ->> 'appointments' = '3' and actor = :'OA'
                        from public.staff_ledger_events where action = 'client_scrub' and business_id = :'A'), 'logged once, with the ids (lines and appointments)');
select pg_temp.check(not exists (select 1 from public.staff_ledger_events e where e.business_id = :'A' and e::text like '%נועה%'), 'the name is nowhere in the log');
select pg_temp.check(public.staff_ledger_client_scrub_as(:'OA', :'A', :'NOA') = 0, 'again — 0');
select pg_temp.check((select count(*) from public.staff_ledger_events where action = 'client_scrub' and business_id = :'A') = 1, 'nothing more logged');
select pg_temp.check((select count(*) from public.staff_ledger_lines where lead_id = :'DAN') = 4, 'another client''s lines untouched');
-- the client-file purge (Dana's card stays): only the ledger's lines
select pg_temp.refused_with(format('select public.staff_ledger_client_scrub_lines_as(%L, %L, %L)', :'KAR', :'A', :'DAN'), 'not allowed', 'lines only: Karin does not');
select pg_temp.refused_with(format('select public.staff_ledger_client_scrub_lines_as(%L, %L, %L)', :'ED', :'A', :'DAN'), 'not allowed', 'lines only: nor an editor');
select pg_temp.refused_with(format('select public.staff_ledger_client_scrub_lines_as(%L, %L, %L)', :'OB', :'A', :'DAN'), 'not allowed', 'lines only: nor another business''s owner');
select pg_temp.su();
create temp table dan_appts as select * from public.appointments where lead_id = :'DAN';
create temp table dan_ev as select * from public.appointment_events where appointment_id in (select id from dan_appts);
create temp table dan_lines as select id from public.staff_ledger_lines where business_id = :'A'
  and (lead_id = :'DAN' or appointment_id in (select id from dan_appts));
grant all on dan_appts, dan_ev, dan_lines to service_role;
select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.staff_ledger_client_scrub_lines_as(:'OA', :'A', :'DAN') = (select count(*) from dan_lines) and (select count(*) from dan_lines) >= 4,
  'lines only: every line of Dana''s card and of her appointments');
select pg_temp.check(not exists (select 1 from public.staff_ledger_lines where business_id = :'A' and (lead_id = :'DAN' or client_name like '%דנה%')),
  'lines only: no line names Dana');
select pg_temp.check((select count(*) from (select * from dan_appts except all select * from public.appointments where lead_id = :'DAN') x) = 0
                 and (select count(*) from public.appointments where lead_id = :'DAN') = (select count(*) from dan_appts)
                 and (select count(*) from (select * from dan_ev except all select * from public.appointment_events) x) = 0
                 and (select count(*) from public.appointment_events where appointment_id in (select id from dan_appts)) = (select count(*) from dan_ev)
                 and (select name from public.leads where id = :'DAN') = 'דנה לוי',
  'lines only: her card, her appointments (future ones too) and their history untouched');
select pg_temp.check((select details = jsonb_build_object('line_ids', to_jsonb(array(select id from dan_lines order by id)), 'lines', (select count(*) from dan_lines), 'scope', 'lines')
                        from public.staff_ledger_events where action = 'client_scrub' and business_id = :'A' and details ->> 'scope' = 'lines'),
  'lines only: logged once, ids only');
select pg_temp.check(public.staff_ledger_client_scrub_lines_as(:'OA', :'A', :'DAN') = 0, 'lines only: again — 0');
select pg_temp.su();
select pg_temp.refused_with(format('update public.staff_ledger_lines set client_name = %L where id = %L', 'שם אחר', :'L1'), 'ledger_line', 'the name never changes otherwise');
select set_config('dp.ledger_scrub', 'on', true);
select pg_temp.refused_with(format('update public.staff_ledger_lines set amount = 1, client_name = %L, lead_id = null where id = %L', 'לקוח/ה שנמחק/ה', :'L3'), 'ledger_line',
  'even with the flag: never the amount');
select pg_temp.refused_with(format('update public.staff_ledger_lines set client_name = %L where id = %L', 'שם אחר', :'L3'), 'ledger_line', 'even with the flag: only the removed name');
select set_config('dp.ledger_scrub', '', true);
-- the history's flag hides only the removal's own shape: with it on, a move is still logged
select set_config('dp.client_scrub', 'on', true);
update public.appointments set start_at = start_at + interval '5 minutes', end_at = end_at + interval '5 minutes', name = 'לקוח/ה שנמחק/ה' where id = :'AG1';
select pg_temp.check((select count(*) from public.appointment_events where appointment_id = :'AG1') = (select count(*) from ev_before where appointment_id = :'AG1') + 2,
  'with the flag, any other change is logged as before (moved + edited)');
select set_config('dp.client_scrub', '', true);
update public.appointments set name = 'דנה', start_at = start_at - interval '5 minutes', end_at = end_at - interval '5 minutes' where id = :'AG1';
select pg_temp.check((select count(*) from public.appointment_events where appointment_id = :'AG1') = (select count(*) from ev_before where appointment_id = :'AG1') + 4,
  'without the flag — logged as before');
update public.appointments set name = 'לקוח/ה שנמחק/ה' where id = :'AG1';
select pg_temp.check((select count(*) from public.appointment_events where appointment_id = :'AG1') = (select count(*) from ev_before where appointment_id = :'AG1') + 5,
  'the same name change without the flag — logged (only the scrub is silent)');
update public.appointments set name = 'דנה' where id = :'AG1';
select pg_temp.as_(null, 'service_role');

-- ---- 8. the settings ---------------------------------------------------------------------------------------------------------
select pg_temp.refused_with(format('select public.staff_ledger_settings_as(%L, %L, null, array[%L, %L]::uuid[])', :'OA', :'A', :'STK', :'STN'), 'ledger_staff', 'not a practitioner');
select pg_temp.refused_with(format('select public.staff_ledger_settings_as(%L, %L, null, array[%L, %L]::uuid[])', :'OA', :'A', :'STK', :'STB'), 'ledger_staff', 'not another business''s practitioner');
select pg_temp.refused_with(format('select public.staff_ledger_settings_as(%L, %L, 100001, null)', :'OA', :'A'), 'ledger_fee', 'a fee up to 100000');
select pg_temp.refused_with(format('select public.staff_ledger_settings_as(%L, %L, 10.001, null)', :'OA', :'A'), 'ledger_fee', 'a fee to the agora');
select pg_temp.refused_with(format('select public.staff_ledger_settings_as(%L, %L, 400, null)', :'ED', :'A'), 'not allowed', 'an editor is not the owner');
select pg_temp.refused_with(format('select public.staff_ledger_settings_as(%L, %L, 400, null)', :'OB', :'A'), 'not allowed', 'B''s owner does not set A');
select pg_temp.refused_with(format('select public.staff_ledger_settings_as(%L, %L, 400, null)', :'OC', :'C'), 'not allowed', 'no settings row — the owner cannot make one');
insert into r select 's1', public.staff_ledger_settings_as(:'OA', :'A', null, array[:'STK', :'STX', :'STK']::uuid[]);
select pg_temp.check((select v -> 'staff_ids' = to_jsonb(array[:'STK', :'STX']::uuid[]) and v ->> 'day_fee' = '420.00' and v ->> 'updated_by' = :'OA'
                        and (select bool_and((x ->> 'in_ledger')::boolean = (x ->> 'id' in (:'STK', :'STX'))) from jsonb_array_elements(v -> 'staff') x)
                        and not exists (select 1 from jsonb_array_elements(v -> 'staff') x where x ->> 'id' in (:'STN', :'STB'))
                        from r where k = 's1'), 'the owner chooses the practitioners (once each); the list of the business''s practitioners');
select pg_temp.check(public.staff_ledger_role(:'GAL', :'A', :'STG') is null and public.staff_ledger_role(:'OA', :'A', :'STX') = 'owner', 'taken off — closed; put on — open');
select pg_temp.check((select actor from public.staff_ledger_events where entity = 'settings' and business_id = :'A' order by id desc limit 1) = :'OA', 'the settings'' log names the owner');
-- the owner's side's name
select pg_temp.refused_with(format('select public.staff_ledger_settings_as(%L, %L, null, null, %L)', :'KAR', :'A', 'קרין'), 'not allowed', 'Karin does not name the owner''s side');
select pg_temp.refused_with(format('select public.staff_ledger_settings_as(%L, %L, null, null, %L)', :'OA', :'A', '   '), 'ledger_owner_label', 'an empty label');
select pg_temp.refused_with(format('select public.staff_ledger_settings_as(%L, %L, null, null, repeat(%L, 41))', :'OA', :'A', 'ש'), 'ledger_owner_label', 'a label up to 40');
select pg_temp.check(public.staff_ledger_settings_as(:'OA', :'A', null, null, '  שגית  ') @> '{"owner_label": "שגית", "day_fee": 420.00}'::jsonb,
  'the owner names her side (trimmed); the fee unchanged');
select pg_temp.check(public.staff_ledger_settings_as(:'OA', :'A') ->> 'owner_label' = 'שגית', 'null — unchanged');
select pg_temp.check(public.staff_ledger_me_as(:'KAR', :'A') ->> 'owner_label' = 'שגית'
                 and public.staff_ledger_day_as(:'KAR', :'A', :'STK', '2026-11-10') ->> 'owner_label' = 'שגית'
                 and public.staff_ledger_month_as(:'KAR', :'A', :'STK', '2026-11-10') ->> 'owner_label' = 'שגית', 'the label in me, the day and the month');
select pg_temp.check(public.staff_ledger_me_as(:'OB', :'B') ->> 'owner_label' = 'בעלת העסק', 'B keeps its own label');
select pg_temp.su();
select pg_temp.refused_with(format('update public.staff_ledger_settings set owner_label = %L where business_id = %L', ' x', :'A'), 'owner_label_check', 'the SQL Editor too: a trimmed label');
select pg_temp.refused_with(format('update public.staff_ledger_lines set received_by = %L where id = %L', 'owner', :'L1'), 'ledger_line', 'who received it never changes');
-- the super admin switches it off (SQL Editor): every door closes
update public.staff_ledger_settings set enabled = false where business_id = :'A';
select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.staff_ledger_role(:'OA', :'A', :'STK') is null and public.staff_ledger_role(:'KAR', :'A', :'STK') is null, 'off — no role');
select pg_temp.check(public.staff_ledger_me_as(:'OA', :'A') ->> 'enabled' = 'false' and public.staff_ledger_me_as(:'KAR', :'A') ->> 'enabled' = 'false', 'off — me says off');
select pg_temp.refused_with(format('select public.staff_ledger_day_as(%L, %L, %L, %L)', :'KAR', :'A', :'STK', '2026-11-10'), 'not allowed', 'off — the day refused');
select pg_temp.refused_with(format('select public.staff_ledger_settings_as(%L, %L, 400, null)', :'OA', :'A'), 'not allowed', 'off — the owner cannot change the settings');
select pg_temp.check(public.staff_ledger_role(:'OB', :'B', :'STB') = 'owner', 'B is not touched');
select pg_temp.su();
select pg_temp.check((select action from public.staff_ledger_events where entity = 'settings' and business_id = :'A' order by id desc limit 1) = 'disabled', 'switching off is logged');
update public.staff_ledger_settings set enabled = true where business_id = :'A';
-- a locked business: closed
update public.businesses set status = 'locked' where id = :'A';
select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.staff_ledger_role(:'OA', :'A', :'STK') is null and public.staff_ledger_me_as(:'KAR', :'A') ->> 'enabled' = 'false', 'a locked business — closed');
select pg_temp.su();
update public.businesses set status = 'active' where id = :'A';
-- the SQL Editor may create a business's settings — only with its own practitioners
select pg_temp.refused_with(format('insert into public.staff_ledger_settings (business_id, staff_ids) values (%L, array[%L]::uuid[])', :'C', :'STK'),
  'ledger_staff', 'settings with another business''s practitioner — refused');
insert into public.staff_ledger_settings (business_id, staff_ids) values (:'C', array[:'STC']::uuid[]);
select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.staff_ledger_role(:'OC', :'C', :'STC') = 'owner' and public.staff_ledger_me_as(:'OC', :'C') ->> 'day_fee' = '350.00',
  'clinic C with settings — open, the default fee 350');

-- ---- 9. nothing outside the ledger moved -------------------------------------------------------------------------------------
select pg_temp.su();
select pg_temp.check((select count(*) from (select * from before_rows where t = 'use' and r ->> 'appointment_id' not in (:'AK1', :'AKO')
                        except all select * from pg_temp.snap() where t = 'use') x) = 0
                 and (select count(*) from (select t, r - 'name' - 'phone' - 'email' - 'lead_id' from before_rows where t = 'appt'
                        except all select t, r - 'name' - 'phone' - 'email' - 'lead_id' from pg_temp.snap() where t = 'appt') x) = 0
                 and (select count(*) from (select r from before_rows where t = 'appt' and r ->> 'id' not in (:'AK1', :'AKO', :'AKL')
                        except all select r from pg_temp.snap() where t = 'appt') x) = 0,
  'the punches are as before (Noa''s two given back by 9300 once her card went, in 7b); the appointments too (Noa''s three lose only the name, phone and e-mail, and the card)');
select pg_temp.check(not exists (select 1 from public.payments where business_id in (:'A', :'B', :'C'))
                 and not exists (select 1 from public.documents where business_id in (:'A', :'B', :'C')), 'no payment, no document');

rollback;
