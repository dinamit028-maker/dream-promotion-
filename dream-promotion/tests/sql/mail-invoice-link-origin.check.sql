-- "חשבוניות בקישור" — migration 20261231010200 (the sender and subject of the mail a link came from) on a real Postgres
-- (tests/sql/run.sh). The database is put back to the state before it (no origin_* columns, no new functions, no trigger),
-- links of two businesses are written, the migration runs over them (and once more), and every row there before is the same.
-- Fixtures only, every value made up: e-mails at example.test, hosts under example.test.
--   Business G1  owner OG1 (owner, full), viewer VG1     Business G2  owner OG2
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

\set G1  '00000000-0000-0000-0000-00010200b001'
\set G2  '00000000-0000-0000-0000-00010200b002'
\set OG1 '00000000-0000-0000-0000-00010200a001'
\set VG1 '00000000-0000-0000-0000-00010200a002'
\set OG2 '00000000-0000-0000-0000-00010200a003'
\set OUT '00000000-0000-0000-0000-00010200a004'
\set M1  '00000000-0000-0000-0000-00010200c001'
\set M2  '00000000-0000-0000-0000-00010200c002'
\set L1  '00000000-0000-0000-0000-00010200e001'
\set L2  '00000000-0000-0000-0000-00010200e002'
\set L3  '00000000-0000-0000-0000-00010200e003'
\set L4  '00000000-0000-0000-0000-00010200e004'

-- 0. back to the state before 10200
drop trigger mail_invoice_links_origin_once on public.mail_invoice_links;
drop function public.mail_invoice_link_origin(uuid, text, text), public.mail_invoice_links_with_origin_as(uuid, uuid, text),
  public.mail_invoice_links_origin_once();
alter table public.mail_invoice_links drop constraint mail_invoice_links_origin_10200_check;
alter table public.mail_invoice_links drop column origin_from, drop column origin_subject;

insert into auth.users (id, email) values
  (:'OG1', 'og1@origin-g1.example.test'), (:'VG1', 'vg1@origin-g1.example.test'), (:'OG2', 'og2@origin-g2.example.test'),
  (:'OUT', 'out@origin-out.example.test');
insert into public.businesses (id, name, slug) values (:'G1', 'Origin G1', 'mi-origin-g1'), (:'G2', 'Origin G2', 'mi-origin-g2');
insert into public.business_members (business_id, user_id, role, access) values
  (:'G1', :'OG1', 'owner', 'full'), (:'G1', :'VG1', 'viewer', 'full'), (:'G2', :'OG2', 'owner', 'full');
insert into public.mail_invoice_messages (id, business_id, provider_email_id, status, received_at, from_addr, subject) values
  (:'M1', :'G1', 'or-1', 'received', '2026-12-02 10:00 Asia/Jerusalem', 'owner@origin-g1.example.test', ''),
  (:'M2', :'G2', 'or-2', 'received', '2026-11-15 10:00 Asia/Jerusalem', 'owner@origin-g2.example.test', 'Fwd');
insert into public.mail_invoice_links (id, business_id, message_id, url, url_sha256, host, vendor, status, reason, attempts) values
  (:'L1', :'G1', :'M1', 'https://files.example.test/o/1', encode(sha256('or1'), 'hex'), 'files.example.test', 'generic', 'pending', null, 0),
  (:'L2', :'G1', :'M1', 'https://files.example.test/o/2', encode(sha256('or2'), 'hex'), 'files.example.test', 'generic', 'needs_review', 'sender', 1),
  (:'L3', :'G1', :'M1', 'https://files.example.test/o/3', encode(sha256('or3'), 'hex'), 'files.example.test', 'generic', 'failed', 'http', 3),
  (:'L4', :'G2', :'M2', 'https://files.example.test/o/4', encode(sha256('or4'), 'hex'), 'files.example.test', 'generic', 'blocked', 'private', 0);
create temp table or_before as select to_jsonb(x) j from public.mail_invoice_links x where x.business_id in (:'G1', :'G2');
create temp table or_list_before as select to_jsonb(x) j from public.mail_invoice_links_as(:'OG1', :'G1') x;

-- 1. the migration over the rows, and again (idempotent)
\i supabase/migrations/20261231010200_mail_invoice_link_origin.sql
\i supabase/migrations/20261231010200_mail_invoice_link_origin.sql
select pg_temp.check((select count(*) from or_before) = 4 and not exists (
  select j from or_before except all select to_jsonb(x) - 'origin_from' - 'origin_subject' from public.mail_invoice_links x
   where x.business_id in (:'G1', :'G2'))
  and not exists (select 1 from public.mail_invoice_links where origin_from <> '' or origin_subject <> ''),
  'every row is the same (not even updated_at), the two columns empty');
select pg_temp.check((select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'mail_invoice_link_origin') = 1
  and (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'mail_invoice_links_with_origin_as') = 1
  and (select count(*) from pg_trigger where tgname = 'mail_invoice_links_origin_once' and not tgisinternal) = 1
  and (select count(*) from pg_constraint where conname = 'mail_invoice_links_origin_10200_check') = 1,
  'one of each (function, list, trigger, constraint)');
-- the old list is exactly as it was (the same columns, the same rows)
select pg_temp.check(pg_get_function_result('public.mail_invoice_links_as(uuid, uuid, text)'::regprocedure) not like '%origin%'
  and not exists (select j from or_list_before except all select to_jsonb(x) from public.mail_invoice_links_as(:'OG1', :'G1') x)
  and (select count(*) from or_list_before) = 3, 'mail_invoice_links_as unchanged');
-- never the url
select pg_temp.check(not exists (select 1 from pg_proc p, unnest(p.proargnames) a
  where p.proname in ('mail_invoice_links_with_origin_as', 'mail_invoice_link_origin') and a = 'url'), 'no url column');
select pg_temp.check(has_function_privilege('service_role', 'public.mail_invoice_link_origin(uuid, text, text)', 'execute')
  and has_function_privilege('service_role', 'public.mail_invoice_links_with_origin_as(uuid, uuid, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.mail_invoice_link_origin(uuid, text, text)', 'execute')
  and not has_function_privilege('anon', 'public.mail_invoice_link_origin(uuid, text, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.mail_invoice_links_with_origin_as(uuid, uuid, text)', 'execute')
  and not has_function_privilege('anon', 'public.mail_invoice_links_with_origin_as(uuid, uuid, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.mail_invoice_links_origin_once()', 'execute')
  and not exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and grantee = 'PUBLIC'
                    and routine_name in ('mail_invoice_link_origin', 'mail_invoice_links_with_origin_as', 'mail_invoice_links_origin_once'))
  and not has_table_privilege('authenticated', 'public.mail_invoice_links', 'select'),
  'the server only (service role)');

-- 2. the server keeps the origin — once
grant select on or_before to service_role;
set local role service_role;
select pg_temp.check(public.mail_invoice_link_origin(:'L1', '  Supplier <billing@vendor.example.test> ', E'\tInvoice 17\n')
  = jsonb_build_object('id', :'L1'::uuid, 'origin_from', 'Supplier <billing@vendor.example.test>', 'origin_subject', 'Invoice 17', 'changed', true),
  'set, cleaned (control characters, trimmed)');
select pg_temp.check(public.mail_invoice_link_origin(:'L1', 'other@vendor.example.test', 'Another subject')
  = jsonb_build_object('id', :'L1'::uuid, 'origin_from', 'Supplier <billing@vendor.example.test>', 'origin_subject', 'Invoice 17', 'changed', false),
  'never overwritten');
select pg_temp.check((select origin_from = 'Supplier <billing@vendor.example.test>' and origin_subject = 'Invoice 17'
  from public.mail_invoice_links where id = :'L1'), 'the row keeps the first');
-- only the empty one is filled: from now, subject later
select pg_temp.check((public.mail_invoice_link_origin(:'L2', 'a@vendor.example.test', null) ->> 'changed') = 'true', 'from only: changed');
select pg_temp.check((select origin_from = 'a@vendor.example.test' and origin_subject = '' from public.mail_invoice_links where id = :'L2'), 'from only');
select pg_temp.check((public.mail_invoice_link_origin(:'L2', 'b@vendor.example.test', 'Receipt 5') ->> 'changed') = 'true', 'subject later: changed');
select pg_temp.check((select origin_from = 'a@vendor.example.test' and origin_subject = 'Receipt 5' from public.mail_invoice_links where id = :'L2'),
  'subject filled later, from kept');
select pg_temp.check((public.mail_invoice_link_origin(:'L4', null, '   ') ->> 'changed') = 'false', 'nothing to keep: not changed');
select pg_temp.check((select origin_from = '' and origin_subject = '' from public.mail_invoice_links where id = :'L4'), 'nothing to keep — unchanged');
-- the cuts: 320 / 300
select pg_temp.check((public.mail_invoice_link_origin(:'L3', repeat('f', 400), repeat('ש', 400)) ->> 'changed') = 'true', 'long: changed');
select pg_temp.check((select char_length(origin_from) = 320 and char_length(origin_subject) = 300 from public.mail_invoice_links where id = :'L3'),
  'cut to 320 / 300');
select pg_temp.refused_with(format('select public.mail_invoice_link_origin(%L, %L, %L)', '00000000-0000-0000-0000-00010200e0ff', 'x', 'y'),
  'no such link', 'no such link');
-- the other columns untouched by it
select pg_temp.check(not exists (
  select j - 'updated_at' from or_before except all
  select to_jsonb(x) - 'updated_at' - 'origin_from' - 'origin_subject' from public.mail_invoice_links x where x.business_id in (:'G1', :'G2')),
  'status, attempts, url … the same');

-- 3. a kept value is kept, even by a direct write
select pg_temp.refused_with(format('update public.mail_invoice_links set origin_from = %L where id = %L', 'z@x.example.test', :'L1'), 'mail_link_origin', 'from changed');
select pg_temp.refused_with(format('update public.mail_invoice_links set origin_subject = '''' where id = %L', :'L1'), 'mail_link_origin', 'subject cleared');
select pg_temp.refused_with(format('update public.mail_invoice_links set origin_subject = %L where id = %L', repeat('x', 301), :'L4'), 'mail_invoice_links_origin_10200_check', 'over 300 by a direct write');
-- the other triggers still work alongside (retry keeps the origin)
select pg_temp.check((public.mail_invoice_link_retry_as(:'OG1', :'G1', :'L3') ->> 'status') = 'pending', '"retry" works');
select pg_temp.check((select char_length(origin_from) = 320 from public.mail_invoice_links where id = :'L3'), '"retry" keeps the origin');

-- 4. the list: a reader of the business sees the two, the same rows as mail_invoice_links_as; an outsider — refused
select pg_temp.check((select count(*) = 3 from public.mail_invoice_links_with_origin_as(:'VG1', :'G1'))
  and (select origin_from = 'Supplier <billing@vendor.example.test>' and origin_subject = 'Invoice 17'
         from public.mail_invoice_links_with_origin_as(:'VG1', :'G1') where id = :'L1')
  and (select origin_from = 'a@vendor.example.test' and origin_subject = 'Receipt 5'
         from public.mail_invoice_links_with_origin_as(:'VG1', :'G1', '2026-12') where id = :'L2'),
  'a reader sees origin_from / origin_subject');
select pg_temp.check(not exists (
  select to_jsonb(a) from public.mail_invoice_links_as(:'OG1', :'G1') a
  except all select to_jsonb(b) - 'origin_from' - 'origin_subject' from public.mail_invoice_links_with_origin_as(:'OG1', :'G1') b)
  and (select count(*) from public.mail_invoice_links_as(:'OG1', :'G1')) = (select count(*) from public.mail_invoice_links_with_origin_as(:'OG1', :'G1')),
  'every key of mail_invoice_links_as, the same values, in the new list');
select pg_temp.check((select array_agg(k order by k) from (select jsonb_object_keys(to_jsonb(b)) k
    from public.mail_invoice_links_with_origin_as(:'OG1', :'G1') b where id = :'L1') s)
  = array['attempts', 'created_at', 'file_id', 'host', 'id', 'message_id', 'next_try_at', 'origin_from', 'origin_subject', 'reason', 'status', 'vendor'],
  'exactly these keys (no url)');
select pg_temp.check((select count(*) = 0 from public.mail_invoice_links_with_origin_as(:'OG1', :'G1', '2026-11'))
  and (select count(*) = 1 from public.mail_invoice_links_with_origin_as(:'OG2', :'G2', '2026-11')), 'the month filter');
select pg_temp.refused_with(format('select * from public.mail_invoice_links_with_origin_as(%L, %L)', :'OUT', :'G1'), 'not allowed', 'an outsider');
select pg_temp.refused_with(format('select * from public.mail_invoice_links_with_origin_as(%L, %L)', :'OG2', :'G1'), 'not allowed', 'another business''s owner');
select pg_temp.refused_with(format('select * from public.mail_invoice_links_with_origin_as(null, %L)', :'G1'), 'not allowed', 'no user');
select pg_temp.refused_with(format('select * from public.mail_invoice_links_with_origin_as(%L, %L, %L)', :'OG1', :'G1', '2026-13'), 'month is YYYY-MM', 'a bad month');
select pg_temp.check(not exists (select 1 from public.mail_invoice_links_with_origin_as(:'OG2', :'G2') where id in (:'L1', :'L2', :'L3')),
  'never another business''s link');
reset role;

set local role authenticated;
select pg_temp.refused_with(format('select public.mail_invoice_link_origin(%L, %L, %L)', :'L4', 'x', 'y'), 'permission denied', 'the browser cannot set it');
select pg_temp.refused_with(format('select * from public.mail_invoice_links_with_origin_as(%L, %L)', :'OG1', :'G1'), 'permission denied', 'nor read the list directly');
reset role;
set local role anon;
select pg_temp.refused_with(format('select public.mail_invoice_link_origin(%L, %L, %L)', :'L4', 'x', 'y'), 'permission denied', 'anon cannot set it');
reset role;

rollback;
