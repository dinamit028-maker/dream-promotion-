-- ============================================================================================================================
-- Migration 20261224009100 — security hardening, phase 3: the database (2.156.0).
-- Prepared only: NOT applied to the live database. The owner runs it in the SQL Editor, as ONE script — and only AFTER the
-- 2.156.0 code is live (section 2B and 3 take away browser reads that the code before 2.156.0 still makes). It contains the
-- word "delete" (a privilege's name, and in the rollback notes), so the Supabase MCP would hold it: run it by hand.
--
-- What (each section is independent; findings of the database review of 23.12.2026):
--   1. is_super_admin() — REPLACES 20261004002300's (the only version; md5 of the old prosrc 78ec156398e79cda85376001e4c0876d).
--      A user flagged profiles.is_super_admin counts as super admin only when (a) they have no VERIFIED MFA factor in
--      auth.mfa_factors, or (b) the session's JWT is aal2 (auth.jwt()->>'aal'). Nothing locks out today (no factor = as before);
--      the moment the owner enrolls TOTP, a password-only session (aal1) is an ordinary member everywhere the database asks
--      is_super_admin() — every RLS policy, accessible_business_ids(), can_write(), my_access(), att_role(), finance_business_ids()…
--      The factor lookup runs only for a flagged user (CASE), through auth.mfa_factors' user_id index. Still security definer
--      with search_path = public; the grants of 2300 stay (create or replace keeps them).
--      NOT changed: business_for_user(uid) (2000) reads profiles.is_super_admin itself — it only picks the business worked in;
--      every gate still goes through accessible_business_ids(), so an aal1 super admin gets no row through it.
--   2. the client file (health data) — no direct browser access:
--      2A. declarations, declaration_requests, client_photos: the browser already never touches them (the server, service role,
--          reads them and writes client_file_views). authenticated loses every privilege on them.
--      2B. client_treatments, client_sessions: the 2.155.0 card reads them from the browser (ClientSessions.tsx), cancels a
--          session with a direct UPDATE and records one through client_session_add() (security invoker). authenticated loses
--          every privilege on them too; 2.156.0 moves those calls to server routes, which use the three new functions below
--          (service_role only):
--            client_file_log_lead(user, business, lead)  logs one opening of the client's file (client_file_views, 'client_file')
--            client_session_add_as(user, business, …)    client_session_add() for the server: the session and its deduction in
--                                                        one transaction, with the rules the browser's RLS applied
--            client_session_cancel_as(user, business, session, reason)  the browser's cancel, for the server
--          Both act as the member for their own writes (auth.uid() = the user, transaction-local, put back after): the audit
--          log (finance_log: package.used / package.returned) names the member, as from the browser — never 'server'.
--          (and client_file_writer_for(user, business, lead) — the rule the two write functions share)
--          client_session_add() itself is not changed; called from the browser it now fails (no privilege).
--      The rest of the client file stays as it was: treatment_types (names only — the booking warning and the packages read
--      them), declaration_templates (no personal data), client_file_views / client_file_access (owner reads, via RLS).
--   3. employees: hourly_rate, commission_service_pct, commission_product_pct and token (the clock link) are no longer readable
--      from the browser (a viewer / an approver read them before). authenticated keeps SELECT on every other column (granted
--      column by column), and keeps its INSERT / UPDATE (the RLS of 5800 decides). The four columns come only through
--      employees_pay(): the rows of the business worked in now, to att_role() 'admin' or 'payroll' — the token to 'admin' only.
--      NOTE for later migrations: a column added to employees is NOT readable by authenticated until granted
--      (grant select (<col>) on public.employees to authenticated).
--   4. attendance-files (sick notes): an approver reads — and adds — only the files of the employees they approve
--      (<business>/<employee>/<file>, att_approves()), no longer every file of the business. admin / payroll read as before;
--      admin adds as before. ALTERS the policies attendance_files_read / attendance_files_add of 5800 — running 5800 again
--      brings the old ones back: run this file again.
--   5. anon (the public API key before login) loses every privilege on every relation and sequence in public — SELECT too
--      (8300 took its writes; RLS was the only guard of reading). Nothing reads as anon: the storefront uses the secret key,
--      the public pages (/book, /d, /q, /pay, /join, /clock, /c, /h, /hc, /f) go through server routes with the service role,
--      the dashboard reads only after login. The default privileges of postgres in public stop giving anon anything on new
--      tables / sequences. EXECUTE on functions is not touched (each function revokes anon itself).
--
-- Runs after 20261222009000 (it stops at the top, changing nothing, without what it needs: 2300, 4100, 4200, 5800, 6600,
-- auth.mfa_factors readable by the owner of is_super_admin()). Additive: no table, column or row removed or changed; only
-- privileges revoked / granted, two policies' conditions changed (alter policy), one function replaced, six added.
-- Idempotent: running it twice changes nothing more. Tested on a local Postgres 16: tests/sql/security-db-hardening.check.sql
-- (two businesses with rows of every table it touches, every role, super admin with / without a factor and aal1 / aal2, anon;
-- the file run twice).
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. what must be there first ----------------------------------------------------------------------------------------------
do $$
declare owner_oid oid;
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') or not exists (select 1 from pg_roles where rolname = 'authenticated')
     or not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception '9100: the roles anon / authenticated / service_role are missing — not a Supabase database; nothing changed';
  end if;
  if to_regprocedure('public.is_super_admin()') is null or to_regprocedure('public.client_files_allowed_for(uuid, uuid)') is null
     or to_regprocedure('public.client_session_add(uuid, uuid, timestamptz, text, uuid, uuid)') is null
     or to_regprocedure('public.att_approves(uuid)') is null or to_regprocedure('public.att_role()') is null
     or to_regprocedure('public.agenda_member()') is null
     or to_regclass('public.client_sessions') is null or to_regclass('public.client_file_views') is null
     or not exists (select 1 from pg_attribute where attrelid = to_regclass('public.client_sessions') and attname = 'cancelled_at')
     or not exists (select 1 from pg_attribute where attrelid = to_regclass('public.employees') and attname = 'commission_product_pct')
     or not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'attendance_files_read')
     or not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'attendance_files_add') then
    raise exception '9100: run migrations 20261004002300, 20261009004100, 20261010004200, 20261023005800 and 20261105006600 first; nothing changed';
  end if;
  if to_regclass('auth.mfa_factors') is null or to_regprocedure('auth.jwt()') is null then
    raise exception '9100: auth.mfa_factors / auth.jwt() are missing (Supabase Auth); nothing changed';
  end if;
  select p.proowner into owner_oid from pg_proc p where p.oid = 'public.is_super_admin()'::regprocedure;
  if not has_table_privilege(owner_oid, 'auth.mfa_factors', 'SELECT') then
    raise exception '9100: the owner of is_super_admin() (%) may not read auth.mfa_factors; nothing changed', owner_oid::regrole;
  end if;
end $$;

-- ---- 1. the super admin: MFA once enrolled -----------------------------------------------------------------------------------
create or replace function public.is_super_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select case when coalesce((select p.is_super_admin from public.profiles p where p.id = auth.uid()), false)
              then coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
                   or not exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status = 'verified')
              else false end;
$$;

-- ---- 2A. the client file — tables only the server touches --------------------------------------------------------------------
revoke all on public.declarations, public.declaration_requests, public.client_photos from authenticated;

-- ---- 2B. the client file — tables the 2.155.0 browser still reads (ClientSessions.tsx); 2.156.0 reads them on the server ------
revoke all on public.client_treatments, public.client_sessions from authenticated;

-- the server logs one opening of a client's file (the treatments and sessions list) — the same refusal for anyone else, for
-- another business's client and for an agenda member's client who is not in the calendar
create or replace function public.client_file_log_lead(p_user uuid, p_business uuid, p_lead uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  if not public.client_files_allowed_for(p_user, p_business)
     or not exists (select 1 from public.leads l where l.id = p_lead and l.business_id = p_business)
     or (exists (select 1 from public.business_members m where m.business_id = p_business and m.user_id = p_user and m.access = 'agenda')
         and not exists (select 1 from public.appointments a where a.lead_id = p_lead and a.business_id = p_business)) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  insert into public.client_file_views (business_id, user_id, lead_id, object, object_id, action)
  values (p_business, p_user, p_lead, 'client_file', p_lead, 'view') returning id into v;
  return v;
end $$;
revoke execute on function public.client_file_log_lead(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.client_file_log_lead(uuid, uuid, uuid) to service_role;

-- may this member change this client's file (the browser's RLS of 4100 / 6600 for client_sessions, for the server)?
-- a client-file person of an active business, not a viewer, and an agenda member only for a client in the calendar
create or replace function public.client_file_writer_for(p_user uuid, p_business uuid, p_lead uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.client_files_allowed_for(p_user, p_business)
     and exists (select 1 from public.business_members m
                  where m.business_id = p_business and m.user_id = p_user and m.role <> 'viewer'
                    and (m.access <> 'agenda'
                         or exists (select 1 from public.appointments a where a.lead_id = p_lead and a.business_id = p_business)));
$$;
revoke execute on function public.client_file_writer_for(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.client_file_writer_for(uuid, uuid, uuid) to service_role;

-- client_session_add() of 4200, for the server: a session and its deduction in one transaction. The rules the browser's RLS
-- applied, for p_user: the client file (above); a deduction is a money row (4200: the business's money open to the caller,
-- never a cashier / calendar / agenda member) — a member with full access. The package's own rules stay in
-- client_package_uses_check (one per session, never beyond the package, never cancelled, the treatment's type).
create or replace function public.client_session_add_as(p_user uuid, p_business uuid, p_lead uuid, p_treatment uuid,
  p_at timestamptz default null, p_notes text default '', p_package uuid default null, p_id uuid default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare sid uuid := coalesce(p_id, gen_random_uuid()); t timestamptz := coalesce(p_at, now());
  old_sub text := current_setting('request.jwt.claim.sub', true); old_claims text := current_setting('request.jwt.claims', true);
begin
  if not public.client_file_writer_for(p_user, p_business, p_lead) then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_package is not null and not exists (select 1 from public.business_members m
                                            where m.business_id = p_business and m.user_id = p_user and m.access = 'full') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  -- the id is fixed on the device: a retry of the same call (its answer was lost) is the same session, not a second treatment
  if p_id is not null and exists (select 1 from public.client_sessions s where s.id = p_id and s.lead_id = p_lead and s.business_id = p_business) then
    return p_id;
  end if;
  if t > now() + interval '1 day' or t < timestamptz '2000-01-01 00:00:00+00' then
    raise exception 'session_time: a session that took place (not in the future)' using errcode = '22023';
  end if;
  -- the member as the actor of the triggers (finance_log's package.used / package.returned, cancelled_by …): auth.uid() =
  -- p_user for these writes only — transaction-local, no aal (is_super_admin() as for an aal1 session), the role stays the
  -- server's; the values before are put back right after
  perform set_config('request.jwt.claim.sub', p_user::text, true),
          set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'service_role')::text, true);
  insert into public.client_sessions (id, business_id, treatment_id, lead_id, at, by_user, notes)
  values (sid, p_business, p_treatment, p_lead, t, p_user, left(btrim(coalesce(p_notes, '')), 5000));
  if p_package is not null then
    insert into public.client_package_uses (business_id, package_id, lead_id, session_id, user_id)
    values (p_business, p_package, p_lead, sid, p_user);
  end if;
  perform set_config('request.jwt.claim.sub', coalesce(old_sub, ''), true), set_config('request.jwt.claims', coalesce(old_claims, ''), true);
  return sid;
end $$;
revoke execute on function public.client_session_add_as(uuid, uuid, uuid, uuid, timestamptz, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.client_session_add_as(uuid, uuid, uuid, uuid, timestamptz, text, uuid, uuid) to service_role;

-- the card's "ביטול הטיפול", for the server: final; its deduction goes back to the package (client_sessions_cancelled, 4200).
-- true = cancelled now; false = not found in this business, or already cancelled
create or replace function public.client_session_cancel_as(p_user uuid, p_business uuid, p_session uuid, p_reason text default '')
returns boolean
language plpgsql security definer set search_path = public as $$
declare lead uuid; n int;
  old_sub text := current_setting('request.jwt.claim.sub', true); old_claims text := current_setting('request.jwt.claims', true);
begin
  select s.lead_id into lead from public.client_sessions s where s.id = p_session and s.business_id = p_business;
  if lead is null then
    if not public.client_files_allowed_for(p_user, p_business) then raise exception 'not allowed' using errcode = '42501'; end if;
    return false;
  end if;
  if not public.client_file_writer_for(p_user, p_business, lead) then raise exception 'not allowed' using errcode = '42501'; end if;
  -- the member as the actor of the triggers (finance_log's package.used / package.returned, cancelled_by …): auth.uid() =
  -- p_user for these writes only — transaction-local, no aal (is_super_admin() as for an aal1 session), the role stays the
  -- server's; the values before are put back right after
  perform set_config('request.jwt.claim.sub', p_user::text, true),
          set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'service_role')::text, true);
  update public.client_sessions
     set cancelled_at = now(), cancelled_by = p_user, cancel_reason = left(btrim(coalesce(p_reason, '')), 300)
   where id = p_session and business_id = p_business and cancelled_at is null;
  get diagnostics n = row_count;
  perform set_config('request.jwt.claim.sub', coalesce(old_sub, ''), true), set_config('request.jwt.claims', coalesce(old_claims, ''), true);
  return n > 0;
end $$;
revoke execute on function public.client_session_cancel_as(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.client_session_cancel_as(uuid, uuid, uuid, text) to service_role;

-- ---- 3. employees: pay and the clock link only to admin / payroll -------------------------------------------------------------
do $$
declare cols text;
begin
  select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into cols
    from pg_attribute a
   where a.attrelid = 'public.employees'::regclass and a.attnum > 0 and not a.attisdropped
     and a.attname not in ('hourly_rate', 'commission_service_pct', 'commission_product_pct', 'token');
  revoke select on public.employees from authenticated;
  revoke select (hourly_rate, commission_service_pct, commission_product_pct, token) on public.employees from authenticated;
  execute format('grant select (%s) on public.employees to authenticated', cols);
end $$;

create or replace function public.employees_pay()
returns table (id uuid, hourly_rate numeric, commission_service_pct numeric, commission_product_pct numeric, token text)
language sql stable security definer set search_path = public as $$
  select e.id, e.hourly_rate, e.commission_service_pct, e.commission_product_pct, case when r.role = 'admin' then e.token end
    from (select public.att_role() as role, public.current_business_id() as b) r
    join public.employees e on e.business_id = r.b
   where r.role in ('admin', 'payroll') and r.b in (select public.accessible_business_ids())
   order by e.created_at, e.id;
$$;
revoke execute on function public.employees_pay() from public, anon;
grant execute on function public.employees_pay() to authenticated, service_role;

-- ---- 4. attendance-files: an approver — their own people's files only ----------------------------------------------------------
-- is the file's employee folder (<business>/<employee>/<file>) one the caller approves? (a folder that is not a uuid: no)
create or replace function public.att_file_approved(p_name text) returns boolean
language sql stable security definer set search_path = public as $$
  select case when (storage.foldername(p_name))[2] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then public.att_approves(((storage.foldername(p_name))[2])::uuid)
              else false end;
$$;
revoke execute on function public.att_file_approved(text) from public, anon;
grant execute on function public.att_file_approved(text) to authenticated, service_role;

alter policy attendance_files_read on storage.objects
  using (bucket_id = 'attendance-files' and (storage.foldername(name))[1] = (select public.current_business_id())::text
         and ((select public.att_role()) in ('admin', 'payroll')
              or ((select public.att_role()) = 'approver' and public.att_file_approved(name))));
alter policy attendance_files_add on storage.objects
  with check (bucket_id = 'attendance-files' and (storage.foldername(name))[1] = (select public.current_business_id())::text
              and ((select public.att_role()) = 'admin'
                   or ((select public.att_role()) = 'approver' and public.att_file_approved(name)))
              and (select public.can_write()));

-- ---- 5. anon: nothing in public ------------------------------------------------------------------------------------------------
do $$
declare r record; n int := 0; s int := 0;
begin
  for r in
    select c.relname from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
     where ns.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
       and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
       and (exists (select 1 from aclexplode(c.relacl) a where a.grantee = 'anon'::regrole)
            or exists (select 1 from pg_attribute t, aclexplode(t.attacl) a
                        where t.attrelid = c.oid and t.attnum > 0 and not t.attisdropped and a.grantee = 'anon'::regrole))
     order by c.relname
  loop
    execute format('revoke all on table public.%I from anon', r.relname);
    n := n + 1;
  end loop;
  for r in
    select c.relname from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
     where ns.nspname = 'public' and c.relkind = 'S'
       and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
       and exists (select 1 from aclexplode(c.relacl) a where a.grantee = 'anon'::regrole)
     order by c.relname
  loop
    execute format('revoke all on sequence public.%I from anon', r.relname);
    s := s + 1;
  end loop;
  raise notice '9100: anon privileges revoked on % relation(s) and % sequence(s) in public', n, s;
end $$;

-- from now on: a new table / sequence in public gives anon nothing (as 8300: postgres's defaults; supabase_admin's only when
-- the running role may change them — on Supabase it may not, and says so)
do $$
declare owner_role text;
begin
  foreach owner_role in array array['postgres', 'supabase_admin'] loop
    if not exists (select 1 from pg_roles where rolname = owner_role) then continue; end if;
    if not pg_has_role(current_user, owner_role, 'MEMBER') then
      raise notice '9100: default privileges of % not changed (the running role % may not change them)', owner_role, current_user;
      continue;
    end if;
    execute format('alter default privileges for role %I in schema public revoke all on tables from anon', owner_role);
    execute format('alter default privileges for role %I in schema public revoke all on sequences from anon', owner_role);
  end loop;
end $$;

-- ---- rollback (by hand, only to undo it) ---------------------------------------------------------------------------------------
--   1. is_super_admin(): run its definition from 20261004002300 again (md5 of prosrc 78ec156398e79cda85376001e4c0876d).
--   2. grant select, insert, update, delete on public.declarations, public.declaration_requests, public.client_photos,
--        public.client_treatments, public.client_sessions to authenticated;   (the RLS of 4100 / 6200 / 6600 is still there)
--      drop function client_file_log_lead(uuid, uuid, uuid), client_file_writer_for(uuid, uuid, uuid),
--        client_session_add_as(uuid, uuid, uuid, uuid, timestamptz, text, uuid, uuid), client_session_cancel_as(uuid, uuid, uuid, text);
--      (only after the code that calls them is gone)
--   3. grant select on public.employees to authenticated; drop function employees_pay();
--   4. alter policy attendance_files_read / attendance_files_add on storage.objects back to 5800's conditions (or run the
--      section "the sick notes" of 20261023005800 again); drop function att_file_approved(text);
--   5. per table that should be readable by anon again (none is needed): grant select on table public.<table> to anon;
--      alter default privileges for role postgres in schema public grant select on tables to anon;
--      alter default privileges for role postgres in schema public grant select on sequences to anon;
-- ============================================================================================================================
