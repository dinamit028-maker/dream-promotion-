-- "חשבוניות מהמייל" — migration 20261228009800 (invoices as a link, the document's identity, one invoice once) on a real Postgres
-- (tests/sql/run.sh). The database is put back to 9700's state first (no links table, no new columns, 9600/9700's functions),
-- rows of two businesses are written, 9800 runs over them (and again), and every row there before is the same.
-- Fixtures only, every value made up: e-mails at example.test, supplier tax ids 000000018 / 000000026 (six zeros, a valid
-- check digit), hosts under example.test / files.ezcount.co.il with made-up paths and tokens.
--   Business L1  owner OL1 (owner, full), editor EL1 (editor, full), viewer VL1 (viewer, full), cashier KL1 (register)
--   Business L2  owner OL2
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
  select b || '/2026-11/00000000-0000-4000-8000-' || lpad(n::text, 12, '0') || '.pdf' $$;
create or replace function pg_temp.summary(u uuid, b uuid) returns text[] language sql as $$
  select array_agg(format('%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s', month, coalesce(category, '-'), files, total_agorot, estimates, foreign_files,
                          hidden_files, no_file_messages, failed_messages, pending_files, review_files, duplicate_files)
                   order by month desc, category nulls last)
    from public.mail_invoice_summary_as(u, b) $$;
create or replace function pg_temp.md5_of(sig text) returns text language sql as $$
  select md5(replace(prosrc, E'\r', '')) from pg_proc where oid = to_regprocedure(sig) $$;
grant execute on function pg_temp.check(boolean, text), pg_temp.refused_with(text, text, text), pg_temp.as_(text, text), pg_temp.su(),
  pg_temp.h(text), pg_temp.p(text, int), pg_temp.summary(uuid, uuid), pg_temp.md5_of(text) to authenticated, service_role, anon;

-- the live order is 6000 → 6400 (calendar-access.check.sql runs 6000 again and keeps it): 6400 again (rolled back at the end)
\i supabase/migrations/20261105006400_agenda_access.sql

\set L1  '00000000-0000-0000-0000-00009800b001'
\set L2  '00000000-0000-0000-0000-00009800b002'
\set OL1 '00000000-0000-0000-0000-00009800a001'
\set EL1 '00000000-0000-0000-0000-00009800a002'
\set VL1 '00000000-0000-0000-0000-00009800a003'
\set KL1 '00000000-0000-0000-0000-00009800a004'
\set OL2 '00000000-0000-0000-0000-00009800a005'
\set M1  '00000000-0000-0000-0000-00009800c001'
\set M2  '00000000-0000-0000-0000-00009800c002'
\set M3  '00000000-0000-0000-0000-00009800c003'
\set M4  '00000000-0000-0000-0000-00009800c004'
\set M7  '00000000-0000-0000-0000-00009800c007'
\set FOLD '00000000-0000-0000-0000-00009800f000'
\set FA  '00000000-0000-0000-0000-00009800f00a'
\set FB  '00000000-0000-0000-0000-00009800f00b'
\set FC  '00000000-0000-0000-0000-00009800f00c'
\set FD  '00000000-0000-0000-0000-00009800f00d'
\set FE  '00000000-0000-0000-0000-00009800f00e'
\set FF  '00000000-0000-0000-0000-00009800f00f'
\set FG  '00000000-0000-0000-0000-00009800f010'
\set FH  '00000000-0000-0000-0000-00009800f011'
\set FX  '00000000-0000-0000-0000-00009800f012'
\set FY  '00000000-0000-0000-0000-00009800f013'
\set EZ  'https://files.ezcount.co.il/doc/000000-made-up?t=made-up-token-0001'

-- ======================================================================================================================
-- 0. back to 9700's state (as on the live database before 9800)
-- ======================================================================================================================
select pg_temp.check((select md5(replace(prosrc, E'\r', '')) from pg_proc where proname = 'mail_invoice_file_edit_as') is not null, 'edit_as there');
drop table public.mail_invoice_links;
drop function public.mail_invoice_link_register(uuid, text, text, text, text, text), public.mail_invoice_links_claim(int),
  public.mail_invoice_link_finish(uuid, text, text, uuid, timestamptz), public.mail_invoice_links_as(uuid, uuid, text),
  public.mail_invoice_link_retry_as(uuid, uuid, uuid), public.mail_invoice_links_guard(),
  public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text),
  public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text, text, text, text, bigint, bigint),
  public.mail_invoice_summary_as(uuid, uuid), public.mail_invoice_same_document(public.mail_invoice_files);
alter table public.mail_invoice_files drop constraint if exists mail_invoice_files_edited_fields_9800_check;
alter table public.mail_invoice_files drop constraint if exists mail_invoice_files_edited_fields_9900_check;   -- 9900 replaced 9800's
alter table public.mail_invoice_files add constraint mail_invoice_files_edited_fields_check
  check (edited_fields <@ array['category', 'supplier', 'doc_date', 'total_agorot', 'currency']::text[]);
alter table public.mail_invoice_files drop column source, drop column supplier_tax_id, drop column invoice_number, drop column doc_type,
  drop column amount_before_vat_agorot, drop column vat_agorot, drop column duplicate_of, drop column review_reason;
\i supabase/migrations/20261228009600_mail_invoices.sql
\i supabase/migrations/20261228009700_mail_invoices_utilities.sql
select pg_temp.check(pg_temp.md5_of('public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text)') = '364a6c97c6ef7dd43ae166e77c2c93ee'
  and pg_temp.md5_of('public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text)') = 'b76f3dc5cf581688c11e379595fa2ada'
  and pg_temp.md5_of('public.mail_invoice_file_edit_as(uuid, uuid, uuid, jsonb)') = '77c7ae72771353c1b43d5011fb5008ac'
  and pg_temp.md5_of('public.mail_invoice_summary_as(uuid, uuid)') = 'f3cf89276f7ccd058807e264b9f2cd55'
  and to_regclass('public.mail_invoice_links') is null,
  'before: 9700''s state (the md5 in 9800''s header)');

-- ---- the world and the rows before 9800 (as the superuser) ------------------------------------------------------------------
insert into auth.users (id, email) values
  (:'OL1', 'ol1@mail-l1.example.test'), (:'EL1', 'el1@mail-l1.example.test'), (:'VL1', 'vl1@mail-l1.example.test'),
  (:'KL1', 'kl1@mail-l1.example.test'), (:'OL2', 'ol2@mail-l2.example.test');
insert into public.businesses (id, name, slug) values (:'L1', 'Mail L1', 'mi-mail-l1'), (:'L2', 'Mail L2', 'mi-mail-l2');
insert into public.business_members (business_id, user_id, role, access) values
  (:'L1', :'OL1', 'owner', 'full'), (:'L1', :'EL1', 'editor', 'full'), (:'L1', :'VL1', 'viewer', 'full'),
  (:'L1', :'KL1', 'editor', 'register'), (:'L2', :'OL2', 'owner', 'full');
update public.profiles set current_business_id = :'L1' where id in (:'OL1', :'EL1', :'VL1', :'KL1');
update public.profiles set current_business_id = :'L2' where id = :'OL2';
insert into public.mail_invoice_messages (id, business_id, provider_email_id, status, received_at) values
  (:'M1', :'L1', 'l1-1', 'received', '2026-11-02 10:00 Asia/Jerusalem'),
  (:'M2', :'L1', 'l1-2', 'received', '2026-11-05 10:00 Asia/Jerusalem'),
  (:'M3', :'L1', 'l1-3', 'received', '2026-11-08 10:00 Asia/Jerusalem'),
  (:'M4', :'L1', 'l1-4', 'received', '2026-11-09 10:00 Asia/Jerusalem'),
  (:'M7', :'L2', 'l2-7', 'received', '2026-11-04 10:00 Asia/Jerusalem');
insert into public.mail_invoice_files (id, business_id, message_id, storage_path, content_type, size, sha256, month, category, supplier,
                                       doc_date, total_agorot, ai_status, edited_fields) values
  (:'FOLD', :'L1', :'M1', pg_temp.p(:'L1', 1), 'application/pdf', 10, pg_temp.h('old-1'), '2026-11', 'business', 'ספק ישן בדוי',
   '2026-11-01', 5000, 'done', array['supplier']),
  ('00000000-0000-0000-0000-00009800f0b0', :'L2', :'M7', pg_temp.p(:'L2', 2), 'application/pdf', 10, pg_temp.h('old-2'), '2026-11', null, null,
   null, null, 'pending', '{}');
create temp table l_before as
  select 'messages' t, to_jsonb(x) j from public.mail_invoice_messages x where x.business_id in (:'L1', :'L2')
  union all select 'files', to_jsonb(x) from public.mail_invoice_files x where x.business_id in (:'L1', :'L2');

-- ======================================================================================================================
-- 1. 9800 over the rows
-- ======================================================================================================================
\i supabase/migrations/20261228009800_mail_invoice_links.sql
create or replace function pg_temp.rows_now() returns table (t text, j jsonb) language sql as $$
  select 'messages', to_jsonb(x) from public.mail_invoice_messages x
   where x.business_id in ('00000000-0000-0000-0000-00009800b001', '00000000-0000-0000-0000-00009800b002')
  union all
  select 'files', to_jsonb(x) - array['source', 'supplier_tax_id', 'invoice_number', 'doc_type', 'amount_before_vat_agorot', 'vat_agorot',
                                      'duplicate_of', 'review_reason']
    from public.mail_invoice_files x where x.business_id in ('00000000-0000-0000-0000-00009800b001', '00000000-0000-0000-0000-00009800b002') $$;
select pg_temp.check((select count(*) from l_before) = 7 and (select count(*) from pg_temp.rows_now()) = 7
  and not exists (select t, j from l_before except all select t, j from pg_temp.rows_now())
  and (select bool_and(source = 'attachment' and supplier_tax_id is null and invoice_number is null and doc_type is null
                       and amount_before_vat_agorot is null and vat_agorot is null and duplicate_of is null and review_reason is null)
         from public.mail_invoice_files where business_id in (:'L1', :'L2')),
  'every row of L1 and L2 is the same; the new columns — ''attachment'' and null');
select pg_temp.check((select array_agg(k.conname order by k.conname) = array['mail_invoice_files_edited_fields_9800_check']::name[] and bool_and(k.convalidated)
  from pg_constraint k where k.conrelid = 'public.mail_invoice_files'::regclass and k.contype = 'c' and pg_get_constraintdef(k.oid) like '%edited_fields <@%'),
  'one check of edited_fields: 9800''s (validated over the rows there)');
select pg_temp.check((select count(*) from pg_proc where proname = 'mail_invoice_file_register' and pronamespace = 'public'::regnamespace) = 1
  and (select count(*) from pg_proc where proname = 'mail_invoice_file_ai_finish' and pronamespace = 'public'::regnamespace) = 1
  and (select count(*) from pg_proc where proname = 'mail_invoice_summary_as' and pronamespace = 'public'::regnamespace) = 1
  and to_regprocedure('public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text)') is not null
  and to_regprocedure('public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text, text, text, text, bigint, bigint)') is not null,
  'register / ai_finish / summary: one signature each (no overload)');
select pg_temp.check((select bool_and(has_function_privilege('service_role', f, 'execute') and not has_function_privilege('authenticated', f, 'execute')
                                      and not has_function_privilege('anon', f, 'execute'))
  from unnest(array['public.mail_invoice_link_register(uuid, text, text, text, text, text)', 'public.mail_invoice_links_claim(int)',
                    'public.mail_invoice_link_finish(uuid, text, text, uuid, timestamptz)', 'public.mail_invoice_links_as(uuid, uuid, text)',
                    'public.mail_invoice_link_retry_as(uuid, uuid, uuid)',
                    'public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text)',
                    'public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text, text, text, text, bigint, bigint)',
                    'public.mail_invoice_file_edit_as(uuid, uuid, uuid, jsonb)', 'public.mail_invoice_summary_as(uuid, uuid)']) f)
  and not has_function_privilege('service_role', 'public.mail_invoice_same_document(public.mail_invoice_files)', 'execute')
  and not exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and grantee = 'PUBLIC'
                    and routine_name in ('mail_invoice_link_register', 'mail_invoice_links_claim', 'mail_invoice_link_finish', 'mail_invoice_links_as',
                                         'mail_invoice_link_retry_as', 'mail_invoice_same_document')),
  'the server only (service role); the helper — nobody directly');
select pg_temp.check((select c.relrowsecurity from pg_class c where c.oid = 'public.mail_invoice_links'::regclass)
  and (select array_agg(policyname::text order by policyname) from pg_policies where schemaname = 'public' and tablename = 'mail_invoice_links')
      = array['mail_invoice_links_business_gate', 'mail_invoice_links_calendar_only', 'mail_invoice_links_cashier_none',
              'mail_invoice_links_finance_privacy', 'mail_invoice_links_viewer_delete', 'mail_invoice_links_viewer_insert',
              'mail_invoice_links_viewer_update', 'mail_invoice_links_whole_business']
  and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'mail_invoice_links' and permissive <> 'RESTRICTIVE')
  and not has_table_privilege('authenticated', 'public.mail_invoice_links', 'select')
  and not has_table_privilege('anon', 'public.mail_invoice_links', 'select')
  and not has_column_privilege('authenticated', 'public.mail_invoice_links', 'url', 'select')
  and has_table_privilege('service_role', 'public.mail_invoice_links', 'select'),
  'the links: RLS on, 8 restrictive policies (a second layer) and no permissive one, nothing for the browser');
select pg_temp.check(not exists (select 1 from pg_proc p, unnest(p.proargnames) a where p.proname = 'mail_invoice_links_as' and a = 'url'),
  'mail_invoice_links_as has no url column');
select pg_temp.check((select count(*) from pg_proc where proname = 'mail_invoice_link_register' and pronamespace = 'public'::regnamespace) = 1
  and (select count(*) from pg_proc where proname = 'mail_invoice_link_finish' and pronamespace = 'public'::regnamespace) = 1
  and to_regprocedure('public.mail_invoice_link_register(uuid, text, text, text, text)') is null
  and to_regprocedure('public.mail_invoice_link_finish(uuid, text, text, uuid)') is null
  and pg_get_function_result('public.mail_invoice_links_as(uuid, uuid, text)'::regprocedure) like '%next_try_at timestamp with time zone%',
  'link_register (+ reason) / link_finish (+ retry_at): one signature each; links_as with next_try_at');

-- ======================================================================================================================
-- 2. links: register (the server)
-- ======================================================================================================================
select pg_temp.as_(null, 'service_role');
select set_config('l.ez', public.mail_invoice_link_register(:'M2', :'EZ', 'files.ezcount.co.il', 'ezcount')::text, true);
select pg_temp.check((select r ->> 'status' = 'pending' and r ->> 'vendor' = 'ezcount' and r ->> 'host' = 'files.ezcount.co.il'
                         and (r ->> 'attempts')::int = 0 and (r ->> 'created')::boolean and not (r ? 'url')
  from (select current_setting('l.ez')::jsonb r) s), 'an EZcount link (the button in the mail): pending; the answer has no url');
select pg_temp.check((select r ->> 'id' = current_setting('l.ez')::jsonb ->> 'id' and not (r ->> 'created')::boolean
  from (select public.mail_invoice_link_register(:'M2', :'EZ', 'files.ezcount.co.il', 'ezcount') r) s),
  'the same link of the same mail again: its row (a retry of the webhook)');
select pg_temp.check((select count(*) from public.mail_invoice_links where message_id = :'M2') = 1, 'one row');
select pg_temp.check((select url_sha256 = pg_temp.h(:'EZ') and business_id = :'L1' from public.mail_invoice_links where id = (current_setting('l.ez')::jsonb ->> 'id')::uuid),
  'the url''s sha-256 made by the database; the mail''s business');
select pg_temp.refused_with(format('select public.mail_invoice_link_register(%L, %L, %L, %L)', :'M2', 'https://files.ezcount.co.il/x/1', 'evil.example.test', 'ezcount'),
  'the host is the url''s', 'a host that is not the url''s');
select pg_temp.refused_with(format('select public.mail_invoice_link_register(%L, %L, %L, %L)', :'M2', 'http://files.example.test/x.pdf', 'files.example.test', 'generic'),
  'https', 'not https');
select pg_temp.refused_with(format('select public.mail_invoice_link_register(%L, %L, %L, %L)', :'M2', 'https://user@files.example.test/x.pdf', 'files.example.test', 'generic'),
  'the host is the url''s', 'a user in the url (phishing): refused');
select pg_temp.refused_with(format('select public.mail_invoice_link_register(%L, %L, %L, %L)', :'M2', 'https://10.0.0.1/x.pdf', '10.0.0.1', 'generic'),
  'a host by name', 'an address, not a name');
select pg_temp.refused_with(format('select public.mail_invoice_link_register(%L, %L, %L, %L, %L)', :'M2', 'https://files.example.test/x.pdf', 'files.example.test', 'generic', 'downloaded'),
  'pending / blocked / needs_review', 'a new link is never "downloaded"');
select set_config('l.bad', public.mail_invoice_link_register(:'M2', 'https://login.phish.example.test/verify', 'login.phish.example.test', 'generic', 'blocked')::text, true);
select pg_temp.check((current_setting('l.bad')::jsonb ->> 'status') = 'blocked', 'a link the server did not trust: kept as blocked (shown, never downloaded)');
select set_config('l.b2', public.mail_invoice_link_register(:'M7', 'https://files.example.test/l2/inv.pdf?k=made-up', 'files.example.test', 'generic')::text, true);

-- ======================================================================================================================
-- 3. claim and finish (the timer)
-- ======================================================================================================================
select pg_temp.check((select array_agg(c.business_id::text || '|' || c.attempt || '|' || (c.url is not null) order by c.business_id)
                        = array[:'L1' || '|1|true', :'L2' || '|1|true']
  from public.mail_invoice_links_claim(5) c where c.business_id in (:'L1', :'L2')),
  'claim: one of each business (round-robin), the url for the server, attempt 1; never the blocked one');
select pg_temp.check(not exists (select 1 from public.mail_invoice_links_claim(5) c where c.business_id in (:'L1', :'L2')), 'leased: not handed out twice');
-- the EZcount PDF downloaded: its file (source link) and the link done
select set_config('l.fz', public.mail_invoice_file_register(:'M2', pg_temp.p(:'L1', 20), 'doc.pdf', 'application/pdf', 100, pg_temp.h('ez-pdf'), null, 'link')::text, true);
select pg_temp.check((select r ->> 'status' = 'stored' and (r ->> 'created')::boolean from (select current_setting('l.fz')::jsonb r) s)
  and (select source = 'link' from public.mail_invoice_files where id = (current_setting('l.fz')::jsonb ->> 'id')::uuid), 'the link''s file: stored, source link');
select pg_temp.refused_with(format('select public.mail_invoice_link_finish(%L, ''downloaded'', null, %L)', current_setting('l.ez')::jsonb ->> 'id',
  '00000000-0000-0000-0000-00009800f0b0'), 'not allowed', 'a link''s file of another business: refused');
select pg_temp.check((select r ->> 'status' = 'downloaded' and (r ->> 'changed')::boolean and r ->> 'file_id' = current_setting('l.fz')::jsonb ->> 'id'
  from (select public.mail_invoice_link_finish((current_setting('l.ez')::jsonb ->> 'id')::uuid, 'downloaded', null, (current_setting('l.fz')::jsonb ->> 'id')::uuid) r) s),
  'downloaded, with its file');
select pg_temp.check(not (public.mail_invoice_link_finish((current_setting('l.ez')::jsonb ->> 'id')::uuid, 'failed', 'download') ->> 'changed')::boolean,
  'a finished link is not finished again');
select pg_temp.check((public.mail_invoice_link_finish((current_setting('l.b2')::jsonb ->> 'id')::uuid, 'expired', 'gone_410') ->> 'status') = 'expired', 'L2''s link: expired');
select pg_temp.refused_with(format('select public.mail_invoice_link_finish(%L, ''downloaded'')', current_setting('l.b2')::jsonb ->> 'id'),
  'name the file', 'downloaded with no file: refused');
-- three attempts, then failed ('attempts')
select set_config('l.tries', public.mail_invoice_link_register(:'M4', 'https://files.example.test/slow/1.pdf', 'files.example.test', 'generic')::text, true);
select pg_temp.su();
create temp table l_tries (k int, attempt int);
grant all on l_tries to service_role;
do $$
declare k int; c record; me uuid := (current_setting('l.tries')::jsonb ->> 'id')::uuid;
begin
  for k in 1 .. 4 loop
    perform set_config('role', 'service_role', true);
    for c in select x.id, x.attempt from public.mail_invoice_links_claim(20) x where x.id = me loop
      insert into l_tries values (k, c.attempt);
    end loop;
    perform set_config('role', 'none', true);
    update public.mail_invoice_links set processing_until = now() - interval '1 second' where id = me and status = 'downloading';
  end loop;
  perform set_config('role', 'service_role', true);
  perform public.mail_invoice_links_claim(20);
  perform set_config('role', 'none', true);
end $$;
select pg_temp.check((select array_agg(k || ':' || attempt order by k) = array['1:1', '2:2', '3:3'] from l_tries)
  and (select status = 'failed' and reason = 'attempts' and processing_until is null from public.mail_invoice_links
        where id = (current_setting('l.tries')::jsonb ->> 'id')::uuid),
  'a link that never downloads: 3 attempts, then failed / attempts');

-- ======================================================================================================================
-- 4. the screen: links without the url; "ניסיון חוזר" — the same row
-- ======================================================================================================================
select pg_temp.as_(:'VL1');
select pg_temp.refused_with('select url from public.mail_invoice_links', 'permission denied', 'the signed-in browser never reads a link (the url)');
select pg_temp.refused_with(format('select * from public.mail_invoice_links_as(%L, %L)', :'VL1', :'L1'), 'permission denied', 'nor the screen''s function directly');
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select count(*) = 3 and bool_and(status in ('downloaded', 'blocked', 'failed')) from public.mail_invoice_links_as(:'VL1', :'L1')),
  'a viewer of L1 (through the server): L1''s three links');
select pg_temp.check((select count(*) = 1 from public.mail_invoice_links_as(:'VL1', :'L1', '2026-11') where message_id = :'M2' and status = 'downloaded')
  and not exists (select 1 from public.mail_invoice_links_as(:'VL1', :'L1', '2026-10')), 'by the received month');
select pg_temp.check((select count(*) = 1 and bool_and(status = 'expired') from public.mail_invoice_links_as(:'OL2', :'L2')), 'L2 sees L2''s only');
select pg_temp.refused_with(format('select * from public.mail_invoice_links_as(%L, %L)', :'KL1', :'L1'), 'not allowed', 'not a cashier');
select pg_temp.refused_with(format('select * from public.mail_invoice_links_as(%L, %L)', :'OL2', :'L1'), 'not allowed', 'not another business''s owner');
select pg_temp.refused_with(format('select public.mail_invoice_link_retry_as(%L, %L, %L)', :'VL1', :'L1', current_setting('l.tries')::jsonb ->> 'id'),
  'not allowed', 'retry: not a viewer');
select pg_temp.refused_with(format('select public.mail_invoice_link_retry_as(%L, %L, %L)', :'OL2', :'L2', current_setting('l.tries')::jsonb ->> 'id'),
  'not allowed', 'retry: another business''s link (through its own business)');
select pg_temp.check((select r ->> 'id' = current_setting('l.tries')::jsonb ->> 'id' and r ->> 'status' = 'pending' and (r ->> 'attempts')::int = 0
                         and (r ->> 'changed')::boolean and r ->> 'reason' is null
  from (select public.mail_invoice_link_retry_as(:'EL1', :'L1', (current_setting('l.tries')::jsonb ->> 'id')::uuid) r) s),
  'retry (an editor): the same link back to pending, attempts 0');
select pg_temp.check((select count(*) from public.mail_invoice_links where business_id = :'L1') = 3, 'no new row');
select pg_temp.check(not (public.mail_invoice_link_retry_as(:'OL1', :'L1', (current_setting('l.ez')::jsonb ->> 'id')::uuid) ->> 'changed')::boolean
  and not (public.mail_invoice_link_retry_as(:'OL1', :'L1', (current_setting('l.bad')::jsonb ->> 'id')::uuid) ->> 'changed')::boolean,
  'retry of a downloaded or a blocked link: nothing');
select pg_temp.check((public.mail_invoice_link_retry_as(:'OL2', :'L2', (current_setting('l.b2')::jsonb ->> 'id')::uuid) ->> 'status') = 'pending', 'an expired link: retried');

-- ======================================================================================================================
-- 5. one invoice once — the same bytes (attachment and link), the same document (another PDF of it)
-- ======================================================================================================================
-- FA: M3's attachment; the same bytes from M4's link → the business's file, nothing new
select pg_temp.check((public.mail_invoice_file_register(:'M3', pg_temp.p(:'L1', 30), 'inv.pdf', 'application/pdf', 100, pg_temp.h('nikesh-pdf')) ->> 'created')::boolean,
  'an attachment');
select set_config('l.dl', public.mail_invoice_link_register(:'M4', 'https://files.ezcount.co.il/doc/000000-made-up-2', 'files.ezcount.co.il', 'ezcount')::text, true);
select pg_temp.check((select r ->> 'status' = 'duplicate' and not (r ->> 'created')::boolean
  from (select public.mail_invoice_file_register(:'M4', pg_temp.p(:'L1', 31), 'doc.pdf', 'application/pdf', 100, pg_temp.h('nikesh-pdf'), null, 'link') r) s),
  'the same invoice by link (the same bytes): duplicate — the attachment''s file');
select pg_temp.check((public.mail_invoice_link_finish((current_setting('l.dl')::jsonb ->> 'id')::uuid, 'duplicate', null,
    public.mail_invoice_file_by_sha(:'L1', pg_temp.h('nikesh-pdf'))) ->> 'status') = 'duplicate'
  and (select count(*) from public.mail_invoice_files where business_id = :'L1' and sha256 = pg_temp.h('nikesh-pdf')) = 1,
  'the link: duplicate; one file');
-- the same document, other bytes: FA (attachment) and FB (link) — supplier tax id + type + number
select pg_temp.su();
insert into public.mail_invoice_files (id, business_id, message_id, storage_path, content_type, size, sha256, month, source, created_at) values
  (:'FA', :'L1', :'M3', pg_temp.p(:'L1', 40), 'application/pdf', 10, pg_temp.h('fa'), '2026-11', 'attachment', now() - interval '5 minutes'),
  (:'FB', :'L1', :'M4', pg_temp.p(:'L1', 41), 'application/pdf', 10, pg_temp.h('fb'), '2026-11', 'link', now() - interval '4 minutes'),
  (:'FC', :'L1', :'M3', pg_temp.p(:'L1', 42), 'application/pdf', 10, pg_temp.h('fc'), '2026-11', 'eml', now() - interval '3 minutes'),
  (:'FD', :'L1', :'M4', pg_temp.p(:'L1', 43), 'application/pdf', 10, pg_temp.h('fd'), '2026-11', 'link', now() - interval '2 minutes'),
  (:'FE', :'L1', :'M3', pg_temp.p(:'L1', 44), 'application/pdf', 10, pg_temp.h('fe'), '2026-11', 'attachment', now() - interval '90 seconds'),
  (:'FF', :'L1', :'M4', pg_temp.p(:'L1', 45), 'application/pdf', 10, pg_temp.h('ff'), '2026-11', 'link', now() - interval '80 seconds'),
  (:'FG', :'L2', :'M7', pg_temp.p(:'L2', 46), 'application/pdf', 10, pg_temp.h('fg'), '2026-11', 'attachment', now() - interval '70 seconds'),
  (:'FH', :'L1', :'M3', pg_temp.p(:'L1', 47), 'application/pdf', 10, pg_temp.h('fh'), '2026-11', 'attachment', now() - interval '60 seconds'),
  (:'FX', :'L1', :'M3', pg_temp.p(:'L1', 48), 'application/pdf', 10, pg_temp.h('fx'), '2026-11', 'attachment', now() - interval '50 seconds'),
  (:'FY', :'L1', :'M4', pg_temp.p(:'L1', 49), 'application/pdf', 10, pg_temp.h('fy'), '2026-11', 'link', now() - interval '40 seconds');
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select r ->> 'duplicate_of' is null and r ->> 'ai_status' = 'done'
  from (select public.mail_invoice_file_ai_finish(:'FA', 'done', 'קבוצה בדויה בע"מ', '2026-12-25', 11800, 'ILS', 'business', null,
                                                 '000-000-018', '1518979', 'tax_invoice_receipt', 10000, 1800) r) s),
  'FA read: an original');
select pg_temp.check((select supplier_tax_id = '000000018' and invoice_number = '1518979' and doc_type = 'tax_invoice_receipt'
                         and amount_before_vat_agorot = 10000 and vat_agorot = 1800 and total_agorot = 11800 and month = '2026-12'
                         and review_reason is null from public.mail_invoice_files where id = :'FA'),
  'the identity read (tax id — digits only); the month — the invoice''s date');
select pg_temp.check((public.mail_invoice_file_ai_finish(:'FB', 'done', 'קבוצה בדויה', '2026-12-25', 11800, 'ILS', 'business', null,
                                                         '000000018', '1518979', 'tax_invoice_receipt', 10000, 1800) ->> 'duplicate_of') = :'FA',
  'FB (the same invoice by link, another PDF): a duplicate of FA');
select pg_temp.check((public.mail_invoice_file_ai_finish(:'FC', 'done', 'מאפייה בדויה בע״מ', '2026-11-10', 2500, 'ILS', 'business', null,
                                                         null, 'A-77', 'receipt') ->> 'duplicate_of') is null, 'FC (no tax id): an original');
select pg_temp.check((public.mail_invoice_file_ai_finish(:'FD', 'done', 'מאפייה בדויה בע"מ', '2026-11-10', 2500, 'ILS', 'business', null,
                                                         null, '00A-77', 'receipt') ->> 'duplicate_of') = :'FC',
  'FD (no tax id): the same supplier, number, date and total — a duplicate of FC');
-- answers out of order: FF (newer) read first, then FE (older) — FF becomes the duplicate
select pg_temp.check((public.mail_invoice_file_ai_finish(:'FF', 'done', 'ספק ב', '2026-11-12', 900, 'ILS', 'other', null, '000000026', 'Z-1', 'invoice') ->> 'duplicate_of') is null, 'FF first: original');
select pg_temp.check((public.mail_invoice_file_ai_finish(:'FE', 'done', 'ספק ב', '2026-11-12', 900, 'ILS', 'other', null, '000000026', 'Z-1', 'invoice') ->> 'duplicate_of') is null,
  'then FE (older): an original');
select pg_temp.check((select duplicate_of = :'FE' from public.mail_invoice_files where id = :'FF'), '… and FF is now the duplicate of FE');
select pg_temp.check((public.mail_invoice_file_ai_finish(:'FG', 'done', 'קבוצה בדויה בע"מ', '2026-12-25', 11800, 'ILS', 'business', null,
                                                         '000000018', '1518979', 'tax_invoice_receipt') ->> 'duplicate_of') is null,
  'L2 with the same invoice: its own (never across businesses)');
select pg_temp.check((public.mail_invoice_file_ai_finish(:'FH', 'done', 'קבוצה בדויה', '2026-12-25', 11800, 'ILS', 'business', null,
                                                         '000000018', '1518979', 'credit_note') ->> 'duplicate_of') is null, 'another type (a credit note): not the same');
-- the date out of range: review, the month stays the received month
select pg_temp.check((select r ->> 'review_reason' = 'doc_date_out_of_range' and r ->> 'duplicate_of' is null
  from (select public.mail_invoice_file_ai_finish(:'FX', 'done', 'ספק ישן', '2013-05-01', 300, 'ILS', 'other') r) s),
  'a date before 2015: to review');
select pg_temp.check((select doc_date is null and month = '2026-11' and review_reason = 'doc_date_out_of_range' from public.mail_invoice_files where id = :'FX'),
  '… the date not kept, the received month');
select public.mail_invoice_file_ai_finish(:'FY', 'done', 'ספק עתידי', (public.il_today() + 400)::date, 300, 'ILS', 'other');
select pg_temp.check((select review_reason = 'doc_date_out_of_range' and doc_date is null and month = '2026-11' from public.mail_invoice_files
   where id = :'FY'), 'more than a year ahead: to review');
-- the summary: duplicates out of the files and the total, counted apart; the reviews (files + links)
-- month|category|files|total|estimates|foreign|hidden|no_file|failed|pending|review|duplicates
select pg_temp.check(pg_temp.summary(:'OL1', :'L1') = array[
    '2026-12|business|2|23600|2|0|0|0|0|0|0|1',   -- FA and FH (the credit note); FB — its duplicate — only in duplicate_files
    '2026-11|business|2|7500|2|0|0|0|0|0|3|2',    -- the old file (before 9800) and FC; FD — FC's duplicate
    '2026-11|other|3|1500|3|0|0|0|0|0|3|2',       -- FE, FX, FY; FF — FE's duplicate
    '2026-11|-|2|0|0|0|0|0|0|2|3|2'],             -- the link's PDF and the attachment, not read yet; review: FX, FY, the blocked link
  'the summary: duplicates out of files / total / estimates, counted apart; review_files — files and links');
select pg_temp.su();
create temp table l_sum as select * from public.mail_invoice_summary_as(:'OL1', :'L1');
select pg_temp.check((select sum(files) filter (where month = '2026-12') = 2 and sum(total_agorot) filter (where month = '2026-12') = 23600
                         and max(duplicate_files) filter (where month = '2026-12') = 1 from l_sum),
  'December: FA and FH (the credit note) — FB (the duplicate) out of the files and the total, one duplicate');
select pg_temp.check((select max(duplicate_files) = 2 and max(review_files) = 3 from l_sum where month = '2026-11'),
  'November: FD and FF duplicates; to review — FX, FY and the blocked link (the failed one was retried)');
select pg_temp.check((select files from l_sum where month = '2026-11' and category = 'other') = 3
  and (select total_agorot from l_sum where month = '2026-11' and category = 'other') = 1500,
  'November, other: FE, FX, FY — FF (its duplicate) left out');

-- ======================================================================================================================
-- 5b. the business's own document (its invoicing software mails it a copy of an invoice it issued to a customer)
-- ======================================================================================================================
select pg_temp.su();
insert into public.register_settings (user_id, business_id, dealer_number, company_number) values (:'OL1', :'L1', '000000034', '');
insert into public.mail_invoice_files (id, business_id, message_id, storage_path, content_type, size, sha256, month, created_at) values
  ('00000000-0000-0000-0000-00009800f030', :'L1', :'M3', pg_temp.p(:'L1', 60), 'application/pdf', 10, pg_temp.h('own-1'), '2026-11', now() - interval '30 seconds'),
  ('00000000-0000-0000-0000-00009800f031', :'L1', :'M4', pg_temp.p(:'L1', 61), 'application/pdf', 10, pg_temp.h('own-2'), '2026-11', now() - interval '20 seconds'),
  ('00000000-0000-0000-0000-00009800f032', :'L2', :'M7', pg_temp.p(:'L2', 62), 'application/pdf', 10, pg_temp.h('own-3'), '2026-11', now() - interval '10 seconds');
create temp table l_sum0 as select * from public.mail_invoice_summary_as(:'OL1', :'L1');
create temp table l_sum0b as select * from public.mail_invoice_summary_as(:'OL2', :'L2');
select pg_temp.as_(null, 'service_role');
select pg_temp.check((public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009800f030', 'done', 'Mail L1', '2026-11-20', 4000, 'ILS', 'business', null,
                                                         '000-000-034', 'C-500', 'tax_invoice') ->> 'review_reason') = 'own_document',
  'L1''s own tax id as the "supplier": own_document');
select pg_temp.check((public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009800f031', 'done', 'Mail L1', '2026-11-20', 4000, 'ILS', 'business', null,
                                                         '000000034', 'C-500', 'tax_invoice') ->> 'duplicate_of') is null,
  'a second copy of it: not a duplicate of an own document (own_document too)');
select pg_temp.check((public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009800f032', 'done', 'Mail L1', '2026-11-20', 4000, 'ILS', 'business', null,
                                                         '000000034', 'C-500', 'tax_invoice') ->> 'review_reason') is null,
  'L2 with L1 as its supplier (the same tax id): a normal invoice of L2');
select pg_temp.su();
select pg_temp.check((select bool_and(review_reason = 'own_document') and count(*) = 2 from public.mail_invoice_files
   where id in ('00000000-0000-0000-0000-00009800f030', '00000000-0000-0000-0000-00009800f031')), 'both copies: own_document');
select pg_temp.check((select files from public.mail_invoice_summary_as(:'OL1', :'L1') where month = '2026-11' and category = 'business')
    = (select files from l_sum0 where month = '2026-11' and category = 'business')
  and (select total_agorot from public.mail_invoice_summary_as(:'OL1', :'L1') where month = '2026-11' and category = 'business')
    = (select total_agorot from l_sum0 where month = '2026-11' and category = 'business')
  and (select max(review_files) from public.mail_invoice_summary_as(:'OL1', :'L1') where month = '2026-11')
    = (select max(review_files) from l_sum0 where month = '2026-11') + 2,
  'L1''s summary: own documents out of files and the total, in review_files');
select pg_temp.check((select files = 1 and total_agorot = 4000 from public.mail_invoice_summary_as(:'OL2', :'L2') where month = '2026-11' and category = 'business')
  and not exists (select 1 from l_sum0b where month = '2026-11' and category = 'business'),
  'L2''s summary: counted as an expense');
select pg_temp.as_(null, 'service_role');
select pg_temp.check((public.mail_invoice_file_edit_as(:'OL1', :'L1', '00000000-0000-0000-0000-00009800f030', '{"reviewed": true}') ->> 'review_reason') is null,
  'a person: "נבדק"');
select pg_temp.su();
select pg_temp.check((select files from public.mail_invoice_summary_as(:'OL1', :'L1') where month = '2026-11' and category = 'business')
    = (select files from l_sum0 where month = '2026-11' and category = 'business') + 1
  and (select total_agorot from public.mail_invoice_summary_as(:'OL1', :'L1') where month = '2026-11' and category = 'business')
    = (select total_agorot from l_sum0 where month = '2026-11' and category = 'business') + 4000,
  'reviewed: counted (the other copy still to review)');

-- ======================================================================================================================
-- 6. a person: the new values, "not a duplicate", reviewed
-- ======================================================================================================================
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select r ->> 'duplicate_of' is null and (r -> 'edited_fields') ? 'duplicate_of'
  from (select public.mail_invoice_file_edit_as(:'EL1', :'L1', :'FB', '{"duplicate_of": null}') r) s), '"לא כפילות": FB counted again, kept apart');
select pg_temp.check((public.mail_invoice_file_edit_as(:'EL1', :'L1', :'FB', '{"duplicate_of": "00000000-0000-0000-0000-00009800f00a"}') ->> 'duplicate_of') = :'FA',
  'a person marks it a duplicate of FA again');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"duplicate_of": "%s"}'')', :'EL1', :'L1', :'FB', :'FG'),
  'a visible original of this business', 'a duplicate of another business''s file: refused');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"duplicate_of": "%s"}'')', :'EL1', :'L1', :'FA', :'FA'),
  'a visible original of this business', 'a duplicate of itself: refused');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"duplicate_of": "%s"}'')', :'EL1', :'L1', :'FA', :'FC'),
  'other files are duplicates of this one', 'an original with duplicates is not made a duplicate (never a chain)');
select pg_temp.check((select r ->> 'supplier_tax_id' = '000000026' and r ->> 'invoice_number' = 'X-9' and r ->> 'doc_type' = 'invoice'
                         and (r ->> 'amount_before_vat_agorot')::bigint = 254 and (r ->> 'vat_agorot')::bigint = 46 and r ->> 'review_reason' is null
                         and (r -> 'edited_fields') @> '["supplier_tax_id", "invoice_number", "doc_type", "amount_before_vat_agorot", "vat_agorot"]'::jsonb
  from (select public.mail_invoice_file_edit_as(:'EL1', :'L1', :'FX', '{"supplier_tax_id": "000-000-026", "invoice_number": " X-9 ", "doc_type": "invoice",
          "amount_before_vat_agorot": 254, "vat_agorot": 46, "reviewed": true}') r) s),
  'an editor sets the identity; "נבדק" clears the review');
select pg_temp.check((select r ->> 'review_reason' is null and r ->> 'month' = '2026-10'
  from (select public.mail_invoice_file_edit_as(:'EL1', :'L1', :'FY', '{"doc_date": "2026-10-20"}') r) s), 'a person''s date: no review, the month moves');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"supplier_tax_id": "12345"}'')', :'EL1', :'L1', :'FX'),
  '9 digits', 'a tax id that is not 9 digits');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"doc_type": "bill"}'')', :'EL1', :'L1', :'FX'),
  'doc_type is', 'a doc type not on the list');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"vat_agorot": 1.5}'')', :'EL1', :'L1', :'FX'),
  'whole agorot', 'VAT in whole agorot');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"invoice_number": "1"}'')', :'VL1', :'L1', :'FX'),
  'not allowed', 'a viewer edits nothing');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"invoice_number": "1"}'')', :'OL2', :'L2', :'FX'),
  'not allowed', 'another business''s file: refused');
-- what a person set, the AI keeps: a file read later with the person's number
select pg_temp.su();
insert into public.mail_invoice_files (id, business_id, message_id, storage_path, content_type, size, sha256, month)
values ('00000000-0000-0000-0000-00009800f020', :'L1', :'M3', pg_temp.p(:'L1', 50), 'application/pdf', 10, pg_temp.h('fz'), '2026-11');
select pg_temp.as_(null, 'service_role');
select public.mail_invoice_file_edit_as(:'OL1', :'L1', '00000000-0000-0000-0000-00009800f020', '{"invoice_number": "PERSON-1", "doc_type": "receipt"}');
select public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009800f020', 'done', 'ספק', '2026-11-11', 100, 'ILS', 'other', null,
  '000000018', 'AI-2', 'tax_invoice', 80, 20);
select pg_temp.check((select invoice_number = 'PERSON-1' and doc_type = 'receipt' and supplier_tax_id = '000000018' and amount_before_vat_agorot = 80
  from public.mail_invoice_files where id = '00000000-0000-0000-0000-00009800f020'), 'the AI never over the person''s number or type');

-- ======================================================================================================================
-- 6b. "not ready yet" (EZcount's PDF may answer 404 at first): back to the queue, the attempt not counted — 12 times, 24 hours;
--     the reason the server gives at register
-- ======================================================================================================================
select pg_temp.as_(null, 'service_role');
select set_config('l.r1', public.mail_invoice_link_register(:'M4', 'https://files.ezcount.co.il/doc/000000-made-up-r1', 'files.ezcount.co.il',
  'ezcount', 'needs_review', E'  not from\tthe sender\n')::text, true);
select pg_temp.check((select r ->> 'reason' = 'not from the sender' and (r ->> 'created')::boolean from (select current_setting('l.r1')::jsonb r) s)
  and (select reason = 'not from the sender' and status = 'needs_review' from public.mail_invoice_links where id = (current_setting('l.r1')::jsonb ->> 'id')::uuid),
  'register: the reason kept (cleaned)');
select pg_temp.check((select r ->> 'reason' = 'not from the sender' and not (r ->> 'created')::boolean
  from (select public.mail_invoice_link_register(:'M4', 'https://files.ezcount.co.il/doc/000000-made-up-r1', 'files.ezcount.co.il', 'ezcount',
        'pending', 'another') r) s), 'register again: its row as it is (the first reason)');
select pg_temp.check((select length(r ->> 'reason') = 200 from (select public.mail_invoice_link_register(:'M4', 'https://files.example.test/long/1.pdf',
  'files.example.test', 'generic', 'blocked', repeat('א', 300)) r) s), 'a reason: at most 200 characters');
select pg_temp.check((select r ->> 'reason' is null from (select public.mail_invoice_link_register(:'M4', 'https://files.example.test/long/2.pdf',
  'files.example.test', 'generic', 'pending', '   ') r) s), 'an empty reason: none');
-- the not-ready link
select set_config('l.nr', public.mail_invoice_link_register(:'M4', 'https://files.ezcount.co.il/doc/000000-made-up-nr', 'files.ezcount.co.il', 'ezcount')::text, true);
select pg_temp.check((select attempt = 1 from public.mail_invoice_links_claim(20) where id = (current_setting('l.nr')::jsonb ->> 'id')::uuid),
  'not ready: claimed, attempt 1');
select pg_temp.refused_with(format('select public.mail_invoice_link_finish(%L, ''failed'', ''x'', null, now())', current_setting('l.nr')::jsonb ->> 'id'),
  'pending only', 'a retry time with another status: refused');
select set_config('l.nr1', public.mail_invoice_link_finish((current_setting('l.nr')::jsonb ->> 'id')::uuid, 'pending', 'not_ready', null,
  now() + interval '5 minutes')::text, true);
select pg_temp.check((select r ->> 'status' = 'pending' and (r ->> 'attempts')::int = 0 and (r ->> 'not_ready_count')::int = 1
                         and (r ->> 'not_ready')::boolean and (r ->> 'changed')::boolean and (r ->> 'next_try_at')::timestamptz = now() + interval '5 minutes'
  from (select current_setting('l.nr1')::jsonb r) s), 'not ready: pending, the attempt given back (0), next try in 5 minutes');
select pg_temp.check(not exists (select 1 from public.mail_invoice_links_claim(20) where id = (current_setting('l.nr')::jsonb ->> 'id')::uuid),
  'not handed out before its next try');
select pg_temp.check((select next_try_at = now() + interval '5 minutes' and status = 'pending' from public.mail_invoice_links_as(:'VL1', :'L1')
                       where id = (current_setting('l.nr')::jsonb ->> 'id')::uuid), 'the screen: when it is tried again (no url)');
-- 11 more not-ready returns (12 in all), then the 13th counts
select pg_temp.su();
create temp table l_nr (k int, attempt int, j jsonb);
grant all on l_nr to service_role;
do $$
declare k int; c record; me uuid := (current_setting('l.nr')::jsonb ->> 'id')::uuid;
begin
  for k in 2 .. 13 loop
    perform set_config('role', 'none', true);
    update public.mail_invoice_links set next_try_at = now() - interval '1 second' where id = me;
    perform set_config('role', 'service_role', true);
    for c in select x.id, x.attempt from public.mail_invoice_links_claim(20) x where x.id = me loop
      insert into l_nr values (k, c.attempt, public.mail_invoice_link_finish(me, 'pending', 'not_ready', null, now() + interval '1 day'));
    end loop;
  end loop;
  perform set_config('role', 'none', true);
end $$;
select pg_temp.check((select count(*) = 12 and bool_and(attempt = 1) from l_nr)
  and (select bool_and((j ->> 'not_ready')::boolean and (j ->> 'attempts')::int = 0) from l_nr where k <= 12)
  and (select (j ->> 'not_ready_count')::int = 12 from l_nr where k = 12),
  'not ready 12 times: every claim attempt 1, never counted');
select pg_temp.check((select not (j ->> 'not_ready')::boolean and (j ->> 'attempts')::int = 1 and (j ->> 'not_ready_count')::int = 12
                         and j ->> 'status' = 'pending' and (j ->> 'next_try_at')::timestamptz = now() + interval '6 hours'
  from l_nr where k = 13), 'the 13th: counted (attempts 1), still later — at most 6 hours ahead');
select pg_temp.check((select (j ->> 'next_try_at')::timestamptz = now() + interval '6 hours' from l_nr where k = 2),
  'a far retry time: at most 6 hours ahead');
-- a link older than 24 hours: a "not ready" counts
select pg_temp.as_(null, 'service_role');
select set_config('l.old', public.mail_invoice_link_register(:'M4', 'https://files.ezcount.co.il/doc/000000-made-up-old', 'files.ezcount.co.il', 'ezcount')::text, true);
select pg_temp.su();
set local session_replication_role = replica;
update public.mail_invoice_links set created_at = now() - interval '25 hours' where id = (current_setting('l.old')::jsonb ->> 'id')::uuid;
set local session_replication_role = origin;
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select attempt = 1 from public.mail_invoice_links_claim(20) where id = (current_setting('l.old')::jsonb ->> 'id')::uuid), 'old: claimed');
select set_config('l.old1', public.mail_invoice_link_finish((current_setting('l.old')::jsonb ->> 'id')::uuid, 'pending', null, null,
  now() + interval '3 minutes')::text, true);
select pg_temp.check((select not (r ->> 'not_ready')::boolean and (r ->> 'attempts')::int = 1 and (r ->> 'not_ready_count')::int = 0
                         and (r ->> 'next_try_at')::timestamptz = now() + interval '3 minutes'
  from (select current_setting('l.old1')::jsonb r) s), 'after 24 hours: counted (attempts 1), the time kept');
-- a pending with its third counted attempt: failed / attempts (never left pending for nobody)
select pg_temp.su();
update public.mail_invoice_links set next_try_at = null where id = (current_setting('l.old')::jsonb ->> 'id')::uuid;
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select attempt = 2 from public.mail_invoice_links_claim(20) where id = (current_setting('l.old')::jsonb ->> 'id')::uuid), 'old: attempt 2');
select pg_temp.check((public.mail_invoice_link_finish((current_setting('l.old')::jsonb ->> 'id')::uuid, 'pending') ->> 'status') = 'pending', 'pending (counted)');
select pg_temp.check((select attempt = 3 from public.mail_invoice_links_claim(20) where id = (current_setting('l.old')::jsonb ->> 'id')::uuid), 'old: attempt 3');
select set_config('l.old3', public.mail_invoice_link_finish((current_setting('l.old')::jsonb ->> 'id')::uuid, 'pending', null, null, now() + interval '1 minute')::text, true);
select pg_temp.check((select r ->> 'status' = 'failed' and r ->> 'reason' = 'attempts' and (r ->> 'attempts')::int = 3 and r ->> 'next_try_at' is null
  from (select current_setting('l.old3')::jsonb r) s), 'the third counted: failed / attempts');
-- ניסיון חוזר: from 0 again, no time, no count
select pg_temp.check((select (r ->> 'changed')::boolean from (select public.mail_invoice_link_retry_as(:'OL1', :'L1', (current_setting('l.old')::jsonb ->> 'id')::uuid) r) s),
  'retry: changed');
select pg_temp.check((select status = 'pending' and attempts = 0 and next_try_at is null and not_ready_count = 0 and reason is null
         from public.mail_invoice_links where id = (current_setting('l.old')::jsonb ->> 'id')::uuid),
  'retry: pending, attempts 0, next_try_at none, not-ready count 0');
-- the 24-hour limit on a not-ready time: never after the link's first 24 hours
select pg_temp.su();
set local session_replication_role = replica;
update public.mail_invoice_links set created_at = now() - interval '23 hours', attempts = 0, not_ready_count = 0, next_try_at = null
 where id = (current_setting('l.old')::jsonb ->> 'id')::uuid;
set local session_replication_role = origin;
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select attempt = 1 from public.mail_invoice_links_claim(20) where id = (current_setting('l.old')::jsonb ->> 'id')::uuid), 'old (23 hours): claimed');
select pg_temp.check((select (r ->> 'not_ready')::boolean and (r ->> 'attempts')::int = 0
                         and (r ->> 'next_try_at')::timestamptz = now() + interval '1 hour'
  from (select public.mail_invoice_link_finish((current_setting('l.old')::jsonb ->> 'id')::uuid, 'pending', 'not_ready', null, now() + interval '3 hours') r) s),
  'within 24 hours: not counted, but the next try never after the first 24 hours');

-- ======================================================================================================================
-- 6c. the same tax id + type + number, but another total AND another date — not the same invoice (a chain's branches, a
--     new year); hiding an original — its duplicate counts; showing it again — a duplicate again
-- ======================================================================================================================
select pg_temp.su();
insert into public.mail_invoice_files (id, business_id, message_id, storage_path, content_type, size, sha256, month, created_at) values
  ('00000000-0000-0000-0000-00009800f040', :'L1', :'M3', pg_temp.p(:'L1', 70), 'application/pdf', 10, pg_temp.h('br-1'), '2026-11', now() - interval '28 seconds'),
  ('00000000-0000-0000-0000-00009800f041', :'L1', :'M3', pg_temp.p(:'L1', 71), 'application/pdf', 10, pg_temp.h('br-2'), '2026-11', now() - interval '27 seconds'),
  ('00000000-0000-0000-0000-00009800f042', :'L1', :'M4', pg_temp.p(:'L1', 72), 'application/pdf', 10, pg_temp.h('br-3'), '2026-11', now() - interval '26 seconds'),
  ('00000000-0000-0000-0000-00009800f043', :'L1', :'M4', pg_temp.p(:'L1', 73), 'application/pdf', 10, pg_temp.h('br-4'), '2026-11', now() - interval '25 seconds');
select pg_temp.as_(null, 'service_role');
select pg_temp.check((public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009800f040', 'done', 'רשת בדויה', '2026-11-03', 5000, 'ILS', 'other', null,
  '000000018', 'BR-5', 'tax_invoice') ->> 'duplicate_of') is null, 'BR-5 (branch A): an original');
select pg_temp.check((public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009800f041', 'done', 'רשת בדויה', '2026-10-03', 7000, 'ILS', 'other', null,
  '000000018', 'BR-5', 'tax_invoice') ->> 'duplicate_of') is null,
  'the same tax id + type + number, another total and another date: not a duplicate');
select pg_temp.check((public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009800f042', 'done', 'רשת בדויה', '2026-11-04', 5000, 'ILS', 'other', null,
  '000000018', 'BR-5', 'tax_invoice') ->> 'duplicate_of') = '00000000-0000-0000-0000-00009800f040', '… the same total (another date): a duplicate');
select pg_temp.check((public.mail_invoice_file_ai_finish('00000000-0000-0000-0000-00009800f043', 'done', 'רשת בדויה', '2026-11-03', 9000, 'ILS', 'other', null,
  '000000018', 'BR-5', 'tax_invoice') ->> 'duplicate_of') = '00000000-0000-0000-0000-00009800f040', '… the same date (another total): a duplicate');
select pg_temp.su();
create temp table l_hide0 as select sum(f)::int f, sum(h)::int h, sum(d)::int d from (  -- hidden / duplicates: per month (on each row of it)
  select month, sum(files) f, max(hidden_files) h, max(duplicate_files) d from public.mail_invoice_summary_as(:'OL1', :'L1') group by month) x;
select pg_temp.as_(null, 'service_role');
select public.mail_invoice_file_edit_as(:'OL1', :'L1', '00000000-0000-0000-0000-00009800f040', '{"hidden": true}');
select pg_temp.check((select duplicate_of is null from public.mail_invoice_files where id = '00000000-0000-0000-0000-00009800f042')
  and (select duplicate_of = '00000000-0000-0000-0000-00009800f042' from public.mail_invoice_files where id = '00000000-0000-0000-0000-00009800f043')
  and not exists (select 1 from public.mail_invoice_files where duplicate_of = '00000000-0000-0000-0000-00009800f040'),
  'the original hidden: its oldest duplicate the original, the other its duplicate');
select pg_temp.su();
create temp table l_hide1 as select sum(f)::int f, sum(h)::int h, sum(d)::int d from (  -- hidden / duplicates: per month (on each row of it)
  select month, sum(files) f, max(hidden_files) h, max(duplicate_files) d from public.mail_invoice_summary_as(:'OL1', :'L1') group by month) x;
select pg_temp.check((select l_hide1.f = l_hide0.f and l_hide1.h = l_hide0.h + 1 and l_hide1.d = l_hide0.d - 1 from l_hide0, l_hide1),
  'the summary: the invoice still counted once (a duplicate counts instead of the hidden one)');
select pg_temp.as_(null, 'service_role');
select pg_temp.check((public.mail_invoice_file_edit_as(:'OL1', :'L1', '00000000-0000-0000-0000-00009800f040', '{"hidden": false}') ->> 'duplicate_of')
  = '00000000-0000-0000-0000-00009800f042', 'shown again: a duplicate of the counted one');
select pg_temp.su();
create temp table l_hide2 as select sum(f)::int f, sum(h)::int h, sum(d)::int d from (  -- hidden / duplicates: per month (on each row of it)
  select month, sum(files) f, max(hidden_files) h, max(duplicate_files) d from public.mail_invoice_summary_as(:'OL1', :'L1') group by month) x;
select pg_temp.check((select l_hide2.f = l_hide0.f and l_hide2.h = l_hide0.h and l_hide2.d = l_hide0.d from l_hide0, l_hide2),
  'the summary: as before the hiding');
select pg_temp.check((select bool_and(business_id = :'L1') from public.mail_invoice_files where invoice_number = 'BR-5')
  and (select duplicate_of is null from public.mail_invoice_files where id = '00000000-0000-0000-0000-00009800f041'),
  'the other branch''s BR-5 untouched');

-- ======================================================================================================================
-- 7. 9800 again: nothing changes
-- ======================================================================================================================
select pg_temp.su();
create temp table l_again as
  select 'files' t, to_jsonb(x) j from public.mail_invoice_files x where x.business_id in (:'L1', :'L2')
  union all select 'links', to_jsonb(x) from public.mail_invoice_links x where x.business_id in (:'L1', :'L2')
  union all select 'messages', to_jsonb(x) from public.mail_invoice_messages x where x.business_id in (:'L1', :'L2');
\i supabase/migrations/20261228009800_mail_invoice_links.sql
select pg_temp.check(not exists (select t, j from l_again except all (
    select 'files', to_jsonb(x) from public.mail_invoice_files x where x.business_id in (:'L1', :'L2')
    union all select 'links', to_jsonb(x) from public.mail_invoice_links x where x.business_id in (:'L1', :'L2')
    union all select 'messages', to_jsonb(x) from public.mail_invoice_messages x where x.business_id in (:'L1', :'L2')))
  and (select count(*) from l_again) = (select count(*) from public.mail_invoice_files where business_id in (:'L1', :'L2'))
       + (select count(*) from public.mail_invoice_links where business_id in (:'L1', :'L2'))
       + (select count(*) from public.mail_invoice_messages where business_id in (:'L1', :'L2')),
  'run again: every row is the same');
select pg_temp.check((select count(*) from pg_proc where proname in ('mail_invoice_file_register', 'mail_invoice_file_ai_finish', 'mail_invoice_summary_as',
        'mail_invoice_file_edit_as', 'mail_invoice_link_register', 'mail_invoice_links_claim', 'mail_invoice_link_finish', 'mail_invoice_links_as',
        'mail_invoice_link_retry_as', 'mail_invoice_same_document') and pronamespace = 'public'::regnamespace) = 10
  and (select count(*) from pg_constraint k where k.conrelid = 'public.mail_invoice_files'::regclass and pg_get_constraintdef(k.oid) like '%edited_fields <@%') = 1
  and (select array_agg(policyname::text order by policyname) from pg_policies where schemaname = 'public' and tablename = 'mail_invoice_links')
      = array['mail_invoice_links_business_gate', 'mail_invoice_links_calendar_only', 'mail_invoice_links_cashier_none',
              'mail_invoice_links_finance_privacy', 'mail_invoice_links_viewer_delete', 'mail_invoice_links_viewer_insert',
              'mail_invoice_links_viewer_update', 'mail_invoice_links_whole_business']
  and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'mail_invoice_links' and permissive <> 'RESTRICTIVE')
  and has_function_privilege('service_role', 'public.mail_invoice_summary_as(uuid, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.mail_invoice_summary_as(uuid, uuid)', 'execute'),
  'run again: one of each function, one check, the same 8 restrictive policies, the same grants');

rollback;
