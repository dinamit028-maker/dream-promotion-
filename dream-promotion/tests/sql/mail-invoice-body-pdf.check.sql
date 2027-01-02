-- "חשבוניות מהמייל" — migration 20270102010300 (a receipt written in the mail's body, kept as a PDF) on a real Postgres
-- (tests/sql/run.sh). The database is put back to the state before it (9900's register, 9800's source check, no new function),
-- mails and files of two businesses are written, the migration runs over them (and once more), and every row there before is
-- the same. Fixtures only, every value made up: e-mails at example.test.
--   Business B1  owner OB1 (owner, full), editor EB1, viewer VB1     Business B2  owner OB2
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

\set B1  '00000000-0000-0000-0000-00010300b001'
\set B2  '00000000-0000-0000-0000-00010300b002'
\set OB1 '00000000-0000-0000-0000-00010300a001'
\set EB1 '00000000-0000-0000-0000-00010300a002'
\set VB1 '00000000-0000-0000-0000-00010300a003'
\set OB2 '00000000-0000-0000-0000-00010300a004'
\set OUT '00000000-0000-0000-0000-00010300a005'
\set M1  '00000000-0000-0000-0000-00010300c001'
\set M2  '00000000-0000-0000-0000-00010300c002'
\set M3  '00000000-0000-0000-0000-00010300c003'
\set M4  '00000000-0000-0000-0000-00010300c004'
\set M5  '00000000-0000-0000-0000-00010300c005'
\set M6  '00000000-0000-0000-0000-00010300c006'
\set M7  '00000000-0000-0000-0000-00010300c007'
\set M8  '00000000-0000-0000-0000-00010300c008'
\set F1  '00000000-0000-0000-0000-00010300f001'
\set F2  '00000000-0000-0000-0000-00010300f002'
\set F3  '00000000-0000-0000-0000-00010300f003'
\set F4  '00000000-0000-0000-0000-00010300f004'
\set F5  '00000000-0000-0000-0000-00010300f005'

-- ======================================================================================================================
-- 0. back to the state before 10300 (as on the live database: 9900's register, 9800's source check)
-- ======================================================================================================================
drop function public.mail_invoice_message_body_again_as(uuid, uuid, uuid);
alter table public.mail_invoice_files drop constraint mail_invoice_files_source_10300_check;
alter table public.mail_invoice_files add constraint mail_invoice_files_source_check check (source in ('attachment', 'eml', 'link', 'raw'));
\i supabase/migrations/20261228009900_mail_invoice_delete.sql
select pg_temp.check(pg_temp.md5_of('public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text)') = 'd76ef40c58eb4742721e4fc4875911ff',
  'before: 9900''s register (the md5 in 10300''s header)');
create temp table bp_md5 as select
  pg_temp.md5_of('public.mail_invoice_messages_claim(int)') claim,
  pg_temp.md5_of('public.mail_invoice_message_finish(uuid, text, text, int)') finish,
  pg_temp.md5_of('public.mail_invoice_role(uuid, uuid)') role;

insert into auth.users (id, email) values
  (:'OB1', 'ob1@body-b1.example.test'), (:'EB1', 'eb1@body-b1.example.test'), (:'VB1', 'vb1@body-b1.example.test'),
  (:'OB2', 'ob2@body-b2.example.test'), (:'OUT', 'out@body-out.example.test');
insert into public.businesses (id, name, slug) values (:'B1', 'Body B1', 'mi-body-b1'), (:'B2', 'Body B2', 'mi-body-b2');
insert into public.business_members (business_id, user_id, role, access) values
  (:'B1', :'OB1', 'owner', 'full'), (:'B1', :'EB1', 'editor', 'full'), (:'B1', :'VB1', 'viewer', 'full'), (:'B2', :'OB2', 'owner', 'full');
insert into public.mail_invoice_messages (id, business_id, provider_email_id, status, reason, processing_until, retry_attempts,
                                          skipped_files, bulk_done, received_at, from_addr, subject) values
  (:'M1', :'B1', 'bp-1', 'no_file', 'body_invoice', null, 2, 1, 0, '2026-12-20 10:00 Asia/Jerusalem', 'Shop <billing@shop.example.test>', 'Receipt 12'),
  (:'M2', :'B1', 'bp-2', 'no_file', null, null, 0, 0, 0, '2026-12-20 11:00 Asia/Jerusalem', 'a@shop.example.test', 'Hello'),
  (:'M3', :'B1', 'bp-3', 'received', null, null, 0, 0, 0, '2026-12-20 12:00 Asia/Jerusalem', 'b@shop.example.test', 'Invoice'),
  (:'M4', :'B1', 'bp-4', 'failed', 'timeout', null, 1, 0, 0, '2026-12-20 13:00 Asia/Jerusalem', 'c@shop.example.test', 'Invoice'),
  (:'M5', :'B1', 'bp-5', 'no_file', 'link', null, 0, 0, 0, '2026-12-20 14:00 Asia/Jerusalem', 'd@shop.example.test', 'Link'),
  (:'M6', :'B2', 'bp-6', 'no_file', 'body_invoice', null, 3, 0, 2, '2026-12-21 10:00 Asia/Jerusalem', 'e@shop2.example.test', 'Fwd: receipt'),
  (:'M7', :'B2', 'bp-7', 'received', null, null, 0, 0, 0, '2026-12-21 11:00 Asia/Jerusalem', 'f@shop2.example.test', 'Invoice'),
  (:'M8', :'B1', 'bp-8', 'failed', 'body_invoice', null, 0, 0, 0, '2026-12-20 15:00 Asia/Jerusalem', 'g@shop.example.test', 'x');
insert into public.mail_invoice_files (id, business_id, message_id, storage_path, content_type, size, sha256, month, source) values
  (:'F1', :'B1', :'M3', pg_temp.p(:'B1', 1), 'application/pdf', 10, pg_temp.h('bp-f1'), '2026-12', 'attachment'),
  (:'F2', :'B1', :'M3', pg_temp.p(:'B1', 2), 'application/pdf', 10, pg_temp.h('bp-f2'), '2026-12', 'eml'),
  (:'F3', :'B1', :'M3', pg_temp.p(:'B1', 3), 'application/pdf', 10, pg_temp.h('bp-f3'), '2026-12', 'link'),
  (:'F4', :'B2', :'M7', pg_temp.p(:'B2', 4), 'application/pdf', 10, pg_temp.h('bp-f4'), '2026-12', 'raw'),
  (:'F5', :'B2', :'M7', pg_temp.p(:'B2', 5), 'image/png', 10, pg_temp.h('bp-f5'), '2026-12', 'attachment');
select pg_temp.refused_with(format('insert into public.mail_invoice_files (business_id, message_id, storage_path, content_type, size, sha256, month, source)
  values (%L, %L, %L, ''application/pdf'', 10, %L, ''2026-12'', ''body'')', :'B1', :'M3', pg_temp.p(:'B1', 9), pg_temp.h('bp-pre')),
  'mail_invoice_files_source_check', 'before: body is refused');
create temp table bp_msgs as select to_jsonb(x) j from public.mail_invoice_messages x where x.business_id in (:'B1', :'B2');
create temp table bp_files as select to_jsonb(x) j from public.mail_invoice_files x where x.business_id in (:'B1', :'B2');

-- ======================================================================================================================
-- 1. the migration over the rows, and again (idempotent)
-- ======================================================================================================================
\i supabase/migrations/20270102010300_mail_invoice_body_pdf.sql
create temp table bp_first as select pg_temp.md5_of('public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text)') reg,
  pg_temp.md5_of('public.mail_invoice_message_body_again_as(uuid, uuid, uuid)') again;
\i supabase/migrations/20270102010300_mail_invoice_body_pdf.sql
select pg_temp.check((select count(*) from bp_msgs) = 8 and (select count(*) from bp_files) = 5
  and not exists (select j from bp_msgs except all select to_jsonb(x) from public.mail_invoice_messages x where x.business_id in (:'B1', :'B2'))
  and not exists (select j from bp_files except all select to_jsonb(x) from public.mail_invoice_files x where x.business_id in (:'B1', :'B2'))
  and (select count(*) from public.mail_invoice_messages where business_id in (:'B1', :'B2')) = 8
  and (select count(*) from public.mail_invoice_files where business_id in (:'B1', :'B2')) = 5,
  'every mail and file the same (not even updated_at), none added');
select pg_temp.check((select count(*) from pg_constraint where conrelid = 'public.mail_invoice_files'::regclass and conname = 'mail_invoice_files_source_10300_check' and convalidated) = 1
  and not exists (select 1 from pg_constraint where conrelid = 'public.mail_invoice_files'::regclass and conname = 'mail_invoice_files_source_check')
  and (select count(*) from pg_constraint where conrelid = 'public.mail_invoice_files'::regclass and contype = 'c'
         and pg_get_constraintdef(oid) like '%(source = ANY%') = 1,
  'one source check (the new one, validated), the old one gone');
select pg_temp.check((select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'mail_invoice_file_register') = 1
  and (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'mail_invoice_message_body_again_as') = 1,
  'no overload');
select pg_temp.check((select reg from bp_first) = pg_temp.md5_of('public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text)')
  and (select again from bp_first) = pg_temp.md5_of('public.mail_invoice_message_body_again_as(uuid, uuid, uuid)')
  and pg_temp.md5_of('public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text)') <> 'd76ef40c58eb4742721e4fc4875911ff',
  'the same functions after the second run; the register replaced');
-- the register is 9900's but for the one line of the sources
select pg_temp.check(true
  and md5(replace((select prosrc from pg_proc where oid = to_regprocedure('public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text)')),
    E'if src not in (''attachment'', ''eml'', ''link'', ''raw'', ''body'') then raise exception ''mail_file: source is attachment / eml / link / raw / body''',
    E'if src not in (''attachment'', ''eml'', ''link'', ''raw'') then raise exception ''mail_file: source is attachment / eml / link / raw''')) = 'd76ef40c58eb4742721e4fc4875911ff',
  'register = 9900''s with only the sources line changed');
select pg_temp.check((select claim from bp_md5) = pg_temp.md5_of('public.mail_invoice_messages_claim(int)')
  and (select finish from bp_md5) = pg_temp.md5_of('public.mail_invoice_message_finish(uuid, text, text, int)')
  and (select role from bp_md5) = pg_temp.md5_of('public.mail_invoice_role(uuid, uuid)'),
  'claim, finish and role not changed');
select pg_temp.check(has_function_privilege('service_role', 'public.mail_invoice_message_body_again_as(uuid, uuid, uuid)', 'execute')
  and has_function_privilege('service_role', 'public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.mail_invoice_message_body_again_as(uuid, uuid, uuid)', 'execute')
  and not has_function_privilege('anon', 'public.mail_invoice_message_body_again_as(uuid, uuid, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text)', 'execute')
  and not has_function_privilege('anon', 'public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text)', 'execute')
  and not exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and grantee = 'PUBLIC'
                    and routine_name in ('mail_invoice_message_body_again_as', 'mail_invoice_file_register'))
  and (select prosecdef from pg_proc where oid = to_regprocedure('public.mail_invoice_message_body_again_as(uuid, uuid, uuid)')),
  'the server only (service role); security definer');

-- ======================================================================================================================
-- 2. a file made from the body: source 'body'
-- ======================================================================================================================
set local role service_role;
select set_config('bp.r', public.mail_invoice_file_register(:'M3', pg_temp.p(:'B1', 20), 'receipt.pdf', 'application/pdf', 900,
  pg_temp.h('bp-body-1'), null, 'body')::text, true);
select pg_temp.check((current_setting('bp.r')::jsonb ->> 'status') = 'stored' and (current_setting('bp.r')::jsonb ->> 'created') = 'true'
  and (select source = 'body' and message_id = :'M3' from public.mail_invoice_files where id = (current_setting('bp.r')::jsonb ->> 'id')::uuid),
  'register with source body: stored, source body');
select pg_temp.check((public.mail_invoice_file_register(:'M3', pg_temp.p(:'B1', 21), 'receipt.pdf', 'application/pdf', 900,
  pg_temp.h('bp-body-1'), null, 'body') ->> 'status') = 'stored', 'the same body PDF again: stored (the mail''s own)');
select pg_temp.check((select count(*) from public.mail_invoice_files where business_id = :'B1' and sha256 = pg_temp.h('bp-body-1')) = 1,
  'the same body PDF again: not twice');
select pg_temp.check((public.mail_invoice_file_register(:'M7', pg_temp.p(:'B2', 22), 'receipt.pdf', 'application/pdf', 900,
  pg_temp.h('bp-body-1'), null, 'body') ->> 'status') = 'stored',
  'another business: its own file (dedupe is per business)');
select pg_temp.check((public.mail_invoice_file_register(:'M3', pg_temp.p(:'B1', 23), 'a.pdf', 'application/pdf', 10,
  pg_temp.h('bp-att'), null, null) ->> 'created') = 'true', 'no source: stored');
select pg_temp.check((select source = 'attachment' from public.mail_invoice_files where sha256 = pg_temp.h('bp-att')),
  'no source: attachment, as before');
select pg_temp.refused_with(format('select public.mail_invoice_file_register(%L, %L, ''x.pdf'', ''application/pdf'', 10, %L, null, ''html'')',
  :'M3', pg_temp.p(:'B1', 24), pg_temp.h('bp-bad')), 'source is attachment / eml / link / raw / body', 'an unknown source refused');
reset role;
select pg_temp.refused_with(format('insert into public.mail_invoice_files (business_id, message_id, storage_path, content_type, size, sha256, month, source)
  values (%L, %L, %L, ''application/pdf'', 10, %L, ''2026-12'', ''html'')', :'B1', :'M3', pg_temp.p(:'B1', 25), pg_temp.h('bp-bad2')),
  'mail_invoice_files_source_10300_check', 'an unknown source refused by the table too');

-- ======================================================================================================================
-- 3. "again": the owner only, a no_file / body_invoice mail of the business only
-- ======================================================================================================================
set local role service_role;
create temp table bp_before as select to_jsonb(x) j from public.mail_invoice_messages x where x.business_id in (:'B1', :'B2');
select pg_temp.refused_with(format('select public.mail_invoice_message_body_again_as(%L, %L, %L)', :'EB1', :'B1', :'M1'), '42501', 'an editor');
select pg_temp.refused_with(format('select public.mail_invoice_message_body_again_as(%L, %L, %L)', :'VB1', :'B1', :'M1'), '42501', 'a viewer');
select pg_temp.refused_with(format('select public.mail_invoice_message_body_again_as(%L, %L, %L)', :'OUT', :'B1', :'M1'), '42501', 'an outsider');
select pg_temp.refused_with(format('select public.mail_invoice_message_body_again_as(null, %L, %L)', :'B1', :'M1'), '42501', 'no user');
select pg_temp.refused_with(format('select public.mail_invoice_message_body_again_as(%L, %L, %L)', :'OB2', :'B1', :'M1'), '42501',
  'the owner of another business, for this business');
select pg_temp.refused_with(format('select public.mail_invoice_message_body_again_as(%L, %L, %L)', :'OB2', :'B2', :'M1'), 'P0002',
  'the owner of another business, a mail of this one (as his own business): no such mail');
select pg_temp.refused_with(format('select public.mail_invoice_message_body_again_as(%L, %L, %L)', :'OB1', :'B1', '00000000-0000-0000-0000-00010300c0ff'),
  'no such mail', 'no such mail');
select pg_temp.refused_with(format('select public.mail_invoice_message_body_again_as(%L, %L, null)', :'OB1', :'B1'), 'P0002', 'no mail id');
select pg_temp.refused_with(format('select public.mail_invoice_message_body_again_as(%L, %L, %L)', :'OB1', :'B1', :'M2'), '22023', 'no_file without the reason');
select pg_temp.refused_with(format('select public.mail_invoice_message_body_again_as(%L, %L, %L)', :'OB1', :'B1', :'M3'), 'mail_body_again', 'a received mail');
select pg_temp.refused_with(format('select public.mail_invoice_message_body_again_as(%L, %L, %L)', :'OB1', :'B1', :'M4'), '22023', 'a failed mail');
select pg_temp.refused_with(format('select public.mail_invoice_message_body_again_as(%L, %L, %L)', :'OB1', :'B1', :'M5'), '22023', 'no_file / link');
select pg_temp.refused_with(format('select public.mail_invoice_message_body_again_as(%L, %L, %L)', :'OB1', :'B1', :'M8'), '22023', 'failed with the reason body_invoice');
select pg_temp.check(not exists (select j from bp_before except all select to_jsonb(x) from public.mail_invoice_messages x where x.business_id in (:'B1', :'B2')),
  'every refusal changed nothing');

select pg_temp.check(public.mail_invoice_message_body_again_as(:'OB1', :'B1', :'M1') = jsonb_build_object('id', :'M1'::uuid, 'status', 'processing'),
  'the owner: {id, status processing}');
select pg_temp.check((select status = 'processing' and reason is null and processing_until <= now() and retry_attempts = 0
  from public.mail_invoice_messages where id = :'M1'), 'processing, the lease already over, no reason, retries 0');
select pg_temp.check((select (j - array['status', 'reason', 'processing_until', 'retry_attempts', 'updated_at'])
    = (select to_jsonb(x) - array['status', 'reason', 'processing_until', 'retry_attempts', 'updated_at'] from public.mail_invoice_messages x where x.id = :'M1')
  from bp_before where (j ->> 'id')::uuid = :'M1'), 'nothing else of the mail changed (skipped, counts, cursor, from, subject)');
select pg_temp.check(not exists (select j from bp_before where (j ->> 'id')::uuid <> :'M1'
  except all select to_jsonb(x) from public.mail_invoice_messages x where x.business_id in (:'B1', :'B2') and x.id <> :'M1'),
  'no other mail changed');
-- a second call while it waits: as it is
create temp table bp_m1 as select to_jsonb(x) j from public.mail_invoice_messages x where x.id = :'M1';
select pg_temp.check(public.mail_invoice_message_body_again_as(:'OB1', :'B1', :'M1') = jsonb_build_object('id', :'M1'::uuid, 'status', 'processing'),
  'again while it waits: the same answer');
-- (a new statement: a subquery in the same one reads the rows as they were before the call)
select pg_temp.check((select j from bp_m1) = (select to_jsonb(x) from public.mail_invoice_messages x where x.id = :'M1'),
  'again while it waits: the row untouched (not even updated_at)');
-- B2: 3 retries spent and a bulk cursor — retries back to 0, the cursor kept
select pg_temp.check(public.mail_invoice_message_body_again_as(:'OB2', :'B2', :'M6') ->> 'status' = 'processing',
  'the other business''s owner, its own mail: processing');
select pg_temp.check((select status = 'processing' and retry_attempts = 0 and bulk_done = 2 and processing_until <= now()
  from public.mail_invoice_messages where id = :'M6'), 'retries 0 (were 3), bulk_done kept');

-- ======================================================================================================================
-- 4. the timer takes them (mail_invoice_messages_claim, not changed), and the mail ends as usual
-- ======================================================================================================================
create temp table bp_claim as select * from public.mail_invoice_messages_claim(20);
select pg_temp.check((select attempt from bp_claim where id = :'M1') = 1 and (select attempt from bp_claim where id = :'M6') = 1
  and exists (select 1 from bp_claim where id = :'M4')
  and not exists (select 1 from bp_claim where id in (:'M2', :'M3', :'M5', :'M7', :'M8')),
  'claimed: the two put back (attempt 1) and the failed timeout, nothing else');
select pg_temp.check((select status = 'processing' and processing_until > now() and retry_attempts = 1 from public.mail_invoice_messages where id = :'M1'),
  'leased 90 seconds, one try counted');
-- while the server handles it: "again" — as it is
create temp table bp_m1b as select to_jsonb(x) j from public.mail_invoice_messages x where x.id = :'M1';
select pg_temp.check(public.mail_invoice_message_body_again_as(:'OB1', :'B1', :'M1') ->> 'status' = 'processing',
  'again while it is handled: processing');
select pg_temp.check((select j from bp_m1b) = (select to_jsonb(x) from public.mail_invoice_messages x where x.id = :'M1')
  and (select retry_attempts = 1 and processing_until > now() from public.mail_invoice_messages where id = :'M1'),
  'again while it is handled: nothing changed (the lease and the try kept)');
select pg_temp.check((public.mail_invoice_file_register(:'M1', pg_temp.p(:'B1', 30), 'receipt-12.pdf', 'application/pdf', 1200,
  pg_temp.h('bp-body-m1'), null, 'body') ->> 'created') = 'true', 'the body''s PDF kept for the mail');
select pg_temp.check((public.mail_invoice_message_finish(:'M1', 'received', null, 0) ->> 'status') = 'received', 'finished: received');
select pg_temp.check((select status = 'received' and files_count = 1 and processing_until is null and reason is null
  from public.mail_invoice_messages where id = :'M1')
  and (select source = 'body' from public.mail_invoice_files where sha256 = pg_temp.h('bp-body-m1')), 'one file, source body');
select pg_temp.refused_with(format('select public.mail_invoice_message_body_again_as(%L, %L, %L)', :'OB1', :'B1', :'M1'), '22023', 'received now: not again');
-- a mail whose body again holds no file: no_file / body_invoice again — and may be put back again
select pg_temp.check((public.mail_invoice_message_finish(:'M6', 'no_file', 'body_invoice', 0) ->> 'reason') = 'body_invoice', 'no_file again');
select pg_temp.check(public.mail_invoice_message_body_again_as(:'OB2', :'B2', :'M6') ->> 'status' = 'processing', '… and again');
select pg_temp.check((select status = 'processing' and retry_attempts = 0 and processing_until <= now() from public.mail_invoice_messages where id = :'M6'),
  '… put back again: retries 0, waiting for the timer');
reset role;

set local role authenticated;
select pg_temp.refused_with(format('select public.mail_invoice_message_body_again_as(%L, %L, %L)', :'OB2', :'B2', :'M6'), 'permission denied', 'the browser cannot call it');
reset role;
set local role anon;
select pg_temp.refused_with(format('select public.mail_invoice_message_body_again_as(%L, %L, %L)', :'OB2', :'B2', :'M6'), 'permission denied', 'anon cannot call it');
reset role;

rollback;
