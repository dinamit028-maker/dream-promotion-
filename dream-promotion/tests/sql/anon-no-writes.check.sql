-- anon writes no table (migration 20261218008300 — revoke anon's write grants in public) on a real Postgres (tests/sql/run.sh).
-- Fixtures only (fictional: 050-00000NN phones, example.test emails): "Biz83a" owner A, "Biz83b" owner B, a lead in each.
-- 0. The database as on Supabase before it: anon's write grants put back (the Supabase defaults — table, a single column,
--    a sequence), rows of both businesses in place; authenticated / service_role / PUBLIC grants and anon's SELECT captured.
-- 1. The file run twice: anon has no insert / update / delete / truncate / references / trigger anywhere in public (also not
--    on a column), no usage / update on a sequence; everything captured in 0 is the same, and so are the rows.
-- 2. anon is refused for lack of privilege (42501), before any policy; authenticated still writes under its RLS.
-- 3. A table created afterwards (default privileges of postgres): anon may not write — nor read, since 9100; the others as before.
-- Everything is rolled back at the end. Every check raises "CHECK FAILED: …" when the database does not behave.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function pg_temp.check(ok boolean, msg text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'CHECK FAILED: %', msg; end if; end $$;
create or replace function pg_temp.as_user(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, true), set_config('request.jwt.claim.role', 'authenticated', true);
$$;
-- every privilege of a role on every relation in public, table- and column-level (the fingerprint compared before / after)
create or replace function pg_temp.grants_of(r text) returns text language sql as $$
  select coalesce(md5(string_agg(x, '|' order by x)), '') from (
    select c.relname || ':' || a.privilege_type || ':' || a.is_grantable as x
      from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public', aclexplode(c.relacl) a
     where a.grantee = case when r = 'public' then 0 else r::regrole::oid end
    union all
    select c.relname || '.' || t.attname || ':' || a.privilege_type
      from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
      join pg_attribute t on t.attrelid = c.oid and t.attnum > 0 and not t.attisdropped, aclexplode(t.attacl) a
     where a.grantee = case when r = 'public' then 0 else r::regrole::oid end) s
$$;
create or replace function pg_temp.anon_writes() returns bigint language sql as $$
  select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public',
         unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
   where c.relkind in ('r', 'p', 'v', 'm', 'f')
     and (has_table_privilege('anon', c.oid, p)
          or (p in ('INSERT', 'UPDATE', 'REFERENCES') and has_any_column_privilege('anon', c.oid, p)))
$$;
create or replace function pg_temp.anon_seq() returns bigint language sql as $$
  select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
   where c.relkind = 'S' and (coalesce(case when c.relkind = 'S' then has_sequence_privilege('anon', c.oid, 'USAGE') end, false) or coalesce(case when c.relkind = 'S' then has_sequence_privilege('anon', c.oid, 'UPDATE') end, false))
$$;
create or replace function pg_temp.rows_md5() returns text language sql as $$
  select md5(coalesce((select string_agg(to_jsonb(b)::text, '|' order by b.id) from public.businesses b), '')
          || coalesce((select string_agg(to_jsonb(m)::text, '|' order by m.business_id, m.user_id) from public.business_members m), '')
          || coalesce((select string_agg(to_jsonb(l)::text, '|' order by l.id) from public.leads l), ''))
$$;

begin;
-- ---- the world --------------------------------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000830a1', 'owner-a@biz83a.example.test'),
  ('00000000-0000-0000-0000-0000000830b1', 'owner-b@biz83b.example.test');
insert into public.businesses (id, name, slug) values
  ('00000000-0000-0000-0000-00000083b001', 'Biz83a', 'biz-83a'), ('00000000-0000-0000-0000-00000083b002', 'Biz83b', 'biz-83b');
insert into public.business_members (business_id, user_id, role, access) values
  ('00000000-0000-0000-0000-00000083b001', '00000000-0000-0000-0000-0000000830a1', 'owner', 'full'),
  ('00000000-0000-0000-0000-00000083b002', '00000000-0000-0000-0000-0000000830b1', 'owner', 'full');
update public.profiles set current_business_id = '00000000-0000-0000-0000-00000083b001' where id = '00000000-0000-0000-0000-0000000830a1';
update public.profiles set current_business_id = '00000000-0000-0000-0000-00000083b002' where id = '00000000-0000-0000-0000-0000000830b1';
insert into public.leads (id, user_id, business_id, name, phone) values
  ('00000000-0000-0000-0000-00000083c001', '00000000-0000-0000-0000-0000000830a1', '00000000-0000-0000-0000-00000083b001', 'Lead A', '050-0000083'),
  ('00000000-0000-0000-0000-00000083c002', '00000000-0000-0000-0000-0000000830b1', '00000000-0000-0000-0000-00000083b002', 'Lead B', '050-0000084');

-- ---- 0. before: anon's write grants back, the Supabase way ----------------------------------------------------------------
-- (run.sh applied 8300 already; this puts back what Supabase's defaults give anon — on every table where authenticated has
-- a write, i.e. not on the server-only tables the migrations closed — plus a single-column grant and the sequences)
do $$ declare r record; begin
  for r in select c.relname, c.relkind from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
            where c.relkind in ('r', 'p', 'v', 'm', 'f') and has_table_privilege('authenticated', c.oid, 'INSERT') loop
    execute format('grant insert, update, delete, truncate, references, trigger on table public.%I to anon', r.relname);
  end loop;
  for r in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public' where c.relkind = 'S' loop
    execute format('grant usage, update on sequence public.%I to anon', r.relname);
  end loop;
end $$;
revoke insert, update on public.leads from anon;
grant update (notes) on public.leads to anon;                        -- a column-level grant: must go too
select pg_temp.check(pg_temp.anon_writes() > 50, 'the "before" state has anon write grants (' || pg_temp.anon_writes() || ')');
select pg_temp.check(has_column_privilege('anon', 'public.leads', 'notes', 'UPDATE'), 'the column grant is in place');

create temp table before83 as
  select pg_temp.grants_of('authenticated') a, pg_temp.grants_of('service_role') s, pg_temp.grants_of('public') p,
         (select coalesce(string_agg(c.relname, ',' order by c.relname), '') from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f') and has_table_privilege('anon', c.oid, 'SELECT')) anon_sel,
         (select coalesce(string_agg(c.relname, ',' order by c.relname), '') from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind = 'S' and coalesce(case when c.relkind = 'S' then has_sequence_privilege('anon', c.oid, 'SELECT') end, false)) anon_seq_sel,
         (select count(*) from pg_default_acl) dacl_rows,
         pg_temp.rows_md5() rows;
select pg_temp.check((select a <> '' and s <> '' from before83), 'authenticated / service_role have grants to compare');

-- ---- 1. the file, twice ---------------------------------------------------------------------------------------------------
\i supabase/migrations/20261218008300_anon_no_table_writes.sql
\i supabase/migrations/20261218008300_anon_no_table_writes.sql

select pg_temp.check(pg_temp.anon_writes() = 0, 'anon has no write privilege on any relation in public (' || pg_temp.anon_writes() || ' left)');
select pg_temp.check(not has_column_privilege('anon', 'public.leads', 'notes', 'UPDATE'), 'the column-level grant is gone too');
select pg_temp.check(pg_temp.anon_seq() = 0, 'anon has no usage / update on any sequence in public');
select pg_temp.check((select a = pg_temp.grants_of('authenticated') from before83), 'authenticated''s grants are unchanged');
select pg_temp.check((select s = pg_temp.grants_of('service_role') from before83), 'service_role''s grants are unchanged');
select pg_temp.check((select p = pg_temp.grants_of('public') from before83), 'PUBLIC''s grants are unchanged');
select pg_temp.check((select anon_sel = (select coalesce(string_agg(c.relname, ',' order by c.relname), '') from pg_class c
                        join pg_namespace n on n.oid = c.relnamespace
                       where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f') and has_table_privilege('anon', c.oid, 'SELECT'))
                        from before83), 'anon''s SELECT is exactly where it was');
select pg_temp.check((select anon_seq_sel = (select coalesce(string_agg(c.relname, ',' order by c.relname), '') from pg_class c
                        join pg_namespace n on n.oid = c.relnamespace
                       where n.nspname = 'public' and c.relkind = 'S' and coalesce(case when c.relkind = 'S' then has_sequence_privilege('anon', c.oid, 'SELECT') end, false))
                        from before83), 'anon''s SELECT on sequences is where it was');
select pg_temp.check((select rows = pg_temp.rows_md5() from before83), 'no row changed (both businesses, members, leads)');
select pg_temp.check(not exists (select 1 from pg_default_acl d join pg_namespace n on n.oid = d.defaclnamespace and n.nspname = 'public',
                                        aclexplode(d.defaclacl) a
                                  where d.defaclrole = 'postgres'::regrole and a.grantee = 'anon'::regrole
                                    and a.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
                     'postgres''s default privileges in public give anon no write');
select pg_temp.check(exists (select 1 from pg_default_acl d join pg_namespace n on n.oid = d.defaclnamespace and n.nspname = 'public',
                                    aclexplode(d.defaclacl) a
                              where d.defaclrole = 'postgres'::regrole and d.defaclobjtype = 'r'
                                and a.grantee = 'authenticated'::regrole and a.privilege_type = 'INSERT'),
                     'postgres''s default privileges still give authenticated its writes');

-- ---- 2. anon is refused by privilege; authenticated still writes ----------------------------------------------------------
do $$
declare st text; probes text[] := array[
  $q$insert into public.businesses (name, slug) values ('Anon83', 'anon-83')$q$,
  $q$update public.leads set notes = 'x'$q$,
  $q$delete from public.leads$q$,
  $q$truncate public.leads$q$];
  q text;
begin
  set local role anon;
  perform set_config('request.jwt.claim.role', 'anon', true), set_config('request.jwt.claim.sub', '', true);
  foreach q in array probes loop
    begin
      execute q;
      raise exception 'CHECK FAILED: anon was allowed: %', q;
    exception when insufficient_privilege then null;       -- 42501 — the grant, not a policy
    end;
  end loop;
  -- 9100 (after 8300): anon does not read either — refused by privilege too
  begin
    perform count(*) from public.businesses;
    raise exception 'CHECK FAILED: anon read businesses (9100 took its SELECT)';
  exception when insufficient_privilege then null;
  end;
  reset role;
end $$;
select pg_temp.check((select rows = pg_temp.rows_md5() from before83), 'the refused statements changed nothing');

select pg_temp.as_user('00000000-0000-0000-0000-0000000830a1');
set local role authenticated;
update public.leads set notes = 'checked 8300' where id = '00000000-0000-0000-0000-00000083c001';
update public.leads set notes = 'other business' where id = '00000000-0000-0000-0000-00000083c002';   -- RLS: not hers, 0 rows
reset role;
select pg_temp.check((select notes from public.leads where id = '00000000-0000-0000-0000-00000083c001') = 'checked 8300',
                     'authenticated still writes its own business''s rows');
select pg_temp.check((select notes from public.leads where id = '00000000-0000-0000-0000-00000083c002') is distinct from 'other business',
                     'and still not another business''s (RLS as before)');

-- ---- 3. a table created afterwards ----------------------------------------------------------------------------------------
create table public.zz_probe_8300 (id bigint generated always as identity primary key, v text);
select pg_temp.check(not has_table_privilege('anon', 'public.zz_probe_8300', 'INSERT')
  and not has_table_privilege('anon', 'public.zz_probe_8300', 'UPDATE') and not has_table_privilege('anon', 'public.zz_probe_8300', 'DELETE')
  and not has_table_privilege('anon', 'public.zz_probe_8300', 'TRUNCATE') and not has_table_privilege('anon', 'public.zz_probe_8300', 'TRIGGER')
  and not has_table_privilege('anon', 'public.zz_probe_8300', 'REFERENCES'), 'a new table: no write for anon');
-- (8300 left anon's SELECT default; 9100 took it too: a new table gives anon nothing)
select pg_temp.check(not has_table_privilege('anon', 'public.zz_probe_8300', 'SELECT'), 'a new table: no SELECT for anon either (9100)');
select pg_temp.check(has_table_privilege('authenticated', 'public.zz_probe_8300', 'INSERT')
  and has_table_privilege('authenticated', 'public.zz_probe_8300', 'DELETE')
  and has_table_privilege('service_role', 'public.zz_probe_8300', 'INSERT'), 'a new table: authenticated / service_role as before');
select pg_temp.check(not has_sequence_privilege('anon', pg_get_serial_sequence('public.zz_probe_8300', 'id'), 'USAGE')
  and has_sequence_privilege('authenticated', pg_get_serial_sequence('public.zz_probe_8300', 'id'), 'USAGE'),
  'a new sequence: no usage for anon, authenticated as before');

rollback;
