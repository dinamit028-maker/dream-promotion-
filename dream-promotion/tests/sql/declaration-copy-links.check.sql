-- Copy links of a signed health declaration (migration 20261222008900) on a real Postgres (tests/sql/run.sh).
-- Fixtures only, with ids of their own (…0089…):
--   Clinic A  owner OA   customers LA (one signed declaration DA), LA2 (one signed declaration DA2)
--   Clinic B  owner OB   customer  LB (one signed declaration DB)
-- Rows of both clinics (and of the other check files) are in place before the file is run again, twice; every check raises
-- "CHECK FAILED: …" when the database does not behave.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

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
create or replace function pg_temp.as_user(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, true), set_config('request.jwt.claim.role', 'authenticated', true);
$$;
create or replace function pg_temp.h(t text) returns text language sql as $$ select encode(sha256(convert_to(t, 'UTF8')), 'hex') $$;

-- ---- the world (as the database owner, like the server's own writes) --------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000089a001', 'oa@copy89-a.example.test'), ('00000000-0000-0000-0000-00000089b001', 'ob@copy89-b.example.test');
insert into public.businesses (id, name, slug) values
  ('00000000-0000-0000-0000-00000089a0b0', 'Clinic A 89', 'clinic-a-89'), ('00000000-0000-0000-0000-00000089b0b0', 'Clinic B 89', 'clinic-b-89');
insert into public.business_members (business_id, user_id, role, access) values
  ('00000000-0000-0000-0000-00000089a0b0', '00000000-0000-0000-0000-00000089a001', 'owner', 'full'),
  ('00000000-0000-0000-0000-00000089b0b0', '00000000-0000-0000-0000-00000089b001', 'owner', 'full');
update public.profiles set current_business_id = '00000000-0000-0000-0000-00000089a0b0' where id = '00000000-0000-0000-0000-00000089a001';
update public.profiles set current_business_id = '00000000-0000-0000-0000-00000089b0b0' where id = '00000000-0000-0000-0000-00000089b001';
insert into public.leads (id, user_id, business_id, name, phone) values
  ('00000000-0000-0000-0000-00000089a0d1', '00000000-0000-0000-0000-00000089a001', '00000000-0000-0000-0000-00000089a0b0', 'לקוחה א', '050-0000081'),
  ('00000000-0000-0000-0000-00000089a0d2', '00000000-0000-0000-0000-00000089a001', '00000000-0000-0000-0000-00000089a0b0', 'לקוחה ב', '050-0000082'),
  ('00000000-0000-0000-0000-00000089b0d1', '00000000-0000-0000-0000-00000089b001', '00000000-0000-0000-0000-00000089b0b0', 'לקוחה ג', '050-0000083');
insert into public.declaration_templates (id, business_id, title, fields) values
  ('00000000-0000-0000-0000-00000089a0c1', '00000000-0000-0000-0000-00000089a0b0', 'הצהרת בריאות', '[{"key": "chronic", "type": "yesno", "label": "מחלה כרונית?"}]'),
  ('00000000-0000-0000-0000-00000089b0c1', '00000000-0000-0000-0000-00000089b0b0', 'הצהרת בריאות', '[{"key": "chronic", "type": "yesno", "label": "מחלה כרונית?"}]');
update public.declaration_templates set status = 'approved', approved_by = '00000000-0000-0000-0000-00000089a001'
 where id in ('00000000-0000-0000-0000-00000089a0c1', '00000000-0000-0000-0000-00000089b0c1');
insert into public.declaration_requests (id, business_id, lead_id, template_ids, token_hash) values
  ('00000000-0000-0000-0000-00000089a0e1', '00000000-0000-0000-0000-00000089a0b0', '00000000-0000-0000-0000-00000089a0d1',
   '{00000000-0000-0000-0000-00000089a0c1}', pg_temp.h('copy89-req-a1')),
  ('00000000-0000-0000-0000-00000089a0e2', '00000000-0000-0000-0000-00000089a0b0', '00000000-0000-0000-0000-00000089a0d2',
   '{00000000-0000-0000-0000-00000089a0c1}', pg_temp.h('copy89-req-a2')),
  ('00000000-0000-0000-0000-00000089b0e1', '00000000-0000-0000-0000-00000089b0b0', '00000000-0000-0000-0000-00000089b0d1',
   '{00000000-0000-0000-0000-00000089b0c1}', pg_temp.h('copy89-req-b1'));
insert into public.declarations (id, business_id, lead_id, request_id, template_id, template_version, signer_name, signature_path, pdf_path, pdf_sha256)
select d, b, l, r, t, 1, 'חותמת בדיקה', b::text || '/' || l::text || '/s.png', b::text || '/' || l::text || '/d.pdf', repeat('a', 64)
  from (values
    ('00000000-0000-0000-0000-00000089a0f1'::uuid, '00000000-0000-0000-0000-00000089a0b0'::uuid, '00000000-0000-0000-0000-00000089a0d1'::uuid,
     '00000000-0000-0000-0000-00000089a0e1'::uuid, '00000000-0000-0000-0000-00000089a0c1'::uuid),
    ('00000000-0000-0000-0000-00000089a0f2', '00000000-0000-0000-0000-00000089a0b0', '00000000-0000-0000-0000-00000089a0d2',
     '00000000-0000-0000-0000-00000089a0e2', '00000000-0000-0000-0000-00000089a0c1'),
    ('00000000-0000-0000-0000-00000089b0f1', '00000000-0000-0000-0000-00000089b0b0', '00000000-0000-0000-0000-00000089b0d1',
     '00000000-0000-0000-0000-00000089b0e1', '00000000-0000-0000-0000-00000089b0c1')) v(d, b, l, r, t);
update public.declaration_requests set status = 'signed'
 where id in ('00000000-0000-0000-0000-00000089a0e1', '00000000-0000-0000-0000-00000089a0e2', '00000000-0000-0000-0000-00000089b0e1');

-- ======================================================================================================================
-- 1. the shape: RLS on, no permissive policy, nothing for the browser's roles; the server writes
-- ======================================================================================================================
select pg_temp.check((select relrowsecurity from pg_class where oid = 'public.declaration_copy_links'::regclass), 'RLS on');
select pg_temp.check(not exists (select 1 from pg_policies where tablename = 'declaration_copy_links' and permissive = 'PERMISSIVE')
  and (select count(*) from pg_policies where tablename = 'declaration_copy_links') = 5
  and (select array_agg(policyname::text || ':' || cmd order by policyname) from pg_policies
        where tablename = 'declaration_copy_links' and permissive = 'RESTRICTIVE' and roles = '{authenticated}')
      = array['declaration_copy_links_business_gate:ALL', 'declaration_copy_links_calendar_only:ALL',
              'declaration_copy_links_viewer_delete:DELETE', 'declaration_copy_links_viewer_insert:INSERT',
              'declaration_copy_links_viewer_update:UPDATE'],
  'no permissive policy — the restrictive _business_gate, _viewer_insert / _update / _delete and _calendar_only');
select pg_temp.check((select qual = with_check and qual like '%current_business_id()%' and qual like '%accessible_business_ids()%'
  from pg_policies where tablename = 'declaration_copy_links' and policyname = 'declaration_copy_links_business_gate'),
  'the gate: the current business, among the accessible ones (reading and writing)');
select pg_temp.check((select bool_and(coalesce(qual, '') || coalesce(with_check, '') like '%can_write()%') from pg_policies
  where tablename = 'declaration_copy_links' and policyname like 'declaration_copy_links_viewer_%'), 'the viewer rules: can_write()');
select pg_temp.check(not exists (select 1 from unnest(array['anon', 'authenticated']) r,
                                   unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
                                  where has_table_privilege(r, 'public.declaration_copy_links', p)),
  'anon / authenticated: no privilege at all on the table');
select pg_temp.check(has_table_privilege('service_role', 'public.declaration_copy_links', 'select,insert,update'), 'service_role: select, insert, update');
select pg_temp.check(exists (select 1 from pg_indexes where tablename = 'declaration_copy_links' and indexname = 'declaration_copy_links_lead_idx'
  and indexdef like '%(business_id, lead_id, created_at DESC)%'), 'the index (business_id, lead_id, created_at desc)');
select pg_temp.check(exists (select 1 from pg_indexes where tablename = 'declarations' and indexname = 'declarations_key_uq'
  and indexdef like 'CREATE UNIQUE INDEX%(id, business_id, lead_id)%'), 'the unique key on declarations');

-- ======================================================================================================================
-- 2. the server makes and opens links
-- ======================================================================================================================
begin;
set local role service_role;
insert into public.declaration_copy_links (id, business_id, lead_id, declaration_id, token_hash, expires_at, created_by) values
  ('00000000-0000-0000-0000-00000089a011', '00000000-0000-0000-0000-00000089a0b0', '00000000-0000-0000-0000-00000089a0d1',
   '00000000-0000-0000-0000-00000089a0f1', pg_temp.h('copy89-1'), now() + interval '7 days', '00000000-0000-0000-0000-00000089a001'),
  ('00000000-0000-0000-0000-00000089a012', '00000000-0000-0000-0000-00000089a0b0', '00000000-0000-0000-0000-00000089a0d1',
   '00000000-0000-0000-0000-00000089a0f1', pg_temp.h('copy89-2'), now() + interval '8 days', null),
  ('00000000-0000-0000-0000-00000089a013', '00000000-0000-0000-0000-00000089a0b0', '00000000-0000-0000-0000-00000089a0d2',
   '00000000-0000-0000-0000-00000089a0f2', pg_temp.h('copy89-3'), now() + interval '7 days', '00000000-0000-0000-0000-00000089a001'),
  ('00000000-0000-0000-0000-00000089b011', '00000000-0000-0000-0000-00000089b0b0', '00000000-0000-0000-0000-00000089b0d1',
   '00000000-0000-0000-0000-00000089b0f1', pg_temp.h('copy89-4'), now() + interval '7 days', '00000000-0000-0000-0000-00000089b001');
select pg_temp.check((select open_count = 0 and opened_at is null and created_at = now() from public.declaration_copy_links
  where id = '00000000-0000-0000-0000-00000089a011'), 'a new link: never opened, made now');
update public.declaration_copy_links set opened_at = coalesce(opened_at, now()), open_count = open_count + 1
 where token_hash = pg_temp.h('copy89-1');
select pg_temp.check((select open_count = 1 and opened_at is not null from public.declaration_copy_links
  where id = '00000000-0000-0000-0000-00000089a011'), 'an opening is counted');
commit;
-- the opening as the server does it (/hc): conditional on the count read — a second, stale write changes nothing
begin;
set local role service_role;
update public.declaration_copy_links set open_count = 2 where id = '00000000-0000-0000-0000-00000089a011' and open_count = 1;
update public.declaration_copy_links set open_count = 2 where id = '00000000-0000-0000-0000-00000089a011' and open_count = 1;
select pg_temp.check((select open_count = 2 from public.declaration_copy_links where id = '00000000-0000-0000-0000-00000089a011'),
  'the conditional count: the stale second write changes nothing');
commit;
-- a link cancelled (copy-cancel): expires now — allowed, since now is after the link was made
begin;
set local role service_role;
update public.declaration_copy_links set expires_at = now() where id = '00000000-0000-0000-0000-00000089a012';
select pg_temp.check((select expires_at = now() and expires_at > created_at from public.declaration_copy_links
  where id = '00000000-0000-0000-0000-00000089a012'), 'a cancelled link expires now');
commit;

-- ======================================================================================================================
-- 3. what is refused
-- ======================================================================================================================
begin;
set local role service_role;
select pg_temp.refused_with($$insert into public.declaration_copy_links (business_id, lead_id, declaration_id, token_hash, expires_at) values
  ('00000000-0000-0000-0000-00000089a0b0', '00000000-0000-0000-0000-00000089a0d2', '00000000-0000-0000-0000-00000089a0f2',
   pg_temp.h('copy89-1'), now() + interval '7 days')$$, 'declaration_copy_links_token_hash_key', 'the same token hash twice');
select pg_temp.refused_with($$insert into public.declaration_copy_links (business_id, lead_id, declaration_id, token_hash, expires_at) values
  ('00000000-0000-0000-0000-00000089a0b0', '00000000-0000-0000-0000-00000089a0d1', '00000000-0000-0000-0000-00000089a0f1',
   'copy89-the-token-itself', now() + interval '7 days')$$, 'token_hash_check', 'a token that is not a sha-256 hex');
select pg_temp.refused_with($$insert into public.declaration_copy_links (business_id, lead_id, declaration_id, token_hash, expires_at) values
  ('00000000-0000-0000-0000-00000089b0b0', '00000000-0000-0000-0000-00000089a0d1', '00000000-0000-0000-0000-00000089a0f1',
   pg_temp.h('copy89-x1'), now() + interval '7 days')$$, 'declaration_copy_links_declaration_fk', 'A''s declaration under business B');
select pg_temp.refused_with($$insert into public.declaration_copy_links (business_id, lead_id, declaration_id, token_hash, expires_at) values
  ('00000000-0000-0000-0000-00000089a0b0', '00000000-0000-0000-0000-00000089a0d2', '00000000-0000-0000-0000-00000089a0f1',
   pg_temp.h('copy89-x2'), now() + interval '7 days')$$, 'declaration_copy_links_declaration_fk', 'LA''s declaration under customer LA2');
select pg_temp.refused_with($$insert into public.declaration_copy_links (business_id, lead_id, declaration_id, token_hash, expires_at) values
  ('00000000-0000-0000-0000-00000089a0b0', '00000000-0000-0000-0000-00000089b0d1', '00000000-0000-0000-0000-00000089b0f1',
   pg_temp.h('copy89-x3'), now() + interval '7 days')$$, 'declaration_copy_links_declaration_fk', 'B''s customer and declaration under business A');
select pg_temp.refused_with($$insert into public.declaration_copy_links (business_id, lead_id, declaration_id, token_hash, expires_at) values
  ('00000000-0000-0000-0000-00000089a0b0', '00000000-0000-0000-0000-00000089a0d1', '00000000-0000-0000-0000-0000000089ff',
   pg_temp.h('copy89-x4'), now() + interval '7 days')$$, 'declaration_copy_links_declaration_fk', 'a declaration that does not exist');
select pg_temp.refused_with($$insert into public.declaration_copy_links (business_id, lead_id, declaration_id, token_hash, expires_at) values
  ('00000000-0000-0000-0000-00000089a0b0', '00000000-0000-0000-0000-00000089a0d1', '00000000-0000-0000-0000-00000089a0f1',
   pg_temp.h('copy89-x5'), now() + interval '8 days 1 second')$$, 'declaration_copy_links_expiry_check', 'more than 8 days');
select pg_temp.refused_with($$insert into public.declaration_copy_links (business_id, lead_id, declaration_id, token_hash, expires_at) values
  ('00000000-0000-0000-0000-00000089a0b0', '00000000-0000-0000-0000-00000089a0d1', '00000000-0000-0000-0000-00000089a0f1',
   pg_temp.h('copy89-x6'), now())$$, 'declaration_copy_links_expiry_check', 'expires the moment it is made');
select pg_temp.refused_with($$insert into public.declaration_copy_links (business_id, lead_id, declaration_id, token_hash, expires_at) values
  ('00000000-0000-0000-0000-00000089a0b0', '00000000-0000-0000-0000-00000089a0d1', '00000000-0000-0000-0000-00000089a0f1',
   pg_temp.h('copy89-x7'), now() - interval '1 day')$$, 'declaration_copy_links_expiry_check', 'expired before it is made');
select pg_temp.refused_with($$insert into public.declaration_copy_links (business_id, lead_id, declaration_id, token_hash, expires_at) values
  ('00000000-0000-0000-0000-00000089a0b0', '00000000-0000-0000-0000-00000089a0d1', '00000000-0000-0000-0000-00000089a0f1',
   pg_temp.h('copy89-x8'), null)$$, 'expires_at', 'no expiry');
select pg_temp.refused_with($$update public.declaration_copy_links set expires_at = created_at + interval '30 days'
  where id = '00000000-0000-0000-0000-00000089a011'$$, 'declaration_copy_links_expiry_check', 'a link is not extended past 8 days');
select pg_temp.refused_with($$update public.declaration_copy_links set open_count = -1
  where id = '00000000-0000-0000-0000-00000089a011'$$, 'open_count_check', 'a negative count');
select pg_temp.refused_with($$update public.declaration_copy_links set lead_id = '00000000-0000-0000-0000-00000089a0d2'
  where id = '00000000-0000-0000-0000-00000089a011'$$, 'declaration_copy_links_declaration_fk', 'a link does not move to another customer');
commit;

-- the browser's roles: nothing — not the owner of the clinic, not before login
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000089a001');
select pg_temp.refused_with($$select count(*) from public.declaration_copy_links$$, 'permission denied', 'the owner does not read the links');
select pg_temp.refused_with($$insert into public.declaration_copy_links (business_id, lead_id, declaration_id, token_hash, expires_at) values
  ('00000000-0000-0000-0000-00000089a0b0', '00000000-0000-0000-0000-00000089a0d1', '00000000-0000-0000-0000-00000089a0f1',
   pg_temp.h('copy89-y1'), now() + interval '7 days')$$, 'permission denied', 'the owner does not make a link from the browser');
select pg_temp.refused_with($$update public.declaration_copy_links set open_count = 0$$, 'permission denied', 'the owner does not change a link');
rollback;
begin;
set local role anon;
select pg_temp.refused_with($$select count(*) from public.declaration_copy_links$$, 'permission denied', 'anon does not read the links');
select pg_temp.refused_with($$update public.declaration_copy_links set open_count = open_count + 1$$, 'permission denied', 'anon does not count an opening');
rollback;

-- ======================================================================================================================
-- 4. the file again, twice, over the rows in place: nothing changes
-- ======================================================================================================================
create temp table before89 as select
  (select md5(string_agg(to_jsonb(x)::text, '|' order by x.id)) from public.declaration_copy_links x) as links,
  (select md5(string_agg(to_jsonb(x)::text, '|' order by x.id)) from public.declarations x) as decls,
  (select count(*) from public.declarations) as n_decls,
  (select md5(string_agg(to_jsonb(x)::text, '|' order by x.id)) from public.declaration_requests x) as reqs;
\ir ../../supabase/migrations/20261222008900_declaration_copy_links.sql
\ir ../../supabase/migrations/20261222008900_declaration_copy_links.sql
select pg_temp.check((select b.links = (select md5(string_agg(to_jsonb(x)::text, '|' order by x.id)) from public.declaration_copy_links x)
                         and b.decls = (select md5(string_agg(to_jsonb(x)::text, '|' order by x.id)) from public.declarations x)
                         and b.reqs  = (select md5(string_agg(to_jsonb(x)::text, '|' order by x.id)) from public.declaration_requests x)
                         and b.n_decls >= 3
                        from before89 b), 'the file run twice changes no row (links, every declaration in place, requests)');
select pg_temp.check((select count(*) from pg_policies where tablename = 'declaration_copy_links') = 5
  and (select count(*) from pg_indexes where tablename = 'declarations' and indexname = 'declarations_key_uq') = 1
  and (select count(*) from pg_constraint where conrelid = 'public.declaration_copy_links'::regclass and contype = 'f') = 2,
  'still five policies, one key on declarations, two foreign keys');
select pg_temp.check(not exists (select 1 from unnest(array['anon', 'authenticated']) r,
                                   unnest(array['select', 'insert', 'update', 'delete', 'truncate']) p
                                  where has_table_privilege(r, 'public.declaration_copy_links', p)), 'still nothing for the browser');

-- ======================================================================================================================
-- 5. the owner deletes LA's whole client file: it goes through, and takes LA's links with it — only LA's
-- ======================================================================================================================
begin;
set local role service_role;
create temp table purged89 as select public.client_file_purge('00000000-0000-0000-0000-00000089a001', '00000000-0000-0000-0000-00000089a0b0',
  '00000000-0000-0000-0000-00000089a0d1') as r;
select pg_temp.check((select r->'counts'->>'declarations' = '1' from purged89), 'the purge went through (one declaration)');
select pg_temp.check(not exists (select 1 from public.declarations where id = '00000000-0000-0000-0000-00000089a0f1')
  and not exists (select 1 from public.declaration_copy_links where lead_id = '00000000-0000-0000-0000-00000089a0d1'),
  'LA''s declaration and both of its copy links are gone');
select pg_temp.check((select count(*) from public.declaration_copy_links
  where id in ('00000000-0000-0000-0000-00000089a013', '00000000-0000-0000-0000-00000089b011')) = 2,
  'LA2''s link and B''s link stay');
commit;
-- clinic A keeps LA2's link only
begin;
select pg_temp.check((select count(*) from public.declaration_copy_links where business_id = '00000000-0000-0000-0000-00000089a0b0') = 1,
  'one link of clinic A left');
rollback;
