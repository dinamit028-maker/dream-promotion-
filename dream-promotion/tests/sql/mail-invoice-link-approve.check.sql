-- "חשבוניות מהמייל" — migration 20261228010000 (the owner approves a link held for 'sender') on a real Postgres (tests/sql/run.sh).
-- The database is put back to the state before it (no approved_by / approved_at, no new functions), rows of two businesses are
-- written, the migration runs over them (and twice more), and every row there before is the same.
-- Fixtures only, every value made up: e-mails at example.test, hosts under example.test.
--   Business D1  owner OD1 (owner, full), editor ED1, viewer VD1, cashier KD1 (register)     Business D2  owner OD2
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

-- the live order is 6000 → 6400 (calendar-access.check.sql runs 6000 again and keeps it): 6400 again (rolled back at the end)
\i supabase/migrations/20261105006400_agenda_access.sql

\set D1  '00000000-0000-0000-0000-00010000b001'
\set D2  '00000000-0000-0000-0000-00010000b002'
\set OD1 '00000000-0000-0000-0000-00010000a001'
\set ED1 '00000000-0000-0000-0000-00010000a002'
\set VD1 '00000000-0000-0000-0000-00010000a003'
\set KD1 '00000000-0000-0000-0000-00010000a004'
\set OD2 '00000000-0000-0000-0000-00010000a005'
\set M1  '00000000-0000-0000-0000-00010000c001'
\set M2  '00000000-0000-0000-0000-00010000c002'
\set L1  '00000000-0000-0000-0000-00010000e001'
\set L2  '00000000-0000-0000-0000-00010000e002'
\set L3  '00000000-0000-0000-0000-00010000e003'
\set L4  '00000000-0000-0000-0000-00010000e004'
\set L5  '00000000-0000-0000-0000-00010000e005'

-- 0. back to the state before 10000
drop trigger mail_invoice_links_approved_once on public.mail_invoice_links;
drop function public.mail_invoice_link_approve_as(uuid, uuid, uuid, text), public.mail_invoice_links_approved_once();
alter table public.mail_invoice_links drop column approved_by, drop column approved_at;

insert into auth.users (id, email) values
  (:'OD1', 'od1@approve-d1.example.test'), (:'ED1', 'ed1@approve-d1.example.test'), (:'VD1', 'vd1@approve-d1.example.test'),
  (:'KD1', 'kd1@approve-d1.example.test'), (:'OD2', 'od2@approve-d2.example.test');
insert into public.businesses (id, name, slug) values (:'D1', 'Approve D1', 'mi-approve-d1'), (:'D2', 'Approve D2', 'mi-approve-d2');
insert into public.business_members (business_id, user_id, role, access) values
  (:'D1', :'OD1', 'owner', 'full'), (:'D1', :'ED1', 'editor', 'full'), (:'D1', :'VD1', 'viewer', 'full'),
  (:'D1', :'KD1', 'editor', 'register'), (:'D2', :'OD2', 'owner', 'full');
insert into public.mail_invoice_messages (id, business_id, provider_email_id, status, received_at) values
  (:'M1', :'D1', 'ap-1', 'received', '2026-12-02 10:00 Asia/Jerusalem'),
  (:'M2', :'D2', 'ap-2', 'received', '2026-12-02 10:00 Asia/Jerusalem');
insert into public.mail_invoice_links (id, business_id, message_id, url, url_sha256, host, vendor, status, reason, attempts) values
  (:'L1', :'D1', :'M1', 'https://files.example.test/d/1', encode(sha256('ap1'), 'hex'), 'files.example.test', 'generic', 'needs_review', 'sender', 2),
  (:'L2', :'D1', :'M1', 'https://files.example.test/d/2', encode(sha256('ap2'), 'hex'), 'files.example.test', 'generic', 'needs_review', 'unverified', 0),
  (:'L3', :'D1', :'M1', 'https://files.example.test/d/3', encode(sha256('ap3'), 'hex'), 'files.example.test', 'generic', 'failed', 'sender', 3),
  (:'L4', :'D1', :'M1', 'https://files.example.test/d/4', encode(sha256('ap4'), 'hex'), 'files.example.test', 'generic', 'blocked', 'private', 0),
  (:'L5', :'D2', :'M2', 'https://files.example.test/d/5', encode(sha256('ap5'), 'hex'), 'files.example.test', 'generic', 'needs_review', 'sender', 0);
create temp table ap_before as select to_jsonb(x) - 'updated_at' j from public.mail_invoice_links x where x.business_id in (:'D1', :'D2');

-- 1. the migration over the rows, and again (idempotent)
\i supabase/migrations/20261228010000_mail_invoice_link_approve.sql
\i supabase/migrations/20261228010000_mail_invoice_link_approve.sql
select pg_temp.check((select count(*) from ap_before) = 5 and not exists (
  select j from ap_before except all select to_jsonb(x) - 'updated_at' - 'approved_by' - 'approved_at' from public.mail_invoice_links x
   where x.business_id in (:'D1', :'D2'))
  and not exists (select 1 from public.mail_invoice_links where approved_by is not null or approved_at is not null),
  'every row is the same, nothing approved by the migration');
select pg_temp.check((select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'mail_invoice_link_approve_as') = 1
  and (select count(*) from pg_trigger where tgname = 'mail_invoice_links_approved_once' and not tgisinternal) = 1, 'one function, one trigger');
select pg_temp.check(has_function_privilege('service_role', 'public.mail_invoice_link_approve_as(uuid, uuid, uuid, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.mail_invoice_link_approve_as(uuid, uuid, uuid, text)', 'execute')
  and not has_function_privilege('anon', 'public.mail_invoice_link_approve_as(uuid, uuid, uuid, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.mail_invoice_links_approved_once()', 'execute')
  and not exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and grantee = 'PUBLIC'
                    and routine_name in ('mail_invoice_link_approve_as', 'mail_invoice_links_approved_once'))
  and not has_table_privilege('authenticated', 'public.mail_invoice_links', 'select'),
  'the server only (service role)');

-- 2. who may: the owner only, of the link's own business
grant select on ap_before to service_role;
set local role service_role;
select pg_temp.refused_with(format('select public.mail_invoice_link_approve_as(%L, %L, %L, %L)', u, :'D1', :'L1', 'ezcount'), 'not allowed', 'not the owner: ' || u)
  from unnest(array[:'ED1', :'VD1', :'KD1', :'OD2']) u;
select pg_temp.refused_with(format('select public.mail_invoice_link_approve_as(null, %L, %L, %L)', :'D1', :'L1', 'ezcount'), 'not allowed', 'no user');
select pg_temp.refused_with(format('select public.mail_invoice_link_approve_as(%L, %L, %L, %L)', :'OD1', :'D1', :'L5', 'ezcount'), 'not allowed', 'a link of another business');
select pg_temp.refused_with(format('select public.mail_invoice_link_approve_as(%L, %L, %L, %L)', :'OD1', :'D2', :'L5', 'ezcount'), 'not allowed', 'another business');
select pg_temp.refused_with(format('select public.mail_invoice_link_approve_as(%L, %L, %L, %L)', :'OD1', :'D1', :'L1', v), 'vendor', 'a bad vendor: ' || v)
  from unnest(array['generic', '', 'bad vendor!']) v;
select pg_temp.refused_with(format('select public.mail_invoice_link_approve_as(%L, %L, %L, null)', :'OD1', :'D1', :'L1'), 'vendor', 'no vendor');

-- 3. any other status / reason — as it is
select pg_temp.check((public.mail_invoice_link_approve_as(:'OD1', :'D1', l::uuid, 'ezcount') ->> 'changed') = 'false', 'not needs_review/sender: ' || l)
  from unnest(array[:'L2', :'L3', :'L4']) l;
select pg_temp.check(not exists (select 1 from public.mail_invoice_links where id in (:'L2', :'L3', :'L4') and (approved_by is not null or status = 'pending')),
  'nothing changed on them');

-- 4. the owner approves
select pg_temp.check(public.mail_invoice_link_approve_as(:'OD1', :'D1', :'L1', ' EZcount ')
  = jsonb_build_object('id', :'L1'::uuid, 'status', 'pending', 'reason', null, 'attempts', 0, 'changed', true), 'the answer');
select pg_temp.check((select status = 'pending' and reason is null and vendor = 'ezcount' and attempts = 0 and approved_by = :'OD1'
  and approved_at is not null and processing_until is null and next_try_at is null and not_ready_count = 0
  from public.mail_invoice_links where id = :'L1'), 'the row: back to the queue, who and when');
select pg_temp.check((public.mail_invoice_link_approve_as(:'OD1', :'D1', :'L1', 'ezcount') ->> 'changed') = 'false', 'twice — unchanged');
select pg_temp.check((select status = 'needs_review' and reason = 'sender' and approved_by is null and vendor = 'generic'
  from public.mail_invoice_links where id = :'L5'), 'the other business''s link untouched');

-- the timer takes it, with the vendor the server chose
select pg_temp.check((select count(*) from public.mail_invoice_links_claim(20) e where to_jsonb(e)::text like '%' || :'L1' || '%' and to_jsonb(e)::text like '%ezcount%') = 1,
  'the claim hands it out');

-- 5. the approval is set once: never changed, never cleared (also back in needs_review/sender — not approved again)
select pg_temp.refused_with(format('update public.mail_invoice_links set approved_by = %L where id = %L', :'ED1', :'L1'), 'mail_link_approved', 'another approver');
select pg_temp.refused_with(format('update public.mail_invoice_links set approved_by = null, approved_at = null where id = %L', :'L1'), 'mail_link_approved', 'cleared');
select pg_temp.refused_with(format('update public.mail_invoice_links set approved_at = now() - interval ''1 day'' where id = %L', :'L1'), 'mail_link_approved', 'another time');
select pg_temp.refused_with(format('update public.mail_invoice_links set approved_by = %L where id = %L', :'OD1', :'L2'), 'mail_link_approved', 'an approval without its time');
update public.mail_invoice_links set status = 'needs_review', reason = 'sender', processing_until = null where id = :'L1';
-- 2.165.0 (review): held again after an approval — approved again, back to the queue, the FIRST approval kept
select pg_temp.check((public.mail_invoice_link_approve_as(:'OD1', :'D1', :'L1', 'ezcount') ->> 'changed') = 'true', 'approved before and held again — approved again');
select pg_temp.check((select status = 'pending' and approved_by = :'OD1' and approved_at is not null from public.mail_invoice_links where id = :'L1'),
  'held again — back to the queue, the first approval kept');
update public.mail_invoice_links set status = 'needs_review', reason = 'sender', processing_until = null where id = :'L1';
select pg_temp.check((public.mail_invoice_link_retry_as(:'OD1', :'D1', :'L1') ->> 'status') = 'pending'
  and (select approved_by = :'OD1' from public.mail_invoice_links where id = :'L1'), '"retry" keeps the approval');
reset role;

set local role authenticated;
select pg_temp.refused_with(format('select public.mail_invoice_link_approve_as(%L, %L, %L, %L)', :'OD1', :'D1', :'L1', 'ezcount'), 'permission denied', 'the browser cannot call it');
reset role;

rollback;
