-- Security, phase 4 (migration 20261224009200) on a real Postgres (tests/sql/run.sh).
-- Fixtures only, ids of their own (…0092…); fictional: example.test emails, 050-00000NN phones.
--   Clinic A (0092a0b0)  owner OA; customers LA (050-0000091, a signed declaration DA), LA2 (050-0000092);
--                        employees EA (050-0000093), EA2 (no phone); invited IA (no phone), IA2 (050-0000094); the clock's QR code
--   Clinic B (0092b0b0)  owner OB; customer LB (050-0000095, declaration DB); employee EB (050-0000096); the clock's QR code
--   Clinic C (0092c0b0)  owner OC; nothing else (AI only)
-- 0. The database as before 9200, as far as rows go: links made without a factor (and a form 101 link of 30 days), a monthly
--    backup of A finished the old way (plain), stored files of A and B, the AI ledger of A, B and C. Their md5 is taken.
-- 1. The file run twice: those rows unchanged; the new tables — RLS on, no policy, nothing for the browser's roles; the
--    functions — the server only.
-- 2. Backups: the books' tables (6900's 33, the function untouched) and the personal ones apart (never a secret, never both),
--    the clock token and QR code only hashed, the sealed finish, the personal run (sealed only — the database refuses a plain
--    one; its own tables only; 12 months, then it may go with no yearly copy; due — the last month), the file copies (due,
--    start, the Storage guard, finish, a new version, gone, retention, a stale copy, pending, another business), the drills.
-- 3. The links' second factor: /hc, /f, /join — ask, wrong, bad answer, lock after 5, 10 openings, expired / used / revoked,
--    an old link (factor from the source), no phone (no_factor, then link_factor_set with the number), no email factor; a
--    new form 101 link — 7 days.
-- 4. AI caps: the month in Israel, actual else estimated, cancelled and benchmark, the business / platform caps, the estimate,
--    the holds (counted, released, 10 minutes), a custom cap, the 80% / 100% alerts once, the overview.
-- Everything is rolled back at the end. Every check raises "CHECK FAILED: …" when the database does not behave.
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
create or replace function pg_temp.h(t text) returns text language sql as $$ select encode(sha256(convert_to(t, 'UTF8')), 'hex') $$;
create or replace function pg_temp.fc(k text, t text, a text) returns jsonb language sql as $$ select public.link_factor_check(k, pg_temp.h(t), a) $$;
create or replace function pg_temp.res(k text, t text, a text) returns text language sql as $$ select pg_temp.fc(k, t, a)->>'result' $$;

begin;
-- ---- the world (as the database owner, like the server's own writes) --------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000092a001', 'oa@p4-a.example.test'), ('00000000-0000-0000-0000-00000092b001', 'ob@p4-b.example.test'),
  ('00000000-0000-0000-0000-00000092c001', 'oc@p4-c.example.test'),
  ('00000000-0000-0000-0000-00000092a002', 'Ia.Member@P4-A.example.test'), ('00000000-0000-0000-0000-00000092a003', 'ia2@p4-a.example.test');
insert into public.businesses (id, name, slug) values
  ('00000000-0000-0000-0000-00000092a0b0', 'Clinic A 92', 'clinic-a-92'), ('00000000-0000-0000-0000-00000092b0b0', 'Clinic B 92', 'clinic-b-92'),
  ('00000000-0000-0000-0000-00000092c0b0', 'Clinic C 92', 'clinic-c-92');
insert into public.business_members (business_id, user_id, role, access) values
  ('00000000-0000-0000-0000-00000092a0b0', '00000000-0000-0000-0000-00000092a001', 'owner', 'full'),
  ('00000000-0000-0000-0000-00000092b0b0', '00000000-0000-0000-0000-00000092b001', 'owner', 'full'),
  ('00000000-0000-0000-0000-00000092c0b0', '00000000-0000-0000-0000-00000092c001', 'owner', 'full'),
  ('00000000-0000-0000-0000-00000092a0b0', '00000000-0000-0000-0000-00000092a002', 'editor', 'calendar'),
  ('00000000-0000-0000-0000-00000092a0b0', '00000000-0000-0000-0000-00000092a003', 'editor', 'calendar');
update public.profiles set current_business_id = '00000000-0000-0000-0000-00000092a0b0' where id = '00000000-0000-0000-0000-00000092a001';
update public.profiles set current_business_id = '00000000-0000-0000-0000-00000092b0b0' where id = '00000000-0000-0000-0000-00000092b001';
update public.profiles set current_business_id = '00000000-0000-0000-0000-00000092c0b0' where id = '00000000-0000-0000-0000-00000092c001';
insert into public.leads (id, user_id, business_id, name, phone) values
  ('00000000-0000-0000-0000-00000092a0d1', '00000000-0000-0000-0000-00000092a001', '00000000-0000-0000-0000-00000092a0b0', 'לקוחה א', '050-0000091'),
  ('00000000-0000-0000-0000-00000092a0d2', '00000000-0000-0000-0000-00000092a001', '00000000-0000-0000-0000-00000092a0b0', 'לקוחה ב', '050-0000092'),
  ('00000000-0000-0000-0000-00000092b0d1', '00000000-0000-0000-0000-00000092b001', '00000000-0000-0000-0000-00000092b0b0', 'לקוחה ג', '050-0000095');
insert into public.declaration_templates (id, business_id, title, fields) values
  ('00000000-0000-0000-0000-00000092a0c1', '00000000-0000-0000-0000-00000092a0b0', 'הצהרת בריאות', '[{"key": "chronic", "type": "yesno", "label": "מחלה כרונית?"}]'),
  ('00000000-0000-0000-0000-00000092b0c1', '00000000-0000-0000-0000-00000092b0b0', 'הצהרת בריאות', '[{"key": "chronic", "type": "yesno", "label": "מחלה כרונית?"}]');
update public.declaration_templates set status = 'approved', approved_by = '00000000-0000-0000-0000-00000092a001'
 where id in ('00000000-0000-0000-0000-00000092a0c1', '00000000-0000-0000-0000-00000092b0c1');
insert into public.declaration_requests (id, business_id, lead_id, template_ids, token_hash) values
  ('00000000-0000-0000-0000-00000092a0e1', '00000000-0000-0000-0000-00000092a0b0', '00000000-0000-0000-0000-00000092a0d1',
   '{00000000-0000-0000-0000-00000092a0c1}', pg_temp.h('p4-req-a1')),
  ('00000000-0000-0000-0000-00000092b0e1', '00000000-0000-0000-0000-00000092b0b0', '00000000-0000-0000-0000-00000092b0d1',
   '{00000000-0000-0000-0000-00000092b0c1}', pg_temp.h('p4-req-b1'));
insert into public.declarations (id, business_id, lead_id, request_id, template_id, template_version, signer_name, signature_path, pdf_path, pdf_sha256)
select d, b, l, r, t, 1, 'חותמת בדיקה', b::text || '/' || l::text || '/s.png', b::text || '/' || l::text || '/d.pdf', repeat('a', 64)
  from (values
    ('00000000-0000-0000-0000-00000092a0f1'::uuid, '00000000-0000-0000-0000-00000092a0b0'::uuid, '00000000-0000-0000-0000-00000092a0d1'::uuid,
     '00000000-0000-0000-0000-00000092a0e1'::uuid, '00000000-0000-0000-0000-00000092a0c1'::uuid),
    ('00000000-0000-0000-0000-00000092b0f1', '00000000-0000-0000-0000-00000092b0b0', '00000000-0000-0000-0000-00000092b0d1',
     '00000000-0000-0000-0000-00000092b0e1', '00000000-0000-0000-0000-00000092b0c1')) v(d, b, l, r, t);
insert into public.employees (id, user_id, business_id, name, phone, token) values
  ('00000000-0000-0000-0000-00000092a0e5', '00000000-0000-0000-0000-00000092a001', '00000000-0000-0000-0000-00000092a0b0', 'עובדת א', '050-0000093', 'tok92-a-AAAAAAAAAAAAAAAAAAAAAAAAAA'),
  ('00000000-0000-0000-0000-00000092a0e6', '00000000-0000-0000-0000-00000092a001', '00000000-0000-0000-0000-00000092a0b0', 'עובד בלי טלפון', '', 'tok92-a2-AAAAAAAAAAAAAAAAAAAAAAAAA'),
  ('00000000-0000-0000-0000-00000092b0e5', '00000000-0000-0000-0000-00000092b001', '00000000-0000-0000-0000-00000092b0b0', 'עובד ב', '050-0000096', 'tok92-b-BBBBBBBBBBBBBBBBBBBBBBBBBB');

insert into public.timeclock_settings (user_id, business_id, site_code) values
  ('00000000-0000-0000-0000-00000092a001', '00000000-0000-0000-0000-00000092a0b0', 'p4SiteCodeA-AAAAAAAAAAAA'),
  ('00000000-0000-0000-0000-00000092b001', '00000000-0000-0000-0000-00000092b0b0', 'p4SiteCodeB-BBBBBBBBBBBB');

-- links as they were before 9200: no factor (the trigger fills one — taken away again, as on a row made before), and a form
-- 101 link of 30 days (the trigger of 9200 is off for it)
alter table public.form101_requests disable trigger b_form101_request_week;
insert into public.declaration_copy_links (id, business_id, lead_id, declaration_id, token_hash, expires_at, open_count, opened_at) values
  ('00000000-0000-0000-0000-00000092a011', '00000000-0000-0000-0000-00000092a0b0', '00000000-0000-0000-0000-00000092a0d1',
   '00000000-0000-0000-0000-00000092a0f1', pg_temp.h('p4-hc-old'), now() + interval '7 days', 2, now() - interval '1 day'),
  ('00000000-0000-0000-0000-00000092b011', '00000000-0000-0000-0000-00000092b0b0', '00000000-0000-0000-0000-00000092b0d1',
   '00000000-0000-0000-0000-00000092b0f1', pg_temp.h('p4-hc-old-b'), now() + interval '7 days', 0, null);
insert into public.form101_requests (id, business_id, employee_id, tax_year, token_hash, expires_at) values
  ('00000000-0000-0000-0000-00000092a021', '00000000-0000-0000-0000-00000092a0b0', '00000000-0000-0000-0000-00000092a0e5', 2026, pg_temp.h('p4-f-old'), now() + interval '30 days'),
  ('00000000-0000-0000-0000-00000092b021', '00000000-0000-0000-0000-00000092b0b0', '00000000-0000-0000-0000-00000092b0e5', 2026, pg_temp.h('p4-f-old-b'), now() + interval '30 days');
alter table public.form101_requests enable trigger b_form101_request_week;
insert into public.member_invites (id, business_id, user_id, token_hash, access, phone, expires_at) values
  ('00000000-0000-0000-0000-00000092a031', '00000000-0000-0000-0000-00000092a0b0', '00000000-0000-0000-0000-00000092a002', pg_temp.h('p4-j-old'), 'calendar', null, now() + interval '48 hours'),
  ('00000000-0000-0000-0000-00000092a032', '00000000-0000-0000-0000-00000092a0b0', '00000000-0000-0000-0000-00000092a003', pg_temp.h('p4-j-old2'), 'calendar', '050-0000094', now() + interval '48 hours');
update public.declaration_copy_links set factor_kind = null, factor_hash = null where id in ('00000000-0000-0000-0000-00000092a011', '00000000-0000-0000-0000-00000092b011');
update public.form101_requests set factor_kind = null, factor_hash = null where id in ('00000000-0000-0000-0000-00000092a021', '00000000-0000-0000-0000-00000092b021');
update public.member_invites set factor_kind = null, factor_hash = null where id in ('00000000-0000-0000-0000-00000092a031', '00000000-0000-0000-0000-00000092a032');

-- stored files: A's photo, form 101 file and expense file; B's photo; one of A still uploading (no metadata); a public bucket
insert into storage.objects (id, bucket_id, name, metadata) values
  ('00000000-0000-0000-0000-00000092a0a1', 'client-files', '00000000-0000-0000-0000-00000092a0b0/00000000-0000-0000-0000-00000092a0d1/p1.webp', '{"eTag": "\"e1\"", "size": 1200}'),
  ('00000000-0000-0000-0000-00000092a0a2', 'form101-files', '00000000-0000-0000-0000-00000092a0b0/00000000-0000-0000-0000-00000092a0e5/f.pdf', '{"eTag": "\"e2\"", "size": 3400}'),
  ('00000000-0000-0000-0000-00000092a0a3', 'finance-files', '00000000-0000-0000-0000-00000092a0b0/x/receipt.pdf', '{"eTag": "\"e3\"", "size": 99}'),
  ('00000000-0000-0000-0000-00000092a0a4', 'client-files', '00000000-0000-0000-0000-00000092a0b0/00000000-0000-0000-0000-00000092a0d1/uploading.webp', null),
  ('00000000-0000-0000-0000-00000092a0a5', 'store-media', '00000000-0000-0000-0000-00000092a0b0/pic.webp', '{"eTag": "\"e5\""}'),
  ('00000000-0000-0000-0000-00000092b0a1', 'client-files', '00000000-0000-0000-0000-00000092b0b0/00000000-0000-0000-0000-00000092b0d1/p1.webp', '{"eTag": "\"b1\"", "size": 800}');

-- A's monthly backup of 11.2026, the old way (plain gzip)
do $$ declare r jsonb; begin
  r := public.backup_run_start('monthly', '2026-11', '00000000-0000-0000-0000-00000092a0b0');
  insert into storage.objects (bucket_id, name, metadata) values ('backups', r->>'object_path', '{"size": 10}');
  perform public.backup_run_finish((r->>'id')::uuid, repeat('c', 64), 10, '{"documents": 0}');
  perform set_config('p4.run_a', r->>'id', true);
end $$;

-- the AI ledger: A — 15 actual, 2 estimated only, 50 cancelled, 30 a benchmark, 100 last month; B — 100; C — nothing now
insert into public.ai_generations (user_id, business_id, generation_type, provider, model, status, estimated_cost_usd, actual_cost_usd, meta, created_at) values
  (null, '00000000-0000-0000-0000-00000092a0b0', 'text', 'p4', 'm', 'succeeded', 9, 15, '{}', now()),
  (null, '00000000-0000-0000-0000-00000092a0b0', 'image', 'p4', 'm', 'running', 2, null, '{}', now()),
  (null, '00000000-0000-0000-0000-00000092a0b0', 'video', 'p4', 'm', 'cancelled', 50, 50, '{}', now()),
  (null, '00000000-0000-0000-0000-00000092a0b0', 'video', 'p4', 'm', 'succeeded', 30, 30, '{"benchmark": true}', now()),
  (null, '00000000-0000-0000-0000-00000092a0b0', 'text', 'p4', 'm', 'succeeded', 100, 100, '{}', now() - interval '40 days'),
  (null, '00000000-0000-0000-0000-00000092b0b0', 'video', 'p4', 'm', 'succeeded', 100, 100, '{}', now()),
  -- the month's edge in Israel: 30.11 23:30 (November) and 1.12 00:30 (December)
  (null, '00000000-0000-0000-0000-00000092c0b0', 'text', 'p4', 'm', 'succeeded', 1000, 1000, '{}', '2026-11-30 21:30+00'),
  (null, '00000000-0000-0000-0000-00000092c0b0', 'text', 'p4', 'm', 'succeeded', 1, 1, '{}', '2026-11-30 22:30+00');

create temp table p4_before on commit drop as select md5(concat_ws('#',
  (select string_agg((to_jsonb(x) - array['encrypted', 'key_id', 'factor_kind', 'factor_hash', 'failed_attempts', 'locked_at', 'open_count'])::text || coalesce(to_jsonb(x)->>'open_count', ''), '|' order by x.id) from public.declaration_copy_links x),
  (select string_agg((to_jsonb(x) - array['encrypted', 'key_id', 'factor_kind', 'factor_hash', 'failed_attempts', 'locked_at', 'open_count'])::text || coalesce(to_jsonb(x)->>'open_count', ''), '|' order by x.id) from public.form101_requests x),
  (select string_agg((to_jsonb(x) - array['encrypted', 'key_id', 'factor_kind', 'factor_hash', 'failed_attempts', 'locked_at', 'open_count'])::text || coalesce(to_jsonb(x)->>'open_count', ''), '|' order by x.id) from public.member_invites x),
  (select string_agg((to_jsonb(x) - array['encrypted', 'key_id', 'factor_kind', 'factor_hash', 'failed_attempts', 'locked_at', 'open_count'])::text || coalesce(to_jsonb(x)->>'open_count', ''), '|' order by x.id) from public.backup_runs x),
  (select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.ai_generations x),
  (select string_agg(to_jsonb(x)::text, '|' order by x.id) from storage.objects x),
  (select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.employees x),
  (select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.leads x),
  (select string_agg(to_jsonb(x)::text, '|' order by x.business_id) from public.timeclock_settings x))) as m;

-- ======================================================================================================================
-- 1. the file again, twice: nothing of the rows changes
-- ======================================================================================================================
\i supabase/migrations/20261224009200_security_phase4.sql
\i supabase/migrations/20261224009200_security_phase4.sql
select pg_temp.check((select m from p4_before) = md5(concat_ws('#',
  (select string_agg((to_jsonb(x) - array['encrypted', 'key_id', 'factor_kind', 'factor_hash', 'failed_attempts', 'locked_at', 'open_count'])::text || coalesce(to_jsonb(x)->>'open_count', ''), '|' order by x.id) from public.declaration_copy_links x),
  (select string_agg((to_jsonb(x) - array['encrypted', 'key_id', 'factor_kind', 'factor_hash', 'failed_attempts', 'locked_at', 'open_count'])::text || coalesce(to_jsonb(x)->>'open_count', ''), '|' order by x.id) from public.form101_requests x),
  (select string_agg((to_jsonb(x) - array['encrypted', 'key_id', 'factor_kind', 'factor_hash', 'failed_attempts', 'locked_at', 'open_count'])::text || coalesce(to_jsonb(x)->>'open_count', ''), '|' order by x.id) from public.member_invites x),
  (select string_agg((to_jsonb(x) - array['encrypted', 'key_id', 'factor_kind', 'factor_hash', 'failed_attempts', 'locked_at', 'open_count'])::text || coalesce(to_jsonb(x)->>'open_count', ''), '|' order by x.id) from public.backup_runs x),
  (select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.ai_generations x),
  (select string_agg(to_jsonb(x)::text, '|' order by x.id) from storage.objects x),
  (select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.employees x),
  (select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.leads x),
  (select string_agg(to_jsonb(x)::text, '|' order by x.business_id) from public.timeclock_settings x))), 'the file run twice: no row changed');
select pg_temp.check((select bool_and(factor_hash is null and failed_attempts = 0 and locked_at is null) from (
    select factor_hash, failed_attempts, locked_at from public.declaration_copy_links where id in ('00000000-0000-0000-0000-00000092a011', '00000000-0000-0000-0000-00000092b011')
    union all select factor_hash, failed_attempts, locked_at from public.form101_requests where id in ('00000000-0000-0000-0000-00000092a021', '00000000-0000-0000-0000-00000092b021')
    union all select factor_hash, failed_attempts, locked_at from public.member_invites where id in ('00000000-0000-0000-0000-00000092a031', '00000000-0000-0000-0000-00000092a032')) z)
  and (select open_count = 2 from public.declaration_copy_links where id = '00000000-0000-0000-0000-00000092a011')
  and (select open_count = 0 from public.form101_requests where id = '00000000-0000-0000-0000-00000092a021'),
  'the old links: no factor written on them, no attempt, the copy link''s 2 openings kept');
select pg_temp.check((select count(*) = 1 from public.ai_spend_settings), 'one settings row, after two runs');
select pg_temp.check((select platform_monthly_cap_usd = 150 and business_monthly_cap_usd = 20 and alert_pct = 80 from public.ai_spend_settings),
  'the defaults: 150 / 20 / 80%');
select pg_temp.check((select expires_at > now() + interval '29 days' from public.form101_requests where id = '00000000-0000-0000-0000-00000092a021'),
  'a form 101 link made before keeps its 30 days');

-- the new tables: RLS on, no policy, nothing for the browser
select pg_temp.check(bool_and(c.relrowsecurity) and count(*) = 6, 'RLS on the six new tables')
  from pg_class c where c.oid in ('public.backup_files'::regclass, 'public.backup_restore_checks'::regclass, 'public.ai_spend_settings'::regclass,
                                  'public.ai_business_caps'::regclass, 'public.ai_spend_alerts'::regclass, 'public.ai_spend_holds'::regclass);
-- (a re-run of 6000 / 6400 — as other check files do — adds its restrictive _calendar_only to every table with RLS: it opens nothing)
select pg_temp.check(not exists (select 1 from pg_policies where tablename in ('backup_files', 'backup_restore_checks', 'ai_spend_settings',
  'ai_business_caps', 'ai_spend_alerts', 'ai_spend_holds') and (permissive = 'PERMISSIVE' or policyname not like '%_calendar_only')), 'no permissive policy on them');
select pg_temp.check(not exists (select 1 from unnest(array['anon', 'authenticated']) r,
    unnest(array['public.backup_files', 'public.backup_restore_checks', 'public.ai_spend_settings', 'public.ai_business_caps', 'public.ai_spend_alerts',
                 'public.ai_spend_holds']) t,
    unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
  where has_table_privilege(r, t, p)), 'anon / authenticated: no privilege on any new table');
-- the functions: the server's — service_role only; the helpers — nobody
select pg_temp.check(not exists (select 1 from pg_proc p, unnest(array['anon', 'authenticated']) r
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('backup_run_finish_sealed', 'backup_file_buckets', 'backup_files_due', 'backup_file_start', 'backup_file_finish',
       'backup_file_fail', 'backup_files_mark_gone', 'backup_files_expirable', 'backup_file_expire', 'backup_file_orphans',
       'backup_restore_check_add', 'backup_restore_status', 'link_factor_norm', 'link_factor_hash', 'link_factor_source', 'link_factor_set',
       'link_factor_check', 'link_factor_fill', 'form101_request_week', 'backup_files_guard', 'ai_spend_month', 'ai_spend_check',
       'ai_spend_alert_claim', 'ai_cap_set', 'backup_tables', 'backup_row', 'storage_objects_keep', 'backup_tables_personal',
       'backup_counts_fit', 'backup_due_personal', 'backup_files_pending', 'ai_spend_release', 'ai_spend_overview', 'backup_run_start',
       'backup_run_finish', 'backup_export_after', 'backup_may_expire')
     and has_function_privilege(r, p.oid, 'execute')), 'no function of 9200 for anon / authenticated');
select pg_temp.check(has_function_privilege('service_role', 'public.link_factor_check(text, text, text)', 'execute')
  and has_function_privilege('service_role', 'public.ai_spend_check(uuid, numeric)', 'execute')
  and has_function_privilege('service_role', 'public.backup_file_start(uuid, text, text)', 'execute')
  and not has_function_privilege('service_role', 'public.link_factor_hash(text, text, text)', 'execute')
  and has_function_privilege('service_role', 'public.backup_files_pending(uuid)', 'execute')
  and has_function_privilege('service_role', 'public.backup_due_personal(date)', 'execute')
  and has_function_privilege('service_role', 'public.ai_spend_release(uuid)', 'execute')
  and has_function_privilege('service_role', 'public.ai_spend_overview(text)', 'execute')
  and not has_function_privilege('service_role', 'public.backup_counts_fit(text, jsonb)', 'execute')
  and not has_function_privilege('service_role', 'public.link_factor_fill()', 'execute'),
  'the server calls the entry points, not the helpers');

-- ======================================================================================================================
-- 2. backups
-- ======================================================================================================================
select pg_temp.check(public.backup_tables() = array['businesses', 'register_settings', 'business_finance_profile', 'business_locations', 'registers',
  'documents', 'document_cancellations', 'tax_allocations', 'tax_allocation_rules', 'document_deliveries', 'document_delivery_files',
  'payments', 'sales', 'sale_refunds', 'register_shifts', 'expenses', 'quotes', 'journal_entries', 'finance_period_locks', 'finance_counters',
  'finance_audit_log', 'payment_plans', 'payment_plan_items', 'payment_requests', 'recurring_plans', 'recurring_charges', 'client_packages',
  'client_package_uses', 'bank_statements', 'bank_lines', 'bank_matches', 'bank_deposits', 'bank_deposit_cheques']::text[],
  'the books: exactly 6900''s 33 tables, in the same order');
select pg_temp.check((select md5(prosrc) = 'a0b8c4fe12c4b24d4a711b651077838f' from pg_proc where oid = 'public.backup_tables()'::regprocedure),
  'backup_tables() is 6900''s, untouched');
select pg_temp.check(public.backup_tables_personal() @> array['leads', 'declarations', 'client_photos', 'client_treatments', 'client_sessions', 'appointments',
  'employees', 'employee_private', 'time_entries', 'absences', 'form101_requests', 'form101_submissions', 'social_messages', 'orders',
  'client_file_views', 'timeclock_settings']::text[], 'the personal and medical tables: apart');
select pg_temp.check(not (public.backup_tables() && public.backup_tables_personal()), 'no table in both');
select pg_temp.check(not ((public.backup_tables() || public.backup_tables_personal()) && array['business_members', 'member_invites', 'member_doc_codes', 'payment_accounts',
  'payment_accounts_live', 'tax_authority_connections', 'social_accounts', 'meta_connections', 'profiles', 'push_subscriptions',
  'shopper_account_codes', 'shopper_account_sessions', 'stores', 'ai_spend_holds']::text[]), 'never a login, a key or a token');
select pg_temp.check(cardinality(public.backup_tables_personal()) = (select count(distinct t) from unnest(public.backup_tables_personal()) t), 'no personal table twice');
-- every table is there, has a primary key and (but the two of before) a business_id
select pg_temp.check(not exists (select 1 from unnest(public.backup_tables() || public.backup_tables_personal()) t
   where to_regclass('public.' || t) is null
      or not exists (select 1 from pg_index i where i.indrelid = ('public.' || t)::regclass and i.indisprimary)
      or (t not in ('businesses', 'tax_allocation_rules') and not exists (select 1 from information_schema.columns c
            where c.table_schema = 'public' and c.table_name = t and c.column_name = 'business_id'))),
  'every table of either backup: there, a primary key, a business_id');
-- each table exports for A without error, and only A's rows
do $$ declare t text; r jsonb; begin
  foreach t in array public.backup_tables() || public.backup_tables_personal() loop
    r := public.backup_export_after('00000000-0000-0000-0000-00000092a0b0', t, null, 10000);
    if t not in ('businesses', 'tax_allocation_rules') and exists (select 1 from jsonb_array_elements(r->'rows') x
         where x->>'business_id' is distinct from '00000000-0000-0000-0000-00000092a0b0') then
      raise exception 'CHECK FAILED: % exports another business''s row', t; end if;
  end loop;
end $$;
select pg_temp.refused_with($$select public.backup_export_after('00000000-0000-0000-0000-00000092a0b0', 'business_members', null, 10)$$,
  'not a table of the backup', 'a table of neither list');
select pg_temp.check((select (r->>'count')::int = 2 and (select bool_and(not (x ? 'token') and x->>'token_sha256' = pg_temp.h(e.token))
    from jsonb_array_elements(r->'rows') x join public.employees e on e.id = (x->>'id')::uuid)
  from (select public.backup_export_after('00000000-0000-0000-0000-00000092a0b0', 'employees', null, 100) as r) s),
  'employees: A''s two, the clock token only as its sha-256');
select pg_temp.check((select (r->>'count')::int = 1 and not (r->'rows'->0 ? 'site_code') and r->'rows'->0->>'site_code_sha256' = pg_temp.h('p4SiteCodeA-AAAAAAAAAAAA')
  from (select public.backup_export_after('00000000-0000-0000-0000-00000092a0b0', 'timeclock_settings', null, 100) as r) s),
  'timeclock_settings: A''s one, the QR code only as its sha-256');
select pg_temp.check((select (r->>'count')::int = 1 and r->'rows'->0->>'id' = '00000000-0000-0000-0000-00000092a0f1'
    and r->'rows'->0->>'pdf_path' like '00000000-0000-0000-0000-00000092a0b0/%'
  from (select public.backup_export_after('00000000-0000-0000-0000-00000092a0b0', 'declarations', null, 100) as r) s), 'declarations: A''s one');
select pg_temp.check(public.backup_row('{"id": 1, "share_token": "abc"}') = jsonb_build_object('id', 1, 'share_token_sha256', pg_temp.h('abc'))
  and public.backup_row('{"id": 1, "x": "y"}') = '{"id": 1, "x": "y"}'
  and public.backup_row('{"share_token": "a", "token": "b", "site_code": "c"}')
      = jsonb_build_object('share_token_sha256', pg_temp.h('a'), 'token_sha256', pg_temp.h('b'), 'site_code_sha256', pg_temp.h('c')),
  'backup_row: the share token as before; the token and the site code hashed too; any other row as it is');

-- the old finish: plain; the sealed finish: the key id
select pg_temp.check((select status = 'ok' and encrypted is null and key_id is null from public.backup_runs where id = current_setting('p4.run_a')::uuid),
  'a run finished the old way: ok, not marked encrypted');
do $$ declare r jsonb; f jsonb; begin
  r := public.backup_run_start('monthly', '2026-11', '00000000-0000-0000-0000-00000092b0b0');
  insert into storage.objects (bucket_id, name, metadata) values ('backups', r->>'object_path', '{"size": 20}');
  perform pg_temp.refused_with(format($q$select public.backup_run_finish_sealed(%L, repeat('d', 64), 20, '{}', 'bad key!')$q$, r->>'id'), 'key id', 'a key id with a space');
  perform pg_temp.refused_with(format($q$select public.backup_run_finish_sealed(%L, repeat('d', 64), 20, '{}', null)$q$, r->>'id'), 'key id', 'no key id');
  perform pg_temp.refused_with(format($q$select public.backup_run_finish_sealed(%L, repeat('d', 64), 20, '{"documents": 1, "leads": 1}', 'k2026-12')$q$, r->>'id'),
    'backup_scope', 'a books run with a personal table in it (sealed)');
  perform pg_temp.refused_with(format($q$select public.backup_run_finish(%L, repeat('d', 64), 20, '{"leads": 1}')$q$, r->>'id'),
    'backup_scope', 'a books run with a personal table in it (plain)');
  f := public.backup_run_finish_sealed((r->>'id')::uuid, repeat('d', 64), 20, '{"documents": 1}', 'k2026-12');
  perform pg_temp.check(f->>'status' = 'ok' and (f->>'encrypted')::boolean, 'the sealed finish: ok, encrypted');
  perform pg_temp.check((select encrypted and key_id = 'k2026-12' and keep_until is not null from public.backup_runs where id = (r->>'id')::uuid), 'its row: encrypted, the key id');
  perform pg_temp.refused_with(format($q$update public.backup_runs set key_id = 'other' where id = %L$q$, r->>'id'), 'not allowed', 'the key id of an ok run changes');
  perform pg_temp.refused_with(format($q$select public.backup_run_finish_sealed(%L, repeat('d', 64), 20, '{}', 'k2')$q$, r->>'id'), 'backup_run_not_running', 'finished twice');
  perform pg_temp.refused_with($q$update public.backup_runs set encrypted = true, key_id = 'x' where id = current_setting('p4.run_a')::uuid$q$, 'not allowed',
    'an old plain run made "encrypted" afterwards');
end $$;

-- the personal run: monthly, one business, sealed only, its own tables only, 12 months — then it may go (no yearly copy waited for)
select pg_temp.check(exists (select 1 from jsonb_array_elements(public.backup_due_personal('2026-12-24')) x
    where x->>'business_id' = '00000000-0000-0000-0000-00000092a0b0' and x->>'period' = '2026-11' and x->>'kind' = 'personal')
  and exists (select 1 from jsonb_array_elements(public.backup_due_personal('2026-12-24')) x where x->>'business_id' = '00000000-0000-0000-0000-00000092b0b0'),
  'personal due: the last month that is over, for A and for B');
select pg_temp.check(not exists (select 1 from jsonb_array_elements(public.backup_due_personal('2026-12-24')) x where x->>'period' <> '2026-11'),
  'personal due: only that month (no catching up)');
select pg_temp.check(not exists (select 1 from jsonb_array_elements(public.backup_due('2026-12-24')) x where x->>'kind' = 'personal'),
  'backup_due (the books) never lists a personal run');
select pg_temp.refused_with($$select public.backup_run_start('personal', '2026-11', null)$$, 'of one business', 'a personal run of every business');
select pg_temp.refused_with($$select public.backup_run_start('personal', '2026', '00000000-0000-0000-0000-00000092a0b0')$$, 'backup_period', 'a yearly period for a personal run');
select pg_temp.refused_with($$select public.backup_run_start('personal', to_char(now() at time zone 'Asia/Jerusalem', 'YYYY-MM'), '00000000-0000-0000-0000-00000092a0b0')$$,
  'backup_period_open', 'a personal run of a month not over');
select pg_temp.refused_with($$insert into public.backup_runs (kind, period, business_id, object_path) values ('personal', '2026-10', null, 'x/personal/1.json.gz')$$,
  'kind_period_check', 'a personal row of every business');
do $$ declare r jsonb; f jsonb; begin
  r := public.backup_run_start('personal', '2026-11', '00000000-0000-0000-0000-00000092a0b0');
  perform pg_temp.check((r->>'created')::boolean and r->>'object_path' like '00000000-0000-0000-0000-00000092a0b0/personal/2026-11/%.json.gz',
    'a personal run started: its path');
  perform pg_temp.check(r->>'id' <> current_setting('p4.run_a'), 'not the books run of the same month');
  insert into storage.objects (bucket_id, name, metadata) values ('backups', r->>'object_path', '{"size": 30}');
  perform pg_temp.refused_with(format($q$select public.backup_run_finish(%L, repeat('a', 64), 30, '{"leads": 2}')$q$, r->>'id'), 'backup_personal_sealed',
    'a personal run finished plain');
  perform pg_temp.refused_with(format($q$update public.backup_runs set status = 'ok', finished_at = now(), sha256 = repeat('a', 64), bytes = 30,
    row_counts = '{}', keep_until = '2027-12-01' where id = %L$q$, r->>'id'), 'backup_personal_sealed', 'a personal run made ok without the key (around the functions)');
  perform pg_temp.refused_with(format($q$select public.backup_run_finish_sealed(%L, repeat('a', 64), 30, '{"leads": 2, "documents": 0}', 'k1')$q$, r->>'id'),
    'backup_scope', 'a personal run with a books table in it');
  f := public.backup_run_finish_sealed((r->>'id')::uuid, repeat('a', 64), 30, '{"leads": 2, "declarations": 1}', 'k1');
  perform pg_temp.check(f->>'status' = 'ok' and (f->>'keep_until')::date = (greatest(date '2026-12-01', public.il_today()) + interval '12 months')::date,
    'the personal run: ok, kept 12 months');
  perform pg_temp.check((select encrypted and key_id = 'k1' from public.backup_runs where id = (r->>'id')::uuid), 'sealed, its key id');
  perform pg_temp.check(not exists (select 1 from jsonb_array_elements(public.backup_due_personal('2026-12-24')) x
    where x->>'business_id' = '00000000-0000-0000-0000-00000092a0b0'), 'A''s personal run is no longer due');
  perform pg_temp.check((public.backup_run_start('personal', '2026-11', '00000000-0000-0000-0000-00000092a0b0')->>'created')::boolean is false, 'started again: the same run');
  perform pg_temp.check(not exists (select 1 from jsonb_array_elements(public.backup_expirable()) x where x->>'id' = r->>'id'), 'not expirable before its 12 months');
  perform pg_temp.refused_with(format($q$select public.backup_expire(%L)$q$, r->>'id'), 'backup_retention', 'expired before its 12 months');
  perform set_config('p4.run_personal', r->>'id', true);
end $$;
-- the 12 months over (the row's date set back, as the owner, around the guard): it may go — no yearly copy is waited for
alter table public.backup_runs disable trigger backup_runs_guard;
update public.backup_runs set keep_until = public.il_today() - 1 where id = current_setting('p4.run_personal')::uuid;
alter table public.backup_runs enable trigger backup_runs_guard;
select pg_temp.check(exists (select 1 from jsonb_array_elements(public.backup_expirable()) x where x->>'id' = current_setting('p4.run_personal')),
  'the personal run: expirable after its 12 months, with no yearly copy');
select pg_temp.check((public.backup_expire(current_setting('p4.run_personal')::uuid)->>'changed')::boolean, 'and expired');
select pg_temp.check(not exists (select 1 from jsonb_array_elements(public.backup_due_personal('2026-12-24')) x
  where x->>'business_id' = '00000000-0000-0000-0000-00000092a0b0'), 'an expired personal run: the month is not due again');
-- a books monthly copy past its keep_until still waits for a yearly one (6900's rule, kept)
alter table public.backup_runs disable trigger backup_runs_guard;
update public.backup_runs set keep_until = public.il_today() - 1 where id = current_setting('p4.run_a')::uuid;
alter table public.backup_runs enable trigger backup_runs_guard;
select pg_temp.check(not exists (select 1 from jsonb_array_elements(public.backup_expirable()) x where x->>'id' = current_setting('p4.run_a')),
  'a books monthly copy: still waits for a yearly copy');
alter table public.backup_runs disable trigger backup_runs_guard;
update public.backup_runs set keep_until = (public.il_today() + interval '12 months')::date where id = current_setting('p4.run_a')::uuid;
alter table public.backup_runs enable trigger backup_runs_guard;

-- the files
-- 9600 adds 'mail-invoices' at the end (mail-invoices.check.sql checks it); 9200's five stay first, in the same order
select pg_temp.check((public.backup_file_buckets())[1:5] = array['client-files', 'form101-files', 'attendance-files', 'delivered-documents', 'finance-files']::text[]
  and (cardinality(public.backup_file_buckets()) = 5
       or (cardinality(public.backup_file_buckets()) = 6 and (public.backup_file_buckets())[6] = 'mail-invoices')), 'the buckets');
select pg_temp.check((select array_agg(x->>'name' order by x->>'name') from jsonb_array_elements(public.backup_files_due('00000000-0000-0000-0000-00000092a0b0')) x)
  = array['00000000-0000-0000-0000-00000092a0b0/00000000-0000-0000-0000-00000092a0d1/p1.webp',
          '00000000-0000-0000-0000-00000092a0b0/00000000-0000-0000-0000-00000092a0e5/f.pdf',
          '00000000-0000-0000-0000-00000092a0b0/x/receipt.pdf'],
  'due for A: its photo, form 101 file and expense file — not B''s, not one still uploading, not the public bucket');
select pg_temp.refused_with($$select public.backup_files_due(null)$$, 'no such business', 'due without a business');
select pg_temp.refused_with($$select public.backup_file_start('00000000-0000-0000-0000-00000092a0b0', 'client-files',
  '00000000-0000-0000-0000-00000092b0b0/00000000-0000-0000-0000-00000092b0d1/p1.webp')$$, 'not a file of this business', 'A copies B''s file');
select pg_temp.refused_with($$select public.backup_file_start('00000000-0000-0000-0000-00000092a0b0', 'store-media',
  '00000000-0000-0000-0000-00000092a0b0/pic.webp')$$, 'not a bucket of the backup', 'a bucket that is not backed up');
select pg_temp.refused_with($$select public.backup_file_start('00000000-0000-0000-0000-00000092a0b0', 'client-files',
  '00000000-0000-0000-0000-00000092a0b0/nothing.webp')$$, 'backup_file_missing', 'a file that is not there');
select pg_temp.refused_with($$insert into storage.objects (bucket_id, name) values ('backups', '00000000-0000-0000-0000-00000092a0b0/files/client-files/x.enc')$$,
  'stored_file_path', 'a backup object at a path no copy is running for');
do $$ declare s jsonb; s2 jsonb; g jsonb; f public.backup_files; begin
  s := public.backup_file_start('00000000-0000-0000-0000-00000092a0b0', 'client-files', '00000000-0000-0000-0000-00000092a0b0/00000000-0000-0000-0000-00000092a0d1/p1.webp');
  perform pg_temp.check((s->>'created')::boolean and s->>'object_path' = '00000000-0000-0000-0000-00000092a0b0/files/client-files/' || (s->>'id') || '.enc', 'a copy started: its path');
  s2 := public.backup_file_start('00000000-0000-0000-0000-00000092a0b0', 'client-files', '00000000-0000-0000-0000-00000092a0b0/00000000-0000-0000-0000-00000092a0d1/p1.webp');
  perform pg_temp.check(not (s2->>'created')::boolean and s2->>'id' = s->>'id', 'started again: the same copy');
  perform pg_temp.refused_with(format($q$select public.backup_file_finish(%L, repeat('e', 64), 1300, 'k1')$q$, s->>'id'), 'backup_file_missing', 'finished before the upload');
  insert into storage.objects (bucket_id, name, metadata) values ('backups', s->>'object_path', '{"size": 1300}');
  perform pg_temp.refused_with(format($q$select public.backup_file_finish(%L, 'nothex', 1300, 'k1')$q$, s->>'id'), 'sha256', 'a bad sha256');
  perform public.backup_file_finish((s->>'id')::uuid, repeat('e', 64), 1300, 'k1', repeat('f', 64));
  select * into f from public.backup_files where id = (s->>'id')::uuid;
  perform pg_temp.check(f.status = 'ok' and f.key_id = 'k1' and f.source_id = '00000000-0000-0000-0000-00000092a0a1' and f.source_etag = '"e1"'
    and f.business_id = '00000000-0000-0000-0000-00000092a0b0', 'the copy: ok, which key, which version');
  perform pg_temp.check(not exists (select 1 from jsonb_array_elements(public.backup_files_due('00000000-0000-0000-0000-00000092a0b0')) x
    where x->>'name' like '%/p1.webp'), 'the photo is no longer due');
  perform pg_temp.refused_with(format($q$delete from storage.objects where bucket_id = 'backups' and name = %L$q$, s->>'object_path'), 'stored_file_locked', 'an ok copy removed from Storage');
  perform pg_temp.refused_with(format($q$update public.backup_files set source_name = 'x' where id = %L$q$, s->>'id'), 'keeps what it is', 'a copy rewritten');
  perform pg_temp.refused_with(format($q$delete from public.backup_files where id = %L$q$, s->>'id'), 'append-only', 'a copy removed');
  perform pg_temp.check(public.backup_files_mark_gone(1000) = 0, 'every source there: nothing gone');
  -- the photo replaced (a new eTag): due again; the old copy — gone, kept 12 months
  update storage.objects set metadata = '{"eTag": "\"e1b\"", "size": 1250}' where id = '00000000-0000-0000-0000-00000092a0a1';
  perform pg_temp.check(exists (select 1 from jsonb_array_elements(public.backup_files_due('00000000-0000-0000-0000-00000092a0b0')) x
    where x->>'name' like '%/p1.webp' and x->>'etag' = '"e1b"'), 'a new version of the photo is due');
  perform pg_temp.check(public.backup_files_mark_gone(1000) = 1, 'the old version is gone (once)');
  perform pg_temp.check(public.backup_files_mark_gone(1000) = 0, 'marked once only');
  perform pg_temp.check((select keep_until = (public.il_today() + interval '12 months')::date and source_gone_at is not null
    from public.backup_files where id = (s->>'id')::uuid), 'kept 12 months from now');
  perform pg_temp.check(not exists (select 1 from jsonb_array_elements(public.backup_files_expirable()) x where x->>'id' = s->>'id'), 'not expirable yet');
  perform pg_temp.refused_with(format($q$select public.backup_file_expire(%L)$q$, s->>'id'), 'backup_retention', 'expired before its 12 months');
  -- a copy that failed: its object may go
  g := public.backup_file_start('00000000-0000-0000-0000-00000092a0b0', 'form101-files', '00000000-0000-0000-0000-00000092a0b0/00000000-0000-0000-0000-00000092a0e5/f.pdf');
  insert into storage.objects (bucket_id, name, metadata) values ('backups', g->>'object_path', null);
  perform pg_temp.check((public.backup_file_fail((g->>'id')::uuid, 'upload: 500')->>'changed')::boolean, 'a copy failed');
  perform pg_temp.check(exists (select 1 from jsonb_array_elements(public.backup_file_orphans()) x where x->>'id' = g->>'id'), 'its object is an orphan');
  delete from storage.objects where bucket_id = 'backups' and name = g->>'object_path';
  perform pg_temp.check(exists (select 1 from jsonb_array_elements(public.backup_files_due('00000000-0000-0000-0000-00000092a0b0')) x
    where x->>'name' like '%/f.pdf'), 'a failed copy: the file is due again');
  perform pg_temp.check(not (public.backup_file_start('00000000-0000-0000-0000-00000092a0b0', 'form101-files',
    '00000000-0000-0000-0000-00000092a0b0/00000000-0000-0000-0000-00000092a0e5/f.pdf')->>'id' = g->>'id'), 'and gets a new copy');
end $$;
-- what is not copied yet (the admin's card): A — the photo's new version and the expense file (the form 101 file has a copy running)
select pg_temp.check(public.backup_files_pending('00000000-0000-0000-0000-00000092a0b0') @> '{"pending": 2, "stale": 0, "running": 1, "failed_7d": 1}'
  and public.backup_files_pending('00000000-0000-0000-0000-00000092b0b0') @> '{"pending": 1, "stale": 0, "running": 0}',
  'pending: A 2 (one running), B 1');
select pg_temp.check((public.backup_files_pending(null)->>'pending')::int >= 3 and public.backup_files_pending(null)->'business_id' = 'null'::jsonb,
  'pending of every business: A''s and B''s at least');
-- a copy stuck "running" for more than 6 hours (the row's start set back, as the owner, around the guard): due again, counted
alter table public.backup_files disable trigger backup_files_guard;
update public.backup_files set started_at = now() - interval '7 hours'
 where status = 'running' and source_name = '00000000-0000-0000-0000-00000092a0b0/00000000-0000-0000-0000-00000092a0e5/f.pdf';
alter table public.backup_files enable trigger backup_files_guard;
select pg_temp.check(exists (select 1 from jsonb_array_elements(public.backup_files_due('00000000-0000-0000-0000-00000092a0b0')) x where x->>'name' like '%/f.pdf'),
  'a stale copy: its file is due again');
select pg_temp.check(public.backup_files_pending('00000000-0000-0000-0000-00000092a0b0') @> '{"pending": 3, "stale": 1, "running": 0}', 'pending: the stale one counted');
select pg_temp.check(public.backup_files_mark_gone(1000) = 0, 'mark_gone: nothing gone');
select pg_temp.check(exists (select 1 from public.backup_files where status = 'failed' and error like 'timeout%' and started_at < now() - interval '6 hours'
        and source_name = '00000000-0000-0000-0000-00000092a0b0/00000000-0000-0000-0000-00000092a0e5/f.pdf')
  and not exists (select 1 from public.backup_files where status = 'running' and started_at < now() - interval '6 hours'),
  'mark_gone fails the stale copy (and counts it as nothing gone)');
select pg_temp.check(public.backup_files_pending('00000000-0000-0000-0000-00000092a0b0') @> '{"pending": 3, "stale": 0, "failed_7d": 2}', 'pending: failed now, still pending');
select pg_temp.check(public.backup_file_start('00000000-0000-0000-0000-00000092a0b0', 'form101-files',
  '00000000-0000-0000-0000-00000092a0b0/00000000-0000-0000-0000-00000092a0e5/f.pdf')->>'created' = 'true', 'and a new copy starts');
-- the 12 months over (the clock moved: the row's dates set back, as the owner, around the guard)
alter table public.backup_files disable trigger backup_files_guard;
update public.backup_files set keep_until = public.il_today() - 1 where source_gone_at is not null and business_id = '00000000-0000-0000-0000-00000092a0b0';
alter table public.backup_files enable trigger backup_files_guard;
do $$ declare id uuid; p text; begin
  select f.id, f.object_path into id, p from public.backup_files f where f.source_gone_at is not null and f.business_id = '00000000-0000-0000-0000-00000092a0b0';
  perform pg_temp.check(exists (select 1 from jsonb_array_elements(public.backup_files_expirable()) x where (x->>'id')::uuid = id), 'expirable after its 12 months');
  perform pg_temp.check((public.backup_file_expire(id)->>'changed')::boolean and not (public.backup_file_expire(id)->>'changed')::boolean, 'expired, once');
  delete from storage.objects where bucket_id = 'backups' and name = p;
  perform pg_temp.check(not exists (select 1 from storage.objects where bucket_id = 'backups' and name = p), 'and only then its object goes');
end $$;
-- a run's object is still guarded as before
select pg_temp.refused_with($$delete from storage.objects where bucket_id = 'backups'
  and name = (select object_path from public.backup_runs where id = current_setting('p4.run_a')::uuid)$$, 'stored_file_locked', 'an ok run''s file removed');

-- restore drills
do $$ declare r jsonb; running jsonb; begin
  r := public.backup_restore_check_add(current_setting('p4.run_a')::uuid, true, '{"tables": 33, "rows_match": true}', '00000000-0000-0000-0000-00000092a001');
  perform pg_temp.check(r ? 'id', 'a drill recorded');
  perform pg_temp.check(public.backup_restore_status()->>'last_ok_run' = current_setting('p4.run_a') and (public.backup_restore_status()->>'days_since_ok')::int = 0,
    'the last drill: that run, today');
  perform public.backup_restore_check_add(current_setting('p4.run_a')::uuid, false, '{}', null, 'sha256 mismatch');
  perform pg_temp.check(not (public.backup_restore_status()->>'last_ok')::boolean and public.backup_restore_status()->>'last_ok_run' = current_setting('p4.run_a'),
    'a failed drill is the last, the last ok one stays');
  running := public.backup_run_start('monthly', '2026-11', '00000000-0000-0000-0000-00000092c0b0');
  perform pg_temp.refused_with(format($q$select public.backup_restore_check_add(%L, true)$q$, running->>'id'), 'backup_run_not_ok', 'a drill of a run not finished');
  perform pg_temp.refused_with($q$select public.backup_restore_check_add(current_setting('p4.run_a')::uuid, true, '[1]')$q$, 'details is an object', 'details not an object');
  perform pg_temp.refused_with($q$update public.backup_restore_checks set ok = true$q$, 'append-only', 'a drill rewritten');
  perform pg_temp.refused_with($q$delete from public.backup_restore_checks$q$, 'append-only', 'a drill removed');
end $$;

-- ======================================================================================================================
-- 3. the links' second factor
-- ======================================================================================================================
-- /hc, a link made before 9200 (no factor on the row): from the customer's phone (050-0000091 → 0091)
select pg_temp.check((select factor_hash is null from public.declaration_copy_links where id = '00000000-0000-0000-0000-00000092a011'), 'the old link: no factor on it');
select pg_temp.check(pg_temp.fc('hc', 'p4-hc-old', null) @> '{"result": "ask", "factor": "phone4", "attempts_left": 5, "opens_left": 8}', 'no answer: ask, nothing counted');
select pg_temp.check(pg_temp.res('hc', 'p4-hc-old', '12') = 'bad_answer'
  and (select failed_attempts = 0 from public.declaration_copy_links where id = '00000000-0000-0000-0000-00000092a011'), 'not 4 digits: bad_answer, not counted');
select pg_temp.check(pg_temp.fc('hc', 'p4-hc-old', '1111') @> '{"result": "wrong", "attempts_left": 4}', 'a wrong answer: counted');
select pg_temp.check(pg_temp.fc('hc', 'p4-hc-old', '0091') @> '{"result": "ok", "open_count": 3, "opens_left": 7}'
  and pg_temp.fc('hc', 'p4-hc-old', '050-0000091')->>'result' = 'ok', 'the right digits (or the whole number): ok, an opening counted');
select pg_temp.check((select open_count = 4 and failed_attempts = 1 and opened_at < now() from public.declaration_copy_links
  where id = '00000000-0000-0000-0000-00000092a011'), 'the row: 4 openings, 1 wrong, the first opening kept');
-- 10 openings at most
update public.declaration_copy_links set open_count = 9 where id = '00000000-0000-0000-0000-00000092a011';
select pg_temp.check(pg_temp.fc('hc', 'p4-hc-old', '0091') @> '{"result": "ok", "opens_left": 0}', 'the 10th opening');
select pg_temp.check(pg_temp.res('hc', 'p4-hc-old', '0091') = 'exhausted'
  and (select open_count = 10 from public.declaration_copy_links where id = '00000000-0000-0000-0000-00000092a011'), 'the 11th: exhausted, not counted');
-- a new /hc link: the factor from the phone, on the row — a hash, never the digits
insert into public.declaration_copy_links (id, business_id, lead_id, declaration_id, token_hash, expires_at, created_at) values
  ('00000000-0000-0000-0000-00000092a012', '00000000-0000-0000-0000-00000092a0b0', '00000000-0000-0000-0000-00000092a0d1',
   '00000000-0000-0000-0000-00000092a0f1', pg_temp.h('p4-hc-new'), now() + interval '7 days', now()),
  ('00000000-0000-0000-0000-00000092a013', '00000000-0000-0000-0000-00000092a0b0', '00000000-0000-0000-0000-00000092a0d1',
   '00000000-0000-0000-0000-00000092a0f1', pg_temp.h('p4-hc-exp'), now() - interval '1 hour', now() - interval '2 days');
select pg_temp.check((select factor_kind = 'phone4' and factor_hash = pg_temp.h(pg_temp.h('p4-hc-new') || ':phone4:0091') and position('0091' in factor_hash) = 0
  from public.declaration_copy_links where id = '00000000-0000-0000-0000-00000092a012'), 'a new link: phone4, sha-256 of token_hash:phone4:0091');
-- 5 wrong answers lock it; the right one then — locked
select pg_temp.check(pg_temp.res('hc', 'p4-hc-new', '0001') = 'wrong' and pg_temp.res('hc', 'p4-hc-new', '0002') = 'wrong'
  and pg_temp.res('hc', 'p4-hc-new', '0003') = 'wrong' and pg_temp.res('hc', 'p4-hc-new', '0004') = 'wrong', 'four wrong answers');
select pg_temp.check(pg_temp.fc('hc', 'p4-hc-new', '0005') @> '{"result": "locked", "attempts_left": 0}', 'the fifth locks');
select pg_temp.check(pg_temp.res('hc', 'p4-hc-new', '0091') = 'locked' and pg_temp.res('hc', 'p4-hc-new', null) = 'locked'
  and (select failed_attempts = 5 and locked_at is not null and open_count = 0 from public.declaration_copy_links where id = '00000000-0000-0000-0000-00000092a012'),
  'locked: even the right answer, nothing opened');
-- expired
select pg_temp.check(pg_temp.res('hc', 'p4-hc-exp', '0091') = 'expired'
  and (select open_count = 0 from public.declaration_copy_links where id = '00000000-0000-0000-0000-00000092a013'), 'expired: nothing counted');
select pg_temp.check(pg_temp.res('hc', 'nothing-like-it', '0091') = 'not_found' and public.link_factor_check('hc', 'not-a-hash', '0091')->>'result' = 'not_found',
  'not found');
select pg_temp.refused_with($$select public.link_factor_check('xx', repeat('a', 64), '1')$$, 'kind', 'a kind that is not one');
-- a customer with no phone: a new /hc link has no factor (no_factor), until the server sets the number it was sent to
insert into public.leads (id, user_id, business_id, name, phone) values
  ('00000000-0000-0000-0000-00000092a0d3', '00000000-0000-0000-0000-00000092a001', '00000000-0000-0000-0000-00000092a0b0', 'לקוחה בלי טלפון', '');
insert into public.declaration_requests (id, business_id, lead_id, template_ids, token_hash) values
  ('00000000-0000-0000-0000-00000092a0e3', '00000000-0000-0000-0000-00000092a0b0', '00000000-0000-0000-0000-00000092a0d3',
   '{00000000-0000-0000-0000-00000092a0c1}', pg_temp.h('p4-req-a3'));
insert into public.declarations (id, business_id, lead_id, request_id, template_id, template_version, signer_name, signature_path, pdf_path, pdf_sha256) values
  ('00000000-0000-0000-0000-00000092a0f3', '00000000-0000-0000-0000-00000092a0b0', '00000000-0000-0000-0000-00000092a0d3', '00000000-0000-0000-0000-00000092a0e3',
   '00000000-0000-0000-0000-00000092a0c1', 1, 'חותמת בדיקה', '00000000-0000-0000-0000-00000092a0b0/00000000-0000-0000-0000-00000092a0d3/s.png',
   '00000000-0000-0000-0000-00000092a0b0/00000000-0000-0000-0000-00000092a0d3/d.pdf', repeat('a', 64));
insert into public.declaration_copy_links (id, business_id, lead_id, declaration_id, token_hash, expires_at) values
  ('00000000-0000-0000-0000-00000092a014', '00000000-0000-0000-0000-00000092a0b0', '00000000-0000-0000-0000-00000092a0d3',
   '00000000-0000-0000-0000-00000092a0f3', pg_temp.h('p4-hc-nophone'), now() + interval '7 days');
select pg_temp.check(pg_temp.fc('hc', 'p4-hc-nophone', null) @> '{"result": "no_factor"}' and pg_temp.res('hc', 'p4-hc-nophone', '0000') = 'no_factor'
  and (select factor_hash is null and open_count = 0 and failed_attempts = 0 from public.declaration_copy_links where id = '00000000-0000-0000-0000-00000092a014'),
  '/hc, a customer with no phone: no_factor, nothing opened or counted');
select pg_temp.check(public.link_factor_set('hc', pg_temp.h('p4-hc-nophone'), 'phone4', '03-0000088') @> '{"ok": true, "factor": "phone4"}'
  and pg_temp.fc('hc', 'p4-hc-nophone', '0088') @> '{"result": "ok", "open_count": 1, "opens_left": 9}', '/hc: the number set right after — it opens');
-- B's old link answers B's customer's phone only
select pg_temp.check(pg_temp.res('hc', 'p4-hc-old-b', '0091') = 'wrong' and pg_temp.res('hc', 'p4-hc-old-b', '0095') = 'ok', 'B''s link: B''s customer''s phone');

-- /f: the old link (30 days kept), from the employee's phone; ok — sent → opened; a new link — 7 days at most
select pg_temp.check(pg_temp.res('f101', 'p4-f-old', '0093') = 'ok', 'form 101: the employee''s digits');
select pg_temp.check((select status = 'opened' and opened_at is not null and open_count = 1 from public.form101_requests where id = '00000000-0000-0000-0000-00000092a021'),
  'form 101: ok opens the link (sent → opened)');
select pg_temp.check(pg_temp.fc('f101', 'p4-f-old', '0093') @> '{"result": "ok", "open_count": 2, "opens_left": null}', 'form 101: no limit on openings');
insert into public.form101_requests (id, business_id, employee_id, tax_year, token_hash, expires_at) values
  ('00000000-0000-0000-0000-00000092a022', '00000000-0000-0000-0000-00000092a0b0', '00000000-0000-0000-0000-00000092a0e6', 2026, pg_temp.h('p4-f-nophone'), now() + interval '30 days'),
  ('00000000-0000-0000-0000-00000092a023', '00000000-0000-0000-0000-00000092a0b0', '00000000-0000-0000-0000-00000092a0e5', 2025, pg_temp.h('p4-f-new'), now() + interval '3 days');
select pg_temp.check((select expires_at = now() + interval '7 days' from public.form101_requests where id = '00000000-0000-0000-0000-00000092a022')
  and (select expires_at = now() + interval '3 days' from public.form101_requests where id = '00000000-0000-0000-0000-00000092a023'),
  'a new form 101 link: 30 days cut to 7; a shorter one stays');
select pg_temp.check(pg_temp.res('f101', 'p4-f-nophone', '0093') = 'no_factor'
  and (select factor_hash is null and failed_attempts = 0 from public.form101_requests where id = '00000000-0000-0000-0000-00000092a022'),
  'an employee without a phone: no_factor (the link does not open), nothing counted');
select pg_temp.check(public.link_factor_set('f101', pg_temp.h('p4-f-nophone'), 'phone4', '050-0000099') @> '{"ok": true}'
  and pg_temp.res('f101', 'p4-f-nophone', '0093') = 'wrong' and pg_temp.res('f101', 'p4-f-nophone', '0099') = 'ok',
  'form 101, no phone: the number the staff typed set right after — its digits open it');
update public.form101_requests set status = 'cancelled' where id = '00000000-0000-0000-0000-00000092a023';
select pg_temp.check(pg_temp.res('f101', 'p4-f-new', '0093') = 'revoked', 'a cancelled form 101 link: revoked');
select pg_temp.check(pg_temp.res('f101', 'p4-f-old-b', '0093') = 'wrong' and pg_temp.res('f101', 'p4-f-old-b', '0096') = 'ok', 'B''s form 101 link: B''s employee');

-- /join: no phone — no factor (no email factor any more); with a phone — its last 4; used / revoked
select pg_temp.check(pg_temp.fc('join', 'p4-j-old', null) @> '{"result": "no_factor", "factor": null}'
  and pg_temp.res('join', 'p4-j-old', 'ia.member@p4-a.example.test') = 'no_factor'
  and (select failed_attempts = 0 and open_count = 0 from public.member_invites where id = '00000000-0000-0000-0000-00000092a031'),
  'an invite with no phone: no_factor — the email does not open it, nothing counted');
select pg_temp.check(public.link_factor_set('join', pg_temp.h('p4-j-old'), 'phone4', '050-0000090') @> '{"ok": true, "factor": "phone4"}'
  and pg_temp.fc('join', 'p4-j-old', null) @> '{"result": "ask", "factor": "phone4"}' and pg_temp.res('join', 'p4-j-old', '0090') = 'ok',
  'the number typed by the staff set on it: then its digits open it');
select pg_temp.check(pg_temp.fc('join', 'p4-j-old2', null)->>'factor' = 'phone4' and pg_temp.res('join', 'p4-j-old2', '0094') = 'ok', 'an invite with a phone: its digits');
update public.member_invites set used_at = now() where id = '00000000-0000-0000-0000-00000092a032';
select pg_temp.check(pg_temp.res('join', 'p4-j-old2', '0094') = 'used', 'a used invite');
insert into public.member_invites (id, business_id, user_id, token_hash, access, phone, expires_at) values
  ('00000000-0000-0000-0000-00000092a033', '00000000-0000-0000-0000-00000092a0b0', '00000000-0000-0000-0000-00000092a002', pg_temp.h('p4-j-new'), 'calendar', '', now() + interval '48 hours'),
  ('00000000-0000-0000-0000-00000092a034', '00000000-0000-0000-0000-00000092a0b0', '00000000-0000-0000-0000-00000092a003', pg_temp.h('p4-j-new2'), 'calendar', null, now() + interval '48 hours'),
  ('00000000-0000-0000-0000-00000092a035', '00000000-0000-0000-0000-00000092a0b0', '00000000-0000-0000-0000-00000092a003', pg_temp.h('p4-j-new3'), 'calendar', '+972-50-000-0089', now() + interval '48 hours');
select pg_temp.check((select factor_kind is null and factor_hash is null from public.member_invites where id = '00000000-0000-0000-0000-00000092a033')
  and pg_temp.res('join', 'p4-j-new', null) = 'no_factor', 'a new invite without a phone: no factor on the row (never the email)');
select pg_temp.check((select factor_kind = 'phone4' and factor_hash = pg_temp.h(pg_temp.h('p4-j-new3') || ':phone4:0089') from public.member_invites
  where id = '00000000-0000-0000-0000-00000092a035'), 'a new invite with a phone: its hash on the row');
-- the server sets the factor itself, right after the link is made (a full phone — only the hash is kept), only before any answer / opening
select pg_temp.check(public.link_factor_set('join', pg_temp.h('p4-j-new2'), 'phone4', '050-0000097') @> '{"ok": true, "factor": "phone4"}', 'link_factor_set right after creation');
select pg_temp.check((select factor_hash = pg_temp.h(pg_temp.h('p4-j-new2') || ':phone4:0097') and position('0097' in factor_hash) = 0
         from public.member_invites where id = '00000000-0000-0000-0000-00000092a034')
  and pg_temp.res('join', 'p4-j-new2', '0097') = 'ok', 'link_factor_set right after creation: the hash only, then its digits open it');
select pg_temp.check(public.link_factor_set('join', pg_temp.h('p4-j-new2'), 'phone4', '050-0000098') @> '{"ok": false, "reason": "not_found_or_used"}',
  'link_factor_set after an opening: refused');
select pg_temp.check(public.link_factor_set('join', pg_temp.h('p4-j-new'), 'phone4', '12') @> '{"ok": false, "reason": "bad_value"}', 'link_factor_set: a bad value');
select pg_temp.check(public.link_factor_set('join', 'not-a-hash', 'phone4', '050-0000097') @> '{"ok": false, "reason": "not_found_or_used"}', 'link_factor_set: not a hash');
select pg_temp.refused_with($$select public.link_factor_set('join', repeat('a', 64), 'email', 'x@example.test')$$, 'factor phone4', 'an email factor (any link)');
select pg_temp.refused_with($$update public.member_invites set factor_kind = 'email' where id = '00000000-0000-0000-0000-00000092a034'$$, 'factor_check', 'an email factor on a row');
select pg_temp.refused_with($$update public.member_invites set failed_attempts = 6 where id = '00000000-0000-0000-0000-00000092a033'$$, 'factor_check', 'more than 5 tries');

-- ======================================================================================================================
-- 4. AI caps (dollars of the ledger; the month in Israel)
-- ======================================================================================================================
select pg_temp.check(public.ai_spend_month('00000000-0000-0000-0000-00000092c0b0', '2026-12-15 12:00+02') = 1
  and public.ai_spend_month('00000000-0000-0000-0000-00000092c0b0', '2026-11-15 12:00+02') = 1000, 'the month''s edge: Israel time');
select pg_temp.check(public.ai_spend_month('00000000-0000-0000-0000-00000092a0b0') = 17,
  'A this month: 15 actual + 2 estimated; not the cancelled, not the benchmark, not last month');
-- the platform: whatever else is in the ledger, plus ours (15 + 2 + 30 + 100, and C's 1 when it is December) — its cap set 150 above it
create temp table p4_ours on commit drop as select coalesce(sum(coalesce(g.actual_cost_usd, g.estimated_cost_usd, 0)), 0) as usd
  from public.ai_generations g where g.provider = 'p4' and g.status <> 'cancelled'
   and g.created_at >= (date_trunc('month', now() at time zone 'Asia/Jerusalem') at time zone 'Asia/Jerusalem');
select pg_temp.check((select usd in (147, 148) from p4_ours), 'ours this month: 147 (and C''s 1 in December)');
update public.ai_spend_settings set platform_monthly_cap_usd = public.ai_spend_month(null) - (select usd from p4_ours) + 150;
do $$ declare c jsonb; hold uuid; h2 uuid; ours numeric := (select usd from p4_ours); base numeric := public.ai_spend_month(null) - (select usd from p4_ours); begin
  c := public.ai_spend_check('00000000-0000-0000-0000-00000092a0b0', 0);
  perform pg_temp.check((c->>'allowed')::boolean and c->'business' @> '{"spent": 17, "cap": 20, "pct": 85.0, "custom": false}'
    and c->>'month' = to_char(now() at time zone 'Asia/Jerusalem', 'YYYY-MM'), 'A: 17 of 20 — allowed');
  perform pg_temp.check(c->'alerts_due' @> '[{"scope": "business", "level": 80}]' and c->'alerts_due' @> '[{"scope": "platform", "level": 80}]',
    'A at 85%, the platform at 98% or more: both 80% alerts due');
  perform pg_temp.check((c->'platform'->>'spent')::numeric = base + ours and (c->'platform'->>'cap')::numeric = base + 150, 'the platform: everything, the benchmark too');
  c := public.ai_spend_check('00000000-0000-0000-0000-00000092a0b0', 5);
  perform pg_temp.check(not (c->>'allowed')::boolean and c->>'reason' = 'business_cap', 'A with a $5 call: over its cap');
  c := public.ai_spend_check('00000000-0000-0000-0000-00000092b0b0', 0);
  perform pg_temp.check(not (c->>'allowed')::boolean and c->>'reason' = 'business_cap' and c->'alerts_due' @> '[{"scope": "business", "level": 100}]',
    'B at 100 of 20: refused, the 100% alert due');
  c := public.ai_spend_check('00000000-0000-0000-0000-00000092c0b0', 2);
  perform pg_temp.check((c->>'allowed')::boolean and c->>'hold_id' is not null, 'C with a $2 call: room in both — its $2 held');
  hold := (c->>'hold_id')::uuid;
  perform pg_temp.check((select business_id = '00000000-0000-0000-0000-00000092c0b0' and usd = 2 and released_at is null from public.ai_spend_holds where id = hold),
    'the hold: C, $2, not released');
  c := public.ai_spend_check('00000000-0000-0000-0000-00000092c0b0', 5);
  perform pg_temp.check(not (c->>'allowed')::boolean and c->>'reason' = 'platform_cap' and c->>'hold_id' is null and (c->'platform'->>'held')::numeric = 2,
    'C with a $5 call: the platform cap (the $2 in flight counted); no hold');
  perform pg_temp.check(public.ai_spend_release(hold) @> '{"released": true, "found": true}'
    and public.ai_spend_release(hold) @> '{"released": false, "found": true}'
    and public.ai_spend_release(null) @> '{"found": false}' and public.ai_spend_release(gen_random_uuid()) @> '{"found": false}', 'released, once');
  c := public.ai_spend_check('00000000-0000-0000-0000-00000092c0b0', 0);
  perform pg_temp.check(c->>'hold_id' is null and (c->'platform'->>'held')::numeric = 0, 'a released hold no longer counts; no hold for a 0 estimate');
  c := public.ai_spend_check(null, 0);
  perform pg_temp.check((c->>'allowed')::boolean and c->'business' = 'null'::jsonb, 'no business: the platform only');
  -- the alerts, once
  perform pg_temp.check(public.ai_spend_alert_claim('business', '00000000-0000-0000-0000-00000092a0b0', c->>'month', 80), 'the 80% alert of A: taken');
  perform pg_temp.check(not public.ai_spend_alert_claim('business', '00000000-0000-0000-0000-00000092a0b0', c->>'month', 80), 'and not twice');
  perform pg_temp.check(public.ai_spend_alert_claim('platform', null, c->>'month', 80) and not public.ai_spend_alert_claim('platform', null, c->>'month', 80),
    'the platform''s 80%: once');
  perform pg_temp.check((select spent_usd = 17 and cap_usd = 20 from public.ai_spend_alerts where business_id = '00000000-0000-0000-0000-00000092a0b0'),
    'the alert keeps the spend and the cap');
  c := public.ai_spend_check('00000000-0000-0000-0000-00000092a0b0', 0);
  perform pg_temp.check(c->'alerts_due' = '[]'::jsonb, 'after both are sent: none due');
  perform pg_temp.refused_with($q$select public.ai_spend_alert_claim('business', null, '2026-12', 80)$q$, 'scope', 'a business alert without a business');
  perform pg_temp.refused_with($q$select public.ai_spend_alert_claim('platform', null, '2026-12', 50)$q$, 'level', 'a level that is not 80 / 100');
  -- the super admin raises A's cap, then puts it back (the platform given room first)
  update public.ai_spend_settings set platform_monthly_cap_usd = platform_monthly_cap_usd + 100;
  perform pg_temp.check(public.ai_cap_set('00000000-0000-0000-0000-00000092a0b0', 50, '00000000-0000-0000-0000-00000092a001', 'more this month')
    @> '{"cap": 50, "custom": true}', 'A''s cap: 50');
  c := public.ai_spend_check('00000000-0000-0000-0000-00000092a0b0', 5);
  perform pg_temp.check((c->>'allowed')::boolean and c->'business' @> '{"cap": 50, "custom": true}', 'A with a $5 call under its new cap');
  perform public.ai_spend_release((c->>'hold_id')::uuid);   -- (its call landed — or never ran)
  perform pg_temp.check(public.ai_cap_set('00000000-0000-0000-0000-00000092a0b0', null) @> '{"cap": 20, "custom": false}', 'back to the default');
  perform pg_temp.check(not (public.ai_spend_check('00000000-0000-0000-0000-00000092a0b0', 5)->>'allowed')::boolean, 'and the $5 call refused again');
  perform pg_temp.refused_with($q$select public.ai_cap_set('00000000-0000-0000-0000-00000092a0b0', 0)$q$, 'more than 0', 'a cap of 0');
  perform pg_temp.refused_with($q$select public.ai_cap_set('00000000-0000-0000-0000-0000000000ff', 10)$q$, 'no such business', 'a business that is not');
  -- calls at once: A (17 of 20) — the first $2 call is held, so a second $2 call before it lands is over the cap
  c := public.ai_spend_check('00000000-0000-0000-0000-00000092a0b0', 2);
  perform pg_temp.check((c->>'allowed')::boolean and c->>'hold_id' is not null, 'A, a $2 call: allowed, held');
  hold := (c->>'hold_id')::uuid;
  c := public.ai_spend_check('00000000-0000-0000-0000-00000092a0b0', 2);
  perform pg_temp.check(not (c->>'allowed')::boolean and c->>'reason' = 'business_cap' and c->'business' @> '{"spent": 17, "held": 2}' and c->>'hold_id' is null,
    'A, a second $2 call in flight: over the cap (17 + 2 held + 2)');
  perform public.ai_spend_release(hold);
  c := public.ai_spend_check('00000000-0000-0000-0000-00000092a0b0', 2);
  perform pg_temp.check((c->>'allowed')::boolean, 'the first released: the second allowed');
  h2 := (c->>'hold_id')::uuid;
  -- a hold counts 10 minutes (its time set back, as the owner)
  update public.ai_spend_holds set created_at = clock_timestamp() - interval '11 minutes' where id = h2;
  c := public.ai_spend_check('00000000-0000-0000-0000-00000092a0b0', 2);
  perform pg_temp.check((c->>'allowed')::boolean and (c->'business'->>'held')::numeric = 0, 'a hold older than 10 minutes: no longer counted');
  perform public.ai_spend_release((c->>'hold_id')::uuid);
  -- B's spend is B's: a hold of A is not B's
  perform pg_temp.check((public.ai_spend_check('00000000-0000-0000-0000-00000092b0b0', 0)->'business'->>'held')::numeric = 0, 'B: none of A''s holds');
end $$;

-- the overview: every business at once, no lock
do $$ declare o jsonb; a jsonb; begin
  perform public.ai_cap_set('00000000-0000-0000-0000-00000092b0b0', 120, null, 'p4');
  o := public.ai_spend_overview();
  select x into a from jsonb_array_elements(o->'businesses') x where x->>'id' = '00000000-0000-0000-0000-00000092a0b0';
  perform pg_temp.check(a @> '{"spent": 17, "cap": 20, "custom": false, "pct": 85.0, "name": "Clinic A 92"}', 'overview: A 17 of 20');
  perform pg_temp.check(exists (select 1 from jsonb_array_elements(o->'businesses') x
    where x @> '{"id": "00000000-0000-0000-0000-00000092b0b0", "spent": 100, "cap": 120, "custom": true}'), 'overview: B 100 of its own 120');
  perform pg_temp.check(exists (select 1 from jsonb_array_elements(o->'businesses') x where x @> '{"id": "00000000-0000-0000-0000-00000092c0b0", "spent": 1}'),
    'overview: C — December''s 1');
  perform pg_temp.check((o->'platform'->>'spent')::numeric = public.ai_spend_month(null) and o->>'month' = to_char(now() at time zone 'Asia/Jerusalem', 'YYYY-MM')
    and (o->>'default_cap')::numeric = 20, 'overview: the platform as ai_spend_month, this month');
  perform pg_temp.check(exists (select 1 from jsonb_array_elements(public.ai_spend_overview('2026-11')->'businesses') x
    where x @> '{"id": "00000000-0000-0000-0000-00000092c0b0", "spent": 1000}'), 'overview of November: C''s 1000 (Israel time)');
  perform pg_temp.check(jsonb_array_length(o->'businesses') = (select count(*) from public.businesses), 'overview: every business');
  perform pg_temp.refused_with($q$select public.ai_spend_overview('2026-13')$q$, 'month YYYY-MM', 'a month that is not');
end $$;

rollback;
