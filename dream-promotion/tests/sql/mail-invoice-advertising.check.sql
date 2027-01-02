-- "חשבוניות מהמייל" — migration 20270102010400 (the category 'advertising', "פרסום") on a real Postgres (tests/sql/run.sh).
-- The database is put back to the state before it (9700's list of seven and its check), mails and files of two businesses are
-- written (every category of the seven, and none), the migration runs over them (and once more), and every row there before is
-- the same. Fixtures only, every value made up: e-mails at example.test, suppliers marked (בדוי).
--   Business A1  owner OA1 (owner, full), viewer VA1     Business A2  owner OA2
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
  if position(expect in sqlerrm) = 0 and position(expect in sqlstate) = 0 then
    raise exception 'CHECK FAILED: % (refused, but with "%" / %)', msg, sqlerrm, sqlstate; end if;
end $$;
create or replace function pg_temp.md5_of(sig text) returns text language sql as $$
  select md5(replace(prosrc, E'\r', '')) from pg_proc where oid = to_regprocedure(sig) $$;
create or replace function pg_temp.h(t text) returns text language sql as $$ select encode(sha256(convert_to(t, 'UTF8')), 'hex') $$;
create or replace function pg_temp.p(b uuid, n int) returns text language sql as $$
  select b::text || '/2026-12/' || lpad(to_hex(n), 8, '0') || '-0000-4000-8000-000000000000.pdf' $$;
grant execute on function pg_temp.check(boolean, text), pg_temp.refused_with(text, text, text), pg_temp.md5_of(text),
  pg_temp.h(text), pg_temp.p(uuid, int) to authenticated, service_role, anon;

-- the live order is 6000 → 6400 (calendar-access.check.sql runs 6000 again and keeps it): 6400 again (rolled back at the end)
\i supabase/migrations/20261105006400_agenda_access.sql

\set A1  '00000000-0000-0000-0000-00010400b001'
\set A2  '00000000-0000-0000-0000-00010400b002'
\set OA1 '00000000-0000-0000-0000-00010400a001'
\set VA1 '00000000-0000-0000-0000-00010400a002'
\set OA2 '00000000-0000-0000-0000-00010400a003'
\set M1  '00000000-0000-0000-0000-00010400c001'
\set M2  '00000000-0000-0000-0000-00010400c002'
\set F1  '00000000-0000-0000-0000-00010400f001'
\set F2  '00000000-0000-0000-0000-00010400f002'

-- ======================================================================================================================
-- 0. back to the state before 10400 (as on the live database: 9700's list of seven and its check)
-- ======================================================================================================================
alter table public.mail_invoice_files drop constraint mail_invoice_files_category_10400_check;
alter table public.mail_invoice_files add constraint mail_invoice_files_category_9700_check
  check (category is null or category in ('business', 'cleaning', 'equipment', 'renovation', 'utilities', 'private', 'other'));
create or replace function public.mail_invoice_categories() returns text[]
language sql immutable set search_path = public as $$
  select array['business', 'cleaning', 'equipment', 'renovation', 'utilities', 'private', 'other']::text[];
$$;
select pg_temp.check(pg_temp.md5_of('public.mail_invoice_categories()') = 'fafcc0198c6f70438e7aa8fea66f1bbd',
  'before: 9700''s list (the md5 in 10400''s header)');
create temp table ad_md5 as select
  pg_temp.md5_of('public.mail_invoice_file_edit_as(uuid, uuid, uuid, jsonb)') edit,
  pg_temp.md5_of('public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text, text, text, text, bigint, bigint)') ai,
  pg_temp.md5_of('public.mail_invoice_summary_as(uuid, uuid)') summary,
  pg_temp.md5_of('public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text)') reg;

insert into auth.users (id, email) values
  (:'OA1', 'oa1@ad-a1.example.test'), (:'VA1', 'va1@ad-a1.example.test'), (:'OA2', 'oa2@ad-a2.example.test');
insert into public.businesses (id, name, slug) values (:'A1', 'Ad A1', 'mi-ad-a1'), (:'A2', 'Ad A2', 'mi-ad-a2');
insert into public.business_members (business_id, user_id, role, access) values
  (:'A1', :'OA1', 'owner', 'full'), (:'A1', :'VA1', 'viewer', 'full'), (:'A2', :'OA2', 'owner', 'full');
insert into public.mail_invoice_messages (id, business_id, provider_email_id, status, received_at, from_addr, subject) values
  (:'M1', :'A1', 'ad-1', 'received', '2026-12-20 10:00 Asia/Jerusalem', 'ads@meta.example.test', 'Receipt'),
  (:'M2', :'A2', 'ad-2', 'received', '2026-12-20 11:00 Asia/Jerusalem', 'ads@google.example.test', 'Invoice');
insert into public.mail_invoice_files (id, business_id, message_id, storage_path, content_type, size, sha256, month, category,
                                       supplier, total_agorot, currency, ai_status)
select ('00000000-0000-0000-0000-00010400f' || lpad(n::text, 3, '0'))::uuid, case when n <= 5 then :'A1'::uuid else :'A2'::uuid end,
       case when n <= 5 then :'M1'::uuid else :'M2'::uuid end,
       pg_temp.p(case when n <= 5 then :'A1'::uuid else :'A2'::uuid end, n), 'application/pdf', 10, pg_temp.h('ad-f' || n), '2026-12',
       (array['business', 'cleaning', 'equipment', 'renovation', 'utilities', 'private', 'other', null])[n],
       'ספק ' || n || ' (בדוי)', 1000 * n, 'ILS', case when n % 2 = 0 then 'done' else 'pending' end
  from generate_series(1, 8) n;
select pg_temp.refused_with(format('insert into public.mail_invoice_files (business_id, message_id, storage_path, content_type, size, sha256, month, category) values (%L, %L, %L, ''application/pdf'', 1, %L, ''2026-12'', ''advertising'')',
  :'A1', :'M1', pg_temp.p(:'A1', 100), pg_temp.h('ad-before')), 'mail_invoice_files_category_9700_check', 'before: 9700 refuses ''advertising''');
create temp table ad_msgs as select to_jsonb(x) j from public.mail_invoice_messages x where x.business_id in (:'A1', :'A2');
create temp table ad_files as select to_jsonb(x) j from public.mail_invoice_files x where x.business_id in (:'A1', :'A2');
create temp table ad_sum as
  select 'a1' b, s.* from public.mail_invoice_summary_as(:'OA1', :'A1') s union all select 'a2', s.* from public.mail_invoice_summary_as(:'OA2', :'A2') s;

-- ======================================================================================================================
-- 1. the migration over the rows, and again (idempotent)
-- ======================================================================================================================
\i supabase/migrations/20270102010400_mail_invoice_advertising.sql
create temp table ad_first as select pg_temp.md5_of('public.mail_invoice_categories()') c;
\i supabase/migrations/20270102010400_mail_invoice_advertising.sql
select pg_temp.check((select count(*) from ad_msgs) = 2 and (select count(*) from ad_files) = 8
  and not exists (select j from ad_msgs except all select to_jsonb(x) from public.mail_invoice_messages x where x.business_id in (:'A1', :'A2'))
  and not exists (select j from ad_files except all select to_jsonb(x) from public.mail_invoice_files x where x.business_id in (:'A1', :'A2'))
  and (select count(*) from public.mail_invoice_messages where business_id in (:'A1', :'A2')) = 2
  and (select count(*) from public.mail_invoice_files where business_id in (:'A1', :'A2')) = 8,
  'every mail and file the same (not even updated_at), none added');
create temp table ad_sum_now as
  select 'a1' b, s.* from public.mail_invoice_summary_as(:'OA1', :'A1') s union all select 'a2', s.* from public.mail_invoice_summary_as(:'OA2', :'A2') s;
select pg_temp.check((select count(*) from ad_sum) > 0 and (select count(*) from ad_sum) = (select count(*) from ad_sum_now)
  and not exists (select * from ad_sum except all select * from ad_sum_now),
  'the summary of both businesses the same');
select pg_temp.check(public.mail_invoice_categories()
    = array['business', 'cleaning', 'equipment', 'renovation', 'utilities', 'advertising', 'private', 'other']::text[],
  'the categories: eight, ''advertising'' right after ''utilities'' (the same order in TS)');
select pg_temp.check((select c from ad_first) = pg_temp.md5_of('public.mail_invoice_categories()')
  and pg_temp.md5_of('public.mail_invoice_categories()') = '9d71991e38fe4c21bf4e36d8d6470f18',
  'the same list after the second run; the md5 in the header');
select pg_temp.check((select array_agg(k.conname) = array['mail_invoice_files_category_10400_check']::name[] and bool_and(k.convalidated)
  from pg_constraint k where k.conrelid = 'public.mail_invoice_files'::regclass and k.contype = 'c' and pg_get_constraintdef(k.oid) like '%renovation%'),
  'one check of the category: 10400''s (validated over the rows there); 9700''s is gone');
select pg_temp.check((select edit = pg_temp.md5_of('public.mail_invoice_file_edit_as(uuid, uuid, uuid, jsonb)')
     and ai = pg_temp.md5_of('public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text, text, text, text, bigint, bigint)')
     and summary = pg_temp.md5_of('public.mail_invoice_summary_as(uuid, uuid)')
     and reg = pg_temp.md5_of('public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text)') from ad_md5),
  'the edit, the AI''s finish, the summary and the register not changed');
select pg_temp.check((select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'mail_invoice_categories') = 1
  and has_function_privilege('service_role', 'public.mail_invoice_categories()', 'execute')
  and not has_function_privilege('anon', 'public.mail_invoice_categories()', 'execute')
  and not exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and grantee = 'PUBLIC'
                    and routine_name = 'mail_invoice_categories'),
  'no overload; the grants as they were (not anon, not PUBLIC)');

-- ======================================================================================================================
-- 2. 'advertising' saved and edited; an unknown id still refused
-- ======================================================================================================================
select pg_temp.check((public.mail_invoice_file_edit_as(:'OA1', :'A1', :'F1', '{"category": "advertising"}') ->> 'category') = 'advertising',
  'the owner moves a file to "פרסום"');
select pg_temp.check((select category = 'advertising' and 'category' = any (edited_fields) from public.mail_invoice_files where id = :'F1'),
  'saved, and marked as set by a person');
select pg_temp.check((public.mail_invoice_file_edit_as(:'OA1', :'A1', :'F1', '{"category": "utilities"}') ->> 'category') = 'utilities'
  and (public.mail_invoice_file_edit_as(:'OA1', :'A1', :'F1', '{"category": "advertising"}') ->> 'category') = 'advertising',
  'and away and back again');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"category": "marketing"}'')', :'OA1', :'A1', :'F1'),
  'mail_edit: category', 'an id not on the list: refused');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"category": "advertising"}'')', :'VA1', :'A1', :'F2'),
  'not allowed', 'a viewer: refused');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"category": "advertising"}'')', :'OA1', :'A1', '00000000-0000-0000-0000-00010400f006'),
  '', 'another business''s file: refused');
select pg_temp.check((select category = 'private' from public.mail_invoice_files where id = '00000000-0000-0000-0000-00010400f006'),
  'another business''s file: not changed');
insert into public.mail_invoice_files (id, business_id, message_id, storage_path, content_type, size, sha256, month)
  values ('00000000-0000-0000-0000-00010400f00a', :'A2', :'M2', pg_temp.p(:'A2', 10), 'application/pdf', 10, pg_temp.h('ad-fa'), '2026-12');
select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00010400f00a', 'done', 'Google Ads (בדוי)', date '2026-12-05', 45000, 'ILS', 'advertising');
select pg_temp.check((select category = 'advertising' and ai_status = 'done' and total_agorot = 45000 from public.mail_invoice_files
   where id = '00000000-0000-0000-0000-00010400f00a'), 'the AI may read a file as "פרסום"');
insert into public.mail_invoice_files (id, business_id, message_id, storage_path, content_type, size, sha256, month)
  values ('00000000-0000-0000-0000-00010400f00b', :'A2', :'M2', pg_temp.p(:'A2', 11), 'application/pdf', 10, pg_temp.h('ad-fb'), '2026-12');
select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00010400f00b', 'done', null, null, null, null, 'ads');
select pg_temp.check((select category is null and ai_status = 'done' from public.mail_invoice_files where id = '00000000-0000-0000-0000-00010400f00b'),
  'the AI''s id not on the list: no category (as before)');
select pg_temp.check(exists (select 1 from public.mail_invoice_files where business_id = :'A2' and category = 'advertising')
  and (select files = 1 and total_agorot = 45000 from public.mail_invoice_summary_as(:'OA2', :'A2') where month = '2026-12' and category = 'advertising'),
  'the summary: "פרסום" a category of its own');
select pg_temp.refused_with(format('insert into public.mail_invoice_files (business_id, message_id, storage_path, content_type, size, sha256, month, category) values (%L, %L, %L, ''application/pdf'', 1, %L, ''2026-12'', ''ads'')',
  :'A1', :'M1', pg_temp.p(:'A1', 101), pg_temp.h('ad-unknown')), 'mail_invoice_files_category_10400_check', 'the table refuses an id not on the list');
select pg_temp.check((select count(*) from public.mail_invoice_files where business_id = :'A1' and category = 'advertising') = 1,
  'A1: one file in "פרסום" (only F1)');

-- ======================================================================================================================
-- 3. a third run with 'advertising' rows in place: nothing changes
-- ======================================================================================================================
create temp table ad_files2 as select to_jsonb(x) j from public.mail_invoice_files x where x.business_id in (:'A1', :'A2');
\i supabase/migrations/20270102010400_mail_invoice_advertising.sql
select pg_temp.check(not exists (select j from ad_files2 except all select to_jsonb(x) from public.mail_invoice_files x where x.business_id in (:'A1', :'A2'))
  and (select count(*) from ad_files2) = (select count(*) from public.mail_invoice_files where business_id in (:'A1', :'A2')),
  'a run over files in "פרסום": every row the same');

rollback;
