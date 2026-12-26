-- Only the business's owner removes a client card (migration 20261227009410, leads_owner_only_delete) on a real Postgres
-- (tests/sql/run.sh). Two businesses; every value made up (e-mails at example.test, phones 050-00000NN). One transaction,
-- rolled back at its end. Every check raises "CHECK FAILED: …".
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
-- removes one lead as the current role; returns how many rows went (0 — the row-level security hid it from the removal)
create or replace function pg_temp.rm(p uuid) returns int language plpgsql as $$
declare n int; begin delete from public.leads where id = p; get diagnostics n = row_count; return n; end $$;
grant execute on function pg_temp.check(boolean, text), pg_temp.as_(text, text), pg_temp.su(), pg_temp.rm(uuid) to authenticated, service_role;

\set A   '00000000-0000-0000-0000-00009410b001'
\set B   '00000000-0000-0000-0000-00009410b002'
\set OA  '00000000-0000-0000-0000-00009410a001'
\set ED  '00000000-0000-0000-0000-00009410a002'
\set CAL '00000000-0000-0000-0000-00009410a003'
\set KA  '00000000-0000-0000-0000-00009410a004'
\set VA  '00000000-0000-0000-0000-00009410a005'
\set OB  '00000000-0000-0000-0000-00009410a006'
\set L1  '00000000-0000-0000-0000-00009410f001'
\set L2  '00000000-0000-0000-0000-00009410f002'
\set L3  '00000000-0000-0000-0000-00009410f003'
\set L4  '00000000-0000-0000-0000-00009410f004'
\set LB  '00000000-0000-0000-0000-00009410f009'
\set L5  '00000000-0000-0000-0000-00009410f005'
\set L6  '00000000-0000-0000-0000-00009410f006'
\set L7  '00000000-0000-0000-0000-00009410f007'
\set L8  '00000000-0000-0000-0000-00009410f008'
\set AP5 '00000000-0000-0000-0000-00009410c005'
\set AP6 '00000000-0000-0000-0000-00009410c006'
\set AP7 '00000000-0000-0000-0000-00009410c007'

insert into auth.users (id, email) values
  (:'OA', 'oa@leads-a.example.test'), (:'ED', 'ed@leads-a.example.test'), (:'CAL', 'cal@leads-a.example.test'),
  (:'KA', 'ka@leads-a.example.test'), (:'VA', 'va@leads-a.example.test'), (:'OB', 'ob@leads-b.example.test');
insert into public.businesses (id, name, slug) values (:'A', 'Leads A', 'lo-leads-a'), (:'B', 'Leads B', 'lo-leads-b');
insert into public.business_members (business_id, user_id, role, access) values
  (:'A', :'OA', 'owner', 'full'), (:'A', :'ED', 'editor', 'full'), (:'A', :'CAL', 'editor', 'calendar'),
  (:'A', :'KA', 'editor', 'register'), (:'A', :'VA', 'viewer', 'full'), (:'B', :'OB', 'owner', 'full');
insert into public.leads (id, user_id, business_id, name, phone) values
  (:'L1', :'ED', :'A', 'רותם', '0500000011'), (:'L2', :'OA', :'A', 'שירה', '0500000012'),
  (:'L3', :'CAL', :'A', 'מאיה', '0500000013'), (:'L4', :'OA', :'A', 'עדי', '0500000014'),
  (:'LB', :'OB', :'B', 'ליה', '0500000019'),
  (:'L5', :'OA', :'A', 'טל', '0500000015'), (:'L6', :'OA', :'A', 'גלית', '0500000016'),
  (:'L7', :'OA', :'A', 'אורית', '0500000017'), (:'L8', :'OA', :'A', 'חן', '0500000018');
insert into public.appointments (id, user_id, business_id, lead_id, name, phone, email, start_at, end_at) values
  (:'AP5', :'OA', :'A', :'L5', 'טל', '0500000015', 'tal@leads-a.example.test', '2026-11-10 10:00 Asia/Jerusalem', '2026-11-10 10:30 Asia/Jerusalem'),
  (:'AP6', :'OA', :'A', :'L6', 'גלית', '0500000016', '', '2026-11-10 11:00 Asia/Jerusalem', '2026-11-10 11:30 Asia/Jerusalem'),
  (:'AP7', :'OA', :'A', :'L7', 'אורית', '0500000017', '', '2026-11-10 12:00 Asia/Jerusalem', '2026-11-10 12:30 Asia/Jerusalem');
-- Galit has a journal entry (RESTRICT), Orit a treatment (no action): their cards can not be removed
insert into public.journal_entries (id, business_id, location_id, number, entry_date, kind, amount, explanation, party_kind, lead_id)
  select gen_random_uuid(), :'A', l.id, 1, '2026-11-10', 'other', 10, 'בדיקה', 'customer', :'L6' from public.business_locations l where l.business_id = :'A' limit 1;
insert into public.client_treatments (business_id, lead_id, title) values (:'A', :'L7', 'לייזר');

select pg_temp.check(exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'leads'
                              and policyname = 'leads_owner_only_delete' and permissive = 'RESTRICTIVE' and cmd = 'DELETE'),
  'the policy: restrictive, for removing only');

-- an editor with full access: sees the client, may edit, may not remove — not even one she created
select pg_temp.as_(:'ED');
select pg_temp.check((select count(*) from public.leads where id = :'L1') = 1, 'the editor sees the client');
update public.leads set name = 'רותם א' where id = :'L1';
select pg_temp.check(pg_temp.rm(:'L1') = 0, 'a full editor does not remove a client (her own neither)');
select pg_temp.check(pg_temp.rm(:'L2') = 0, 'nor another''s');
select pg_temp.as_(:'CAL');
select pg_temp.check(pg_temp.rm(:'L3') = 0, 'a calendar member does not (her own neither)');
select pg_temp.as_(:'KA');
select pg_temp.check(pg_temp.rm(:'L2') = 0, 'a cashier does not');
select pg_temp.as_(:'VA');
select pg_temp.check(pg_temp.rm(:'L2') = 0, 'a viewer does not');
select pg_temp.as_(:'OB');
select pg_temp.check(pg_temp.rm(:'L2') = 0, 'another business''s owner does not');
select pg_temp.su();
select pg_temp.check((select count(*) from public.leads where id in (:'L1', :'L2', :'L3', :'L4', :'LB')) = 5, 'every client still there');
select pg_temp.check((select name from public.leads where id = :'L1') = 'רותם א', 'the editor''s edit went through');

-- the owner removes (one created by an editor too)
select pg_temp.as_(:'OA');
select pg_temp.check(pg_temp.rm(:'L1') = 1, 'the owner removes a client an editor created');
select pg_temp.check(pg_temp.rm(:'L2') = 1, 'the owner removes her own');
select pg_temp.check(pg_temp.rm(:'LB') = 0, 'never another business''s client');
select pg_temp.as_(:'OB');
select pg_temp.check(pg_temp.rm(:'LB') = 1, 'B''s owner removes B''s');
-- an owner without full access is not the owner here
select pg_temp.su();
update public.business_members set access = 'calendar' where business_id = :'A' and user_id = :'OA';
select pg_temp.as_(:'OA');
select pg_temp.check(pg_temp.rm(:'L4') = 0, 'an owner row without full access — refused');
select pg_temp.su();
update public.business_members set access = 'full' where business_id = :'A' and user_id = :'OA';
-- the server (service_role) is not affected
select pg_temp.as_(null, 'service_role');
select pg_temp.check(pg_temp.rm(:'L3') = 1, 'the server removes (it checks the owner itself)');
select pg_temp.su();
select pg_temp.check((select array_agg(id order by id) from public.leads where id in (:'L1', :'L2', :'L3', :'L4', :'LB')) = array[:'L4']::uuid[],
  'only the owners'' and the server''s removals happened');
select pg_temp.check(public.leads_owner_only(:'A') is false, 'the helper: nobody signed in — false');

-- ---- client_delete_as: the server's removal, in one transaction ---------------------------------------------------------------
create or replace function pg_temp.refused_with(q text, expect text, msg text) returns void language plpgsql as $$
begin
  execute q;
  raise exception 'CHECK FAILED: % (it was allowed)', msg;
exception when others then
  if sqlerrm like 'CHECK FAILED%' then raise; end if;
  if position(expect in sqlerrm) = 0 then raise exception 'CHECK FAILED: % (refused, but with "%")', msg, sqlerrm; end if;
end $$;
grant execute on function pg_temp.refused_with(text, text, text) to authenticated, service_role;
select pg_temp.check(not has_function_privilege('authenticated', 'public.client_delete_as(uuid, uuid, uuid, boolean)', 'execute')
                 and not has_function_privilege('anon', 'public.client_delete_as(uuid, uuid, uuid, boolean)', 'execute')
                 and has_function_privilege('service_role', 'public.client_delete_as(uuid, uuid, uuid, boolean)', 'execute'), 'the server''s only');
select pg_temp.as_(null, 'service_role');
select pg_temp.refused_with(format('select public.client_delete_as(%L, %L, %L, true)', :'ED', :'A', :'L5'), 'not allowed', 'a full editor is refused');
select pg_temp.refused_with(format('select public.client_delete_as(%L, %L, %L, false)', :'CAL', :'A', :'L5'), 'not allowed', 'a calendar member is refused');
select pg_temp.refused_with(format('select public.client_delete_as(%L, %L, %L, true)', :'OB', :'A', :'L5'), 'not allowed', 'another business''s owner is refused');
select pg_temp.refused_with(format('select public.client_delete_as(%L, %L, %L, true)', :'OB', :'B', :'L5'), 'client_not_found', 'never another business''s client, through her own');
select pg_temp.refused_with(format('select public.client_delete_as(%L, %L, null, true)', :'OA', :'A'), 'client_not_found', 'no client');
-- atomic: the card can not go (a journal entry / a treatment) — nothing changes, the scrub neither
select pg_temp.refused_with(format('select public.client_delete_as(%L, %L, %L, true)', :'OA', :'A', :'L6'), 'client_has_journal', 'a journal entry keeps the card');
select pg_temp.refused_with(format('select public.client_delete_as(%L, %L, %L, true)', :'OA', :'A', :'L7'), 'client_has_records', 'a treatment keeps the card');
select pg_temp.su();
select pg_temp.check((select name = 'גלית' and phone = '0500000016' and lead_id = :'L6' from public.appointments where id = :'AP6')
                 and (select name = 'אורית' and lead_id = :'L7' from public.appointments where id = :'AP7')
                 and (select count(*) from public.leads where id in (:'L6', :'L7')) = 2
                 and not exists (select 1 from public.staff_ledger_events where business_id = :'A' and action = 'client_scrub'),
  'refused: the names are NOT scrubbed, the cards stay, nothing logged');
select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.client_delete_as(:'OA', :'A', :'L5', true) = '{"deleted": true, "scrubbed": 1}'::jsonb, 'the owner: scrub (one appointment) and removal');
select pg_temp.su();
select pg_temp.check(not exists (select 1 from public.leads where id = :'L5')
                 and (select name = 'לקוח/ה שנמחק/ה' and phone = '' and email = '' and lead_id is null from public.appointments where id = :'AP5')
                 and not exists (select 1 from public.appointment_events e where e.appointment_id = :'AP5' and e::text ~ '(טל|0500000015|tal@)'),
  'removed; its appointment and its history keep no name, phone or e-mail');
select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.client_delete_as(:'OA', :'A', :'L8', false) = '{"deleted": true, "scrubbed": 0}'::jsonb, 'the owner: removal without the scrub');
select pg_temp.refused_with(format('select public.client_delete_as(%L, %L, %L, false)', :'OA', :'A', :'L8'), 'client_not_found', 'again: no such client');
select pg_temp.su();

-- the migration again: nothing changes
\i supabase/migrations/20261227009410_leads_owner_delete.sql
select pg_temp.check((select count(*) from pg_policies where schemaname = 'public' and tablename = 'leads' and policyname = 'leads_owner_only_delete') = 1,
  'again: one policy');
select pg_temp.as_(:'ED');
select pg_temp.check(pg_temp.rm(:'L4') = 0, 'again: the editor still does not remove');
select pg_temp.su();
rollback;
