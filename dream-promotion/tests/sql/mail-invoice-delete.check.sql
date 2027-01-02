-- "חשבוניות מהמייל" — migration 20261228009900 (the owner deletes a file and the archive remembers it; a re-read of every file;
-- the same file made again; a possible duplicate to review) on a real Postgres (tests/sql/run.sh). The database is put back to
-- 9800's state first (no mail_invoice_deleted, no new functions, 9800's functions and link statuses), rows of two businesses are
-- written, 9900 runs over them (and again at the end), and every row there before is the same.
-- Fixtures only, every value made up: e-mails at example.test, made-up suppliers, hosts under example.test.
--   Business D1  owner OD1 (owner, full), editor ED1 (editor, full), viewer VD1 (viewer, full), cashier KD1 (register)
--   Business D2  owner OD2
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
create or replace function pg_temp.h(t text) returns text language sql immutable as $$ select encode(sha256(convert_to(t, 'UTF8')), 'hex') $$;
create or replace function pg_temp.p(b text, n int) returns text language sql immutable as $$
  select b || '/2026-12/00000000-0000-4000-8000-' || lpad(n::text, 12, '0') || '.pdf' $$;
create or replace function pg_temp.md5_of(sig text) returns text language sql as $$
  select md5(replace(prosrc, E'\r', '')) from pg_proc where oid = to_regprocedure(sig) $$;
create or replace function pg_temp.f(id uuid) returns public.mail_invoice_files language sql as $$
  select * from public.mail_invoice_files where mail_invoice_files.id = f.id $$;
grant execute on function pg_temp.check(boolean, text), pg_temp.refused_with(text, text, text), pg_temp.as_(text, text), pg_temp.su(),
  pg_temp.h(text), pg_temp.p(text, int), pg_temp.md5_of(text), pg_temp.f(uuid) to authenticated, service_role, anon;

-- the live order is 6000 → 6400 (calendar-access.check.sql runs 6000 again and keeps it): 6400 again (rolled back at the end)
\i supabase/migrations/20261105006400_agenda_access.sql

\set D1  '00000000-0000-0000-0000-00009900b001'
\set D2  '00000000-0000-0000-0000-00009900b002'
\set OD1 '00000000-0000-0000-0000-00009900a001'
\set ED1 '00000000-0000-0000-0000-00009900a002'
\set VD1 '00000000-0000-0000-0000-00009900a003'
\set KD1 '00000000-0000-0000-0000-00009900a004'
\set OD2 '00000000-0000-0000-0000-00009900a005'
\set M1  '00000000-0000-0000-0000-00009900c001'
\set M2  '00000000-0000-0000-0000-00009900c002'
\set M3  '00000000-0000-0000-0000-00009900c003'
\set M5  '00000000-0000-0000-0000-00009900c005'
\set M7  '00000000-0000-0000-0000-00009900c007'
\set M8  '00000000-0000-0000-0000-00009900c008'
\set FA  '00000000-0000-0000-0000-00009900f00a'
\set FB  '00000000-0000-0000-0000-00009900f00b'
\set FC  '00000000-0000-0000-0000-00009900f00c'
\set FX  '00000000-0000-0000-0000-00009900f00d'
\set FZ  '00000000-0000-0000-0000-00009900f0b0'
\set LK1 '00000000-0000-0000-0000-00009900e001'
\set LK2 '00000000-0000-0000-0000-00009900e002'
\set LK3 '00000000-0000-0000-0000-00009900e003'

-- ======================================================================================================================
-- 0. back to 9800's state (as on the live database before 9900)
-- ======================================================================================================================
drop table public.mail_invoice_deleted, public.mail_invoice_reread_runs;
drop function public.mail_invoice_file_delete_as(uuid, uuid, uuid), public.mail_invoice_files_reread_all_as(uuid, uuid),
  public.mail_invoice_possible_recheck(public.mail_invoice_files), public.mail_invoice_possible_duplicate(public.mail_invoice_files);
alter table public.mail_invoice_files drop constraint mail_invoice_files_edited_fields_9900_check;   -- 9800 adds its own back
alter table public.mail_invoice_links drop constraint mail_invoice_links_status_9900_check;
alter table public.mail_invoice_links add constraint mail_invoice_links_status_check
  check (status in ('pending', 'downloading', 'downloaded', 'duplicate', 'expired', 'needs_review', 'blocked', 'failed'));
-- 10400 took 9700's category check's place (9800's guard asks for 9700's by name): 9700's back, as before 10400
alter table public.mail_invoice_files drop constraint if exists mail_invoice_files_category_10400_check;
alter table public.mail_invoice_files add constraint mail_invoice_files_category_9700_check
  check (category is null or category in ('business', 'cleaning', 'equipment', 'renovation', 'utilities', 'private', 'other'));
\i supabase/migrations/20261228009800_mail_invoice_links.sql
select pg_temp.check(pg_temp.md5_of('public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text)') = '844baa0b074c3959330b92acdae42098'
  and pg_temp.md5_of('public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text, text, text, text, bigint, bigint)') = '580b568c7a62c58050c8a2185d043f07'
  and pg_temp.md5_of('public.mail_invoice_file_edit_as(uuid, uuid, uuid, jsonb)') = 'dfaa7d165d9fb282c9a28bd3fa8888d8'
  and pg_temp.md5_of('public.mail_invoice_same_document(public.mail_invoice_files)') = '151fe9e0bf9d07c5c850b621d728dfeb'
  and pg_temp.md5_of('public.mail_invoice_summary_as(uuid, uuid)') = '72017cfe38b16803e375712eceff046b'
  and pg_temp.md5_of('public.mail_invoice_links_claim(int)') = '59a5e730cd4a7214e56f1beedb0532be'
  and pg_temp.md5_of('public.mail_invoice_link_retry_as(uuid, uuid, uuid)') = '37a37e526ef58932425262dfef12734a'
  and pg_temp.md5_of('public.mail_invoice_link_finish(uuid, text, text, uuid, timestamptz)') = '17e4174a98af178e6182f0f47a3f1e7c'
  and exists (select 1 from pg_constraint where conname = 'mail_invoice_files_edited_fields_9800_check')
  and to_regclass('public.mail_invoice_deleted') is null,
  'before: 9800''s state (the md5 in 9900''s header)');
-- ---- the world and the rows before 9900 (as the superuser) ------------------------------------------------------------------
insert into auth.users (id, email) values
  (:'OD1', 'od1@mail-d1.example.test'), (:'ED1', 'ed1@mail-d1.example.test'), (:'VD1', 'vd1@mail-d1.example.test'),
  (:'KD1', 'kd1@mail-d1.example.test'), (:'OD2', 'od2@mail-d2.example.test');
insert into public.businesses (id, name, slug) values (:'D1', 'Mail D1', 'mi-mail-d1'), (:'D2', 'Mail D2', 'mi-mail-d2');
insert into public.business_members (business_id, user_id, role, access) values
  (:'D1', :'OD1', 'owner', 'full'), (:'D1', :'ED1', 'editor', 'full'), (:'D1', :'VD1', 'viewer', 'full'),
  (:'D1', :'KD1', 'editor', 'register'), (:'D2', :'OD2', 'owner', 'full');
update public.profiles set current_business_id = :'D1' where id in (:'OD1', :'ED1', :'VD1', :'KD1');
update public.profiles set current_business_id = :'D2' where id = :'OD2';
insert into public.mail_invoice_messages (id, business_id, provider_email_id, status, received_at, duplicate_file_ids) values
  (:'M1', :'D1', 'd1-1', 'received', '2026-12-02 10:00 Asia/Jerusalem', '{}'),
  (:'M2', :'D1', 'd1-2', 'received', '2026-12-05 10:00 Asia/Jerusalem', array[:'FA']::uuid[]),
  (:'M3', :'D1', 'd1-3', 'received', '2026-12-08 10:00 Asia/Jerusalem', '{}'),
  (:'M7', :'D2', 'd2-7', 'received', '2026-12-04 10:00 Asia/Jerusalem', '{}');
-- FA: an original; FB (visible, newer) and FC (hidden, OLDER) its duplicates; FX another file of M1; FZ a file of D2
insert into public.mail_invoice_files (id, business_id, message_id, storage_path, filename, content_type, size, sha256, month, category,
                                       supplier, doc_date, total_agorot, ai_status, edited_fields, hidden, created_at) values
  (:'FA', :'D1', :'M1', pg_temp.p(:'D1', 1), 'a.pdf', 'application/pdf', 100, pg_temp.h('d-a'), '2026-12', 'business', 'ספק א בדוי',
   '2026-12-01', 5000, 'done', '{}', false, '2026-12-02 10:00+02'),
  (:'FX', :'D1', :'M1', pg_temp.p(:'D1', 2), 'x.pdf', 'application/pdf', 100, pg_temp.h('d-x'), '2026-12', 'business', 'ספק ד בדוי',
   '2026-12-01', 700, 'done', array['supplier'], false, '2026-12-02 10:01+02'),
  (:'FB', :'D1', :'M3', pg_temp.p(:'D1', 3), 'b.pdf', 'application/pdf', 100, pg_temp.h('d-b'), '2026-12', 'business', 'ספק א בדוי',
   '2026-12-01', 5000, 'done', '{}', false, '2026-12-08 10:00+02'),
  (:'FC', :'D1', :'M3', pg_temp.p(:'D1', 4), 'c.pdf', 'application/pdf', 100, pg_temp.h('d-c'), '2026-12', 'business', 'ספק א בדוי',
   '2026-12-01', 5000, 'done', '{}', true, '2026-12-01 09:00+02'),
  (:'FZ', :'D2', :'M7', pg_temp.p(:'D2', 5), 'z.pdf', 'application/pdf', 100, pg_temp.h('d-a'), '2026-12', null, null,
   null, null, 'pending', '{}', false, '2026-12-04 10:00+02');
update public.mail_invoice_files set duplicate_of = :'FA' where id in (:'FB', :'FC');
insert into public.mail_invoice_links (id, business_id, message_id, url, url_sha256, host, status, file_id) values
  (:'LK1', :'D1', :'M1', 'https://files.example.test/doc/made-up-1', pg_temp.h('https://files.example.test/doc/made-up-1'), 'files.example.test', 'downloaded', :'FA'),
  (:'LK2', :'D1', :'M2', 'https://files.example.test/doc/made-up-2', pg_temp.h('https://files.example.test/doc/made-up-2'), 'files.example.test', 'duplicate', :'FA'),
  (:'LK3', :'D1', :'M3', 'https://files.example.test/doc/made-up-3', pg_temp.h('https://files.example.test/doc/made-up-3'), 'files.example.test', 'failed', null);
select public.mail_invoice_message_count(m) from unnest(array[:'M1', :'M2', :'M3', :'M7']::uuid[]) m;
create temp table d_before as
  select 'messages' t, to_jsonb(x) j from public.mail_invoice_messages x where x.business_id in (:'D1', :'D2')
  union all select 'files', to_jsonb(x) from public.mail_invoice_files x where x.business_id in (:'D1', :'D2')
  union all select 'links', to_jsonb(x) - 'updated_at' from public.mail_invoice_links x where x.business_id in (:'D1', :'D2');
create or replace function pg_temp.rows_now() returns table (t text, j jsonb) language sql as $$
  select 'messages', to_jsonb(x) from public.mail_invoice_messages x
   where x.business_id in ('00000000-0000-0000-0000-00009900b001', '00000000-0000-0000-0000-00009900b002')
  union all select 'files', to_jsonb(x) from public.mail_invoice_files x
   where x.business_id in ('00000000-0000-0000-0000-00009900b001', '00000000-0000-0000-0000-00009900b002')
  union all select 'links', to_jsonb(x) - 'updated_at' from public.mail_invoice_links x
   where x.business_id in ('00000000-0000-0000-0000-00009900b001', '00000000-0000-0000-0000-00009900b002') $$;
select pg_temp.check((select files_count from public.mail_invoice_messages where id = :'M1') = 2
  and (select files_count from public.mail_invoice_messages where id = :'M2') = 1, 'the counts before');

-- ======================================================================================================================
-- 1. 9900 over the rows
-- ======================================================================================================================
\i supabase/migrations/20261228009900_mail_invoice_delete.sql
select pg_temp.check((select count(*) from d_before) = 12 and (select count(*) from pg_temp.rows_now()) = 12
  and not exists (select t, j from d_before except all select t, j from pg_temp.rows_now()),
  'every row of D1 and D2 is the same (mails, files, links)');
create temp table d_md5 as select
  pg_temp.md5_of('public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text)') reg,
  pg_temp.md5_of('public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text, text, text, text, bigint, bigint)') ai,
  pg_temp.md5_of('public.mail_invoice_file_edit_as(uuid, uuid, uuid, jsonb)') edit,
  pg_temp.md5_of('public.mail_invoice_same_document(public.mail_invoice_files)') same,
  pg_temp.md5_of('public.mail_invoice_file_delete_as(uuid, uuid, uuid)') del,
  pg_temp.md5_of('public.mail_invoice_files_reread_all_as(uuid, uuid)') reall,
  pg_temp.md5_of('public.mail_invoice_link_finish(uuid, text, text, uuid, timestamptz)') fin,
  pg_temp.md5_of('public.mail_invoice_possible_duplicate(public.mail_invoice_files)') pdup,
  pg_temp.md5_of('public.mail_invoice_possible_recheck(public.mail_invoice_files)') prec;
select pg_temp.check((select reg <> '844baa0b074c3959330b92acdae42098' and ai <> '580b568c7a62c58050c8a2185d043f07'
                         and edit <> 'dfaa7d165d9fb282c9a28bd3fa8888d8' and same <> '151fe9e0bf9d07c5c850b621d728dfeb'
                         and del is not null and reall is not null and fin <> '17e4174a98af178e6182f0f47a3f1e7c' and pdup is not null
                         and prec is not null from d_md5)
  and pg_temp.md5_of('public.mail_invoice_summary_as(uuid, uuid)') = '72017cfe38b16803e375712eceff046b'
  and pg_temp.md5_of('public.mail_invoice_links_claim(int)') = '59a5e730cd4a7214e56f1beedb0532be'
  and pg_temp.md5_of('public.mail_invoice_link_retry_as(uuid, uuid, uuid)') = '37a37e526ef58932425262dfef12734a'
  and pg_temp.md5_of('public.mail_invoice_links_guard()') = '97bcc4f9dd472cb22dd581511a483695'
  and pg_temp.md5_of('public.mail_invoice_file_reread_as(uuid, uuid, uuid)') = '1e6838ae06f884ab69a5ec9c106032fe',
  'five replaced, four new; the summary, the claim, the retry, the guard and the single re-read — not changed');
select pg_temp.check((select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in
    ('mail_invoice_file_register', 'mail_invoice_file_ai_finish', 'mail_invoice_file_edit_as', 'mail_invoice_same_document',
     'mail_invoice_file_delete_as', 'mail_invoice_files_reread_all_as', 'mail_invoice_link_finish', 'mail_invoice_possible_duplicate',
     'mail_invoice_possible_recheck')) = 9,
  'one signature each (no overload)');
select pg_temp.check((select bool_and(has_function_privilege('service_role', f, 'execute') and not has_function_privilege('authenticated', f, 'execute')
                                      and not has_function_privilege('anon', f, 'execute'))
  from unnest(array['public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text)',
                    'public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text, text, text, text, bigint, bigint)',
                    'public.mail_invoice_file_edit_as(uuid, uuid, uuid, jsonb)', 'public.mail_invoice_summary_as(uuid, uuid)',
                    'public.mail_invoice_file_delete_as(uuid, uuid, uuid)', 'public.mail_invoice_files_reread_all_as(uuid, uuid)',
                    'public.mail_invoice_links_claim(int)', 'public.mail_invoice_link_retry_as(uuid, uuid, uuid)',
                    'public.mail_invoice_link_finish(uuid, text, text, uuid, timestamptz)']) f)
  and not has_function_privilege('service_role', 'public.mail_invoice_same_document(public.mail_invoice_files)', 'execute')
  and not has_function_privilege('service_role', 'public.mail_invoice_possible_duplicate(public.mail_invoice_files)', 'execute')
  and not has_function_privilege('authenticated', 'public.mail_invoice_possible_duplicate(public.mail_invoice_files)', 'execute')
  and not has_function_privilege('service_role', 'public.mail_invoice_possible_recheck(public.mail_invoice_files)', 'execute')
  and not has_function_privilege('authenticated', 'public.mail_invoice_possible_recheck(public.mail_invoice_files)', 'execute')
  and not has_function_privilege('authenticated', 'public.mail_invoice_same_document(public.mail_invoice_files)', 'execute')
  and not exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and grantee = 'PUBLIC'
                    and routine_name in ('mail_invoice_file_delete_as', 'mail_invoice_files_reread_all_as', 'mail_invoice_same_document',
                                         'mail_invoice_file_register', 'mail_invoice_file_ai_finish', 'mail_invoice_file_edit_as',
                                         'mail_invoice_link_finish', 'mail_invoice_possible_duplicate', 'mail_invoice_possible_recheck')),
  'the server only (service role); the helper — nobody directly');
select pg_temp.check((select c.relrowsecurity from pg_class c where c.oid = 'public.mail_invoice_deleted'::regclass)
  and (select array_agg(policyname::text order by policyname) from pg_policies where schemaname = 'public' and tablename = 'mail_invoice_deleted')
      = array['mail_invoice_deleted_business_gate', 'mail_invoice_deleted_calendar_only', 'mail_invoice_deleted_cashier_none',
              'mail_invoice_deleted_finance_privacy', 'mail_invoice_deleted_viewer_delete', 'mail_invoice_deleted_viewer_insert',
              'mail_invoice_deleted_viewer_update', 'mail_invoice_deleted_whole_business']
  and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'mail_invoice_deleted' and permissive <> 'RESTRICTIVE')
  and not has_table_privilege('authenticated', 'public.mail_invoice_deleted', 'select')
  and not has_table_privilege('anon', 'public.mail_invoice_deleted', 'select')
  and has_table_privilege('service_role', 'public.mail_invoice_deleted', 'select')
  and has_table_privilege('service_role', 'public.mail_invoice_deleted', 'insert')
  and not has_table_privilege('service_role', 'public.mail_invoice_deleted', 'update')
  and not has_table_privilege('service_role', 'public.mail_invoice_deleted', 'delete'),
  'mail_invoice_deleted: RLS on, 8 restrictive policies and no permissive one, nothing for the browser; the server — select / insert');
select pg_temp.check((select array_agg(column_name::text order by ordinal_position) from information_schema.columns
   where table_schema = 'public' and table_name = 'mail_invoice_deleted') = array['id', 'business_id', 'sha256', 'file_id', 'deleted_by', 'deleted_at'],
  'the memory keeps only the business, the sha256, the file id, who and when (no name, supplier, number, date or total)');
select pg_temp.check((select c.relrowsecurity from pg_class c where c.oid = 'public.mail_invoice_reread_runs'::regclass)
  and (select array_agg(policyname::text order by policyname) from pg_policies where schemaname = 'public' and tablename = 'mail_invoice_reread_runs')
      = array['mail_invoice_reread_runs_business_gate', 'mail_invoice_reread_runs_calendar_only', 'mail_invoice_reread_runs_cashier_none',
              'mail_invoice_reread_runs_finance_privacy', 'mail_invoice_reread_runs_viewer_delete', 'mail_invoice_reread_runs_viewer_insert',
              'mail_invoice_reread_runs_viewer_update', 'mail_invoice_reread_runs_whole_business']
  and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'mail_invoice_reread_runs' and permissive <> 'RESTRICTIVE')
  and not has_table_privilege('authenticated', 'public.mail_invoice_reread_runs', 'select')
  and not has_table_privilege('anon', 'public.mail_invoice_reread_runs', 'select')
  and has_table_privilege('service_role', 'public.mail_invoice_reread_runs', 'update')
  and not has_table_privilege('service_role', 'public.mail_invoice_reread_runs', 'delete'),
  'mail_invoice_reread_runs: RLS on, 8 restrictive policies, nothing for the browser; the server — select / insert / update');
select pg_temp.check((select array_agg(k.conname::text) from pg_constraint k where k.conrelid = 'public.mail_invoice_files'::regclass
   and k.contype = 'c' and pg_get_constraintdef(k.oid) like '%edited_fields <@%') = array['mail_invoice_files_edited_fields_9900_check']
  and (select convalidated from pg_constraint where conname = 'mail_invoice_files_edited_fields_9900_check'),
  'one check of edited_fields: 9900''s (+ not_possible_duplicate; validated over the rows there)');
select pg_temp.check((select array_agg(k.conname::text order by k.conname) from pg_constraint k
   where k.conrelid = 'public.mail_invoice_links'::regclass and k.contype = 'c' and pg_get_constraintdef(k.oid) like '%needs_review%')
  = array['mail_invoice_links_status_9900_check']
  and (select convalidated from pg_constraint where conname = 'mail_invoice_links_status_9900_check'),
  'one list of link statuses: 9900''s (validated over the rows there)');

-- a file of D1 (mail M3): id ...9900f<n>, made-up bytes
create or replace function pg_temp.mk(n int, fname text, sz bigint, sup text, d date, tot bigint, inv text, dt text, st text, cat timestamptz,
  rr text default null, dupof uuid default null, ed text[] default '{}', cur text default 'ILS') returns uuid language sql as $$
  insert into public.mail_invoice_files (id, business_id, message_id, storage_path, filename, content_type, size, sha256, month, supplier,
                                         doc_date, total_agorot, invoice_number, doc_type, ai_status, created_at, review_reason, duplicate_of,
                                         edited_fields, currency)
  values (('00000000-0000-0000-0000-00009900f' || lpad(n::text, 3, '0'))::uuid, '00000000-0000-0000-0000-00009900b001',
          '00000000-0000-0000-0000-00009900c003', pg_temp.p('00000000-0000-0000-0000-00009900b001', 1000 + n), fname, 'application/pdf', sz,
          pg_temp.h('mk-' || n), '2026-12', sup, d, tot, inv, dt, st, cat, rr, dupof, ed, cur)
  returning id $$;

-- ======================================================================================================================
-- 2. who may delete: the owner of the file's business only
-- ======================================================================================================================
select pg_temp.as_(null, 'service_role');
select pg_temp.refused_with(format('select public.mail_invoice_file_delete_as(%L, %L, %L)', :'ED1', :'D1', :'FA'), 'not allowed', 'the editor may not delete');
select pg_temp.refused_with(format('select public.mail_invoice_file_delete_as(%L, %L, %L)', :'VD1', :'D1', :'FA'), 'not allowed', 'the viewer may not delete');
select pg_temp.refused_with(format('select public.mail_invoice_file_delete_as(%L, %L, %L)', :'KD1', :'D1', :'FA'), 'not allowed', 'the cashier may not delete');
select pg_temp.refused_with(format('select public.mail_invoice_file_delete_as(%L, %L, %L)', :'OD2', :'D1', :'FA'), 'not allowed', 'another business''s owner (on D1) may not');
select pg_temp.refused_with(format('select public.mail_invoice_file_delete_as(%L, %L, %L)', :'OD2', :'D2', :'FA'), 'not allowed', 'another business''s owner (D1''s file as D2) may not');
select pg_temp.refused_with(format('select public.mail_invoice_file_delete_as(%L, %L, %L)', :'OD1', :'D1', :'FZ'), 'not allowed', 'the owner — not a file of another business');
select pg_temp.refused_with(format('select public.mail_invoice_file_delete_as(%L, %L, %L)', :'OD1', :'D1', gen_random_uuid()), 'not allowed', 'a file that is not there');
select pg_temp.su();
select pg_temp.check((select count(*) from public.mail_invoice_files where id in (:'FA', :'FZ')) = 2
  and not exists (select 1 from public.mail_invoice_deleted), 'nothing refused changed anything');
select pg_temp.as_(:'OD1');
select pg_temp.refused_with(format('select public.mail_invoice_file_delete_as(%L, %L, %L)', :'OD1', :'D1', :'FA'), 'permission denied', 'the browser may not call it');

-- ======================================================================================================================
-- 3. the delete: memory, duplicates re-pointed, links, mails' counts
-- ======================================================================================================================
select pg_temp.as_(null, 'service_role');
select set_config('d.r', public.mail_invoice_file_delete_as(:'OD1', :'D1', :'FA')::text, true);
select pg_temp.check((select r ->> 'id' = :'FA' and r ->> 'storage_path' = pg_temp.p(:'D1', 1) and (r ->> 'deleted')::boolean
  from (select current_setting('d.r')::jsonb r) s), 'the owner deletes: {id, storage_path, deleted: true}');
select pg_temp.su();
select pg_temp.check(not exists (select 1 from public.mail_invoice_files where id = :'FA'), 'the row is gone');
select pg_temp.check((select business_id = :'D1' and sha256 = pg_temp.h('d-a') and file_id = :'FA' and deleted_by = :'OD1' and deleted_at is not null
  from public.mail_invoice_deleted), 'the memory: the business, the sha256, the file id, who and when');
select pg_temp.check((select duplicate_of is null and not hidden from public.mail_invoice_files where id = :'FB')
  and (select duplicate_of = :'FB' from public.mail_invoice_files where id = :'FC'),
  'its duplicates: the visible one the original (even though the hidden one is older), the other points to it');
select pg_temp.check((select status = 'deleted' and file_id is null and processing_until is null from public.mail_invoice_links where id = :'LK1')
  and (select status = 'deleted' and file_id is null from public.mail_invoice_links where id = :'LK2')
  and (select status = 'failed' from public.mail_invoice_links where id = :'LK3'),
  'its links → deleted, no file; another link — as it was');
select pg_temp.check((select files_count = 1 and duplicate_file_ids = '{}' from public.mail_invoice_messages where id = :'M1')
  and (select files_count = 0 and duplicate_file_ids = '{}' from public.mail_invoice_messages where id = :'M2')
  and (select files_count = 2 from public.mail_invoice_messages where id = :'M3'),
  'the mails: its own counts one file less; the one that pointed to it — no pointer, 0');
select pg_temp.check((select sha256 = pg_temp.h('d-a') and ai_status = 'pending' from public.mail_invoice_files where id = :'FZ')
  and (select count(*) from public.mail_invoice_files where business_id = :'D2') = 1, 'D2''s file with the same bytes — untouched');
select pg_temp.as_(null, 'service_role');
select pg_temp.refused_with(format('select public.mail_invoice_file_delete_as(%L, %L, %L)', :'OD1', :'D1', :'FA'), 'not allowed', 'a second delete: not there');
-- the deleted links: never retried, never claimed
select pg_temp.check((select (r ->> 'changed')::boolean = false and r ->> 'status' = 'deleted'
  from (select public.mail_invoice_link_retry_as(:'OD1', :'D1', :'LK1') r) s), '"ניסיון חוזר" never reopens a deleted link');
select pg_temp.check(not exists (select 1 from public.mail_invoice_links_claim(20) c where c.id in (:'LK1', :'LK2')),
  'the timer never takes a deleted link');
select pg_temp.su();
select pg_temp.check((select status from public.mail_invoice_links where id = :'LK1') = 'deleted', 'still deleted');
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select coalesce(sum(review_files), 0) from (select distinct month, review_files from public.mail_invoice_summary_as(:'OD1', :'D1')) s) = 1,
  'the summary''s review count: the failed link only — never a deleted one');
select pg_temp.check((select sum(files) = 2 and sum(total_agorot) = 5700 and min(duplicate_files) = 0 and min(hidden_files) = 1
  from public.mail_invoice_summary_as(:'OD1', :'D1') where month = '2026-12'),
  'the summary: FB (the invoice, once) and FX — 57.00');

-- ---- a link that brings a file deleted before ends 'deleted' (link_finish) ---------------------------------------------------
select pg_temp.su();
insert into public.mail_invoice_links (id, business_id, message_id, url, url_sha256, host, status) values
  ('00000000-0000-0000-0000-00009900e004', :'D1', :'M3', 'https://files.example.test/doc/made-up-4', pg_temp.h('https://files.example.test/doc/made-up-4'), 'files.example.test', 'pending'),
  ('00000000-0000-0000-0000-00009900e005', :'D1', :'M3', 'https://files.example.test/doc/made-up-5', pg_temp.h('https://files.example.test/doc/made-up-5'), 'files.example.test', 'pending');
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select r ->> 'status' = 'deleted' and r ->> 'file_id' is null and (r ->> 'changed')::boolean
  from (select public.mail_invoice_link_finish('00000000-0000-0000-0000-00009900e004', 'deleted') r) s),
  'link_finish(deleted): the link ends deleted, no file');
select pg_temp.refused_with(format('select public.mail_invoice_link_finish(%L, %L, null, %L)', '00000000-0000-0000-0000-00009900e005', 'deleted', :'FB'),
  'deleted names no file', 'deleted with a file — refused');
select pg_temp.check((select r ->> 'status' = 'downloaded' and r ->> 'file_id' = :'FB'
  from (select public.mail_invoice_link_finish('00000000-0000-0000-0000-00009900e005', 'downloaded', null, :'FB') r) s),
  'the other statuses — as 9800 (downloaded with its file)');
select pg_temp.check((select r ->> 'status' = 'deleted' and not (r ->> 'changed')::boolean
  from (select public.mail_invoice_link_finish('00000000-0000-0000-0000-00009900e004', 'pending') r) s),
  'a deleted link is finished — as it is');
select pg_temp.check((select coalesce(sum(review_files), 0) from (select distinct month, review_files from public.mail_invoice_summary_as(:'OD1', :'D1')) s) = 1,
  'still the failed link only in the review count');

-- ---- deleting a duplicate: what points to it points to its original (never promoted) ----------------------------------------
select pg_temp.su();
select pg_temp.mk(401, 'q1.pdf', 401, 'ספק שרשרת בדוי', '2026-12-15', 4100, null, null, 'done', '2026-12-15 08:00+02');
select pg_temp.mk(402, 'q2.pdf', 402, 'ספק שרשרת בדוי', '2026-12-15', 4100, null, null, 'done', '2026-12-15 09:00+02', null, '00000000-0000-0000-0000-00009900f401');
select pg_temp.mk(403, 'q3.pdf', 403, 'ספק שרשרת בדוי', '2026-12-15', 4100, null, null, 'done', '2026-12-15 10:00+02', null, '00000000-0000-0000-0000-00009900f402');
select pg_temp.as_(null, 'service_role');
select public.mail_invoice_file_delete_as(:'OD1', :'D1', '00000000-0000-0000-0000-00009900f402');
select pg_temp.check((select duplicate_of is null from pg_temp.f('00000000-0000-0000-0000-00009900f401')) and (select duplicate_of = '00000000-0000-0000-0000-00009900f401' from pg_temp.f('00000000-0000-0000-0000-00009900f403')),
  'a deleted duplicate: its own pointer goes to its original; the original stays the original');

-- ---- deleting / hiding a possible duplicate's only partner clears the review; another partner keeps it ----------------------
select pg_temp.su();
select pg_temp.mk(601, 'w1.pdf', 601, 'ספק זוג בדוי', '2026-12-15', 2500, null, null, 'done', '2026-12-15 08:00+02');
select pg_temp.mk(602, 'w2.pdf', 602, 'ספק זוג בדוי', '2026-12-16', 2500, null, null, 'done', '2026-12-16 08:00+02', 'possible_duplicate');
select pg_temp.mk(611, 'v1.pdf', 611, 'ספק שלישייה בדוי', '2026-12-15', 2600, null, null, 'done', '2026-12-15 08:00+02');
select pg_temp.mk(612, 'v2.pdf', 612, 'ספק שלישייה בדוי', '2026-12-15', 2600, null, null, 'done', '2026-12-15 09:00+02');
select pg_temp.mk(613, 'v3.pdf', 613, 'ספק שלישייה בדוי', '2026-12-16', 2600, null, null, 'done', '2026-12-16 08:00+02', 'possible_duplicate');
select pg_temp.mk(621, 'u1.pdf', 621, 'ספק מוסתר בדוי', '2026-12-15', 2700, null, null, 'done', '2026-12-15 08:00+02');
select pg_temp.mk(622, 'u2.pdf', 622, 'ספק מוסתר בדוי', '2026-12-15', 2700, null, null, 'done', '2026-12-15 09:00+02', 'possible_duplicate');
select pg_temp.as_(null, 'service_role');
select public.mail_invoice_file_delete_as(:'OD1', :'D1', '00000000-0000-0000-0000-00009900f601');
select public.mail_invoice_file_delete_as(:'OD1', :'D1', '00000000-0000-0000-0000-00009900f611');
select pg_temp.check((select review_reason is null from pg_temp.f('00000000-0000-0000-0000-00009900f602'))
  and (select review_reason = 'possible_duplicate' from pg_temp.f('00000000-0000-0000-0000-00009900f613')),
  'its only partner deleted — no longer a possible duplicate; another partner still there — kept');
select public.mail_invoice_file_edit_as(:'OD1', :'D1', '00000000-0000-0000-0000-00009900f621', '{"hidden": true}');
select pg_temp.check((select review_reason is null from pg_temp.f('00000000-0000-0000-0000-00009900f622')), 'its only partner hidden ("לא חשבונית") — no longer a possible duplicate');

-- ---- the same file forwarded again — never stored again (per business) --------------------------------------------------------
select pg_temp.su();
insert into public.mail_invoice_messages (id, business_id, provider_email_id, status, received_at, processing_until) values
  (:'M5', :'D1', 'd1-5', 'processing', '2026-12-20 10:00 Asia/Jerusalem', now() + interval '90 seconds'),
  (:'M8', :'D2', 'd2-8', 'processing', '2026-12-20 10:00 Asia/Jerusalem', now() + interval '90 seconds');
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select r = '{"id": null, "status": "deleted", "created": false}'::jsonb
  from (select public.mail_invoice_file_register(:'M5', pg_temp.p(:'D1', 50), 'a.pdf', 'application/pdf', 100, pg_temp.h('d-a'), 'att-1', 'eml') r) s),
  'the deleted file again: {id: null, status: deleted, created: false}');
select pg_temp.check((select r ->> 'status' = 'deleted'
  from (select public.mail_invoice_file_register(:'M5', pg_temp.p(:'D1', 51), 'a.pdf', 'application/pdf', 100, upper(pg_temp.h('d-a'))) r) s),
  'the same sha256 in capitals: deleted');
select pg_temp.su();
select pg_temp.check(not exists (select 1 from public.mail_invoice_files where message_id = :'M5')
  and (select files_count = 0 and duplicate_file_ids = '{}' and retry_attempts = 0 from public.mail_invoice_messages where id = :'M5'),
  'nothing kept, nothing counted');
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select r ->> 'status' = 'stored' and (r ->> 'created')::boolean
  from (select public.mail_invoice_file_register(:'M8', pg_temp.p(:'D2', 52), 'a2.pdf', 'application/pdf', 100, pg_temp.h('d-new')) r) s)
  and (select r ->> 'status' = 'duplicate' and r ->> 'id' = :'FZ'
  from (select public.mail_invoice_file_register(:'M8', pg_temp.p(:'D2', 53), 'z.pdf', 'application/pdf', 100, pg_temp.h('d-a')) r) s),
  'another business with the same bytes — as before (its own file: duplicate); a new file — stored');
select pg_temp.check((select r ->> 'status' = 'stored' and (r ->> 'created')::boolean
  from (select public.mail_invoice_file_register(:'M5', pg_temp.p(:'D1', 54), 'new.pdf', 'application/pdf', 100, pg_temp.h('d-other')) r) s),
  'D1: another file — stored');

-- ======================================================================================================================
-- 4. the same file made again (other bytes): the same name and size, supplier, date and total → automatic duplicate
-- ======================================================================================================================
select pg_temp.su();
insert into public.mail_invoice_files (id, business_id, message_id, storage_path, filename, content_type, size, sha256, month,
                                       supplier, doc_date, total_agorot, ai_status, created_at) values
  ('00000000-0000-0000-0000-00009900f101', :'D1', :'M3', pg_temp.p(:'D1', 101), 'Receipt_000001.pdf', 'application/pdf', 138771, pg_temp.h('g1'), '2026-12',
   'ספק קבלות בדוי', '2026-12-10', 13877, 'done', '2026-12-10 10:00+02'),
  ('00000000-0000-0000-0000-00009900f102', :'D1', :'M3', pg_temp.p(:'D1', 102), ' receipt_000001.PDF ', 'application/pdf', 138771, pg_temp.h('g2'), '2026-12',
   null, null, null, 'pending', '2026-12-11 10:00+02'),
  ('00000000-0000-0000-0000-00009900f103', :'D1', :'M3', pg_temp.p(:'D1', 103), 'Receipt_000001.pdf', 'application/pdf', 138772, pg_temp.h('g3'), '2026-12',
   null, null, null, 'pending', '2026-12-12 10:00+02'),
  ('00000000-0000-0000-0000-00009900f104', :'D1', :'M3', pg_temp.p(:'D1', 104), 'Receipt_000001.pdf', 'application/pdf', 138771, pg_temp.h('g4'), '2026-12',
   null, null, null, 'pending', '2026-12-13 10:00+02');
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select r ->> 'duplicate_of' = '00000000-0000-0000-0000-00009900f101' and r ->> 'review_reason' is null
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f102', 'done', p_supplier => 'ספק קבלות בדוי',
          p_doc_date => '2026-12-10', p_total_agorot => 13877) r) s),
  'the same name (any case, trimmed) and size, supplier, date and total — the newer is a duplicate of the older');
select pg_temp.check((select r ->> 'duplicate_of' is null
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f103', 'done', p_supplier => 'ספק קבלות בדוי',
          p_doc_date => '2026-12-10', p_total_agorot => 13877) r) s),
  'another size — not the same file (not automatic)');
select pg_temp.check((select r ->> 'duplicate_of' is null
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f104', 'done', p_supplier => 'ספק קבלות בדוי',
          p_doc_date => '2026-12-10', p_total_agorot => 13878) r) s),
  'another total — not the same file');
select pg_temp.su();
select pg_temp.mk(111, 'Statement.pdf', 5000, 'ספק דפים בדוי', '2026-12-17', 5100, 'S-1', null, 'done', '2026-12-17 08:00+02');
select pg_temp.mk(112, 'Statement.pdf', 5000, null, null, null, null, null, 'pending', '2026-12-18 08:00+02');
select pg_temp.mk(114, 'Bill.pdf', 6000, 'ספק חשבונות בדוי', '2026-12-17', 5200, null, 'tax_invoice', 'done', '2026-12-17 08:00+02');
select pg_temp.mk(115, 'Bill.pdf', 6000, null, null, null, null, null, 'pending', '2026-12-18 08:00+02');
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select r ->> 'duplicate_of' is null and r ->> 'review_reason' = 'possible_duplicate'
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f112', 'done', p_supplier => 'ספק דפים בדוי', p_doc_date => '2026-12-17',
          p_total_agorot => 5100, p_invoice_number => 'S-2') r) s),
  'the same name, size, supplier, date and total but ANOTHER invoice number — not automatic (to review only)');
select pg_temp.check((select r ->> 'duplicate_of' is null
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f115', 'done', p_supplier => 'ספק חשבונות בדוי', p_doc_date => '2026-12-17',
          p_total_agorot => 5200, p_doc_type => 'receipt') r) s),
  '… or another document type — not automatic');

-- ======================================================================================================================
-- 5. a possible duplicate (the invoice and the receipt of one ride): to review, never automatic
-- ======================================================================================================================
select pg_temp.check((select review_reason = 'possible_duplicate' and duplicate_of is null from pg_temp.f('00000000-0000-0000-0000-00009900f103'))
  and (select review_reason is null from pg_temp.f('00000000-0000-0000-0000-00009900f101')),
  'the other size (same supplier, total, date): the newer one to review, not a duplicate; the older untouched');
select pg_temp.su();
insert into public.mail_invoice_files (id, business_id, message_id, storage_path, filename, content_type, size, sha256, month,
                                       supplier, doc_date, total_agorot, invoice_number, doc_type, ai_status, review_reason, created_at) values
  ('00000000-0000-0000-0000-00009900f201', :'D1', :'M3', pg_temp.p(:'D1', 201), 'invoice-ride.pdf', 'application/pdf', 4000, pg_temp.h('h1'), '2026-12',
   'גט בדוי', '2026-12-03', 1200, 'A-100', 'tax_invoice', 'done', null, '2026-12-03 20:00+02'),
  ('00000000-0000-0000-0000-00009900f202', :'D1', :'M3', pg_temp.p(:'D1', 202), 'receipt-ride.pdf', 'application/pdf', 3000, pg_temp.h('h2'), '2026-12',
   null, null, null, null, null, 'pending', null, '2026-12-03 20:01+02'),
  -- read later but OLDER: the newer one (already read) gets the review
  ('00000000-0000-0000-0000-00009900f203', :'D1', :'M3', pg_temp.p(:'D1', 203), 'p3.pdf', 'application/pdf', 3000, pg_temp.h('h3'), '2026-12',
   null, null, null, null, null, 'pending', null, '2026-12-05 08:00+02'),
  ('00000000-0000-0000-0000-00009900f204', :'D1', :'M3', pg_temp.p(:'D1', 204), 'p4.pdf', 'application/pdf', 3100, pg_temp.h('h4'), '2026-12',
   'מונית בדויה', '2026-12-06', 3400, null, null, 'done', null, '2026-12-06 08:00+02'),
  -- two days apart / total 0 / another reason already — never flagged
  ('00000000-0000-0000-0000-00009900f205', :'D1', :'M3', pg_temp.p(:'D1', 205), 'p5.pdf', 'application/pdf', 3200, pg_temp.h('h5'), '2026-12',
   'חניון בדוי', '2026-12-01', 900, null, null, 'done', null, '2026-12-01 08:00+02'),
  ('00000000-0000-0000-0000-00009900f206', :'D1', :'M3', pg_temp.p(:'D1', 206), 'p6.pdf', 'application/pdf', 3300, pg_temp.h('h6'), '2026-12',
   null, null, null, null, null, 'pending', null, '2026-12-04 08:00+02'),
  ('00000000-0000-0000-0000-00009900f207', :'D1', :'M3', pg_temp.p(:'D1', 207), 'p7.pdf', 'application/pdf', 3400, pg_temp.h('h7'), '2026-12',
   'אפס בדוי', '2026-12-01', 0, null, null, 'done', null, '2026-12-01 08:00+02'),
  ('00000000-0000-0000-0000-00009900f208', :'D1', :'M3', pg_temp.p(:'D1', 208), 'p8.pdf', 'application/pdf', 3500, pg_temp.h('h8'), '2026-12',
   null, null, null, null, null, 'pending', null, '2026-12-02 08:00+02'),
  ('00000000-0000-0000-0000-00009900f209', :'D1', :'M3', pg_temp.p(:'D1', 209), 'p9.pdf', 'application/pdf', 3600, pg_temp.h('h9'), '2026-12',
   null, null, null, null, null, 'pending', null, '2026-12-01 07:00+02'),
  ('00000000-0000-0000-0000-00009900f210', :'D1', :'M3', pg_temp.p(:'D1', 210), 'p10.pdf', 'application/pdf', 3700, pg_temp.h('h10'), '2026-12',
   'דלק בדוי', '2026-12-01', 15000, null, null, 'done', 'some_reason', '2026-12-09 08:00+02');
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select r ->> 'duplicate_of' is null and r ->> 'review_reason' = 'possible_duplicate'
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f202', 'done', p_supplier => 'גט בדוי',
          p_doc_date => '2026-12-03', p_total_agorot => 1200, p_invoice_number => 'R-200', p_doc_type => 'receipt') r) s)
  and (select review_reason is null and duplicate_of is null from pg_temp.f('00000000-0000-0000-0000-00009900f201')),
  'the receipt of the same ride (same supplier, total, date; another number and type): possible_duplicate, NOT a duplicate');
select pg_temp.check((select sum(files) from public.mail_invoice_summary_as(:'OD1', :'D1') where month = '2026-12') =
  (select count(*) from public.mail_invoice_files where business_id = :'D1' and month = '2026-12' and not hidden and duplicate_of is null
     and review_reason is distinct from 'own_document')
  and exists (select 1 from public.mail_invoice_files where id = '00000000-0000-0000-0000-00009900f202' and duplicate_of is null),
  'both stay counted (the summary counts the possible duplicate)');
select pg_temp.check((select r ->> 'review_reason' is null
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f203', 'done', p_supplier => 'מונית בדויה',
          p_doc_date => '2026-12-07', p_total_agorot => 3400) r) s)
  and (select review_reason = 'possible_duplicate' from pg_temp.f('00000000-0000-0000-0000-00009900f204')),
  'a day apart, read later but older: the NEWER one (already read) gets the review');
select pg_temp.check((select r ->> 'review_reason' is null
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f206', 'done', p_supplier => 'חניון בדוי',
          p_doc_date => '2026-12-03', p_total_agorot => 900) r) s)
  and (select review_reason is null from pg_temp.f('00000000-0000-0000-0000-00009900f205')), 'two days apart — not flagged');
select pg_temp.check((select r ->> 'review_reason' is null
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f208', 'done', p_supplier => 'אפס בדוי',
          p_doc_date => '2026-12-01', p_total_agorot => 0) r) s), 'a total of 0 — not flagged');
select pg_temp.check((select r ->> 'review_reason' is null
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f209', 'done', p_supplier => 'דלק בדוי',
          p_doc_date => '2026-12-01', p_total_agorot => 15000) r) s)
  and (select review_reason = 'some_reason' from pg_temp.f('00000000-0000-0000-0000-00009900f210')),
  'the newer has another reason already — never overwritten');

-- ---- another currency — not a possible duplicate ------------------------------------------------------------------------------
select pg_temp.su();
select pg_temp.mk(901, 'usd.pdf', 901, 'ספק מטבע בדוי', '2026-12-22', 5000, null, null, 'done', '2026-12-22 08:00+02', null, null, '{}', 'USD');
select pg_temp.mk(902, 'ils.pdf', 902, null, null, null, null, null, 'pending', '2026-12-22 09:00+02');
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select r ->> 'review_reason' is null
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f902', 'done', p_supplier => 'ספק מטבע בדוי', p_doc_date => '2026-12-22',
          p_total_agorot => 5000, p_currency => 'ILS') r) s), '50 USD and 50 ILS — not flagged');

-- ---- an original that becomes a duplicate takes its duplicates along (never a chain) ---------------------------------------
select pg_temp.su();
select pg_temp.mk(500, 'o0.pdf', 500, 'ספק מקור בדוי', '2026-12-19', 7700, 'Q-1', null, 'done', '2026-12-19 08:00+02');
select pg_temp.mk(501, 'o1.pdf', 501, null, null, null, null, null, 'pending', '2026-12-19 09:00+02');
select pg_temp.mk(502, 'o2.pdf', 502, 'ספק מקור בדוי', '2026-12-19', 7700, 'Q-1', null, 'done', '2026-12-19 10:00+02', null, '00000000-0000-0000-0000-00009900f501');
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select r ->> 'duplicate_of' = '00000000-0000-0000-0000-00009900f500'
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f501', 'done', p_supplier => 'ספק מקור בדוי', p_doc_date => '2026-12-19',
          p_total_agorot => 7700, p_invoice_number => 'Q-1') r) s)
  and (select duplicate_of = '00000000-0000-0000-0000-00009900f500' from pg_temp.f('00000000-0000-0000-0000-00009900f502')),
  'a file with duplicates becomes a duplicate: they point to its original too');
select pg_temp.check((select r ->> 'duplicate_of' is null and (r -> 'edited_fields') ? 'duplicate_of' and not ((r -> 'edited_fields') ? 'not_possible_duplicate')
  from (select public.mail_invoice_file_edit_as(:'OD1', :'D1', '00000000-0000-0000-0000-00009900f502', '{"duplicate_of": null}') r) s),
  'a real duplicate made "not a duplicate": duplicate_of in edited_fields (as 9800), no marker');

-- ---- a partner a person kept apart ('not_possible_duplicate') is never a reason ----------------------------------------------
select pg_temp.su();
select pg_temp.mk(801, 'm1.pdf', 801, 'ספק מסומן בדוי', '2026-12-20', 8100, null, null, 'done', '2026-12-20 08:00+02', null, null, array['not_possible_duplicate']);
select pg_temp.mk(802, 'm2.pdf', 802, null, null, null, null, null, 'pending', '2026-12-20 09:00+02');
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select r ->> 'review_reason' is null
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f802', 'done', p_supplier => 'ספק מסומן בדוי', p_doc_date => '2026-12-20',
          p_total_agorot => 8100) r) s), 'the partner has not_possible_duplicate — not flagged');

-- ---- "נבדק" on an own document is remembered: a re-read never takes it out of the sums again -----------------------------
select pg_temp.su();
insert into public.register_settings (user_id, business_id, dealer_number, company_number) values (:'OD1', :'D1', '000000042', '');
select pg_temp.mk(701, 'own.pdf', 701, null, null, null, null, null, 'pending', '2026-12-21 08:00+02');
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select r ->> 'review_reason' = 'own_document'
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f701', 'done', p_supplier => 'העסק עצמו בדוי', p_doc_date => '2026-12-21',
          p_total_agorot => 7010, p_supplier_tax_id => '000000042') r) s), 'the business''s own tax id: own_document');
select pg_temp.check((select r ->> 'review_reason' is null and (r -> 'edited_fields') ? 'supplier_tax_id'
  from (select public.mail_invoice_file_edit_as(:'OD1', :'D1', '00000000-0000-0000-0000-00009900f701', '{"reviewed": true}') r) s),
  '"נבדק" on an own document: counted, and the decision kept (supplier_tax_id in edited_fields)');
select pg_temp.su();
update public.mail_invoice_files set ai_status = 'pending' where id = '00000000-0000-0000-0000-00009900f701';   -- read again
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select r ->> 'review_reason' is null
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f701', 'done', p_supplier => 'העסק עצמו בדוי', p_doc_date => '2026-12-21',
          p_total_agorot => 7010, p_supplier_tax_id => '000000042') r) s)
  and (select sum(files) from public.mail_invoice_summary_as(:'OD1', :'D1') where month = '2026-12') =
      (select count(*) from public.mail_invoice_files where business_id = :'D1' and month = '2026-12' and not hidden and duplicate_of is null
         and review_reason is distinct from 'own_document')
  and (select review_reason is null from pg_temp.f('00000000-0000-0000-0000-00009900f701')),
  'read again with the business''s own tax id — still counted (no own_document)');

-- ======================================================================================================================
-- 6. a person decides: "not a duplicate" clears it, and a re-read never flags it again
-- ======================================================================================================================
select pg_temp.check((select r ->> 'review_reason' is null and r ->> 'duplicate_of' is null and not ((r -> 'edited_fields') ? 'duplicate_of')
                         and (r -> 'edited_fields') ? 'not_possible_duplicate'
  from (select public.mail_invoice_file_edit_as(:'OD1', :'D1', '00000000-0000-0000-0000-00009900f202', '{"duplicate_of": null}') r) s),
  '"not a duplicate" (duplicate_of null): the review cleared, the decision kept');
select pg_temp.check((select r ->> 'review_reason' is null and (r -> 'edited_fields') ? 'not_possible_duplicate'
                         and not ((r -> 'edited_fields') ? 'duplicate_of')
  from (select public.mail_invoice_file_edit_as(:'OD1', :'D1', '00000000-0000-0000-0000-00009900f103', '{"reviewed": true}') r) s),
  '"נבדק" on a possible duplicate: cleared, marked not_possible_duplicate — NOT duplicate_of');
select pg_temp.su();
select pg_temp.mk(105, 'Receipt_000001.pdf', 138772, null, null, null, null, null, 'pending', '2026-12-14 10:00+02');
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select r ->> 'duplicate_of' = '00000000-0000-0000-0000-00009900f103'
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f105', 'done', p_supplier => 'ספק קבלות בדוי',
          p_doc_date => '2026-12-10', p_total_agorot => 13877) r) s),
  'the file marked "נבדק" is still an original: the same file made again is its duplicate');
select pg_temp.check((select r ->> 'review_reason' is null and r ->> 'duplicate_of' = '00000000-0000-0000-0000-00009900f203'
  from (select public.mail_invoice_file_edit_as(:'OD1', :'D1', '00000000-0000-0000-0000-00009900f204',
          '{"duplicate_of": "00000000-0000-0000-0000-00009900f203"}') r) s),
  '"a duplicate of …": the review cleared too');
select pg_temp.check((select r ->> 'review_reason' = 'some_reason' and not ((r -> 'edited_fields') ? 'duplicate_of')
  from (select public.mail_invoice_file_edit_as(:'OD1', :'D1', '00000000-0000-0000-0000-00009900f210', '{"supplier": "דלק בדוי"}') r) s),
  'another edit — the review and the decision as they were');
select pg_temp.check((select not ((r -> 'edited_fields') ? 'not_possible_duplicate') and (r -> 'edited_fields') ? 'vat_agorot'
  from (select public.mail_invoice_file_edit_as(:'OD1', :'D1', '00000000-0000-0000-0000-00009900f210', '{"confirm": true}') r) s),
  '"אישור" locks the ten values — never the marker');

-- ======================================================================================================================
-- 7. "קריאה מחדש של הכול"
-- ======================================================================================================================
select pg_temp.su();
insert into public.mail_invoice_files (id, business_id, message_id, storage_path, filename, content_type, size, sha256, month,
                                       supplier, total_agorot, ai_status, hidden, edited_fields, invoice_number) values
  ('00000000-0000-0000-0000-00009900f301', :'D1', :'M3', pg_temp.p(:'D1', 301), 'heic.heic', 'image/heic', 3000, pg_temp.h('r1'), '2026-12', null, null, 'failed', false, '{}', null),
  ('00000000-0000-0000-0000-00009900f302', :'D1', :'M3', pg_temp.p(:'D1', 302), 'big.pdf', 'application/pdf', 8388609, pg_temp.h('r2'), '2026-12', null, null, 'failed', false, '{}', null),
  ('00000000-0000-0000-0000-00009900f303', :'D1', :'M3', pg_temp.p(:'D1', 303), 'edge.png', 'image/png', 8388608, pg_temp.h('r3'), '2026-12', null, null, 'skipped_quota', false, '{}', null),
  ('00000000-0000-0000-0000-00009900f304', :'D1', :'M3', pg_temp.p(:'D1', 304), 'hidden.pdf', 'application/pdf', 3000, pg_temp.h('r4'), '2026-12', null, null, 'done', true, '{}', null),
  ('00000000-0000-0000-0000-00009900f305', :'D1', :'M3', pg_temp.p(:'D1', 305), 'person.pdf', 'application/pdf', 3000, pg_temp.h('r5'), '2026-12', 'שם שאדם קבע', 4200, 'done', false, array['supplier', 'total_agorot'], null),
  ('00000000-0000-0000-0000-00009900f306', :'D1', :'M3', pg_temp.p(:'D1', 306), 'confirmed.pdf', 'application/pdf', 3000, pg_temp.h('r6'), '2026-12', 'אושר בדוי', 4300, 'done', false,
   array['category', 'supplier', 'doc_date', 'total_agorot', 'currency', 'supplier_tax_id', 'invoice_number', 'doc_type', 'amount_before_vat_agorot', 'vat_agorot'], null),
  ('00000000-0000-0000-0000-00009900f307', :'D1', :'M3', pg_temp.p(:'D1', 307), 'failed-num.pdf', 'application/pdf', 3000, pg_temp.h('r7'), '2026-12', null, null, 'failed', false, '{}', 'N-7');
update public.mail_invoice_files set ai_status = 'pending', ai_lease_until = now() + interval '5 minutes', ai_attempts = 1
 where id = '00000000-0000-0000-0000-00009900f206';
create temp table rr_before as select id, ai_status, ai_attempts, duplicate_of, review_reason, to_jsonb(x) j from public.mail_invoice_files x where business_id in (:'D1', :'D2');
select pg_temp.as_(null, 'service_role');
select pg_temp.refused_with(format('select public.mail_invoice_files_reread_all_as(%L, %L)', :'ED1', :'D1'), 'not allowed', 'the editor may not (the owner only)');
select pg_temp.refused_with(format('select public.mail_invoice_files_reread_all_as(%L, %L)', :'VD1', :'D1'), 'not allowed', 'the viewer may not');
select pg_temp.refused_with(format('select public.mail_invoice_files_reread_all_as(%L, %L)', :'KD1', :'D1'), 'not allowed', 'the cashier may not');
select pg_temp.refused_with(format('select public.mail_invoice_files_reread_all_as(%L, %L)', :'OD2', :'D1'), 'not allowed', 'another business''s owner may not');
select set_config('rr.n', public.mail_invoice_files_reread_all_as(:'OD1', :'D1')::text, true);
select pg_temp.su();
select pg_temp.check(current_setting('rr.n')::int = (select count(*) from rr_before b join public.mail_invoice_files x using (id)
                                                      where b.ai_status <> 'pending' and x.ai_status = 'pending')
  and current_setting('rr.n')::int = (select count(*) from rr_before b
   where (b.j ->> 'business_id') = :'D1' and not (b.j ->> 'hidden')::boolean and b.duplicate_of is null
     and ((b.ai_status = 'done' and b.j ->> 'invoice_number' is null and b.j ->> 'doc_type' is null) or b.ai_status in ('failed', 'skipped_quota'))
     and b.id not in ('00000000-0000-0000-0000-00009900f301', '00000000-0000-0000-0000-00009900f302', '00000000-0000-0000-0000-00009900f306',
                      '00000000-0000-0000-0000-00009900f210'))   -- f210: confirmed in 6
  and (select ai_status = 'done' from pg_temp.f('00000000-0000-0000-0000-00009900f210'))
  and current_setting('rr.n')::int > 5,
  'the owner re-reads the files read before 9800 and the ones not read (the count = the files that went back to pending)');
select pg_temp.check((select ai_status = 'failed' from pg_temp.f('00000000-0000-0000-0000-00009900f301'))
  and (select ai_status = 'failed' from pg_temp.f('00000000-0000-0000-0000-00009900f302'))
  and (select ai_status = 'pending' and ai_attempts = 0 and ai_lease_until is null and ai_error is null from pg_temp.f('00000000-0000-0000-0000-00009900f303'))
  and (select ai_status = 'done' from pg_temp.f('00000000-0000-0000-0000-00009900f304'))
  and (select ai_status = 'pending' from pg_temp.f('00000000-0000-0000-0000-00009900f305'))
  and (select ai_status = 'done' from pg_temp.f('00000000-0000-0000-0000-00009900f306'))
  and (select ai_status = 'pending' from pg_temp.f('00000000-0000-0000-0000-00009900f307'))
  and (select ai_status = 'done' from pg_temp.f('00000000-0000-0000-0000-00009900f201'))
  and (select ai_status = 'done' from pg_temp.f('00000000-0000-0000-0000-00009900f102'))
  and (select ai_status = 'pending' from pg_temp.f('00000000-0000-0000-0000-00009900f101'))
  and (select ai_status = 'pending' and ai_attempts = 1 and ai_lease_until is not null from pg_temp.f('00000000-0000-0000-0000-00009900f206'))
  and (select ai_status = 'pending' from pg_temp.f(:'FZ')),
  'not HEIC, not over 8 MB (8 MB itself — yes), not hidden, not confirmed, not a duplicate, not one read with its number (a failed one — yes); a file being read and another business — as they are');
select pg_temp.check(not exists (select 1 from rr_before b join public.mail_invoice_files x using (id)
                                  where (b.duplicate_of, b.review_reason) is distinct from (x.duplicate_of, x.review_reason)),
  'duplicate_of and review_reason untouched');
select pg_temp.as_(null, 'service_role');
select pg_temp.refused_with(format('select public.mail_invoice_files_reread_all_as(%L, %L)', :'OD1', :'D1'), 'mail_reread_recent', 'again within 24 hours — refused');
select pg_temp.su();
select pg_temp.check((select last_by = :'OD1' and last_at > now() - interval '1 minute' from public.mail_invoice_reread_runs where business_id = :'D1'),
  'the run is kept (who and when), the server only');
update public.mail_invoice_reread_runs set last_at = now() - interval '25 hours' where business_id = :'D1';
select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.mail_invoice_files_reread_all_as(:'OD1', :'D1') >= 0, 'after 24 hours — allowed again');
select pg_temp.su();
-- two files read with their number, read again by hand (as the timer would)
update public.mail_invoice_files set ai_status = 'pending' where id in ('00000000-0000-0000-0000-00009900f201', '00000000-0000-0000-0000-00009900f202');
-- the timer reads them again
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select r ->> 'duplicate_of' = '00000000-0000-0000-0000-00009900f101' and not (r ->> 'changed')::boolean
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f102', 'done', p_supplier => 'ספק קבלות בדוי',
          p_doc_date => '2026-12-10', p_total_agorot => 13877) r) s)
  and (select duplicate_of is null from pg_temp.f('00000000-0000-0000-0000-00009900f101')),
  'a duplicate is not re-read — it stays a duplicate of its original');
select pg_temp.check((select r ->> 'duplicate_of' is null
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f101', 'done', p_supplier => 'ספק קבלות בדוי',
          p_doc_date => '2026-12-10', p_total_agorot => 13877) r) s)
  and (select duplicate_of = '00000000-0000-0000-0000-00009900f101' from pg_temp.f('00000000-0000-0000-0000-00009900f102')),
  'the original re-read — still the original');
select pg_temp.check((select r ->> 'review_reason' is null and r ->> 'duplicate_of' is null
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f202', 'done', p_supplier => 'גט בדוי',
          p_doc_date => '2026-12-03', p_total_agorot => 1200, p_invoice_number => 'R-200', p_doc_type => 'receipt') r) s),
  'the receipt the person kept apart, re-read — never flagged again');
select pg_temp.check((select r ->> 'review_reason' is null
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f201', 'done', p_supplier => 'גט בדוי',
          p_doc_date => '2026-12-03', p_total_agorot => 1200, p_invoice_number => 'A-100', p_doc_type => 'tax_invoice') r) s),
  'the invoice re-read — the kept-apart receipt is no reason');
select pg_temp.check((select r ->> 'review_reason' is null
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f103', 'done', p_supplier => 'ספק קבלות בדוי',
          p_doc_date => '2026-12-10', p_total_agorot => 13877) r) s), '"נבדק" — a re-read never flags it again');
select pg_temp.check((select r ->> 'changed' = 'true'
  from (select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009900f305', 'done', p_supplier => 'ספק אחר בדוי',
          p_total_agorot => 9999, p_doc_date => '2026-12-14', p_category => 'other') r) s)
  and (select supplier = 'שם שאדם קבע' and total_agorot = 4200 and doc_date = '2026-12-14' and category = 'other'
         from pg_temp.f('00000000-0000-0000-0000-00009900f305')),
  'a re-read keeps what a person set (supplier, total) and fills the rest');
select pg_temp.check((select public.mail_invoice_files_reread_all_as(:'OD2', :'D2')) = 0, 'D2: its readable files are pending — 0 (D1''s run is not D2''s)');
select pg_temp.check((select public.mail_invoice_files_reread_all_as(:'OD2', :'D2')) = 0
  and not exists (select 1 from public.mail_invoice_reread_runs where business_id = :'D2'),
  'a run that found nothing is not kept — asking again is allowed');
select pg_temp.check((select (r ->> 'ai_status') = 'done'
  from (select public.mail_invoice_file_reread_as(:'OD1', :'D1', '00000000-0000-0000-0000-00009900f305') r) s),
  'the single re-read (9600) — as before: a file read is left as it is');

-- ======================================================================================================================
-- 8. the browser: nothing of mail_invoice_deleted
-- ======================================================================================================================
select pg_temp.as_(:'OD1');
select pg_temp.refused_with('select count(*) from public.mail_invoice_deleted', 'permission denied', 'the owner''s browser may not read the memory');
select pg_temp.refused_with(format('insert into public.mail_invoice_deleted (business_id, sha256) values (%L, %L)', :'D1', pg_temp.h('zz')),
  'permission denied', 'nor write it');
select pg_temp.as_(null, 'anon');
select pg_temp.refused_with('select count(*) from public.mail_invoice_deleted', 'permission denied', 'anon may not');
-- a select granted by mistake one day: the restrictive policies still show nothing (no permissive policy)
select pg_temp.su();
grant select on public.mail_invoice_deleted to authenticated;
select pg_temp.as_(:'OD1');
select pg_temp.check((select count(*) from public.mail_invoice_deleted) = 0, 'even with a grant by mistake: nothing visible');
select pg_temp.su();
revoke select on public.mail_invoice_deleted from authenticated;

-- ======================================================================================================================
-- 9. 9900 again — nothing changes
-- ======================================================================================================================
create temp table d_again as select t, j from pg_temp.rows_now()
  union all select 'deleted', to_jsonb(x) from public.mail_invoice_deleted x
  union all select 'runs', to_jsonb(x) from public.mail_invoice_reread_runs x;
\i supabase/migrations/20261228009900_mail_invoice_delete.sql
select pg_temp.check((select count(*) from d_again) = (select count(*) from (select t, j from pg_temp.rows_now()
                                                         union all select 'deleted', to_jsonb(x) from public.mail_invoice_deleted x
                                                         union all select 'runs', to_jsonb(x) from public.mail_invoice_reread_runs x) s)
  and not exists (select t, j from d_again except all (select t, j from pg_temp.rows_now()
                                                       union all select 'deleted', to_jsonb(x) from public.mail_invoice_deleted x
                                                       union all select 'runs', to_jsonb(x) from public.mail_invoice_reread_runs x)),
  'run again: every row the same');
select pg_temp.check((select reg = pg_temp.md5_of('public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text)')
     and ai = pg_temp.md5_of('public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text, text, text, text, bigint, bigint)')
     and edit = pg_temp.md5_of('public.mail_invoice_file_edit_as(uuid, uuid, uuid, jsonb)')
     and same = pg_temp.md5_of('public.mail_invoice_same_document(public.mail_invoice_files)')
     and del = pg_temp.md5_of('public.mail_invoice_file_delete_as(uuid, uuid, uuid)')
     and reall = pg_temp.md5_of('public.mail_invoice_files_reread_all_as(uuid, uuid)')
     and fin = pg_temp.md5_of('public.mail_invoice_link_finish(uuid, text, text, uuid, timestamptz)')
     and pdup = pg_temp.md5_of('public.mail_invoice_possible_duplicate(public.mail_invoice_files)')
     and prec = pg_temp.md5_of('public.mail_invoice_possible_recheck(public.mail_invoice_files)') from d_md5)
  and (select count(*) from pg_policies where schemaname = 'public' and tablename = 'mail_invoice_deleted') = 8
  and (select count(*) from pg_policies where schemaname = 'public' and tablename = 'mail_invoice_reread_runs') = 8
  and (select count(*) from pg_constraint k where k.conrelid = 'public.mail_invoice_files'::regclass and k.contype = 'c'
         and pg_get_constraintdef(k.oid) like '%edited_fields <@%') = 1
  and (select count(*) from pg_constraint k where k.conrelid = 'public.mail_invoice_links'::regclass and k.contype = 'c'
         and pg_get_constraintdef(k.oid) like '%needs_review%') = 1,
  'run again: the same functions, 8 policies, one list of link statuses');

rollback;
