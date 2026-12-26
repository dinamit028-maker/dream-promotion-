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
  (:'LB', :'OB', :'B', 'ליה', '0500000019');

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

-- the migration again: nothing changes
\i supabase/migrations/20261227009410_leads_owner_delete.sql
select pg_temp.check((select count(*) from pg_policies where schemaname = 'public' and tablename = 'leads' and policyname = 'leads_owner_only_delete') = 1,
  'again: one policy');
select pg_temp.as_(:'ED');
select pg_temp.check(pg_temp.rm(:'L4') = 0, 'again: the editor still does not remove');
select pg_temp.su();
rollback;
