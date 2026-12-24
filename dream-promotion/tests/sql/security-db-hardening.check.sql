-- Security hardening, phase 3 (migration 20261224009100) on a real Postgres (tests/sql/run.sh).
-- Fixtures only (fictional: example.test emails, 050-00000NN phones):
--   Clinic A (091b0a)  owner OA, editor EA (attendance approver of the kitchen), payroll PA (role viewer), viewer VA (marked
--                      practitioner), cashier KA, calendar member CA ("יומן ולידים"), agenda member GA ("יומן בלבד")
--                      customers LA, LA2 (LA2 has an appointment); employees E1 (kitchen), E2; sick notes of E1, E2 and a
--                      file outside an employee folder
--   Clinic B (091b0b)  owner OB; customer LB; employee E3 and its sick note
--   super admins (members of neither): SX without a factor, SY with a verified TOTP factor, SZ with an unverified one
-- 0. The database as before 9100 (run.sh applied it already): the browser's privileges on the client file and on employees,
--    5800's attendance-files policies, 2300's is_super_admin(), anon's SELECT (the Supabase defaults) — put back, with rows of
--    both clinics in every table it touches. What a viewer / an approver / an aal1 super admin could do then is checked.
-- 1. The file run twice: no row changed; the grants of authenticated (but on the six tables), service_role and PUBLIC the same.
-- 2. The super admin: no factor / an unverified one — as before; a verified factor — only with an aal2 JWT.
-- 3. The client file: the browser has no privilege on the five health tables; the server's functions log, record and cancel,
--    with the browser's rules (another clinic, a cashier, a viewer, an agenda member's client outside the calendar — refused).
-- 4. employees: the pay columns and the token — never to the browser directly; employees_pay() — admin / payroll only.
-- 5. attendance-files: an approver — only their own people's files; admin / payroll as before.
-- 6. anon: no privilege on anything in public, and none on a table created afterwards.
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
create or replace function pg_temp.affected(stmt text) returns int language plpgsql as $$
declare n int; begin execute stmt; get diagnostics n = row_count; return n; end $$;
-- a signed-in user; aal = the JWT's assurance level ('' = a JWT without the claim)
create or replace function pg_temp.as_user(uid text, aal text default 'aal1') returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, true), set_config('request.jwt.claim.role', 'authenticated', true),
         set_config('request.jwt.claims', case when aal = '' then jsonb_build_object('sub', uid, 'role', 'authenticated')
                                               else jsonb_build_object('sub', uid, 'role', 'authenticated', 'aal', aal) end::text, true);
$$;
create or replace function pg_temp.as_server() returns void language sql as $$
  select set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', 'service_role', true),
         set_config('request.jwt.claims', '{"role": "service_role"}', true);
$$;
-- every privilege of a role on every relation in public, table- and column-level, but on the given tables
create or replace function pg_temp.grants_of(r text, skip text[]) returns text language sql as $$
  select coalesce(md5(string_agg(x, '|' order by x)), '') from (
    select c.relname || ':' || a.privilege_type || ':' || a.is_grantable as x
      from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public', aclexplode(c.relacl) a
     where a.grantee = case when r = 'public' then 0 else r::regrole::oid end and c.relname <> all (skip)
    union all
    select c.relname || '.' || t.attname || ':' || a.privilege_type
      from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
      join pg_attribute t on t.attrelid = c.oid and t.attnum > 0 and not t.attisdropped, aclexplode(t.attacl) a
     where a.grantee = case when r = 'public' then 0 else r::regrole::oid end and c.relname <> all (skip)) s
$$;
-- the rows of every table the migration touches (both clinics)
create or replace function pg_temp.rows_md5() returns text language sql as $$
  select md5(concat_ws('#',
    (select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.leads x),
    (select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.client_treatments x),
    (select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.client_sessions x),
    (select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.client_photos x),
    (select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.declaration_requests x),
    (select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.declarations x),
    (select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.client_package_uses x),
    (select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.client_file_views x),
    (select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.employees x),
    (select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.profiles x),
    (select string_agg(to_jsonb(x)::text, '|' order by x.business_id, x.user_id) from public.business_members x),
    (select string_agg(x.name, '|' order by x.name) from storage.objects x where x.bucket_id = 'attendance-files')))
$$;
-- the attendance files the caller lists
create or replace function pg_temp.files() returns text language sql as $$
  select coalesce(string_agg(split_part(name, '/', 3), ',' order by split_part(name, '/', 3)), '')
    from storage.objects where bucket_id = 'attendance-files'
$$;

begin;
-- earlier checks run older migrations again (calendar-access → 6000, calendar-client-file → 6200): the latest versions first, as
-- on the live database (CLAUDE.md: "run 6400 / 6600 again")
\i supabase/migrations/20261105006400_agenda_access.sql
\i supabase/migrations/20261105006600_agenda_client_card.sql
-- ---- the world --------------------------------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000091a01', 'oa@clinic-a.example.test'), ('00000000-0000-0000-0000-000000091a02', 'ea@clinic-a.example.test'),
  ('00000000-0000-0000-0000-000000091a03', 'pa@clinic-a.example.test'), ('00000000-0000-0000-0000-000000091a04', 'va@clinic-a.example.test'),
  ('00000000-0000-0000-0000-000000091a05', 'ka@clinic-a.example.test'), ('00000000-0000-0000-0000-000000091a06', 'ca@clinic-a.example.test'),
  ('00000000-0000-0000-0000-000000091a07', 'ga@clinic-a.example.test'), ('00000000-0000-0000-0000-000000091b01', 'ob@clinic-b.example.test'),
  ('00000000-0000-0000-0000-000000091f01', 'sx@platform.example.test'), ('00000000-0000-0000-0000-000000091f02', 'sy@platform.example.test'),
  ('00000000-0000-0000-0000-000000091f03', 'sz@platform.example.test');
update public.profiles set is_super_admin = true
 where id in ('00000000-0000-0000-0000-000000091f01', '00000000-0000-0000-0000-000000091f02', '00000000-0000-0000-0000-000000091f03');
insert into auth.mfa_factors (user_id, friendly_name, status) values
  ('00000000-0000-0000-0000-000000091f02', 'phone', 'verified'), ('00000000-0000-0000-0000-000000091f03', 'phone', 'unverified');
insert into public.businesses (id, name, slug) values
  ('00000000-0000-0000-0000-000000091b0a', 'Clinic A', 'clinic-a-91'), ('00000000-0000-0000-0000-000000091b0b', 'Clinic B', 'clinic-b-91');
insert into public.business_members (business_id, user_id, role, access, attendance_role) values
  ('00000000-0000-0000-0000-000000091b0a', '00000000-0000-0000-0000-000000091a01', 'owner', 'full', null),
  ('00000000-0000-0000-0000-000000091b0a', '00000000-0000-0000-0000-000000091a02', 'editor', 'full', 'approver'),
  ('00000000-0000-0000-0000-000000091b0a', '00000000-0000-0000-0000-000000091a03', 'viewer', 'full', 'payroll'),
  ('00000000-0000-0000-0000-000000091b0a', '00000000-0000-0000-0000-000000091a04', 'viewer', 'full', null),
  ('00000000-0000-0000-0000-000000091b0a', '00000000-0000-0000-0000-000000091a05', 'editor', 'register', null),
  ('00000000-0000-0000-0000-000000091b0a', '00000000-0000-0000-0000-000000091a06', 'editor', 'calendar', null),
  ('00000000-0000-0000-0000-000000091b0a', '00000000-0000-0000-0000-000000091a07', 'editor', 'agenda', null),
  ('00000000-0000-0000-0000-000000091b0b', '00000000-0000-0000-0000-000000091b01', 'owner', 'full', null);
update public.profiles set current_business_id = '00000000-0000-0000-0000-000000091b0a'
 where id in ('00000000-0000-0000-0000-000000091a01', '00000000-0000-0000-0000-000000091a02', '00000000-0000-0000-0000-000000091a03',
              '00000000-0000-0000-0000-000000091a04', '00000000-0000-0000-0000-000000091a05', '00000000-0000-0000-0000-000000091a06',
              '00000000-0000-0000-0000-000000091a07');
update public.profiles set current_business_id = '00000000-0000-0000-0000-000000091b0b'
 where id in ('00000000-0000-0000-0000-000000091b01', '00000000-0000-0000-0000-000000091f01', '00000000-0000-0000-0000-000000091f02',
              '00000000-0000-0000-0000-000000091f03');
insert into public.client_file_access (business_id, user_id) values
  ('00000000-0000-0000-0000-000000091b0a', '00000000-0000-0000-0000-000000091a04');   -- the viewer is a marked practitioner
insert into public.leads (id, user_id, business_id, name, phone) values
  ('00000000-0000-0000-0000-000000091d0a', '00000000-0000-0000-0000-000000091a01', '00000000-0000-0000-0000-000000091b0a', 'Lead A', '050-0000091'),
  ('00000000-0000-0000-0000-000000091d0c', '00000000-0000-0000-0000-000000091a01', '00000000-0000-0000-0000-000000091b0a', 'Lead A2', '050-0000092'),
  ('00000000-0000-0000-0000-000000091d0b', '00000000-0000-0000-0000-000000091b01', '00000000-0000-0000-0000-000000091b0b', 'Lead B', '050-0000093');
insert into public.appointments (user_id, business_id, lead_id, name, start_at, end_at) values
  ('00000000-0000-0000-0000-000000091a01', '00000000-0000-0000-0000-000000091b0a', '00000000-0000-0000-0000-000000091d0c', 'Lead A2',
   now() + interval '1 day', now() + interval '1 day 1 hour');
insert into public.client_treatments (id, business_id, lead_id, title) values
  ('00000000-0000-0000-0000-000000091e0a', '00000000-0000-0000-0000-000000091b0a', '00000000-0000-0000-0000-000000091d0a', 'Treatment A'),
  ('00000000-0000-0000-0000-000000091e0c', '00000000-0000-0000-0000-000000091b0a', '00000000-0000-0000-0000-000000091d0c', 'Treatment A2'),
  ('00000000-0000-0000-0000-000000091e0b', '00000000-0000-0000-0000-000000091b0b', '00000000-0000-0000-0000-000000091d0b', 'Treatment B');
insert into public.client_sessions (id, business_id, treatment_id, lead_id, notes) values
  ('00000000-0000-0000-0000-000000091e1a', '00000000-0000-0000-0000-000000091b0a', '00000000-0000-0000-0000-000000091e0a',
   '00000000-0000-0000-0000-000000091d0a', 'session A'),
  ('00000000-0000-0000-0000-000000091e1b', '00000000-0000-0000-0000-000000091b0b', '00000000-0000-0000-0000-000000091e0b',
   '00000000-0000-0000-0000-000000091d0b', 'session B');
insert into public.client_photos (id, business_id, lead_id, stage, path) values
  ('00000000-0000-0000-0000-000000091e2a', '00000000-0000-0000-0000-000000091b0a', '00000000-0000-0000-0000-000000091d0a', 'before',
   '00000000-0000-0000-0000-000000091b0a/00000000-0000-0000-0000-000000091d0a/p.webp'),
  ('00000000-0000-0000-0000-000000091e2b', '00000000-0000-0000-0000-000000091b0b', '00000000-0000-0000-0000-000000091d0b', 'before',
   '00000000-0000-0000-0000-000000091b0b/00000000-0000-0000-0000-000000091d0b/p.webp');
-- a signed declaration in each clinic (as the app makes it: a template approved by its owner, a link, the server signs)
select pg_temp.as_user('00000000-0000-0000-0000-000000091a01');
insert into public.declaration_templates (id, business_id, title, fields) values
  ('00000000-0000-0000-0000-000000091c0a', '00000000-0000-0000-0000-000000091b0a', 'Declaration A', '[{"key": "q", "type": "yesno", "label": "Q?", "required": true}]');
update public.declaration_templates set status = 'approved' where id = '00000000-0000-0000-0000-000000091c0a';
select pg_temp.as_user('00000000-0000-0000-0000-000000091b01');
insert into public.declaration_templates (id, business_id, title, fields) values
  ('00000000-0000-0000-0000-000000091c0b', '00000000-0000-0000-0000-000000091b0b', 'Declaration B', '[{"key": "q", "type": "yesno", "label": "Q?", "required": true}]');
update public.declaration_templates set status = 'approved' where id = '00000000-0000-0000-0000-000000091c0b';
select pg_temp.as_server();
insert into public.declaration_requests (id, business_id, lead_id, template_ids, token_hash) values
  ('00000000-0000-0000-0000-000000091c1a', '00000000-0000-0000-0000-000000091b0a', '00000000-0000-0000-0000-000000091d0a',
   '{00000000-0000-0000-0000-000000091c0a}', repeat('a', 64)),
  ('00000000-0000-0000-0000-000000091c1b', '00000000-0000-0000-0000-000000091b0b', '00000000-0000-0000-0000-000000091d0b',
   '{00000000-0000-0000-0000-000000091c0b}', repeat('b', 64));
insert into public.declarations (id, business_id, lead_id, request_id, template_id, template_version, answers, signer_name,
  signature_path, pdf_path, pdf_sha256) values
  ('00000000-0000-0000-0000-000000091c2a', '00000000-0000-0000-0000-000000091b0a', '00000000-0000-0000-0000-000000091d0a',
   '00000000-0000-0000-0000-000000091c1a', '00000000-0000-0000-0000-000000091c0a', 1, '{"q": "no"}', 'Lead A',
   '00000000-0000-0000-0000-000000091b0a/00000000-0000-0000-0000-000000091d0a/s.png',
   '00000000-0000-0000-0000-000000091b0a/00000000-0000-0000-0000-000000091d0a/d.pdf', repeat('c', 64)),
  ('00000000-0000-0000-0000-000000091c2b', '00000000-0000-0000-0000-000000091b0b', '00000000-0000-0000-0000-000000091d0b',
   '00000000-0000-0000-0000-000000091c1b', '00000000-0000-0000-0000-000000091c0b', 1, '{"q": "yes"}', 'Lead B',
   '00000000-0000-0000-0000-000000091b0b/00000000-0000-0000-0000-000000091d0b/s.png',
   '00000000-0000-0000-0000-000000091b0b/00000000-0000-0000-0000-000000091d0b/d.pdf', repeat('d', 64));
insert into public.client_packages (id, business_id, user_id, lead_id, name, sessions_total, price) values
  ('00000000-0000-0000-0000-000000091a8a', '00000000-0000-0000-0000-000000091b0a', '00000000-0000-0000-0000-000000091a01',
   '00000000-0000-0000-0000-000000091d0a', 'Package A', 5, 0);
-- attendance: a department and its approver; two employees in A, one in B; their sick notes (and one file outside a folder)
insert into public.departments (id, business_id, name) values ('00000000-0000-0000-0000-000000091a6a', '00000000-0000-0000-0000-000000091b0a', 'Kitchen');
insert into public.employees (id, user_id, business_id, name, phone, hourly_rate, commission_service_pct, commission_product_pct, token, department_id) values
  ('00000000-0000-0000-0000-000000091a5a', '00000000-0000-0000-0000-000000091a01', '00000000-0000-0000-0000-000000091b0a', 'Emp 1', '050-0000094',
   61.50, 10, 5, 'token-of-employee-one-91-aaaa', '00000000-0000-0000-0000-000000091a6a'),
  ('00000000-0000-0000-0000-000000091a5b', '00000000-0000-0000-0000-000000091a01', '00000000-0000-0000-0000-000000091b0a', 'Emp 2', '050-0000095',
   48.00, 0, 0, 'token-of-employee-two-91-bbbb', null),
  ('00000000-0000-0000-0000-000000091b5a', '00000000-0000-0000-0000-000000091b01', '00000000-0000-0000-0000-000000091b0b', 'Emp 3', '050-0000096',
   55.00, 7, 3, 'token-of-employee-three-91-cc', null);
insert into public.attendance_approvers (business_id, approver_user_id, department_id) values
  ('00000000-0000-0000-0000-000000091b0a', '00000000-0000-0000-0000-000000091a02', '00000000-0000-0000-0000-000000091a6a');
insert into storage.objects (bucket_id, name) values
  ('attendance-files', '00000000-0000-0000-0000-000000091b0a/00000000-0000-0000-0000-000000091a5a/e1.pdf'),
  ('attendance-files', '00000000-0000-0000-0000-000000091b0a/00000000-0000-0000-0000-000000091a5b/e2.pdf'),
  ('attendance-files', '00000000-0000-0000-0000-000000091b0a/misc/x.pdf'),
  ('attendance-files', '00000000-0000-0000-0000-000000091b0b/00000000-0000-0000-0000-000000091b5a/e3.pdf');
select set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '', true);

-- ---- 0. before 9100 -----------------------------------------------------------------------------------------------------------
grant select, insert, update, delete on public.declarations, public.declaration_requests, public.client_photos,
  public.client_treatments, public.client_sessions to authenticated;
grant select on public.employees to authenticated;
alter policy attendance_files_read on storage.objects
  using (bucket_id = 'attendance-files' and (storage.foldername(name))[1] = (select public.current_business_id())::text
         and (select public.att_role()) in ('admin', 'approver', 'payroll'));
alter policy attendance_files_add on storage.objects
  with check (bucket_id = 'attendance-files' and (storage.foldername(name))[1] = (select public.current_business_id())::text
              and (select public.att_role()) in ('admin', 'approver') and (select public.can_write()));
create or replace function public.is_super_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select p.is_super_admin from public.profiles p where p.id = auth.uid()), false);
$$;
select pg_temp.check((select md5(prosrc) from pg_proc where oid = 'public.is_super_admin()'::regprocedure) = '78ec156398e79cda85376001e4c0876d',
  'the old is_super_admin() is 2300''s (md5 of prosrc)');
-- anon's SELECT, the Supabase way (every table / view the API exposes, and the sequences), and its default for new tables
do $$ declare r record; begin
  for r in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
            where c.relkind in ('r', 'p', 'v', 'm', 'f') and has_table_privilege('authenticated', c.oid, 'SELECT') loop
    execute format('grant select on table public.%I to anon', r.relname);
  end loop;
  for r in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public' where c.relkind = 'S' loop
    execute format('grant select on sequence public.%I to anon', r.relname);
  end loop;
end $$;
alter default privileges for role postgres in schema public grant select on tables to anon;
alter default privileges for role postgres in schema public grant select on sequences to anon;
select pg_temp.check((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
                       where c.relkind in ('r', 'p', 'v') and has_table_privilege('anon', c.oid, 'SELECT')) > 100, 'before: anon reads (RLS only)');

-- what they could do before
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000091a04');                       -- the viewer
select pg_temp.check((select sum(hourly_rate) from public.employees) = 109.50, 'before: a viewer reads every employee''s hourly rate');
select pg_temp.check((select count(*) from public.client_sessions) = 1, 'before: a marked practitioner reads the sessions straight from the API');
select pg_temp.as_user('00000000-0000-0000-0000-000000091a02');                       -- the approver
select pg_temp.check(pg_temp.files() = 'e1.pdf,e2.pdf,x.pdf', 'before: an approver lists every sick note of the business');
select pg_temp.as_user('00000000-0000-0000-0000-000000091f02', 'aal1');              -- SY: a verified factor, a password-only session
select pg_temp.check(public.is_super_admin() and (select count(*) from public.leads) = 1, 'before: aal1 was enough for a super admin');
reset role;

create temp table before91 on commit drop as
  select pg_temp.rows_md5() as rows,
         pg_temp.grants_of('authenticated', array['declarations', 'declaration_requests', 'client_photos', 'client_treatments', 'client_sessions', 'employees']) as a,
         pg_temp.grants_of('service_role', '{}') as s, pg_temp.grants_of('public', '{}') as p;

-- ---- 1. the file, twice --------------------------------------------------------------------------------------------------------
\i supabase/migrations/20261224009100_security_db_hardening.sql
\i supabase/migrations/20261224009100_security_db_hardening.sql

select pg_temp.check((select rows = pg_temp.rows_md5() from before91), 'no row changed (both clinics, every table it touches)');
select pg_temp.check((select a = pg_temp.grants_of('authenticated', array['declarations', 'declaration_requests', 'client_photos',
  'client_treatments', 'client_sessions', 'employees']) from before91), 'authenticated''s grants on every other table are unchanged');
select pg_temp.check((select s = pg_temp.grants_of('service_role', '{}') from before91), 'service_role''s grants are unchanged');
select pg_temp.check((select p = pg_temp.grants_of('public', '{}') from before91), 'PUBLIC''s grants are unchanged');
select pg_temp.check((select md5(prosrc) from pg_proc where oid = 'public.is_super_admin()'::regprocedure) = '965abd7c1e46a99ef4ee5ec7f4a2e86e',
  'the new is_super_admin() (md5 of prosrc, for the comparison with the live database)');
select pg_temp.check((select prosecdef and provolatile = 's' and proconfig @> array['search_path=public'] from pg_proc
                       where oid = 'public.is_super_admin()'::regprocedure), 'is_super_admin(): security definer, stable, search_path = public');
select pg_temp.check(not has_function_privilege('anon', 'public.is_super_admin()', 'execute')
  and has_function_privilege('authenticated', 'public.is_super_admin()', 'execute'), 'is_super_admin(): the grants of 2300 kept');

-- ---- 2. the super admin ------------------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000091f01', 'aal1');              -- SX: no factor
select pg_temp.check(public.is_super_admin() and (select count(*) from public.leads) = 1, 'no factor, aal1: a super admin, as before');
select pg_temp.check((select count(*) from public.accessible_business_ids() b where b in
  ('00000000-0000-0000-0000-000000091b0a', '00000000-0000-0000-0000-000000091b0b')) = 2, 'no factor: every business, as before');
select pg_temp.as_user('00000000-0000-0000-0000-000000091f03', 'aal1');              -- SZ: an unverified factor only
select pg_temp.check(public.is_super_admin(), 'an unverified factor does not count: a super admin with aal1');
select pg_temp.as_user('00000000-0000-0000-0000-000000091f02', 'aal1');              -- SY: verified, password only
select pg_temp.check(not public.is_super_admin(), 'a verified factor and aal1: not a super admin');
select pg_temp.check((select count(*) from public.leads) = 0, 'aal1: none of B''s customers');
select pg_temp.check((select count(*) from public.accessible_business_ids()) = 0, 'aal1: no business at all (a member of none)');
select pg_temp.check(public.att_role() = 'none' and public.my_access() <> 'full' or not public.can_access_business('00000000-0000-0000-0000-000000091b0b'),
  'aal1: no attendance, no access to B');
select pg_temp.refused_with($$insert into public.business_members (business_id, user_id, role) values
  ('00000000-0000-0000-0000-000000091b0b', '00000000-0000-0000-0000-000000091f02', 'owner')$$, 'row-level security',
  'aal1: can not add themself to a business');
select pg_temp.check(pg_temp.affected($$update public.businesses set status = 'locked' where id = '00000000-0000-0000-0000-000000091b0b'$$) = 0,
  'aal1: can not lock a business');
select pg_temp.as_user('00000000-0000-0000-0000-000000091f02', '');                  -- a JWT without the claim
select pg_temp.check(not public.is_super_admin(), 'a verified factor and no aal claim: not a super admin');
select pg_temp.as_user('00000000-0000-0000-0000-000000091f02', 'aal2');              -- SY after the TOTP code
select pg_temp.check(public.is_super_admin() and (select count(*) from public.leads) = 1, 'a verified factor and aal2: a super admin');
select pg_temp.as_user('00000000-0000-0000-0000-000000091b01', 'aal2');              -- an ordinary owner, aal2
select pg_temp.check(not public.is_super_admin(), 'aal2 alone makes nobody a super admin');
reset role;
select pg_temp.as_server();
select pg_temp.check(not public.is_super_admin(), 'the server (no user): not a super admin');

-- ---- 3. the client file --------------------------------------------------------------------------------------------------------
select pg_temp.check(not exists (select 1 from unnest(array['declarations', 'declaration_requests', 'client_photos', 'client_treatments', 'client_sessions']) t,
                                unnest(array['authenticated', 'anon']) r,
                                unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
                   where has_table_privilege(r, ('public.' || t)::regclass, p)
                      or (p in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES') and has_any_column_privilege(r, ('public.' || t)::regclass, p))),
  'the browser (and anon) has no privilege on the five health tables');
select pg_temp.check(has_table_privilege('service_role', 'public.declarations', 'SELECT') and has_table_privilege('service_role', 'public.client_sessions', 'INSERT'),
  'the server keeps its privileges');
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000091a01');                       -- the owner of A
select pg_temp.refused_with('select count(*) from public.declarations', 'permission denied', 'the owner: no declarations from the API');
select pg_temp.refused_with('select count(*) from public.declaration_requests', 'permission denied', 'no declaration links');
select pg_temp.refused_with('select count(*) from public.client_photos', 'permission denied', 'no photos');
select pg_temp.refused_with('select count(*) from public.client_treatments', 'permission denied', 'no treatments');
select pg_temp.refused_with('select count(*) from public.client_sessions', 'permission denied', 'no sessions');
select pg_temp.refused_with($$update public.client_sessions set cancelled_at = now() where id = '00000000-0000-0000-0000-000000091e1a'$$,
  'permission denied', 'no cancelling from the browser');
select pg_temp.refused_with($$select public.client_session_add('00000000-0000-0000-0000-000000091d0a', '00000000-0000-0000-0000-000000091e0a')$$,
  'permission denied', 'client_session_add() from the browser: refused (the server records sessions now)');
select pg_temp.check((select count(*) from public.declaration_templates) = 1 and (select count(*) from public.client_package_status) = 1,
  'the rest of the card as before: the templates, the packages');
select pg_temp.check(public.client_files_allowed(), 'client_files_allowed() as before (the card asks it)');
reset role;
select pg_temp.check(not has_function_privilege(r, f, 'execute'), 'the server''s functions: not for ' || r || ' (' || f || ')')
  from unnest(array['authenticated', 'anon']) r,
       unnest(array['public.client_file_log_lead(uuid, uuid, uuid)', 'public.client_file_writer_for(uuid, uuid, uuid)',
                    'public.client_session_add_as(uuid, uuid, uuid, uuid, timestamptz, text, uuid, uuid)',
                    'public.client_session_cancel_as(uuid, uuid, uuid, text)']) f;

set local role service_role;
select pg_temp.as_server();
-- the log of an opening
select set_config('t91.view', public.client_file_log_lead('00000000-0000-0000-0000-000000091a01', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091d0a')::text, true);
select pg_temp.check((select v.user_id = '00000000-0000-0000-0000-000000091a01' and v.object = 'client_file' and v.action = 'view'
                        and v.object_id = '00000000-0000-0000-0000-000000091d0a' and v.lead_id = v.object_id
                        and v.business_id = '00000000-0000-0000-0000-000000091b0a'
                        from public.client_file_views v where v.id = current_setting('t91.view')::uuid), 'the owner''s opening is logged');
select pg_temp.check(public.client_file_log_lead('00000000-0000-0000-0000-000000091a04', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091d0a') is not null, 'a marked practitioner (a viewer) reads — logged');
select pg_temp.check(public.client_file_log_lead('00000000-0000-0000-0000-000000091a07', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091d0c') is not null, 'an agenda member: a client in the calendar — logged');
select pg_temp.refused_with($$select public.client_file_log_lead('00000000-0000-0000-0000-000000091a07', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091d0a')$$, 'not allowed', 'an agenda member: a client outside the calendar — refused');
select pg_temp.refused_with($$select public.client_file_log_lead('00000000-0000-0000-0000-000000091a01', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091d0b')$$, 'not allowed', 'another clinic''s customer — refused');
select pg_temp.refused_with($$select public.client_file_log_lead('00000000-0000-0000-0000-000000091b01', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091d0a')$$, 'not allowed', 'a member of another clinic — refused');
select pg_temp.refused_with($$select public.client_file_log_lead('00000000-0000-0000-0000-000000091a05', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091d0a')$$, 'not allowed', 'a cashier — refused');
select pg_temp.refused_with($$select public.client_file_log_lead('00000000-0000-0000-0000-000000091f01', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091d0a')$$, 'not allowed', 'a super admin who is not a member — refused (as the card)');

-- recording a session
select pg_temp.check(public.client_session_add_as('00000000-0000-0000-0000-000000091a01', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091d0a', '00000000-0000-0000-0000-000000091e0a', now() - interval '1 hour', '  notes  ', null,
  '00000000-0000-0000-0000-000000091e3a') = '00000000-0000-0000-0000-000000091e3a', 'the owner records a session (as the server)');
select pg_temp.check(public.client_session_add_as('00000000-0000-0000-0000-000000091a01', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091d0a', '00000000-0000-0000-0000-000000091e0a', null, 'again', null,
  '00000000-0000-0000-0000-000000091e3a') = '00000000-0000-0000-0000-000000091e3a', 'a retry with the same id: the same session');
select pg_temp.check((select count(*) = 1 and min(notes) = 'notes' and bool_and(by_user = '00000000-0000-0000-0000-000000091a01')
                        from public.client_sessions where id = '00000000-0000-0000-0000-000000091e3a'), 'once, trimmed, by the owner');
select pg_temp.check(public.client_session_add_as('00000000-0000-0000-0000-000000091a01', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091d0a', '00000000-0000-0000-0000-000000091e0a', null, 'with package', '00000000-0000-0000-0000-000000091a8a',
  '00000000-0000-0000-0000-000000091e3b') is not null, 'a session with its deduction');
select pg_temp.check((select count(*) = 1 and bool_and(user_id = '00000000-0000-0000-0000-000000091a01') from public.client_package_uses
                       where session_id = '00000000-0000-0000-0000-000000091e3b' and returned_at is null), 'the deduction: once, by the owner');
select pg_temp.check((select count(*) = 1 and bool_and(actor_id = '00000000-0000-0000-0000-000000091a01' and actor_kind = 'member')
                        from public.finance_audit_log where action = 'package.used' and details->>'session' = '00000000-0000-0000-0000-000000091e3b'),
  'the audit log: package.used by the owner (a member), not the server');
select pg_temp.check(coalesce(current_setting('request.jwt.claim.sub', true), '') = ''
  and current_setting('request.jwt.claims', true) = '{"role": "service_role"}', 'after the call: the server''s claims are back (no user left behind)');
select pg_temp.check(public.client_session_add_as('00000000-0000-0000-0000-000000091a06', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091d0a', '00000000-0000-0000-0000-000000091e0a') is not null, 'a calendar member records a session (as in the card)');
select pg_temp.refused_with($$select public.client_session_add_as('00000000-0000-0000-0000-000000091a06', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091d0a', '00000000-0000-0000-0000-000000091e0a', null, '', '00000000-0000-0000-0000-000000091a8a')$$,
  'not allowed', 'a calendar member: never a deduction (a money row)');
select pg_temp.refused_with($$select public.client_session_add_as('00000000-0000-0000-0000-000000091a04', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091d0a', '00000000-0000-0000-0000-000000091e0a')$$, 'not allowed', 'a viewer (marked) writes nothing');
select pg_temp.refused_with($$select public.client_session_add_as('00000000-0000-0000-0000-000000091a05', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091d0a', '00000000-0000-0000-0000-000000091e0a')$$, 'not allowed', 'a cashier writes nothing');
select pg_temp.refused_with($$select public.client_session_add_as('00000000-0000-0000-0000-000000091a07', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091d0a', '00000000-0000-0000-0000-000000091e0a')$$, 'not allowed', 'an agenda member: not a client outside the calendar');
select pg_temp.check(public.client_session_add_as('00000000-0000-0000-0000-000000091a07', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091d0c', '00000000-0000-0000-0000-000000091e0c') is not null, 'an agenda member: a client in the calendar');
select pg_temp.refused_with($$select public.client_session_add_as('00000000-0000-0000-0000-000000091b01', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091d0a', '00000000-0000-0000-0000-000000091e0a')$$, 'not allowed', 'B''s owner, into A — refused');
select pg_temp.refused_with($$select public.client_session_add_as('00000000-0000-0000-0000-000000091b01', '00000000-0000-0000-0000-000000091b0b',
  '00000000-0000-0000-0000-000000091d0a', '00000000-0000-0000-0000-000000091e0a')$$, 'foreign key', 'B''s owner, with A''s customer in B — refused');
select pg_temp.refused_with($$select public.client_session_add_as('00000000-0000-0000-0000-000000091a01', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091d0a', '00000000-0000-0000-0000-000000091e0a', now() + interval '3 days')$$, 'session_time', 'not in the future');
-- cancelling a session
select pg_temp.check(public.client_session_cancel_as('00000000-0000-0000-0000-000000091b01', '00000000-0000-0000-0000-000000091b0b',
  '00000000-0000-0000-0000-000000091e3b', 'x') is false, 'B''s owner, A''s session (in B): nothing found, nothing told');
select pg_temp.refused_with($$select public.client_session_cancel_as('00000000-0000-0000-0000-000000091b01', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091e3b', 'x')$$, 'not allowed', 'B''s owner, in A — refused');
select pg_temp.refused_with($$select public.client_session_cancel_as('00000000-0000-0000-0000-000000091a04', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091e3b', 'x')$$, 'not allowed', 'a viewer cancels nothing');
select pg_temp.check((select cancelled_at is null from public.client_sessions where id = '00000000-0000-0000-0000-000000091e3b'), 'still not cancelled');
select pg_temp.check(public.client_session_cancel_as('00000000-0000-0000-0000-000000091a01', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091e3b', '  came late  '), 'the owner cancels a session');
select pg_temp.check((select cancelled_at is not null and cancelled_by = '00000000-0000-0000-0000-000000091a01' and cancel_reason = 'came late'
                        from public.client_sessions where id = '00000000-0000-0000-0000-000000091e3b'), 'who and why are kept');
select pg_temp.check((select returned_at is not null from public.client_package_uses where session_id = '00000000-0000-0000-0000-000000091e3b'),
  'its treatment went back to the package');
select pg_temp.check((select count(*) = 1 and bool_and(actor_id = '00000000-0000-0000-0000-000000091a01' and actor_kind = 'member')
                        from public.finance_audit_log where action = 'package.returned' and details->>'session' = '00000000-0000-0000-0000-000000091e3b'),
  'the audit log: package.returned by the owner (a member), not the server');
select pg_temp.check(coalesce(current_setting('request.jwt.claim.sub', true), '') = '' and not public.is_super_admin(),
  'after the cancel: no user left behind');
select pg_temp.check(public.client_session_cancel_as('00000000-0000-0000-0000-000000091a01', '00000000-0000-0000-0000-000000091b0a',
  '00000000-0000-0000-0000-000000091e3b', 'again') is false, 'a cancelled session: once');
select pg_temp.check((select notes = 'session B' and cancelled_at is null from public.client_sessions where id = '00000000-0000-0000-0000-000000091e1b'),
  'B''s session untouched');
reset role;

-- ---- 4. employees ---------------------------------------------------------------------------------------------------------------
select pg_temp.check(not has_column_privilege('authenticated', 'public.employees', c, 'SELECT'), 'employees.' || c || ': not readable by the browser')
  from unnest(array['hourly_rate', 'commission_service_pct', 'commission_product_pct', 'token']) c;
select pg_temp.check((select bool_and(has_column_privilege('authenticated', 'public.employees', a.attname, 'SELECT'))
                        from pg_attribute a where a.attrelid = 'public.employees'::regclass and a.attnum > 0 and not a.attisdropped
                         and a.attname not in ('hourly_rate', 'commission_service_pct', 'commission_product_pct', 'token')),
  'every other column of employees: readable, as before');
select pg_temp.check(has_table_privilege('authenticated', 'public.employees', 'INSERT') and has_table_privilege('authenticated', 'public.employees', 'UPDATE')
  and not has_table_privilege('authenticated', 'public.employees', 'DELETE'), 'employees: insert / update as before (RLS decides), no delete');
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000091a04');                       -- the viewer
select pg_temp.check((select count(*) from (select id, name, phone, department_id from public.employees) x) = 2, 'the viewer: the names of A''s people, as before');
select pg_temp.refused_with('select hourly_rate from public.employees', 'permission denied', 'the viewer: no hourly rate');
select pg_temp.refused_with('select token from public.employees', 'permission denied', 'the viewer: no clock link');
select pg_temp.refused_with('select * from public.employees', 'permission denied', 'select * — refused (the screens name their columns)');
select pg_temp.check((select count(*) from public.employees_pay()) = 0, 'the viewer: employees_pay() is empty');
select pg_temp.as_user('00000000-0000-0000-0000-000000091a02');                       -- the approver
select pg_temp.check((select string_agg(name, ',') from public.employees) = 'Emp 1', 'the approver: their own people, as before');
select pg_temp.refused_with('select commission_service_pct from public.employees', 'permission denied', 'the approver: no commissions');
select pg_temp.check((select count(*) from public.employees_pay()) = 0, 'the approver: employees_pay() is empty');
select pg_temp.as_user('00000000-0000-0000-0000-000000091a03');                       -- payroll
select pg_temp.check((select count(*) = 2 and sum(hourly_rate) = 109.50 and bool_and(token is null) from public.employees_pay()),
  'payroll: the pay of A''s people, never the clock link');
select pg_temp.as_user('00000000-0000-0000-0000-000000091a01');                       -- the owner
select pg_temp.check((select count(*) = 2 and sum(hourly_rate) = 109.50 and sum(commission_service_pct) = 10 and bool_and(token like 'token-of-employee-%')
                        and bool_and(id::text like '%091a5%') from public.employees_pay()), 'the owner: pay, commissions and links of A only');
select pg_temp.check(pg_temp.affected($$update public.employees set commission_service_pct = 12 where id = '00000000-0000-0000-0000-000000091a5a'$$) = 1,
  'the owner still sets a commission (the register''s tab)');
select pg_temp.check(pg_temp.affected($$update public.employees set token = 'token-of-employee-one-91-new1' where id = '00000000-0000-0000-0000-000000091a5a'$$) = 1,
  'the owner still makes a new clock link');
insert into public.employees (user_id, name, token, hourly_rate) values
  ('00000000-0000-0000-0000-000000091a01', 'Emp 4', 'token-of-employee-four-91-dd', 40) returning id;   -- the owner still adds one (its id back)
select pg_temp.refused_with($$update public.employees set active = active where id = '00000000-0000-0000-0000-000000091a5a' returning hourly_rate$$,
  'permission denied', 'returning a pay column — refused');
select pg_temp.check((select count(*) from public.employees_pay()) = 3 and (select hourly_rate from public.employees_pay() where id = '00000000-0000-0000-0000-000000091a5a') = 61.50
  and (select commission_service_pct from public.employees_pay() where id = '00000000-0000-0000-0000-000000091a5a') = 12, 'the owner reads what was written');
select pg_temp.as_user('00000000-0000-0000-0000-000000091b01');                       -- B's owner
select pg_temp.check((select string_agg(token, ',') from public.employees_pay()) = 'token-of-employee-three-91-cc', 'B''s owner: B''s only');
select pg_temp.as_user('00000000-0000-0000-0000-000000091a05');                       -- the cashier
select pg_temp.check((select count(*) from public.employees_pay()) = 0, 'a cashier: nothing');
reset role;
update public.profiles set current_business_id = '00000000-0000-0000-0000-000000091b0a'
 where id in ('00000000-0000-0000-0000-000000091f01', '00000000-0000-0000-0000-000000091f02');
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000091f01', 'aal1');
select pg_temp.check((select count(*) from public.employees_pay()) = 3, 'a super admin without a factor, working in A: as an admin, as before');
select pg_temp.as_user('00000000-0000-0000-0000-000000091f02', 'aal1');
select pg_temp.check((select count(*) from public.employees_pay()) = 0 and (select count(*) from public.employees) = 0,
  'a super admin with a factor, aal1, in A: nothing');
select pg_temp.as_user('00000000-0000-0000-0000-000000091f02', 'aal2');
select pg_temp.check((select count(*) from public.employees_pay()) = 3, 'the same with aal2: as an admin');
reset role;
select pg_temp.check(not has_function_privilege('anon', 'public.employees_pay()', 'execute'), 'employees_pay(): not for anon');

-- ---- 5. attendance-files -------------------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000091a02');                       -- the approver of the kitchen (E1)
select pg_temp.check(pg_temp.files() = 'e1.pdf', 'the approver: only the sick note of their own employee');
insert into storage.objects (bucket_id, name) values
  ('attendance-files', '00000000-0000-0000-0000-000000091b0a/00000000-0000-0000-0000-000000091a5a/e1b.pdf');
select pg_temp.refused_with($$insert into storage.objects (bucket_id, name) values
  ('attendance-files', '00000000-0000-0000-0000-000000091b0a/00000000-0000-0000-0000-000000091a5b/e2b.pdf')$$, 'row-level security',
  'the approver: no file into another employee''s folder');
select pg_temp.refused_with($$insert into storage.objects (bucket_id, name) values
  ('attendance-files', '00000000-0000-0000-0000-000000091b0a/misc/y.pdf')$$, 'row-level security', 'the approver: not outside an employee''s folder');
select pg_temp.check(pg_temp.files() = 'e1.pdf,e1b.pdf', 'the approver sees the file they added');
select pg_temp.as_user('00000000-0000-0000-0000-000000091a01');                       -- the owner
select pg_temp.check(pg_temp.files() = 'e1.pdf,e1b.pdf,e2.pdf,x.pdf', 'the owner: every file of A, as before');
insert into storage.objects (bucket_id, name) values ('attendance-files', '00000000-0000-0000-0000-000000091b0a/misc/z.pdf');
select pg_temp.as_user('00000000-0000-0000-0000-000000091a03');                       -- payroll
select pg_temp.check(pg_temp.files() = 'e1.pdf,e1b.pdf,e2.pdf,x.pdf,z.pdf', 'payroll: every file of A, as before');
select pg_temp.refused_with($$insert into storage.objects (bucket_id, name) values
  ('attendance-files', '00000000-0000-0000-0000-000000091b0a/00000000-0000-0000-0000-000000091a5a/p.pdf')$$, 'row-level security', 'payroll adds nothing, as before');
select pg_temp.as_user('00000000-0000-0000-0000-000000091a04');
select pg_temp.check(pg_temp.files() = '', 'a viewer: none, as before');
select pg_temp.as_user('00000000-0000-0000-0000-000000091a05');
select pg_temp.check(pg_temp.files() = '', 'a cashier: none');
select pg_temp.as_user('00000000-0000-0000-0000-000000091b01');
select pg_temp.check(pg_temp.files() = 'e3.pdf', 'B''s owner: B''s file only');
select pg_temp.as_user('00000000-0000-0000-0000-000000091f02', 'aal1');
select pg_temp.check(pg_temp.files() = '', 'a super admin with a factor, aal1: none');
reset role;
select pg_temp.check(public.att_file_approved('not/a-uuid/x.pdf') is false and public.att_file_approved('') is false, 'att_file_approved(): a bad path is no');

-- ---- 6. anon --------------------------------------------------------------------------------------------------------------------
select pg_temp.check(not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public', aclexplode(c.relacl) a
                                  where a.grantee = 'anon'::regrole), 'anon: no privilege on any relation or sequence in public');
select pg_temp.check(not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
                                   join pg_attribute t on t.attrelid = c.oid and t.attnum > 0, aclexplode(t.attacl) a
                                  where a.grantee = 'anon'::regrole), 'anon: no column-level privilege either');
select pg_temp.check(not exists (select 1 from pg_default_acl d join pg_namespace n on n.oid = d.defaclnamespace and n.nspname = 'public',
                                        aclexplode(d.defaclacl) a
                                  where d.defaclrole = 'postgres'::regrole and d.defaclobjtype in ('r', 'S') and a.grantee = 'anon'::regrole),
  'postgres''s default privileges in public give anon nothing on tables / sequences');
set local role anon;
select set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', 'anon', true), set_config('request.jwt.claims', '{"role": "anon"}', true);
select pg_temp.refused_with('select count(*) from public.leads', 'permission denied', 'anon: no leads');
select pg_temp.refused_with('select count(*) from public.businesses', 'permission denied', 'anon: no businesses');
select pg_temp.refused_with('select count(*) from public.employees', 'permission denied', 'anon: no employees');
select pg_temp.refused_with('select count(*) from public.social_accounts_public', 'permission denied', 'anon: no view either');
select pg_temp.refused_with('select public.is_super_admin()', 'permission denied', 'anon: is_super_admin() as before');
reset role;
create table public.zz_probe_9100 (id bigint generated always as identity primary key, v text);
select pg_temp.check(not has_table_privilege('anon', 'public.zz_probe_9100', 'SELECT') and not has_table_privilege('anon', 'public.zz_probe_9100', 'INSERT'),
  'a new table: nothing for anon');
select pg_temp.check(has_table_privilege('authenticated', 'public.zz_probe_9100', 'SELECT') and has_table_privilege('service_role', 'public.zz_probe_9100', 'INSERT'),
  'a new table: authenticated / service_role as before');
select pg_temp.check(not has_sequence_privilege('anon', pg_get_serial_sequence('public.zz_probe_9100', 'id'), 'SELECT'), 'a new sequence: nothing for anon');

rollback;
