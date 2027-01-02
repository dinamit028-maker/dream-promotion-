-- "חשבוניות מהמייל" — migration 20261228009700 (the category 'utilities', the summary's tenth column, the bulk forward) on a real
-- Postgres (tests/sql/run.sh). The database is put back to 9600's state first (its six-id check, its summary and its list), rows
-- of two businesses are written, 9700 runs over them (and again), and every row there before is the same.
-- Fixtures only, every value made up (e-mails at example.test, no phone, no number of a real person or company):
--   Business U1  owner OU1 (owner, full), viewer VU1 (viewer, full), cashier KU1 (register)      Business U2  owner OU2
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
create or replace function pg_temp.summary(u uuid, b uuid) returns text[] language sql as $$
  select array_agg(format('%s|%s|%s|%s|%s|%s|%s|%s|%s|%s', month, coalesce(category, '-'), files, total_agorot, estimates, foreign_files,
                          hidden_files, no_file_messages, failed_messages, pending_files) order by month desc, category nulls last)
    from public.mail_invoice_summary_as(u, b) $$;
create or replace function pg_temp.rows_now() returns table (t text, j jsonb) language sql as $$
  select 'messages', to_jsonb(x) - array['bulk_done', 'bulk_files', 'bulk_duplicates'] from public.mail_invoice_messages x where x.business_id in
         ('00000000-0000-0000-0000-00009700b001', '00000000-0000-0000-0000-00009700b002')
  union all
  select 'files', to_jsonb(x) from public.mail_invoice_files x where x.business_id in
         ('00000000-0000-0000-0000-00009700b001', '00000000-0000-0000-0000-00009700b002') $$;
create or replace function pg_temp.md5_of(sig text) returns text language sql as $$
  select md5(replace(prosrc, E'\r', '')) from pg_proc where oid = to_regprocedure(sig) $$;
grant execute on function pg_temp.check(boolean, text), pg_temp.refused_with(text, text, text), pg_temp.as_(text, text), pg_temp.su(),
  pg_temp.h(text), pg_temp.summary(uuid, uuid), pg_temp.rows_now(), pg_temp.md5_of(text) to authenticated, service_role, anon;

-- the live order is 6000 → 6400 (calendar-access.check.sql runs 6000 again and keeps it): 6400 again (rolled back at the end)
\i supabase/migrations/20261105006400_agenda_access.sql

\set U1  '00000000-0000-0000-0000-00009700b001'
\set U2  '00000000-0000-0000-0000-00009700b002'
\set OU1 '00000000-0000-0000-0000-00009700a001'
\set VU1 '00000000-0000-0000-0000-00009700a002'
\set KU1 '00000000-0000-0000-0000-00009700a003'
\set OU2 '00000000-0000-0000-0000-00009700a004'
\set M1  '00000000-0000-0000-0000-00009700c001'
\set MB  '00000000-0000-0000-0000-00009700c009'
\set M7  '00000000-0000-0000-0000-00009700c007'

-- ======================================================================================================================
-- 0. back to 9600's state (as it is on the live database before 9700): its check of six ids, its summary, its list
-- ======================================================================================================================
-- (10400's check of eight ids too — it would take 9700's place in the checks below; the whole file is rolled back)
alter table public.mail_invoice_files drop constraint if exists mail_invoice_files_category_10400_check;
alter table public.mail_invoice_files drop constraint if exists mail_invoice_files_category_9700_check;
alter table public.mail_invoice_files add constraint mail_invoice_files_category_check
  check (category is null or category in ('business', 'cleaning', 'equipment', 'renovation', 'private', 'other'));
drop function public.mail_invoice_summary_as(uuid, uuid);
-- (and 9800's register / AI answer, with their new arguments — 9600 makes its own again; 9800 runs on top in its own check)
drop function if exists public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text);
drop function if exists public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text, text, text, text, bigint, bigint);
\i supabase/migrations/20261228009600_mail_invoices.sql
select pg_temp.check(public.mail_invoice_categories() = array['business', 'cleaning', 'equipment', 'renovation', 'private', 'other']::text[]
  and pg_temp.md5_of('public.mail_invoice_categories()') = '4f592cea38675c4a470c76275fcbdcd9'
  and pg_temp.md5_of('public.mail_invoice_summary_as(uuid, uuid)') = '4390d6fae7b64020ca9588d1e57dc168',
  'before: 9600''s list and summary (the md5 in 9700''s header)');

-- ---- the world and the rows before 9700 (as the superuser) ------------------------------------------------------------------
insert into auth.users (id, email) values
  (:'OU1', 'ou1@mail-u1.example.test'), (:'VU1', 'vu1@mail-u1.example.test'), (:'KU1', 'ku1@mail-u1.example.test'),
  (:'OU2', 'ou2@mail-u2.example.test');
insert into public.businesses (id, name, slug) values (:'U1', 'Mail U1', 'mi-mail-u1'), (:'U2', 'Mail U2', 'mi-mail-u2');
insert into public.business_members (business_id, user_id, role, access) values
  (:'U1', :'OU1', 'owner', 'full'), (:'U1', :'VU1', 'viewer', 'full'), (:'U1', :'KU1', 'editor', 'register'), (:'U2', :'OU2', 'owner', 'full');
-- U1: m1 received (Nov.), m2 Gmail's confirmation (Nov.), m3 Gmail's confirmation (Oct. — nothing else that month), m4 no file
-- (Sept.), m5 failed (Nov.), mb — the bulk forward (Nov.); U2: m7 received (Nov.), m8 Gmail's confirmation (Oct.)
insert into public.mail_invoice_messages (id, business_id, provider_email_id, status, reason, received_at) values
  (:'M1', :'U1', 'u1-1', 'received', null, '2026-11-02 10:00 Asia/Jerusalem'),
  ('00000000-0000-0000-0000-00009700c002', :'U1', 'u1-2', 'no_file', 'gmail', '2026-11-01 09:00 Asia/Jerusalem'),
  ('00000000-0000-0000-0000-00009700c003', :'U1', 'u1-3', 'no_file', 'gmail', '2026-10-15 09:00 Asia/Jerusalem'),
  ('00000000-0000-0000-0000-00009700c004', :'U1', 'u1-4', 'no_file', null, '2026-09-05 09:00 Asia/Jerusalem'),
  ('00000000-0000-0000-0000-00009700c005', :'U1', 'u1-5', 'failed', 'bad_type', '2026-11-03 09:00 Asia/Jerusalem'),
  (:'MB', :'U1', 'u1-bulk', 'received', null, '2026-11-20 09:00 Asia/Jerusalem'),
  (:'M7', :'U2', 'u2-7', 'received', null, '2026-11-04 09:00 Asia/Jerusalem'),
  ('00000000-0000-0000-0000-00009700c008', :'U2', 'u2-8', 'no_file', 'gmail', '2026-10-10 09:00 Asia/Jerusalem');
-- U1's files (m1, November): fa cleaning, read, all five set by a person, 10.00; fb cleaning, read, nothing set, 20.00;
-- fc not read yet; fd not read yet, hidden; fe renovation, read, two set, USD. U2: fg other, read, 5.00.
insert into public.mail_invoice_files (id, business_id, message_id, storage_path, content_type, size, sha256, month, category,
                                       total_agorot, currency, ai_status, edited_fields, hidden) values
  ('00000000-0000-0000-0000-00009700f00a', :'U1', :'M1', :'U1' || '/2026-11/00000000-0000-4000-8000-00000000970a.pdf', 'application/pdf', 10, pg_temp.h('fa'), '2026-11', 'cleaning',
   1000, 'ILS', 'done', array['category', 'supplier', 'doc_date', 'total_agorot', 'currency'], false),
  ('00000000-0000-0000-0000-00009700f00b', :'U1', :'M1', :'U1' || '/2026-11/00000000-0000-4000-8000-00000000970b.pdf', 'application/pdf', 10, pg_temp.h('fb'), '2026-11', 'cleaning',
   2000, 'ILS', 'done', '{}', false),
  ('00000000-0000-0000-0000-00009700f00c', :'U1', :'M1', :'U1' || '/2026-11/00000000-0000-4000-8000-00000000970c.pdf', 'application/pdf', 10, pg_temp.h('fc'), '2026-11', null,
   null, 'ILS', 'pending', '{}', false),
  ('00000000-0000-0000-0000-00009700f00d', :'U1', :'M1', :'U1' || '/2026-11/00000000-0000-4000-8000-00000000970d.pdf', 'application/pdf', 10, pg_temp.h('fd'), '2026-11', null,
   null, 'ILS', 'pending', '{}', true),
  ('00000000-0000-0000-0000-00009700f00e', :'U1', :'M1', :'U1' || '/2026-11/00000000-0000-4000-8000-00000000970e.pdf', 'application/pdf', 10, pg_temp.h('fe'), '2026-11', 'renovation',
   4000, 'USD', 'done', array['category', 'supplier'], false),
  ('00000000-0000-0000-0000-00009700f00f', :'U2', :'M7', :'U2' || '/2026-11/00000000-0000-4000-8000-00000000970f.pdf', 'application/pdf', 10, pg_temp.h('fg'), '2026-11', 'other',
   500, 'ILS', 'done', '{}', false);
select pg_temp.refused_with(format('insert into public.mail_invoice_files (business_id, message_id, storage_path, content_type, size, sha256, month, category) values (%L, %L, %L, ''application/pdf'', 1, %L, ''2026-11'', ''utilities'')',
  :'U1', :'M1', :'U1' || '/2026-11/00000000-0000-4000-8000-000000009700.pdf', pg_temp.h('before')), 'mail_invoice_files_category_check', 'before: 9600 refuses ''utilities''');
create temp table u_before as select * from pg_temp.rows_now();
create temp table u_md5 as select pg_temp.md5_of('public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text)') reg,
  pg_temp.md5_of('public.mail_invoice_file_edit_as(uuid, uuid, uuid, jsonb)') edit,
  pg_temp.md5_of('public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text)') ai;

-- ======================================================================================================================
-- 1. 9700 over the rows
-- ======================================================================================================================
\i supabase/migrations/20261228009700_mail_invoices_utilities.sql
select pg_temp.check((select count(*) from u_before) = 14 and (select count(*) from pg_temp.rows_now()) = 14
  and not exists (select t, j from u_before except all select t, j from pg_temp.rows_now()),
  'every row of U1 and U2 is the same after 9700');
select pg_temp.check((select count(*) = 8 and bool_and(bulk_done = 0 and bulk_files = 0 and bulk_duplicates = 0) from public.mail_invoice_messages
   where business_id in (:'U1', :'U2'))
  and (select count(*) from pg_attribute a where a.attrelid = 'public.mail_invoice_messages'::regclass and a.attnum > 0 and not a.attisdropped
         and a.attname in ('bulk_done', 'bulk_files', 'bulk_duplicates') and a.attnotnull and a.atthasdef) = 3,
  'the cursor: three columns, not null, default 0 — every mail there before at 0 (the row compared above without them)');
select pg_temp.check(public.mail_invoice_categories() = array['business', 'cleaning', 'equipment', 'renovation', 'utilities', 'private', 'other']::text[],
  'the categories: ''utilities'' right after ''renovation'' (the same order in TS)');
select pg_temp.check((select array_agg(k.conname) = array['mail_invoice_files_category_9700_check']::name[] and bool_and(k.convalidated)
  from pg_constraint k where k.conrelid = 'public.mail_invoice_files'::regclass and k.contype = 'c' and pg_get_constraintdef(k.oid) like '%renovation%'),
  'one check of the category: 9700''s (validated over the rows there); 9600''s is gone');
select pg_temp.check((select reg = '9a658b106d1ae703299dd6b1633f7861'
     and reg <> pg_temp.md5_of('public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text)')
     and edit = pg_temp.md5_of('public.mail_invoice_file_edit_as(uuid, uuid, uuid, jsonb)')
     and ai = pg_temp.md5_of('public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text)') from u_md5),
  'the edit and the AI''s finish are not changed (they read the list); the register is 9700''s (it was 9600''s)');
select pg_temp.check((select count(*) from pg_proc where proname = 'mail_invoice_file_register' and pronamespace = 'public'::regnamespace) = 1
  and has_function_privilege('service_role', 'public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text)', 'execute')
  and not has_function_privilege('anon', 'public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text)', 'execute'),
  'the register: the same signature, the server only, as in 9600');
select pg_temp.check((select count(*) from pg_proc where proname = 'mail_invoice_summary_as' and pronamespace = 'public'::regnamespace) = 1
  and (select count(*) from pg_proc where proname = 'mail_invoice_categories' and pronamespace = 'public'::regnamespace) = 1,
  'no overload left');
select pg_temp.check(has_function_privilege('service_role', 'public.mail_invoice_summary_as(uuid, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.mail_invoice_summary_as(uuid, uuid)', 'execute')
  and not has_function_privilege('anon', 'public.mail_invoice_summary_as(uuid, uuid)', 'execute')
  and not exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and routine_name = 'mail_invoice_summary_as'
                    and grantee = 'PUBLIC'),
  'the summary: the server only, as in 9600');
select pg_temp.check((select array_agg(a.attname::text order by a.attnum) from pg_attribute a
   where a.attrelid = 'public.mail_invoice_files'::regclass and a.attnum > 0 and not a.attisdropped and a.attname = 'sha256' and a.attnotnull) = array['sha256']
  and exists (select 1 from pg_constraint k where k.conrelid = 'public.mail_invoice_files'::regclass and k.contype = 'u'
                and pg_get_constraintdef(k.oid) = 'UNIQUE (business_id, sha256)'),
  'the bulk forward: one file per business and content — 9600''s sha256 and unique (business_id, sha256), as they were');

-- ======================================================================================================================
-- 2. the summary (as the server)
-- ======================================================================================================================
select pg_temp.as_(null, 'service_role');
select pg_temp.check(pg_temp.summary(:'VU1', :'U1') = array[
    '2026-11|cleaning|2|3000|1|0|1|0|1|0',     -- fa set by a person: not an estimate; fb: an estimate
    '2026-11|renovation|1|0|1|1|1|0|1|0',      -- two of five set: an estimate; USD apart from the total
    '2026-11|-|1|0|0|0|1|0|1|1',               -- fc not read yet: pending, not an estimate; fd hidden: only in hidden_files
    '2026-09|-|0|0|0|0|0|1|0|0'],              -- a mail with no file; October (Gmail's confirmation only) is not there
  'summary of U1 (a viewer reads it): Gmail''s confirmations not counted, pending_files, the estimates the AI read');
select pg_temp.check(pg_temp.summary(:'OU2', :'U2') = array['2026-11|other|1|500|1|0|0|0|0|0'], 'U2''s summary: U2''s only, its Gmail month not there');
select pg_temp.refused_with(format('select * from public.mail_invoice_summary_as(%L, %L)', :'KU1', :'U1'), 'not allowed', 'summary: not a cashier');
select pg_temp.refused_with(format('select * from public.mail_invoice_summary_as(%L, %L)', :'OU2', :'U1'), 'not allowed', 'summary: not another business''s owner');

-- ======================================================================================================================
-- 3. 'utilities' — by a person, by the AI; anything else is still refused
-- ======================================================================================================================
select pg_temp.check((public.mail_invoice_file_edit_as(:'OU1', :'U1', '00000000-0000-0000-0000-00009700f00b', '{"category": "utilities"}') ->> 'category') = 'utilities',
  'a person moves a file to "חשבונות שוטפים"');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"category": "water"}'')', :'OU1', :'U1', '00000000-0000-0000-0000-00009700f00b'),
  'mail_edit: category', 'an id not on the list: refused');
select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009700f00c', 'done', 'חברת החשמל (בדוי)', date '2026-11-05', 31000, 'ILS', 'utilities');
select pg_temp.check((select category = 'utilities' and ai_status = 'done' and total_agorot = 31000 from public.mail_invoice_files
   where id = '00000000-0000-0000-0000-00009700f00c'), 'the AI picks ''utilities''');
select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009700f00d', 'done', null, null, null, null, 'water');
select pg_temp.check((select category is null and ai_status = 'done' from public.mail_invoice_files where id = '00000000-0000-0000-0000-00009700f00d'),
  'the AI''s id not on the list: no category (as in 9600)');
select pg_temp.su();
select pg_temp.refused_with(format('insert into public.mail_invoice_files (business_id, message_id, storage_path, content_type, size, sha256, month, category) values (%L, %L, %L, ''application/pdf'', 1, %L, ''2026-11'', ''water'')',
  :'U1', :'M1', :'U1' || '/2026-11/00000000-0000-4000-8000-000000009701.pdf', pg_temp.h('water')), 'mail_invoice_files_category_9700_check', 'the table refuses an id not on the list');
select pg_temp.as_(null, 'service_role');
select pg_temp.check(pg_temp.summary(:'OU1', :'U1') = array[
    '2026-11|cleaning|1|1000|0|0|1|0|1|0', '2026-11|renovation|1|0|1|1|1|0|1|0',
    '2026-11|utilities|2|33000|2|0|1|0|1|0',   -- fb (moved — category only: still an estimate) and fc (read by the AI)
    '2026-09|-|0|0|0|0|0|1|0|0'],
  'the summary with "חשבונות שוטפים": a category of its own');

-- ======================================================================================================================
-- 4. the bulk forward (many old invoices in one mail): the same content once per business — no change in 9700
-- ======================================================================================================================
select pg_temp.check((select r ->> 'status' = 'duplicate' and r ->> 'id' = '00000000-0000-0000-0000-00009700f00a' and not (r ->> 'created')::boolean
  from (select public.mail_invoice_file_register(:'MB', :'U1' || '/2026-11/00000000-0000-4000-8000-000000009710.pdf', 'old.pdf', 'application/pdf', 10, pg_temp.h('fa')) r) s),
  'an invoice the business has from another mail: ''duplicate'', the existing file, nothing new');
select pg_temp.check((select r ->> 'status' = 'duplicate' and r ->> 'id' = '00000000-0000-0000-0000-00009700f00d'
  from (select public.mail_invoice_file_register(:'MB', :'U1' || '/2026-11/00000000-0000-4000-8000-000000009711.pdf', 'old.pdf', 'application/pdf', 10, pg_temp.h('fd')) r) s),
  'also a hidden one ("לא חשבונית" stays hidden)');
select set_config('u.new', public.mail_invoice_file_register(:'MB', :'U1' || '/2026-11/00000000-0000-4000-8000-000000009712.pdf', 'aug.pdf', 'application/pdf', 10, pg_temp.h('aug'))::text, true);
select pg_temp.check((select r ->> 'status' = 'stored' and (r ->> 'created')::boolean from (select current_setting('u.new')::jsonb r) s), 'a new one: stored');
select pg_temp.check((select r ->> 'status' = 'stored' and r ->> 'id' = current_setting('u.new')::jsonb ->> 'id' and not (r ->> 'created')::boolean
  from (select public.mail_invoice_file_register(:'MB', :'U1' || '/2026-11/00000000-0000-4000-8000-000000009713.pdf', 'aug-2.pdf', 'application/pdf', 10, pg_temp.h('aug')) r) s),
  'the same invoice twice in the same bulk mail: the first one, nothing new');
select pg_temp.check((select r ->> 'status' = 'stored' and (r ->> 'created')::boolean
  from (select public.mail_invoice_file_register(:'M7', :'U2' || '/2026-11/00000000-0000-4000-8000-000000009714.pdf', 'fa.pdf', 'application/pdf', 10, pg_temp.h('fa')) r) s),
  'another business with the same content: its own file (once per business)');
select pg_temp.check((select count(*) from public.mail_invoice_files where business_id = :'U1' and sha256 in (pg_temp.h('fa'), pg_temp.h('fd'), pg_temp.h('aug'))) = 3
  and (select duplicate_file_ids @> array['00000000-0000-0000-0000-00009700f00a', '00000000-0000-0000-0000-00009700f00d']::uuid[]
         from public.mail_invoice_messages where id = :'MB'),
  'one file each in U1; the bulk mail points to the two it had already');

-- ======================================================================================================================
-- 4b. a bulk forward over more than 3 runs of the timer: a run that keeps a new file is not counted; one that keeps nothing
--     new still stops after 3 ('attempts'). Each run: the timer takes the mail (messages_claim), the server registers, the
--     lease runs out (moved back here, as the superuser — now() does not move inside the transaction).
-- ======================================================================================================================
insert into public.mail_invoice_messages (id, business_id, provider_email_id, status, received_at, processing_until) values
  ('00000000-0000-0000-0000-00009700c0a1', :'U1', 'u1-bulk-progress', 'processing', '2026-11-21 09:00 Asia/Jerusalem', now() - interval '1 second'),
  ('00000000-0000-0000-0000-00009700c0a2', :'U1', 'u1-bulk-stuck', 'processing', '2026-11-21 09:05 Asia/Jerusalem', now() - interval '1 second');
-- the stuck one has a file already (from its first run): every run registers it again — created false
insert into public.mail_invoice_files (business_id, message_id, storage_path, content_type, size, sha256, month) values
  (:'U1', '00000000-0000-0000-0000-00009700c0a2', :'U1' || '/2026-11/00000000-0000-4000-8000-0000000097a2.pdf', 'application/pdf', 10, pg_temp.h('stuck-1'), '2026-11');
create temp table u_runs (run int, mail text, attempt int, after int);
grant all on u_runs to service_role;
do $$
declare k int; c record; r jsonb; mine uuid[] := array['00000000-0000-0000-0000-00009700c0a1', '00000000-0000-0000-0000-00009700c0a2']::uuid[];
begin
  for k in 1 .. 5 loop
    perform set_config('role', 'service_role', true);
    for c in select x.id, x.attempt from public.mail_invoice_messages_claim(20) x where x.id = any (mine) loop
      r := public.mail_invoice_file_register(c.id, '00000000-0000-0000-0000-00009700b001/2026-11/' || gen_random_uuid() || '.pdf', 'run.pdf',
             'application/pdf', 10, case when c.id = mine[1] then pg_temp.h('progress-' || k) else pg_temp.h('stuck-1') end);
      if c.id = mine[1] and not (r ->> 'created')::boolean then raise exception 'CHECK FAILED: run % kept no new file', k; end if;
      if c.id = mine[2] and (r ->> 'created')::boolean then raise exception 'CHECK FAILED: run % of the stuck mail kept a file', k; end if;
      insert into u_runs values (k, case when c.id = mine[1] then 'progress' else 'stuck' end, c.attempt,
                                 (select m.retry_attempts from public.mail_invoice_messages m where m.id = c.id));
    end loop;
    perform set_config('role', 'none', true);
    update public.mail_invoice_messages set processing_until = now() - interval '1 second' where id = any (mine) and status = 'processing';
  end loop;
end $$;
select pg_temp.as_(null, 'service_role');
select public.mail_invoice_messages_claim(20);   -- one more run of the timer: the stuck mail's 3 retries are spent
select pg_temp.su();
select pg_temp.check((select array_agg(format('%s:%s>%s', run, attempt, after) order by run) from u_runs where mail = 'progress')
    = array['1:1>0', '2:1>0', '3:1>0', '4:1>0', '5:1>0']
  and (select status = 'processing' and retry_attempts = 1 and files_count = 5 from public.mail_invoice_messages where id = '00000000-0000-0000-0000-00009700c0a1'),
  'a bulk mail that keeps a new file on each of 5 runs: every run is its first retry — never ''attempts''');
select pg_temp.check((select array_agg(format('%s:%s>%s', run, attempt, after) order by run) from u_runs where mail = 'stuck')
    = array['1:1>1', '2:2>2', '3:3>3']
  and (select status = 'failed' and reason = 'attempts' and retry_attempts = 3 and processing_until is null
         from public.mail_invoice_messages where id = '00000000-0000-0000-0000-00009700c0a2')
  and (select count(*) from public.mail_invoice_files where message_id = '00000000-0000-0000-0000-00009700c0a2') = 1,
  'a mail that keeps nothing new: 3 runs, then failed / ''attempts'' (as in 9600)');

-- ======================================================================================================================
-- 4c. the cursor of a bulk mail (a re-forward of mostly old invoices: duplicates keep no new file)
-- ======================================================================================================================
insert into public.mail_invoice_messages (id, business_id, provider_email_id, status, received_at, processing_until) values
  ('00000000-0000-0000-0000-00009700c0b1', :'U1', 'u1-bulk-old', 'processing', '2026-11-22 09:00 Asia/Jerusalem', now() - interval '1 second');
select pg_temp.check(has_function_privilege('service_role', 'public.mail_invoice_bulk_progress(uuid, uuid, int, int, int, int)', 'execute')
  and not has_function_privilege('authenticated', 'public.mail_invoice_bulk_progress(uuid, uuid, int, int, int, int)', 'execute')
  and not has_function_privilege('anon', 'public.mail_invoice_bulk_progress(uuid, uuid, int, int, int, int)', 'execute')
  and not exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and routine_name = 'mail_invoice_bulk_progress'
                    and grantee = 'PUBLIC')
  and not has_function_privilege('service_role', 'public.mail_invoice_message_json(public.mail_invoice_messages, boolean)', 'execute')
  and (select count(*) from pg_proc where proname in ('mail_invoice_bulk_progress', 'mail_invoice_message_json') and pronamespace = 'public'::regnamespace) = 2
  and to_regprocedure('public.mail_invoice_bulk_progress(uuid, uuid, int, int, int)') is null,
  'mail_invoice_bulk_progress: the server only; the json helper: nobody directly (as in 9600); no overload');
create temp table u_bulk (step text, r jsonb);
grant all on u_bulk to service_role;
do $$
declare k int; c record; r jsonb; me constant uuid := '00000000-0000-0000-0000-00009700c0b1'; b constant uuid := '00000000-0000-0000-0000-00009700b001';
begin
  -- 5 runs of the timer; each finishes 40 more .eml, all of them already in the archive (40 duplicates, no file)
  for k in 1 .. 5 loop
    perform set_config('role', 'service_role', true);
    for c in select x.id, x.attempt from public.mail_invoice_messages_claim(20) x where x.id = me loop
      r := public.mail_invoice_bulk_progress(me, b, 40 * k, 0, 40, 0);
      insert into u_bulk values ('run ' || k || ' attempt ' || c.attempt, r);
    end loop;
    perform set_config('role', 'none', true);
    update public.mail_invoice_messages set processing_until = now() - interval '1 second' where id = me and status = 'processing';
  end loop;
end $$;
select pg_temp.check((select array_agg(step || ' ' || (r ->> 'bulk_done') || '/' || (r ->> 'bulk_duplicates') || '/' || (r ->> 'retry_attempts') || '/' || (r ->> 'advanced'))
                        = array['run 1 attempt 1 40/40/0/true', 'run 2 attempt 1 80/80/0/true', 'run 3 attempt 1 120/120/0/true',
                                'run 4 attempt 1 160/160/0/true', 'run 5 attempt 1 200/200/0/true'] from u_bulk)
  and (select status = 'processing' from public.mail_invoice_messages where id = '00000000-0000-0000-0000-00009700c0b1'),
  'a re-forward of 200 old invoices over 5 runs: the cursor moves, every run is the first retry — never ''attempts''');
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select (r ->> 'bulk_done')::int = 200 and (r ->> 'bulk_duplicates')::int = 200 and (r ->> 'bulk_files')::int = 0
                         and (r ->> 'skipped_files')::int = 0 and not (r ->> 'advanced')::boolean
  from (select public.mail_invoice_bulk_progress('00000000-0000-0000-0000-00009700c0b1', :'U1', 120, 7, 7, 7) r) s),
  'the cursor never goes back (120 < 200): nothing changes, not the counters either');
select pg_temp.check((select (r ->> 'bulk_done')::int = 200 and (r ->> 'bulk_duplicates')::int = 200 and not (r ->> 'advanced')::boolean
                         and (r ->> 'skipped_files')::int = 0
  from (select public.mail_invoice_bulk_progress('00000000-0000-0000-0000-00009700c0b1', :'U1', 200, 0, 40, 5) r) s),
  'the same step again (its answer lost): not counted twice');
select pg_temp.su();
update public.mail_invoice_messages set retry_attempts = 2 where id = '00000000-0000-0000-0000-00009700c0b1';
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select (r ->> 'retry_attempts')::int = 2 from (select public.mail_invoice_bulk_progress('00000000-0000-0000-0000-00009700c0b1', :'U1', 200, 3, 0, 2) r) s),
  'no move — the retries stay');
select pg_temp.check((select (r ->> 'bulk_done')::int = 203 and (r ->> 'bulk_files')::int = 3 and (r ->> 'bulk_duplicates')::int = 200
                         and (r ->> 'retry_attempts')::int = 0 and (r ->> 'advanced')::boolean and (r ->> 'skipped_files')::int = 2
  from (select public.mail_invoice_bulk_progress('00000000-0000-0000-0000-00009700c0b1', :'U1', 203, 3, 0, 2) r) s),
  'a move: the counters added (skipped_files too), the retries back to 0');
select pg_temp.check((select bulk_done = 203 and bulk_files = 3 and bulk_duplicates = 200 and skipped_files = 2 and retry_attempts = 0
         from public.mail_invoice_messages where id = '00000000-0000-0000-0000-00009700c0b1'),
  'a move: saved on the mail');
select pg_temp.refused_with(format('select public.mail_invoice_bulk_progress(%L, %L, 300, 0, 0, 0)', '00000000-0000-0000-0000-00009700c0b1', :'U2'),
  'not allowed', 'another business''s mail: refused');
select pg_temp.refused_with(format('select public.mail_invoice_bulk_progress(%L, %L, 1, 0, 0, 0)', gen_random_uuid(), :'U1'),
  'not allowed', 'no such mail: refused the same way');
select pg_temp.refused_with(format('select public.mail_invoice_bulk_progress(%L, %L, 300, -1, 0, 0)', '00000000-0000-0000-0000-00009700c0b1', :'U1'),
  'mail_bulk', 'a negative count: refused');
select pg_temp.refused_with(format('select public.mail_invoice_bulk_progress(%L, %L, 300, 0, 0, 1001)', '00000000-0000-0000-0000-00009700c0b1', :'U1'),
  'mail_bulk', 'past 1,000 skipped in a step: refused');
select pg_temp.su();
update public.mail_invoice_messages set skipped_files = 999 where id = '00000000-0000-0000-0000-00009700c0b1';
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select (r ->> 'skipped_files')::int = 1000 and (r ->> 'bulk_done')::int = 204
  from (select public.mail_invoice_bulk_progress('00000000-0000-0000-0000-00009700c0b1', :'U1', 204, 0, 0, 50) r) s),
  'skipped_files: up to 1,000 (its check)');
select pg_temp.su();
update public.mail_invoice_messages set skipped_files = 2 where id = '00000000-0000-0000-0000-00009700c0b1';
select pg_temp.as_(null, 'service_role');
select pg_temp.refused_with(format('select public.mail_invoice_bulk_progress(%L, %L, 1001, 0, 0, 0)', '00000000-0000-0000-0000-00009700c0b1', :'U1'),
  'mail_bulk', 'past 1,000 .eml: refused');
select pg_temp.check((select bulk_done = 204 and skipped_files = 2 from public.mail_invoice_messages where id = '00000000-0000-0000-0000-00009700c0b1')
  and (select bulk_done = 0 from public.mail_invoice_messages where id = :'M7'), 'nothing moved by the refused calls; U2''s mail untouched');
select pg_temp.check((select r ->> 'bulk_done' = '204' and r ->> 'bulk_files' = '3' and r ->> 'bulk_duplicates' = '200' and r ->> 'status' = 'received'
  from (select public.mail_invoice_message_finish('00000000-0000-0000-0000-00009700c0b1', 'received') r) s),
  'the server''s answer for a mail (mail_invoice_message_finish) carries the cursor');
select pg_temp.su();
select pg_temp.check((select j ->> 'bulk_done' = '204' and j ->> 'bulk_files' = '3' and j ->> 'bulk_duplicates' = '200' and j ? 'skipped_files'
  from (select public.mail_invoice_message_json(m, false) j from public.mail_invoice_messages m where m.id = '00000000-0000-0000-0000-00009700c0b1') s),
  'the answer for a mail (register / finish) carries the cursor: bulk_done, bulk_files, bulk_duplicates');

-- ======================================================================================================================
-- 5. 9700 again: nothing changes
-- ======================================================================================================================
select pg_temp.su();
create temp table u_again as select * from pg_temp.rows_now();
-- the earlier draft of 9700 (five arguments) on a database that ran it: running 9700 again leaves only the six-argument one
create function public.mail_invoice_bulk_progress(p_message uuid, p_business uuid, p_done int, p_files_added int, p_dups_added int)
returns jsonb language sql as $$ select '{}'::jsonb $$;
create temp table u_md5_again as select pg_temp.md5_of('public.mail_invoice_summary_as(uuid, uuid)') s, pg_temp.md5_of('public.mail_invoice_categories()') c;
\i supabase/migrations/20261228009700_mail_invoices_utilities.sql
select pg_temp.check((select count(*) from u_again) = (select count(*) from pg_temp.rows_now())
  and not exists (select t, j from u_again except all select t, j from pg_temp.rows_now()),
  'run again: every row is the same');
select pg_temp.check((select s = pg_temp.md5_of('public.mail_invoice_summary_as(uuid, uuid)') and c = pg_temp.md5_of('public.mail_invoice_categories()') from u_md5_again)
  and (select count(*) from pg_constraint k where k.conrelid = 'public.mail_invoice_files'::regclass and k.contype = 'c' and pg_get_constraintdef(k.oid) like '%renovation%') = 1
  and (select count(*) from pg_proc where proname = 'mail_invoice_summary_as' and pronamespace = 'public'::regnamespace) = 1
  and has_function_privilege('service_role', 'public.mail_invoice_summary_as(uuid, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.mail_invoice_summary_as(uuid, uuid)', 'execute')
  and to_regprocedure('public.mail_invoice_bulk_progress(uuid, uuid, int, int, int)') is null
  and (select count(*) from pg_proc where proname = 'mail_invoice_bulk_progress' and pronamespace = 'public'::regnamespace) = 1
  and has_function_privilege('service_role', 'public.mail_invoice_bulk_progress(uuid, uuid, int, int, int, int)', 'execute')
  and not has_function_privilege('authenticated', 'public.mail_invoice_bulk_progress(uuid, uuid, int, int, int, int)', 'execute'),
  'run again: the same functions, one check, the same grants; the five-argument draft gone');

rollback;
