-- "חשבוניות מהמייל" — the forwarded-invoices archive (migration 20261228009600) on a real Postgres (tests/sql/run.sh).
-- Tried as the server (service_role — the only role with the functions), the signed-in roles (read only, money readers only)
-- and the superuser (builds the world, and the rows that were there before the migration ran a second time).
-- Fixtures only, every value made up (e-mails at example.test, no phone, no number of a real person or company):
--   Business A  owner OA (owner, full), editor ED (editor, full), viewer VA (viewer, full), cashier KA (register),
--               calendar CAL (calendar), agenda AG (agenda), editor LOC (full, limited to A's main location)
--   Business B  owner OB          Business C  owner OC (the monthly files limit)
--   SA — a super admin, not a member: with an open finance access to A only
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
grant execute on function pg_temp.check(boolean, text), pg_temp.refused_with(text, text, text), pg_temp.as_(text, text), pg_temp.su(),
  pg_temp.h(text) to authenticated, service_role, anon;

-- calendar-access.check.sql (which runs before this file) runs 6000 again and keeps it — that brings back 6000's
-- calendar_member() / my_access(), without 'agenda'. The live order is 6000 → 6400: run 6400 again here (rolled back at the end).
\i supabase/migrations/20261105006400_agenda_access.sql

\set A   '00000000-0000-0000-0000-00009600b001'
\set B   '00000000-0000-0000-0000-00009600b002'
\set C   '00000000-0000-0000-0000-00009600b003'
\set OA  '00000000-0000-0000-0000-00009600a001'
\set ED  '00000000-0000-0000-0000-00009600a002'
\set VA  '00000000-0000-0000-0000-00009600a003'
\set KA  '00000000-0000-0000-0000-00009600a004'
\set CAL '00000000-0000-0000-0000-00009600a005'
\set AG  '00000000-0000-0000-0000-00009600a006'
\set LOC '00000000-0000-0000-0000-00009600a007'
\set OB  '00000000-0000-0000-0000-00009600a008'
\set OC  '00000000-0000-0000-0000-00009600a009'
\set SA  '00000000-0000-0000-0000-00009600a00a'

-- ---- the world (as the superuser) ----------------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  (:'OA', 'oa@mail-a.example.test'), (:'ED', 'ed@mail-a.example.test'), (:'VA', 'va@mail-a.example.test'),
  (:'KA', 'ka@mail-a.example.test'), (:'CAL', 'cal@mail-a.example.test'), (:'AG', 'ag@mail-a.example.test'),
  (:'LOC', 'loc@mail-a.example.test'), (:'OB', 'ob@mail-b.example.test'), (:'OC', 'oc@mail-c.example.test'),
  (:'SA', 'sa@platform.example.test');
insert into public.businesses (id, name, slug) values
  (:'A', 'Mail A', 'mi-mail-a'), (:'B', 'Mail B', 'mi-mail-b'), (:'C', 'Mail C', 'mi-mail-c');
insert into public.business_members (business_id, user_id, role, access) values
  (:'A', :'OA', 'owner', 'full'), (:'A', :'ED', 'editor', 'full'), (:'A', :'VA', 'viewer', 'full'),
  (:'A', :'KA', 'editor', 'register'), (:'A', :'CAL', 'editor', 'calendar'), (:'A', :'AG', 'editor', 'agenda'),
  (:'A', :'LOC', 'editor', 'full'), (:'B', :'OB', 'owner', 'full'), (:'C', :'OC', 'owner', 'full');
update public.business_members set locations = array[(select l.id from public.business_locations l where l.business_id = :'A' order by l.created_at limit 1)]
 where business_id = :'A' and user_id = :'LOC';
update public.profiles set current_business_id = :'A' where id in (:'OA', :'ED', :'VA', :'KA', :'CAL', :'AG', :'LOC', :'SA');
update public.profiles set current_business_id = :'B' where id = :'OB';
update public.profiles set current_business_id = :'C' where id = :'OC';
update public.profiles set is_super_admin = true where id = :'SA';
insert into public.finance_access_grants (business_id, user_id, reason, expires_at) values (:'A', :'SA', 'בדיקה', now() + interval '1 hour');

-- ======================================================================================================================
-- 1. what the migration made
-- ======================================================================================================================
select pg_temp.check(public.mail_invoice_categories() = array['business', 'cleaning', 'equipment', 'renovation', 'utilities', 'advertising', 'private', 'other']::text[],
  'the categories: the fixed list (the same as TS; ''utilities'' from 9700, ''advertising'' from 10400)');
select pg_temp.check((select bool_and(c.relrowsecurity) and count(*) = 3 from pg_class c
   where c.oid in ('public.mail_invoice_inboxes'::regclass, 'public.mail_invoice_messages'::regclass, 'public.mail_invoice_files'::regclass)),
  'RLS on the three tables');
select pg_temp.check((select count(*) from pg_policies p, unnest(array['mail_invoice_inboxes', 'mail_invoice_messages', 'mail_invoice_files']) t,
    unnest(array['_business_gate', '_finance_privacy', '_cashier_none', '_calendar_only', '_whole_business', '_viewer_insert',
                 '_viewer_update', '_viewer_delete', '_business_read']) s
   where p.schemaname = 'public' and p.tablename = t and p.policyname = t || s) = 27
  and exists (select 1 from pg_policies where tablename = 'mail_invoice_inboxes' and policyname = 'mail_invoice_inboxes_owner_only' and permissive = 'RESTRICTIVE'),
  'every gate on every table, and the addresses for the owner only');
select pg_temp.check(not exists (select 1 from pg_constraint where contype = 'f' and conrelid = 'public.mail_invoice_messages'::regclass)
  and exists (select 1 from pg_constraint where contype = 'f' and conrelid = 'public.mail_invoice_files'::regclass
                 and confrelid = 'public.mail_invoice_messages'::regclass),
  'a mail has no foreign key to its address (a restore without the addresses); a file points to its mail');
select pg_temp.check((select bool_and(permissive = 'RESTRICTIVE') from pg_policies
   where tablename like 'mail_invoice_%' and policyname not like '%_business_read'), 'every gate is restrictive');
select pg_temp.check(not exists (select 1 from pg_policies where tablename like 'mail_invoice_%' and cmd <> 'SELECT' and permissive = 'PERMISSIVE'),
  'no permissive write policy');
select pg_temp.check(not exists (select 1 from unnest(array['public.mail_invoice_inboxes', 'public.mail_invoice_messages', 'public.mail_invoice_files']) t,
    unnest(array['anon', 'authenticated']) r, unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) pr where has_table_privilege(r, t, pr))
  and not has_table_privilege('anon', 'public.mail_invoice_files', 'SELECT')
  and has_table_privilege('authenticated', 'public.mail_invoice_files', 'SELECT'),
  'the browser: no write privilege at all; anon — nothing; authenticated — read (RLS decides)');
select pg_temp.check((select not public and file_size_limit = 15728640
    and allowed_mime_types = array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic'] from storage.buckets where id = 'mail-invoices'),
  'the bucket: private, 15 MB, PDF and images');
select pg_temp.check(not exists (select 1 from pg_policies where schemaname = 'storage'
    and (coalesce(qual, '') like '%mail-invoices%' or coalesce(with_check, '') like '%mail-invoices%')), 'no browser policy on the bucket');
select pg_temp.check(not exists (select 1 from pg_proc p, unnest(array['anon', 'authenticated']) r
   where p.pronamespace = 'public'::regnamespace and p.proname like 'mail_invoice%' and has_function_privilege(r, p.oid, 'execute')),
  'no mail_invoice function for anon / authenticated');
select pg_temp.check(has_function_privilege('service_role', 'public.mail_invoice_file_edit_as(uuid, uuid, uuid, jsonb)', 'execute')
  and has_function_privilege('service_role', 'public.mail_invoice_message_register(uuid, text, text, text, timestamptz)', 'execute')
  and has_function_privilege('service_role', 'public.mail_invoice_files_claim(integer)', 'execute')
  and has_function_privilege('service_role', 'public.mail_invoice_messages_claim(integer)', 'execute')
  and has_function_privilege('service_role', 'public.mail_invoice_file_release(uuid)', 'execute')
  and has_function_privilege('service_role', 'public.mail_invoice_summary_as(uuid, uuid)', 'execute')
  and has_function_privilege('service_role', 'public.mail_invoice_gmail_confirm_save(uuid, text, text, boolean)', 'execute')
  and not has_function_privilege('service_role', 'public.mail_invoice_new_code()', 'execute')
  and not has_function_privilege('service_role', 'public.mail_invoice_lock(uuid)', 'execute')
  and not has_function_privilege('service_role', 'public.mail_invoice_message_count(uuid)', 'execute'),
  'the server calls the entry points, not the helpers');

-- ======================================================================================================================
-- 2. who
-- ======================================================================================================================
select pg_temp.check(public.mail_invoice_role(:'OA', :'A') = 'owner' and public.mail_invoice_role(:'ED', :'A') = 'write'
  and public.mail_invoice_role(:'VA', :'A') = 'read' and public.mail_invoice_role(:'KA', :'A') is null
  and public.mail_invoice_role(:'CAL', :'A') is null and public.mail_invoice_role(:'AG', :'A') is null
  and public.mail_invoice_role(:'LOC', :'A') is null and public.mail_invoice_role(:'OB', :'A') is null
  and public.mail_invoice_role(:'OB', :'B') = 'owner' and public.mail_invoice_role(:'SA', :'A') = 'write'
  and public.mail_invoice_role(:'SA', :'B') is null and public.mail_invoice_role(null, :'A') is null,
  'roles: owner / editor / viewer; cashier, calendar, agenda, a member limited to locations, another business — nothing; the super admin only with an open access');

-- ======================================================================================================================
-- 3. the address
-- ======================================================================================================================
select pg_temp.as_(null, 'service_role');
select pg_temp.refused_with(format('select public.mail_invoice_inbox_open_as(%L, %L)', :'ED', :'A'), 'not allowed', 'an editor does not open the address');
select pg_temp.refused_with(format('select public.mail_invoice_inbox_open_as(%L, %L)', :'SA', :'A'), 'not allowed', 'the super admin does not open the address');
select pg_temp.refused_with(format('select public.mail_invoice_inbox_open_as(%L, %L)', :'OB', :'A'), 'not allowed', 'another business''s owner does not');
select set_config('mi.code_a1', public.mail_invoice_inbox_open_as(:'OA', :'A'), true);
select pg_temp.check(current_setting('mi.code_a1') ~ '^[a-z0-9]{10}$', 'a code of 10 lowercase letters / digits');
select pg_temp.check(public.mail_invoice_inbox_open_as(:'OA', :'A') = current_setting('mi.code_a1'), 'opening again — the same code');
select pg_temp.check((public.mail_invoice_inbox_as(:'OA', :'A') ? 'gmail_confirm_verified'), 'the setup card has gmail_confirm_verified');
select pg_temp.check((public.mail_invoice_inbox_as(:'OA', :'A') ->> 'code') = current_setting('mi.code_a1'), 'the setup card shows it');
select pg_temp.refused_with(format('select public.mail_invoice_inbox_as(%L, %L)', :'VA', :'A'), 'not allowed', 'a viewer does not see the address');
select pg_temp.check(public.mail_invoice_inbox_as(:'OC', :'C') is null, 'no address yet — null (nothing made)');
select pg_temp.check((select count(*) from public.mail_invoice_inboxes where business_id = :'C') = 0, 'reading the card made nothing');
select set_config('mi.code_b', public.mail_invoice_inbox_open_as(:'OB', :'B'), true);
select set_config('mi.code_c', public.mail_invoice_inbox_open_as(:'OC', :'C'), true);
select pg_temp.check(current_setting('mi.code_b') <> current_setting('mi.code_a1'), 'each business its own code');
select set_config('mi.inbox_a1', (select inbox_id::text from public.mail_invoice_inbox_lookup(upper(' ' || current_setting('mi.code_a1') || ' '))), true);
select pg_temp.check((select business_id from public.mail_invoice_inbox_lookup(upper(current_setting('mi.code_a1')))) = :'A',
  'lookup: case-insensitive, the business');
select pg_temp.check(not exists (select 1 from public.mail_invoice_inbox_lookup('zzzzzzzzzz')) and not exists (select 1 from public.mail_invoice_inbox_lookup(null)),
  'an unknown code — no row');
-- Gmail's confirmation: the code (digits) also unverified; the link only verified (DKIM — the server), only
-- https://mail.google.com or mail-settings.google.com /mail/vf-…; nothing younger than 24 hours overwritten (but by a verified one)
select pg_temp.check(not public.mail_invoice_gmail_confirm_save(current_setting('mi.inbox_a1')::uuid, 'abc', null, true), 'a code that is not digits');
select pg_temp.check(not public.mail_invoice_gmail_confirm_save(current_setting('mi.inbox_a1')::uuid, null, 'https://accounts.google.com/mail/vf-x', true), 'Gmail link refused: another google host');
select pg_temp.check(not public.mail_invoice_gmail_confirm_save(current_setting('mi.inbox_a1')::uuid, null, 'https://google.com/mail/vf-x', true), 'Gmail link refused: google.com itself');
select pg_temp.check(not public.mail_invoice_gmail_confirm_save(current_setting('mi.inbox_a1')::uuid, null, 'http://mail.google.com/mail/vf-x', true), 'Gmail link refused: http');
select pg_temp.check(not public.mail_invoice_gmail_confirm_save(current_setting('mi.inbox_a1')::uuid, null, 'https://mail.google.com.evil.example.test/mail/vf-x', true), 'Gmail link refused: a host that only starts like it');
select pg_temp.check(not public.mail_invoice_gmail_confirm_save(current_setting('mi.inbox_a1')::uuid, null, 'https://mail.google.com/mail/u/0/', true), 'Gmail link refused: another path');
select pg_temp.check(not public.mail_invoice_gmail_confirm_save(current_setting('mi.inbox_a1')::uuid, null, 'https://evil.example.test/mail.google.com/mail/vf-x', true), 'Gmail link refused: another host');
select pg_temp.check(not public.mail_invoice_gmail_confirm_save(current_setting('mi.inbox_a1')::uuid, null, 'https://user@mail.google.com/mail/vf-x', true), 'Gmail link refused: user info');
select pg_temp.check(not public.mail_invoice_gmail_confirm_save(current_setting('mi.inbox_a1')::uuid, null, 'https://mail.google.com/mail/vf-abc', false), 'an unverified link alone: nothing');
select pg_temp.check(public.mail_invoice_gmail_confirm_save(current_setting('mi.inbox_a1')::uuid, '123456789', 'https://mail.google.com/mail/vf-abc', false), 'unverified: saved');
select pg_temp.check((select gmail_confirm_code = '123456789' and gmail_confirm_url is null and not gmail_confirm_verified and gmail_confirm_at is not null from public.mail_invoice_inboxes where id = current_setting('mi.inbox_a1')::uuid), 'unverified: the code only, never the link');
select pg_temp.check(public.mail_invoice_gmail_confirm_save(current_setting('mi.inbox_a1')::uuid, '555555', null, false), 'a newer unverified one replaces an unverified one (no lock)');
select pg_temp.check((select gmail_confirm_code = '555555' and not gmail_confirm_verified from public.mail_invoice_inboxes where id = current_setting('mi.inbox_a1')::uuid), 'the newer code');
select pg_temp.check(public.mail_invoice_gmail_confirm_save(current_setting('mi.inbox_a1')::uuid, '987654321', 'https://mail-settings.google.com/mail/vf-%5Babc%5D-xyz?k=1', true), 'a verified one replaces an unverified one');
select pg_temp.check((select gmail_confirm_code = '987654321' and gmail_confirm_url = 'https://mail-settings.google.com/mail/vf-%5Babc%5D-xyz?k=1' and gmail_confirm_verified from public.mail_invoice_inboxes where id = current_setting('mi.inbox_a1')::uuid), 'verified: the code and the link');
select pg_temp.check(not public.mail_invoice_gmail_confirm_save(current_setting('mi.inbox_a1')::uuid, '222222', null, false), 'an unverified one within 24 hours of a verified one: kept');
select pg_temp.check((select gmail_confirm_code = '987654321' from public.mail_invoice_inboxes where id = current_setting('mi.inbox_a1')::uuid), 'nothing overwritten');
select pg_temp.check(public.mail_invoice_gmail_confirm_save(current_setting('mi.inbox_a1')::uuid, '111111', 'https://mail.google.com/mail/vf-other', true), 'a verified one replaces even a verified one');
select pg_temp.check((select gmail_confirm_code = '111111' and gmail_confirm_url = 'https://mail.google.com/mail/vf-other' and gmail_confirm_verified
  from public.mail_invoice_inboxes where id = current_setting('mi.inbox_a1')::uuid), 'the newest verified pair');
select pg_temp.su();
update public.mail_invoice_inboxes set gmail_confirm_at = now() - interval '25 hours' where id = current_setting('mi.inbox_a1')::uuid;
select pg_temp.refused_with(format('update public.mail_invoice_inboxes set gmail_confirm_verified = false where id = %L', current_setting('mi.inbox_a1')), 'check', 'a link is never kept unverified (the table)');
select pg_temp.as_(null, 'service_role');
select pg_temp.check(public.mail_invoice_gmail_confirm_save(current_setting('mi.inbox_a1')::uuid, '333333', null, false), 'after 24 hours: a new confirmation (one pair — the old link goes)');
select pg_temp.check((select gmail_confirm_code = '333333' and gmail_confirm_url is null and not gmail_confirm_verified from public.mail_invoice_inboxes where id = current_setting('mi.inbox_a1')::uuid), 'the new pair');

-- ======================================================================================================================
-- 4. mails and files (the webhook)
-- ======================================================================================================================
select set_config('mi.m1', (public.mail_invoice_message_register(current_setting('mi.inbox_a1')::uuid, 'em-a-1', 'Supplier <billing@supplier.example.test>',
  E'חשבונית\u0007 ' || repeat('x', 400), '2026-11-10 09:00 Asia/Jerusalem') ->> 'id'), true);
select pg_temp.check((select status = 'processing' and processing_until > now() and retry_attempts = 0 and reason is null and length(subject) = 300 and subject not like E'%\u0007%' and business_id = :'A'
    and inbox_id = current_setting('mi.inbox_a1')::uuid from public.mail_invoice_messages where id = current_setting('mi.m1')::uuid),
  'a mail: processing (a lease), the subject cut to 300, no control characters');
select pg_temp.check((select (r ->> 'id') = current_setting('mi.m1') and not (r ->> 'created')::boolean and r ->> 'status' = 'processing'
    and not (r ->> 'retake')::boolean
  from (select public.mail_invoice_message_register(current_setting('mi.inbox_a1')::uuid, 'em-a-1', 'x', 'y', now()) r) s)
  and (select count(*) from public.mail_invoice_messages where provider_email_id = 'em-a-1') = 1,
  'a retried webhook while it is handled: the same row, processing, not taken over (the server answers 503)');
select pg_temp.su();
update public.mail_invoice_messages set processing_until = now() - interval '1 second' where id = current_setting('mi.m1')::uuid;
select pg_temp.as_(null, 'service_role');
select set_config('mi.r', public.mail_invoice_message_register(current_setting('mi.inbox_a1')::uuid, 'em-a-1', 'x', 'y', now())::text, true);
select pg_temp.check((select (r ->> 'id') = current_setting('mi.m1') and not (r ->> 'created')::boolean and r ->> 'status' = 'processing'
    and (r ->> 'retake')::boolean from (select current_setting('mi.r')::jsonb r) s)
  and (select processing_until > now() and retry_attempts = 0 from public.mail_invoice_messages where id = current_setting('mi.m1')::uuid),
  'a retry after the lease: taken over (retake), leased again; the timer''s count untouched');
select pg_temp.check((select not (r ->> 'retake')::boolean and r ->> 'status' = 'processing'
  from (select public.mail_invoice_message_register(current_setting('mi.inbox_a1')::uuid, 'em-a-1', 'x', 'y', now()) r) s),
  'right after a retake: busy again (one takes it, never two)');
select set_config('mi.m2', (public.mail_invoice_message_register(current_setting('mi.inbox_a1')::uuid, 'em-a-2', 'a@supplier.example.test', 'שוב', '2026-11-12 09:00 Asia/Jerusalem') ->> 'id'), true);
select set_config('mi.m3', (public.mail_invoice_message_register(current_setting('mi.inbox_a1')::uuid, 'em-a-3', 'a@supplier.example.test', 'בלי קובץ', '2026-11-13 09:00 Asia/Jerusalem') ->> 'id'), true);
select set_config('mi.mb', (public.mail_invoice_message_register((select inbox_id from public.mail_invoice_inbox_lookup(current_setting('mi.code_b'))),
  'em-a-1', 'b@supplier.example.test', 'B', '2026-11-10 10:00 Asia/Jerusalem') ->> 'id'), true);
select pg_temp.check(current_setting('mi.mb') <> current_setting('mi.m1'), 'the same provider id in another business — its own row');
select pg_temp.refused_with($$select public.mail_invoice_message_register(gen_random_uuid(), 'x', '', '', now())$$, 'no such address', 'an unknown address');
select pg_temp.refused_with(format('select public.mail_invoice_message_register(%L, %L, '''', '''', now())', current_setting('mi.inbox_a1'), ''), 'provider', 'no provider id');

-- files: <business>/<yyyy-mm>/<uuid>.<ext>
select set_config('mi.f1', (public.mail_invoice_file_register(current_setting('mi.m1')::uuid, :'A' || '/2026-11/00000000-0000-4000-8000-000000009601.pdf',
  'חשבונית 1.pdf', 'application/pdf', 1000, pg_temp.h('file-1')) ->> 'id'), true);
select set_config('mi.f2', (public.mail_invoice_file_register(current_setting('mi.m1')::uuid, :'A' || '/2026-11/00000000-0000-4000-8000-000000009602.jpg',
  'receipt.jpg', 'IMAGE/JPEG', 2000, pg_temp.h('file-2')) ->> 'id'), true);
select pg_temp.check((select month = '2026-11' and ai_status = 'pending' and category is null and currency = 'ILS' and content_type = 'image/jpeg'
   and edited_fields = '{}' and not hidden from public.mail_invoice_files where id = current_setting('mi.f2')::uuid),
  'a file: pending, the received month, ILS, no category');
select pg_temp.check((select files_count = 2 from public.mail_invoice_messages where id = current_setting('mi.m1')::uuid), 'the mail counts its files');
-- the attachment's id (Resend's): kept; the same attachment of the same mail again — the same file, even with other bytes
select set_config('mi.f9', (public.mail_invoice_file_register(current_setting('mi.m3')::uuid, :'A' || '/2026-11/00000000-0000-4000-8000-0000000096d1.pdf',
  'att.pdf', 'application/pdf', 10, pg_temp.h('att-1'), '  att_abc  ') ->> 'id'), true);
select pg_temp.check((select provider_attachment_id = 'att_abc' from public.mail_invoice_files where id = current_setting('mi.f9')::uuid), 'the attachment id: kept (trimmed)');
select pg_temp.check((select (r ->> 'id') = current_setting('mi.f9') and r ->> 'status' = 'stored' and not (r ->> 'created')::boolean
  from (select public.mail_invoice_file_register(current_setting('mi.m3')::uuid, :'A' || '/2026-11/00000000-0000-4000-8000-0000000096d2.pdf',
        'att.pdf', 'application/pdf', 11, pg_temp.h('att-1-again'), 'att_abc') r) s)
  and public.mail_invoice_file_by_sha(:'A', pg_temp.h('att-1-again')) is null, 'the same attachment again: the same file, nothing new');
select pg_temp.check((select provider_attachment_id is null from public.mail_invoice_files where id = current_setting('mi.f1')::uuid), 'no attachment id (the old call): null');
select pg_temp.su();
select pg_temp.refused_with(format('insert into public.mail_invoice_files (business_id, message_id, storage_path, content_type, size, sha256, month, provider_attachment_id) values (%L, %L, %L, ''application/pdf'', 1, %L, ''2026-11'', ''att_abc'')',
  :'A', current_setting('mi.m3'), :'A' || '/2026-11/00000000-0000-4000-8000-0000000096d3.pdf', pg_temp.h('att-x')), 'mail_invoice_files_attachment_uq', 'one attachment of a mail once (the table)');
select pg_temp.refused_with(format('update public.mail_invoice_files set provider_attachment_id = ''other'' where id = %L', current_setting('mi.f9')), 'mail_file_fixed', 'the attachment id never changes');
-- (back to how the rest of this file expects A: the test file removed, its mail without files)
select set_config('session_replication_role', 'replica', true);
delete from public.mail_invoice_files where id = current_setting('mi.f9')::uuid;
select set_config('session_replication_role', 'origin', true);
update public.mail_invoice_messages set files_count = 0 where id = current_setting('mi.m3')::uuid;
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select (r ->> 'id') = current_setting('mi.f1') and r ->> 'status' = 'stored' and not (r ->> 'created')::boolean
  from (select public.mail_invoice_file_register(current_setting('mi.m1')::uuid, :'A' || '/2026-11/00000000-0000-4000-8000-0000000096a1.pdf',
        'x.pdf', 'application/pdf', 1000, pg_temp.h('file-1')) r) s), 'the same file of the same mail again (a retry): the same file, created false');
select pg_temp.check((select r ->> 'status' = 'duplicate' and (r ->> 'id') = current_setting('mi.f1') and not (r ->> 'created')::boolean
  from (select public.mail_invoice_file_register(current_setting('mi.m2')::uuid, :'A' || '/2026-11/00000000-0000-4000-8000-0000000096a2.pdf',
        'again.pdf', 'application/pdf', 1000, upper(pg_temp.h('file-1'))) r) s), 'the same file in another mail: a duplicate, not kept twice');
select pg_temp.check((select duplicate_file_ids = array[current_setting('mi.f1')::uuid] and files_count = 1 and status = 'processing'
  from public.mail_invoice_messages where id = current_setting('mi.m2')::uuid), 'the second mail points to the file ("כפילות")');
select public.mail_invoice_file_register(current_setting('mi.m2')::uuid, :'A' || '/2026-11/00000000-0000-4000-8000-0000000096a3.pdf', 'again.pdf', 'application/pdf', 1000, pg_temp.h('file-1'));
select pg_temp.check((select cardinality(duplicate_file_ids) = 1 from public.mail_invoice_messages where id = current_setting('mi.m2')::uuid), 'pointed to once');
select pg_temp.check((select count(*) from public.mail_invoice_files where business_id = :'A') = 2, 'A keeps two files');
select pg_temp.check((select r ->> 'status' = 'stored' and (r ->> 'created')::boolean
  from (select public.mail_invoice_file_register(current_setting('mi.mb')::uuid, :'B' || '/2026-11/00000000-0000-4000-8000-0000000096b1.pdf',
        'b.pdf', 'application/pdf', 1000, pg_temp.h('file-1')) r) s), 'the same file in another business: its own (dedupe per business)');
select pg_temp.check(public.mail_invoice_file_by_sha(:'A', pg_temp.h('file-1')) = current_setting('mi.f1')::uuid
  and public.mail_invoice_file_by_sha(:'A', pg_temp.h('nothing')) is null, 'by sha: the file the business has');
select pg_temp.refused_with(format('select public.mail_invoice_file_register(%L, %L, ''x'', ''application/pdf'', 10, %L)',
  current_setting('mi.m3'), :'B' || '/2026-11/00000000-0000-4000-8000-0000000096c1.pdf', pg_temp.h('f-x')), 'the path', 'a path of another business');
select pg_temp.refused_with(format('select public.mail_invoice_file_register(%L, %L, ''x'', ''application/pdf'', 10, %L)',
  current_setting('mi.m3'), :'A' || '/../00000000-0000-4000-8000-0000000096c1.pdf', pg_temp.h('f-x')), 'the path', 'a path out of the month folder');
select pg_temp.refused_with(format('select public.mail_invoice_file_register(%L, %L, ''x'', ''text/html'', 10, %L)',
  current_setting('mi.m3'), :'A' || '/2026-11/00000000-0000-4000-8000-0000000096c1.pdf', pg_temp.h('f-x')), 'only PDF', 'not a PDF or an image');
select pg_temp.refused_with(format('select public.mail_invoice_file_register(%L, %L, ''x'', ''application/pdf'', 15728641, %L)',
  current_setting('mi.m3'), :'A' || '/2026-11/00000000-0000-4000-8000-0000000096c1.pdf', pg_temp.h('f-x')), '15 MB', 'over 15 MB');
select pg_temp.refused_with(format('select public.mail_invoice_file_register(%L, %L, ''x'', ''application/pdf'', 10, ''abc'')',
  current_setting('mi.m3'), :'A' || '/2026-11/00000000-0000-4000-8000-0000000096c1.pdf'), 'sha256', 'not a sha-256');
-- the end of a mail
select pg_temp.refused_with(format('select public.mail_invoice_message_finish(%L, ''no_file'')', current_setting('mi.m1')), 'with files', 'a mail with files is not no_file');
select pg_temp.refused_with(format('select public.mail_invoice_message_finish(%L, ''no_file'')', current_setting('mi.m2')), 'with files', 'a mail with a duplicate is not no_file');
select pg_temp.refused_with(format('select public.mail_invoice_message_finish(%L, ''failed'')', current_setting('mi.m3')), 'a reason', 'a failure has a reason');
select pg_temp.refused_with(format('select public.mail_invoice_message_finish(%L, ''failed'', ''Timeout!'')', current_setting('mi.m3')), 'short code', 'a reason is a code');
select pg_temp.check((public.mail_invoice_message_finish(current_setting('mi.m3')::uuid, 'failed', 'timeout') ->> 'status') = 'failed', 'failed: timeout');
select pg_temp.check((public.mail_invoice_message_finish(current_setting('mi.m3')::uuid, 'no_file') ->> 'status') = 'no_file', 'no_file');
select pg_temp.check((select reason is null and processing_until is null and files_count = 0 from public.mail_invoice_messages where id = current_setting('mi.m3')::uuid), 'a retry finished it: no_file');
select pg_temp.refused_with(format('select public.mail_invoice_message_finish(%L, ''received'', null, -1)', current_setting('mi.m1')), 'skipped 0 to 1000', 'skipped below 0');
select pg_temp.check((public.mail_invoice_message_finish(current_setting('mi.m1')::uuid, 'received', null, 2) ->> 'skipped_files')::int = 2, 'm1 received, 2 attachments skipped');
select pg_temp.check((select skipped_files = 2 from public.mail_invoice_messages where id = current_setting('mi.m1')::uuid)
  and (select skipped_files = 0 from public.mail_invoice_messages where id = current_setting('mi.m3')::uuid), 'skipped kept; the 3-argument call — 0');
select pg_temp.check((select count(*) = 1 from pg_proc where proname = 'mail_invoice_message_finish'), 'one finish function (no overload)');
select pg_temp.check((select status = 'received' and processing_until is null and files_count = 2 from public.mail_invoice_messages where id = current_setting('mi.m1')::uuid),
  'finished: received, the lease ended');
select pg_temp.refused_with(format('select public.mail_invoice_message_finish(%L, ''processing'')', current_setting('mi.m1')), 'status received', 'finish never back to processing');
-- the timer's retry of passing failures (messages_claim): 3 at most; never 'limit' or another reason
select set_config('mi.m4', (public.mail_invoice_message_register(current_setting('mi.inbox_a1')::uuid, 'em-a-4', 'a@supplier.example.test', 'ספטמבר', '2026-09-05 09:00 Asia/Jerusalem') ->> 'id'), true);
select public.mail_invoice_message_finish(current_setting('mi.m4')::uuid, 'failed', 'download');
select pg_temp.refused_with('select * from public.mail_invoice_messages_claim(0)', 'limit 1 to 20', 'a claim of 0 mails');
create temp table mi_mc1 as select * from public.mail_invoice_messages_claim(3);
select pg_temp.check((select count(*) = 1 and bool_and(id = current_setting('mi.m4')::uuid and attempt = 1 and business_id = :'A'
    and provider_email_id = 'em-a-4' and inbox_id = current_setting('mi.inbox_a1')::uuid) from mi_mc1),
  'a mail failed for download: taken by the timer (not m2 — its lease runs; not B''s limit, not C''s)');
select pg_temp.check((select status = 'processing' and reason is null and processing_until > now() and retry_attempts = 1
  from public.mail_invoice_messages where id = current_setting('mi.m4')::uuid), 'leased: processing');
select pg_temp.check(not exists (select 1 from public.mail_invoice_messages_claim(3)), 'a second timer at once: nothing');
select public.mail_invoice_message_finish(current_setting('mi.m4')::uuid, 'failed', 'timeout');
select pg_temp.check((select count(*) = 1 and bool_and(attempt = 2) from public.mail_invoice_messages_claim(3)), 'failed again (timeout): the 2nd retry');
select public.mail_invoice_message_finish(current_setting('mi.m4')::uuid, 'failed', 'storage');
select pg_temp.check((select count(*) = 1 and bool_and(attempt = 3) from public.mail_invoice_messages_claim(3)), 'the 3rd retry');
select public.mail_invoice_message_finish(current_setting('mi.m4')::uuid, 'failed', 'provider');
select pg_temp.check(not exists (select 1 from public.mail_invoice_messages_claim(3)), 'after 3 retries: not again');
select pg_temp.check((select status = 'failed' and reason = 'provider' from public.mail_invoice_messages where id = current_setting('mi.m4')::uuid), 'it stays failed');
select pg_temp.su();
update public.mail_invoice_messages set retry_attempts = 0 where id = current_setting('mi.m4')::uuid;
select pg_temp.as_(null, 'service_role');
select public.mail_invoice_message_finish(current_setting('mi.m4')::uuid, 'failed', 'bad_type');
select pg_temp.check(not exists (select 1 from public.mail_invoice_messages_claim(3)), 'a failure that is not passing: never retried');
-- a mail left 'processing' after its lease (the server stopped, Resend did not try again): the timer takes it
select pg_temp.su();
update public.mail_invoice_messages set processing_until = now() - interval '1 second' where id = current_setting('mi.m2')::uuid;
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select count(*) = 1 and bool_and(id = current_setting('mi.m2')::uuid and attempt = 1) from public.mail_invoice_messages_claim(3)),
  'processing with its lease over: retried by the timer');
select pg_temp.su();
update public.mail_invoice_messages set processing_until = now() - interval '1 second', retry_attempts = 3 where id = current_setting('mi.m2')::uuid;
select pg_temp.as_(null, 'service_role');
select pg_temp.check(not exists (select 1 from public.mail_invoice_messages_claim(3)), 'processing past its lease with 3 retries: not taken');
select pg_temp.check((select status = 'failed' and reason = 'attempts' and processing_until is null from public.mail_invoice_messages where id = current_setting('mi.m2')::uuid),
  'failed for good: attempts');
select pg_temp.check((select r ->> 'status' = 'failed' and not (r ->> 'retake')::boolean
  from (select public.mail_invoice_message_register(current_setting('mi.inbox_a1')::uuid, 'em-a-2', '', '', now()) r) s), 'a webhook retry then: failed, not taken over');
select pg_temp.check((public.mail_invoice_message_finish(current_setting('mi.m2')::uuid, 'received') ->> 'status') = 'received', 'm2 received');
select pg_temp.check((public.mail_invoice_message_finish(current_setting('mi.m4')::uuid, 'no_file') ->> 'status') = 'no_file', 'm4: no file (September)');
-- a replaced address stops receiving
select set_config('mi.code_a2', public.mail_invoice_inbox_replace_as(:'OA', :'A'), true);
select pg_temp.refused_with(format('select public.mail_invoice_inbox_replace_as(%L, %L)', :'ED', :'A'), 'not allowed', 'an editor does not replace the address');
select pg_temp.check(current_setting('mi.code_a2') <> current_setting('mi.code_a1') and current_setting('mi.code_a2') ~ '^[a-z0-9]{10}$', 'a new code');
select pg_temp.check(not exists (select 1 from public.mail_invoice_inbox_lookup(current_setting('mi.code_a1')))
  and (select business_id from public.mail_invoice_inbox_lookup(current_setting('mi.code_a2'))) = :'A', 'the old code finds nothing; the new one finds A');
select pg_temp.check((select count(*) filter (where active) = 1 and count(*) = 2 and bool_and(active = (replaced_at is null))
  from public.mail_invoice_inboxes where business_id = :'A'), 'one active address; the old one kept, replaced');
select pg_temp.check(public.mail_invoice_inbox_open_as(:'OA', :'A') = current_setting('mi.code_a2'), 'open now gives the new code');
select pg_temp.su();
update public.mail_invoice_inboxes set gmail_confirm_at = now() - interval '25 hours' where id = current_setting('mi.inbox_a1')::uuid;
select pg_temp.as_(null, 'service_role');
select pg_temp.check(not public.mail_invoice_gmail_confirm_save(current_setting('mi.inbox_a1')::uuid, '111111', null, true), 'Gmail: not on a replaced address');
select pg_temp.refused_with(format('select public.mail_invoice_message_register(%L, ''em-a-new'', '''', '''', now())', current_setting('mi.inbox_a1')),
  'does not receive', 'a new mail to the replaced address');
select pg_temp.check((public.mail_invoice_message_register(current_setting('mi.inbox_a1')::uuid, 'em-a-1', '', '', now()) ->> 'id') = current_setting('mi.m1'),
  'a retry of a mail it had already received — the same row');
select pg_temp.su();
select pg_temp.refused_with(format('update public.mail_invoice_inboxes set active = true, replaced_at = null where id = %L', current_setting('mi.inbox_a1')),
  'never receives again', 'a replaced address never comes back (the superuser either)');
select pg_temp.refused_with(format('update public.mail_invoice_inboxes set code = ''aaaaaaaaaa'' where id = %L', current_setting('mi.inbox_a1')),
  'mail_inbox_fixed', 'a code never changes');
select pg_temp.refused_with(format('update public.mail_invoice_files set sha256 = %L where id = %L', pg_temp.h('other'), current_setting('mi.f1')),
  'mail_file_fixed', 'a file keeps its content');
select pg_temp.refused_with(format('update public.mail_invoice_messages set business_id = %L where id = %L', :'B', current_setting('mi.m1')),
  'mail_message_fixed', 'a mail keeps its business');

-- ======================================================================================================================
-- 5. the limits (Israel time): 300 mails a day, 3,000 files a month; past 400 mails — nothing stored
-- ======================================================================================================================
insert into public.mail_invoice_messages (business_id, provider_email_id, status, received_at)
select :'B', 'bulk-' || g, 'received', now() from generate_series(1, 299) g;   -- B had 1 already (em-a-1)
select pg_temp.as_(null, 'service_role');
select set_config('mi.lim', public.mail_invoice_message_register((select inbox_id from public.mail_invoice_inbox_lookup(current_setting('mi.code_b'))),
  'em-b-301', 'x@supplier.example.test', 'over', now())::text, true);
select pg_temp.check((select r ->> 'status' = 'failed' and r ->> 'reason' = 'limit' and (r ->> 'stored')::boolean and (r ->> 'created')::boolean
  from (select current_setting('mi.lim')::jsonb r) s), 'the 301st mail of the day: kept as failed / limit');
select pg_temp.check((public.mail_invoice_file_register((current_setting('mi.lim')::jsonb ->> 'id')::uuid, :'B' || '/2026-12/00000000-0000-4000-8000-0000000096b9.pdf',
  'x.pdf', 'application/pdf', 10, pg_temp.h('b-over')) ->> 'status') = 'refused'
  and public.mail_invoice_file_by_sha(:'B', pg_temp.h('b-over')) is null, 'no file is stored for a limited mail');
select pg_temp.check((public.mail_invoice_message_finish((current_setting('mi.lim')::jsonb ->> 'id')::uuid, 'received') ->> 'reason') = 'limit',
  'a limited mail stays limited');
select pg_temp.su();
insert into public.mail_invoice_messages (business_id, provider_email_id, status, reason, received_at)
select :'B', 'bulk-over-' || g, 'failed', 'limit', now() from generate_series(1, 99) g;   -- 400 today
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select r ->> 'id' is null and not (r ->> 'stored')::boolean and r ->> 'reason' = 'limit'
  from (select public.mail_invoice_message_register((select inbox_id from public.mail_invoice_inbox_lookup(current_setting('mi.code_b'))),
        'em-b-401', '', '', now()) r) s)
  and not exists (select 1 from public.mail_invoice_messages where provider_email_id = 'em-b-401'), 'past 400 mails a day: not even the row');
select pg_temp.check((public.mail_invoice_message_register((select inbox_id from public.mail_invoice_inbox_lookup(current_setting('mi.code_b'))),
  'em-a-1', '', '', now()) ->> 'id') = current_setting('mi.mb'), 'a retry of an old mail still answers its row');
-- C: a mail received first, then 3,000 files this month (another mail), then its file → limit
select set_config('mi.mc1', (public.mail_invoice_message_register((select inbox_id from public.mail_invoice_inbox_lookup(current_setting('mi.code_c'))),
  'em-c-1', '', '', now()) ->> 'id'), true);
select pg_temp.su();
insert into public.mail_invoice_messages (id, business_id, provider_email_id, received_at, status) values ('00000000-0000-0000-0000-00009600c0c0', :'C', 'em-c-bulk', now(), 'received');
insert into public.mail_invoice_files (business_id, message_id, storage_path, content_type, size, sha256, month, ai_status)
select :'C', '00000000-0000-0000-0000-00009600c0c0', :'C' || '/2026-12/' || gen_random_uuid() || '.pdf', 'application/pdf', 10, pg_temp.h('c-' || g), '2026-12', 'done'
  from generate_series(1, 3000) g;
select pg_temp.as_(null, 'service_role');
select pg_temp.check((public.mail_invoice_file_register(current_setting('mi.mc1')::uuid, :'C' || '/2026-12/00000000-0000-4000-8000-0000000096c9.pdf',
  'x.pdf', 'application/pdf', 10, pg_temp.h('c-over')) ->> 'status') = 'limit', 'the 3,001st file: limit');
select pg_temp.check((select status = 'failed' and reason = 'limit' from public.mail_invoice_messages where id = current_setting('mi.mc1')::uuid)
  and public.mail_invoice_file_by_sha(:'C', pg_temp.h('c-over')) is null, 'the 3,001st file of the month: not kept, the mail failed / limit');
select pg_temp.check((select r ->> 'status' = 'failed' and r ->> 'reason' = 'limit'
  from (select public.mail_invoice_message_register((select inbox_id from public.mail_invoice_inbox_lookup(current_setting('mi.code_c'))), 'em-c-2', '', '', now()) r) s),
  'a new mail after 3,000 files this month: failed / limit');

-- ======================================================================================================================
-- 6. the AI: a lease, never twice, never over what a person set
-- ======================================================================================================================
select pg_temp.refused_with('select * from public.mail_invoice_files_claim(0)', 'limit 1 to 50', 'a claim of 0');
-- (the fixtures' files are made in one transaction — the same created_at: the order inside a business is by id)
create temp table mi_claim1 as select * from public.mail_invoice_files_claim(2);
select pg_temp.check((select count(*) = 2 and bool_and(attempt = 1) and count(*) filter (where business_id = :'A') = 1
    and count(*) filter (where business_id = :'B') = 1 from mi_claim1),
  'claim 2: fair between businesses — one of A''s and B''s, not A''s two (and not C''s read ones)');
create temp table mi_claim2 as select * from public.mail_invoice_files_claim(50);
select pg_temp.check((select count(*) = 1 and bool_and(business_id = :'A' and attempt = 1 and id in (current_setting('mi.f1')::uuid, current_setting('mi.f2')::uuid)
    and id not in (select id from mi_claim1)) from mi_claim2), 'the next claim: A''s other file');
select set_config('mi.fr', (select id::text from mi_claim2), true);
select pg_temp.check(public.mail_invoice_file_release(current_setting('mi.fr')::uuid), 'a claimed file not started: given back');
select pg_temp.check((select ai_lease_until is null and ai_attempts = 0 and ai_status = 'pending' from public.mail_invoice_files where id = current_setting('mi.fr')::uuid),
  'its lease ended, the attempt returned');
select pg_temp.check(not public.mail_invoice_file_release(current_setting('mi.fr')::uuid), 'a file not leased: nothing to give back');
select pg_temp.check((select count(*) = 1 and bool_and(id = current_setting('mi.fr')::uuid and attempt = 1) from public.mail_invoice_files_claim(50)),
  'claimed again: still its first attempt');
select pg_temp.check(not exists (select 1 from public.mail_invoice_files_claim(50)), 'a second timer at once gets nothing (leased)');
select pg_temp.check((select bool_and(ai_lease_until > now()) and count(*) = 3 from public.mail_invoice_files
   where ai_status = 'pending' and business_id in (:'A', :'B')), 'leased for a while');
-- AI on f1: done — the values, the month of the document
select pg_temp.check((public.mail_invoice_file_ai_finish(current_setting('mi.f1')::uuid, 'done', '  ספק בדוי בע"מ ', '2026-10-28', 11700, 'ils', 'cleaning') ->> 'changed')::boolean,
  'AI done');
select pg_temp.check((select supplier = 'ספק בדוי בע"מ' and doc_date = '2026-10-28' and month = '2026-10' and total_agorot = 11700 and currency = 'ILS'
    and category = 'cleaning' and ai_status = 'done' and ai_at is not null and ai_lease_until is null and edited_at is null
  from public.mail_invoice_files where id = current_setting('mi.f1')::uuid), 'the values read; the file moves to the document''s month');
select pg_temp.check(not (public.mail_invoice_file_ai_finish(current_setting('mi.f1')::uuid, 'done', 'אחר', '2026-10-01', 1, 'USD', 'other') ->> 'changed')::boolean
  and (select supplier = 'ספק בדוי בע"מ' and total_agorot = 11700 from public.mail_invoice_files where id = current_setting('mi.f1')::uuid),
  'a file already read is not read again');
-- f2: a person sets the supplier and the total while the AI reads it; the AI never overwrites them
select pg_temp.check((select (r ->> 'supplier') = 'ספק שהוקלד' and (r ->> 'total_agorot')::bigint = 5000
  from (select public.mail_invoice_file_edit_as(:'ED', :'A', current_setting('mi.f2')::uuid, '{"supplier": "ספק שהוקלד", "total_agorot": 5000}') r) s),
  'an editor sets supplier and total');
select pg_temp.check((public.mail_invoice_file_ai_finish(current_setting('mi.f2')::uuid, 'done', 'ספק של AI', '2099-12-31', 9999, 'USD', 'not-a-category') ->> 'changed')::boolean, 'AI done on f2');
select pg_temp.check((select supplier = 'ספק שהוקלד' and total_agorot = 5000 and currency = 'USD' and doc_date is null and month = '2026-11' and category is null
         and edited_fields = array['supplier', 'total_agorot'] and edited_by = :'ED' from public.mail_invoice_files where id = current_setting('mi.f2')::uuid),
  'AI: what the person set stays; a date out of range and a category not on the list are ignored');
-- the lease runs out: claimed again (attempt 2); three attempts — failed
select pg_temp.su();
update public.mail_invoice_files set ai_lease_until = now() - interval '1 second' where business_id = :'B';
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select count(*) = 1 and bool_and(attempt = 2 and business_id = :'B') from public.mail_invoice_files_claim(50)), 'a lost lease: claimed again');
select pg_temp.su();
update public.mail_invoice_files set ai_lease_until = now() - interval '1 second', ai_attempts = 3 where business_id = :'B';
select pg_temp.as_(null, 'service_role');
select pg_temp.check(not exists (select 1 from public.mail_invoice_files_claim(50)), 'three attempts: not handed out');
select pg_temp.check((select ai_status = 'failed' and ai_error = 'attempts' from public.mail_invoice_files where business_id = :'B'), 'three attempts: failed, not handed out again');
-- a hidden file and a locked business: not handed out
select set_config('mi.f3', (public.mail_invoice_file_register(current_setting('mi.m1')::uuid, :'A' || '/2026-11/00000000-0000-4000-8000-000000009603.png',
  'p.png', 'image/png', 10, pg_temp.h('file-3')) ->> 'id'), true);
select public.mail_invoice_file_edit_as(:'OA', :'A', current_setting('mi.f3')::uuid, '{"hidden": true}');
select pg_temp.check(not exists (select 1 from public.mail_invoice_files_claim(50)), 'a hidden file is not read');
select public.mail_invoice_file_edit_as(:'OA', :'A', current_setting('mi.f3')::uuid, '{"hidden": false}');
select pg_temp.su();
update public.businesses set status = 'locked' where id = :'A';
select pg_temp.as_(null, 'service_role');
select pg_temp.check(not exists (select 1 from public.mail_invoice_files_claim(50)), 'a locked business: not read');
select pg_temp.check(not exists (select 1 from public.mail_invoice_inbox_lookup(current_setting('mi.code_a2'))) and public.mail_invoice_role(:'OA', :'A') is null,
  'a locked business: its address does not receive, nobody edits');
select pg_temp.su();
update public.businesses set status = 'active' where id = :'A';
select pg_temp.as_(null, 'service_role');
select pg_temp.check((select count(*) = 1 from public.mail_invoice_files_claim(50)), 'unlocked: read');
select pg_temp.check((public.mail_invoice_file_ai_finish(current_setting('mi.f3')::uuid, 'skipped_quota') ->> 'ai_status') = 'skipped_quota', 'skipped_quota');
select pg_temp.check((select ai_status = 'skipped_quota' and supplier is null and ai_lease_until is null from public.mail_invoice_files where id = current_setting('mi.f3')::uuid),
  'over the AI cap: skipped_quota, nothing read');
select pg_temp.refused_with(format('select public.mail_invoice_file_reread_as(%L, %L, %L)', :'VA', :'A', current_setting('mi.f3')), 'not allowed', 'a viewer does not reread');
select pg_temp.check((public.mail_invoice_file_reread_as(:'ED', :'A', current_setting('mi.f3')::uuid) ->> 'ai_status') = 'pending', 'reread: pending');
select pg_temp.check((select ai_attempts = 0 from public.mail_invoice_files where id = current_setting('mi.f3')::uuid), '"קריאה מחדש": pending again');
select pg_temp.check((public.mail_invoice_file_reread_as(:'ED', :'A', current_setting('mi.f1')::uuid) ->> 'ai_status') = 'done', 'a file read is not reread');
select pg_temp.refused_with(format('select public.mail_invoice_file_ai_finish(%L, ''pending'')', current_setting('mi.f3')), 'status done', 'the AI ends with a result');

-- ======================================================================================================================
-- 7. a person edits (money writers only)
-- ======================================================================================================================
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"category": "other"}'')', :'VA', :'A', current_setting('mi.f1')), 'not allowed', 'a viewer');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"category": "other"}'')', :'KA', :'A', current_setting('mi.f1')), 'not allowed', 'a cashier');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"category": "other"}'')', :'CAL', :'A', current_setting('mi.f1')), 'not allowed', 'a calendar member');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"category": "other"}'')', :'AG', :'A', current_setting('mi.f1')), 'not allowed', 'an agenda member');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"category": "other"}'')', :'LOC', :'A', current_setting('mi.f1')), 'not allowed', 'a member limited to locations');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"category": "other"}'')', :'OB', :'B', current_setting('mi.f1')), 'not allowed', 'another business''s owner, with their business');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"category": "other"}'')', :'OB', :'A', current_setting('mi.f1')), 'not allowed', 'another business''s owner, with A');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"category": "food"}'')', :'ED', :'A', current_setting('mi.f1')), 'category is one of', 'a category not on the list');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"total_agorot": 12.5}'')', :'ED', :'A', current_setting('mi.f1')), 'whole agorot', 'half an agora');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"total_agorot": -10000000001}'')', :'ED', :'A', current_setting('mi.f1')), 'whole agorot', 'a total out of range');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"total_agorot": "100"}'')', :'ED', :'A', current_setting('mi.f1')), 'a number', 'a total as text');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"doc_date": "2026-02-30"}'')', :'ED', :'A', current_setting('mi.f1')), 'doc_date', 'not a date');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"doc_date": "1999-12-31"}'')', :'ED', :'A', current_setting('mi.f1')), 'out of range', 'a date before 2000');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"business_id": "x"}'')', :'ED', :'A', current_setting('mi.f1')), 'unknown field', 'any other field');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{}'')', :'ED', :'A', current_setting('mi.f1')), 'nothing to change', 'an empty patch');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"hidden": "yes"}'')', :'ED', :'A', current_setting('mi.f1')), 'true / false', 'hidden as text');
select pg_temp.check((select supplier = 'ספק בדוי בע"מ' and category = 'cleaning' and edited_at is null from public.mail_invoice_files where id = current_setting('mi.f1')::uuid),
  'nothing refused changed anything');
select pg_temp.check((select (r ->> 'category') = 'renovation' and (r ->> 'doc_date') = '2026-12-01' and (r ->> 'month') = '2026-12'
   and (r ->> 'edited_by') = :'OA'
  from (select public.mail_invoice_file_edit_as(:'OA', :'A', current_setting('mi.f1')::uuid, '{"category": "renovation", "doc_date": "2026-12-01"}') r) s),
  'the owner: a category and a date — the file moves to that month');
select pg_temp.check((select (r ->> 'doc_date') is null and (r ->> 'month') = '2026-11'
  from (select public.mail_invoice_file_edit_as(:'ED', :'A', current_setting('mi.f1')::uuid, '{"doc_date": null}') r) s), 'no date: back to the received month');
select pg_temp.check((select (r ->> 'supplier') is null and (r ->> 'currency') = 'EUR'
  from (select public.mail_invoice_file_edit_as(:'SA', :'A', current_setting('mi.f1')::uuid, '{"supplier": "   ", "currency": "eur"}') r) s),
  'the super admin with an open access edits; an empty supplier is none');
select pg_temp.check((select edited_fields = array['category', 'currency', 'doc_date', 'supplier'] and total_agorot = 11700
  from public.mail_invoice_files where id = current_setting('mi.f1')::uuid), 'what was set is listed; the total — still the AI''s');
-- (from 9800 confirm also locks the five values of the document's identity)
select pg_temp.check((select (r -> 'edited_fields') = '["amount_before_vat_agorot", "category", "currency", "doc_date", "doc_type", "invoice_number", "supplier", "supplier_tax_id", "total_agorot", "vat_agorot"]'::jsonb
     and (r -> 'edited_fields') @> '["category", "currency", "doc_date", "supplier", "total_agorot"]'::jsonb and (r ->> 'total_agorot')::bigint = 11700
  from (select public.mail_invoice_file_edit_as(:'ED', :'A', current_setting('mi.f1')::uuid, '{"confirm": true}') r) s), 'confirm: no longer an estimate, nothing changed');
select pg_temp.check((select (r ->> 'total_agorot')::bigint = -5000 from (select public.mail_invoice_file_edit_as(:'ED', :'A', current_setting('mi.f2')::uuid, '{"total_agorot": -5000}') r) s),
  'a credit note: a total below 0');
select pg_temp.check((select (r ->> 'hidden')::boolean from (select public.mail_invoice_file_edit_as(:'ED', :'A', current_setting('mi.f2')::uuid, '{"hidden": true}') r) s),
  '"לא חשבונית": hidden (nothing removed)');
select pg_temp.check((select count(*) from public.mail_invoice_files where business_id = :'A') = 3, 'A still has its three files');
-- the summary: month × category of the visible files, the ILS total only, the estimates; per month the hidden files, the
-- no-file and the failed mails
--   f1 — 2026-11, renovation, EUR 117.00, confirmed; f3 — 2026-11, no category, not read yet (pending — not an estimate, from 9700); m3 — no file (Nov.);
--   m4 — no file (Sept., no file at all that month); f2 — hidden ("לא חשבונית"), moved to August (its only file);
--   m5 — failed (July, nothing else that month)
select public.mail_invoice_file_edit_as(:'ED', :'A', current_setting('mi.f2')::uuid, '{"doc_date": "2026-08-03"}');
select set_config('mi.m5', (public.mail_invoice_message_register((select inbox_id from public.mail_invoice_inbox_lookup(current_setting('mi.code_a2'))), 'em-a-5', 'a@supplier.example.test', 'יולי', '2026-07-01 09:00 Asia/Jerusalem') ->> 'id'), true);
select public.mail_invoice_message_finish(current_setting('mi.m5')::uuid, 'failed', 'bad_type');
-- (from 9700: an estimate is a file the AI read — f3 has not been read: not an estimate, one pending file — the tenth column)
select pg_temp.check((select array_agg(format('%s|%s|%s|%s|%s|%s|%s|%s|%s|%s', month, coalesce(category, '-'), files, total_agorot, estimates, foreign_files,
                                              hidden_files, no_file_messages, failed_messages, pending_files) order by month desc, category nulls last)
  from public.mail_invoice_summary_as(:'VA', :'A'))
  = array['2026-11|renovation|1|0|0|1|0|1|0|0', '2026-11|-|1|0|0|0|0|1|0|1', '2026-09|-|0|0|0|0|0|1|0|0', '2026-08|-|0|0|0|0|1|0|0|0',
          '2026-07|-|0|0|0|0|0|0|1|0'],
  'summary (a viewer reads it): per month and category; a foreign currency apart from the total; months of hidden files only, no-file or failed mails only');
select pg_temp.check((select hidden and month = '2026-08' and total_agorot = -5000 from public.mail_invoice_files where id = current_setting('mi.f2')::uuid),
  'a hidden file is still there, in its month (the server lists it and may restore it)');
select public.mail_invoice_file_edit_as(:'ED', :'A', current_setting('mi.f1')::uuid, '{"currency": "ILS"}');
select pg_temp.check((select total_agorot = 11700 and estimates = 0 and foreign_files = 0 from public.mail_invoice_summary_as(:'OA', :'A')
  where month = '2026-11' and category = 'renovation'), 'in ILS: in the total');
select public.mail_invoice_file_edit_as(:'ED', :'A', current_setting('mi.f2')::uuid, '{"hidden": false, "doc_date": "2026-11-20", "currency": "ILS"}');
select pg_temp.check((select files = 2 and total_agorot = -5000 and estimates = 1 and pending_files = 1 and hidden_files = 0 from public.mail_invoice_summary_as(:'OA', :'A')
  where month = '2026-11' and category is null)
  and not exists (select 1 from public.mail_invoice_summary_as(:'OA', :'A') where month = '2026-08'),
  'restored to November: counted again, the credit note below 0 in the total; August is gone');
select public.mail_invoice_file_edit_as(:'ED', :'A', current_setting('mi.f2')::uuid, '{"hidden": true}');
select pg_temp.check(not exists (select 1 from public.mail_invoice_summary_as(:'OB', :'B') where month = '2026-09'), 'B''s summary: B''s only');
select pg_temp.refused_with(format('select * from public.mail_invoice_summary_as(%L, %L)', :'KA', :'A'), 'not allowed', 'summary: not a cashier');
select pg_temp.refused_with(format('select * from public.mail_invoice_summary_as(%L, %L)', :'CAL', :'A'), 'not allowed', 'summary: not a calendar member');
select pg_temp.refused_with(format('select * from public.mail_invoice_summary_as(%L, %L)', :'OB', :'A'), 'not allowed', 'summary: not another business''s owner');

-- ======================================================================================================================
-- 8. the browser: read only, money readers only, their business only
-- ======================================================================================================================
create or replace function pg_temp.seen(uid text) returns int[] language plpgsql as $$
declare r int[];
begin
  perform pg_temp.as_(uid);
  select array[(select count(*) from public.mail_invoice_inboxes)::int, (select count(*) from public.mail_invoice_messages)::int,
               (select count(*) from public.mail_invoice_files)::int] into r;
  perform pg_temp.su();
  return r;
end $$;
select pg_temp.su();
select pg_temp.check(pg_temp.seen(:'OA') = array[2, 5, 3], 'the owner: A''s addresses, mails and files');
select pg_temp.check(pg_temp.seen(:'ED') = array[0, 5, 3], 'an editor: the mails and files — never the address');
select pg_temp.check(pg_temp.seen(:'VA') = array[0, 5, 3], 'a viewer reads them');
select pg_temp.check(pg_temp.seen(:'KA') = array[0, 0, 0], 'a cashier: nothing');
select pg_temp.check(pg_temp.seen(:'CAL') = array[0, 0, 0], 'a calendar member: nothing');
select pg_temp.check(pg_temp.seen(:'AG') = array[0, 0, 0], 'an agenda member: nothing');
select pg_temp.check(pg_temp.seen(:'LOC') = array[0, 0, 0], 'a member limited to locations: nothing');
select pg_temp.check(pg_temp.seen(:'SA') = array[0, 5, 3], 'the super admin with an open finance access: A''s mails and files (not the address)');
select pg_temp.check(pg_temp.seen(:'OB') = array[1, 400, 1], 'B''s owner: only B''s');
select pg_temp.as_(:'OA');
select pg_temp.refused_with(format('update public.mail_invoice_files set category = ''other'' where id = %L', current_setting('mi.f1')), 'permission denied', 'the owner does not write from the browser');
select pg_temp.refused_with(format('insert into public.mail_invoice_messages (business_id, provider_email_id) values (%L, ''x'')', :'A'), 'permission denied', 'nor insert');
select pg_temp.refused_with(format('delete from public.mail_invoice_files where id = %L', current_setting('mi.f1')), 'permission denied', 'nor remove');
select pg_temp.refused_with(format('select public.mail_invoice_file_edit_as(%L, %L, %L, ''{"hidden": true}'')', :'OA', :'A', current_setting('mi.f1')), 'permission denied', 'nor call the server''s functions');
select pg_temp.as_(null, 'anon');
select pg_temp.refused_with('select count(*) from public.mail_invoice_files', 'permission denied', 'anon reads nothing');
select pg_temp.su();

-- ======================================================================================================================
-- 9. the backup
-- ======================================================================================================================
select pg_temp.check(public.backup_tables_personal() = array[
    'leads', 'lead_activities', 'treatment_types', 'client_treatments', 'client_sessions', 'client_photos',
    'declaration_templates', 'declaration_requests', 'declarations', 'declaration_copy_links', 'client_file_access', 'client_file_views',
    'booking_settings', 'booking_services', 'appointments', 'appointment_events',
    'lead_staff', 'lead_departments', 'lead_department_rules', 'lead_routing', 'lead_notifications', 'site_requests', 'social_messages',
    'departments', 'work_tracks', 'employees', 'employee_private', 'attendance_approvers', 'timeclock_settings',
    'time_entries', 'time_entry_events', 'time_requests', 'absences', 'attendance_months', 'attendance_month_events',
    'form101_requests', 'form101_submissions',
    'debt_reminder_settings', 'debt_reminders', 'debt_reminder_stops', 'orders', 'order_lines',
    'mail_invoice_messages', 'mail_invoice_files']::text[],
  'the personal backup: everything 9200 had, in the same order, and the mails and the files');
select pg_temp.check(not ('mail_invoice_inboxes' = any (public.backup_tables() || public.backup_tables_personal())),
  'never the addresses (the code and the Gmail link are routing secrets)');
select pg_temp.check(public.backup_file_buckets() = array['client-files', 'form101-files', 'attendance-files', 'delivered-documents', 'finance-files', 'mail-invoices']::text[],
  'the file copies: the five buckets and mail-invoices');
select pg_temp.check((select md5(prosrc) = 'a0b8c4fe12c4b24d4a711b651077838f' from pg_proc where oid = 'public.backup_tables()'::regprocedure), 'backup_tables() untouched');
-- what 9200's export needs of a table: a primary key and business_id (security-phase4.check.sql exports every personal table;
-- here the local database may hold 6900's backup_export_after, since cpa-rules-stage2.check.sql runs 6900 again)
select pg_temp.check(not exists (select 1 from unnest(array['mail_invoice_messages', 'mail_invoice_files']) t
   where not exists (select 1 from pg_index i where i.indrelid = ('public.' || t)::regclass and i.indisprimary)
      or not exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = t and c.column_name = 'business_id')),
  'each table: a primary key and a business_id');
insert into storage.objects (bucket_id, name, metadata) values ('mail-invoices', :'A' || '/2026-11/00000000-0000-4000-8000-000000009601.pdf', '{"eTag": "e1", "size": 1000}');
select pg_temp.check((select bool_or(x ->> 'bucket' = 'mail-invoices') from jsonb_array_elements(public.backup_files_due(:'A')) x)
  and not exists (select 1 from jsonb_array_elements(public.backup_files_due(:'B')) x where x ->> 'bucket' = 'mail-invoices'),
  'the bucket''s file is due for A''s file copy (not B''s)');
select pg_temp.check((public.backup_file_start(:'A', 'mail-invoices', :'A' || '/2026-11/00000000-0000-4000-8000-000000009601.pdf') ->> 'status') = 'running',
  'a copy of it starts (the check of backup_files allows the bucket)');

-- ======================================================================================================================
-- 10. run again over rows of before: backup_files rows of two businesses with 9200's check of five buckets, and the mail rows
-- ======================================================================================================================
alter table public.backup_files drop constraint backup_files_source_bucket_9600_check;
select set_config('session_replication_role', 'replica', true);   -- the copy started above (backup_files is append-only)
delete from public.backup_files where source_bucket = 'mail-invoices';
select set_config('session_replication_role', 'origin', true);
alter table public.backup_files add constraint backup_files_source_bucket_check
  check (source_bucket in ('client-files', 'form101-files', 'attendance-files', 'delivered-documents', 'finance-files'));
insert into public.backup_files (business_id, source_bucket, source_name, source_id, object_path) values
  (:'A', 'client-files', :'A' || '/00000000-0000-0000-0000-000000009601/p.webp', gen_random_uuid(), 'mi-test/a.enc'),
  (:'B', 'finance-files', :'B' || '/x/receipt-b.pdf', gen_random_uuid(), 'mi-test/b.enc');
create temp table mi_before as
  select 'backup_files' t, to_jsonb(x) j from public.backup_files x
  union all select 'inboxes', to_jsonb(x) from public.mail_invoice_inboxes x
  union all select 'messages', to_jsonb(x) from public.mail_invoice_messages x
  union all select 'files', to_jsonb(x) from public.mail_invoice_files x;
-- the live order: 9600, then 9700, then 9800, then 9900 (mail_invoice_summary_as's columns changed — 9600 again first needs it
-- removed; 9800 removes the old register / AI answer 9600 makes again: the headers of 9700 and 9800; 9900 brings back its
-- register / ai_finish / edit_as / same_document over 9800's). In this transaction, rolled back.
drop function public.mail_invoice_summary_as(uuid, uuid);
\i supabase/migrations/20261228009600_mail_invoices.sql
\i supabase/migrations/20261228009700_mail_invoices_utilities.sql
\i supabase/migrations/20261228009800_mail_invoice_links.sql
\i supabase/migrations/20261228009900_mail_invoice_delete.sql
select pg_temp.check((select count(*) from mi_before) = (select count(*) from (
    select to_jsonb(x) j from public.backup_files x union all select to_jsonb(x) from public.mail_invoice_inboxes x
    union all select to_jsonb(x) from public.mail_invoice_messages x union all select to_jsonb(x) from public.mail_invoice_files x) s)
  and not exists (select j from mi_before except all (
    select to_jsonb(x) from public.backup_files x union all select to_jsonb(x) from public.mail_invoice_inboxes x
    union all select to_jsonb(x) from public.mail_invoice_messages x union all select to_jsonb(x) from public.mail_invoice_files x)),
  'run again: every row there before is the same (backup_files of A and B, and the mail rows)');
select pg_temp.check(not exists (select 1 from pg_constraint where conrelid = 'public.backup_files'::regclass and conname = 'backup_files_source_bucket_check')
  and exists (select 1 from pg_constraint where conrelid = 'public.backup_files'::regclass and conname = 'backup_files_source_bucket_9600_check' and convalidated),
  '9200''s check of five buckets replaced by the check of six (validated over the rows there)');
select pg_temp.refused_with(format('insert into public.backup_files (business_id, source_bucket, source_name, source_id, object_path) values (%L, ''store-media'', %L, gen_random_uuid(), ''mi-test/c.enc'')',
  :'A', :'A' || '/x/y.webp'), 'backup_files_source_bucket_9600_check', 'a bucket that is not backed up is still refused');
select pg_temp.check((select count(*) = 51 from pg_policies p where p.schemaname = 'public' and p.tablename like 'mail\_invoice\_%' and p.policyname not like '%\_owner\_only')
  and (select count(*) = count(distinct (p.tablename, p.policyname)) from pg_policies p where p.schemaname = 'public' and p.tablename like 'mail\_invoice\_%')
  and not exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'mail\_invoice\_%'
                    and (not c.relrowsecurity or not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname
                                                                and p.policyname = c.relname || '_business_gate'))),
  'no policy twice (every mail_invoice_ table: 9 of 9600 each, 8 restrictive of the links, 8 restrictive each of the deleted and the re-read runs (9900), the owner''s); every one with RLS and a business gate');

rollback;
