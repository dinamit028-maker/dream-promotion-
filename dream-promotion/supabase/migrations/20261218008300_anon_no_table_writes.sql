-- ============================================================================================================================
-- Migration 20261218008300 — anon writes no table (defense in depth).
-- Applied on the live database 18.12.2026 by the owner in the SQL Editor (checked read-only afterwards). Run by hand: it contains the word "delete" (the privilege's name), and the
-- Supabase MCP holds any such statement for a confirmation it never shows.
--
-- What: the role `anon` (a browser before login — the public API key) loses every write privilege on every relation in
-- schema public (table, partitioned table, view, materialized view, foreign table):
--   insert, update, delete, truncate, references, trigger (and maintain on Postgres 17+).
-- and on every sequence in public: usage, update. And the default privileges of `postgres` in schema public stop handing
-- those privileges to anon for tables / sequences created from now on.
--
-- Why: Supabase grants anon "all" on every new table in public. Today every such table has RLS on and the policies anon
-- could reach compare auth.uid() (null for anon), so anon already writes nothing — RLS was blocking it. But one future
-- policy mistake (a policy "to public" with a condition that is true for anon) would open a table to the whole internet.
-- Nothing legitimately writes as anon: the storefront writes on its server with the service role; the dashboard's browser
-- client talks to the database only after login (role authenticated); the public pages (/book, /d, /q, /pay, /join, /clock,
-- /c, /h, /f) go through server routes with the service role. Identity columns need no sequence privilege; no anon path
-- calls nextval(). security definer functions run with their owner's privileges, so the anon RPCs are not affected.
--   * truncate — RLS does not apply to TRUNCATE at all, so it is the most dangerous of the four.
--   * references (lets a role create a foreign key that blocks / slows the table's deletes and updates) and trigger
--     (lets a role create a trigger on the table) — DDL-ish, never needed by anon; removed too.
--   * maintain (Postgres 17: VACUUM / ANALYZE / REINDEX / LOCK / REFRESH MATERIALIZED VIEW) — never needed by anon; removed
--     only where the server has it.
--   * sequences: usage (nextval / currval) and update (setval) — writes; select (reading last_value) stays.
--
-- What it does NOT change: SELECT for anon (RLS governs it — out of scope), anything of authenticated, service_role or
-- PUBLIC, functions and their EXECUTE grants, other schemas (storage, auth …), any row. No table, column or function is
-- created or replaced. Additions-only in spirit: it only revokes privileges anon could not use anyway.
--
-- Default privileges: our migrations create their tables as `postgres` (the SQL Editor's / the MCP's role), so the
-- `for role postgres` revoke is the one that matters. Supabase also keeps default privileges of `supabase_admin` granting
-- anon in public (for objects Supabase itself creates); `postgres` is not a member of supabase_admin on Supabase and may
-- not change them — section 3 does it only when the running role may (a local superuser), and otherwise says so with a
-- notice. A table created later by supabase_admin in public would get anon's write grants again — run section 1 again then.
--
-- Re-running is safe: revoking a privilege that is not there does nothing. Runs after nothing in particular — it only needs
-- the roles anon / authenticated / service_role (it stops at the top without them, changing nothing).
-- Tested on a local Postgres 16: tests/sql/anon-no-writes.check.sql (rows of two businesses in place, anon's grants put back
-- the Supabase way, the file run twice; authenticated / service_role grants compared before and after).
--
-- Before running (optional, for the rollback): save the list this query prints —
--   select c.relname, string_agg(distinct a.privilege_type, ', ') from pg_class c
--     join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public', aclexplode(c.relacl) a
--    where a.grantee = 'anon'::regrole and a.privilege_type <> 'SELECT' group by 1 order by 1;
-- The rollback is at the end.
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. the roles -------------------------------------------------------------------------------------------------------------
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon')
     or not exists (select 1 from pg_roles where rolname = 'authenticated')
     or not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception '8300: the roles anon / authenticated / service_role are missing — not a Supabase database; nothing changed';
  end if;
end $$;

-- ---- 1. every relation in public: anon writes nothing ----------------------------------------------------------------------
-- Only relations where anon holds something (table-level or column-level); a table-level revoke also removes the same
-- privileges granted on single columns. Objects that belong to an extension are left to the extension.
do $$
declare
  r record;
  privs text := 'insert, update, delete, truncate, references, trigger'
                || case when current_setting('server_version_num')::int >= 170000 then ', maintain' else '' end;
  n int := 0;
begin
  for r in
    select c.oid, c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace
     where s.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
       and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
       and (exists (select 1 from aclexplode(c.relacl) a where a.grantee = 'anon'::regrole and a.privilege_type <> 'SELECT')
            or exists (select 1 from pg_attribute t, aclexplode(t.attacl) a
                        where t.attrelid = c.oid and t.attnum > 0 and not t.attisdropped
                          and a.grantee = 'anon'::regrole and a.privilege_type <> 'SELECT'))
     order by c.relname
  loop
    execute format('revoke %s on table public.%I from anon', privs, r.relname);
    n := n + 1;
  end loop;
  raise notice '8300: anon write privileges revoked on % relation(s) in public', n;
end $$;

-- ---- 2. every sequence in public: no nextval / setval for anon ---------------------------------------------------------------
do $$
declare r record; n int := 0;
begin
  for r in
    select c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace
     where s.nspname = 'public' and c.relkind = 'S'
       and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
       and exists (select 1 from aclexplode(c.relacl) a where a.grantee = 'anon'::regrole and a.privilege_type in ('USAGE', 'UPDATE'))
     order by c.relname
  loop
    execute format('revoke usage, update on sequence public.%I from anon', r.relname);
    n := n + 1;
  end loop;
  raise notice '8300: anon usage / update revoked on % sequence(s) in public', n;
end $$;

-- ---- 3. from now on: new tables / sequences in public give anon no writes -------------------------------------------------------
do $$
declare
  privs text := 'insert, update, delete, truncate, references, trigger'
                || case when current_setting('server_version_num')::int >= 170000 then ', maintain' else '' end;
  owner_role text;
begin
  foreach owner_role in array array['postgres', 'supabase_admin'] loop
    if not exists (select 1 from pg_roles where rolname = owner_role) then continue; end if;
    if not pg_has_role(current_user, owner_role, 'MEMBER') then
      raise notice '8300: default privileges of % not changed (the running role % may not change them)', owner_role, current_user;
      continue;
    end if;
    execute format('alter default privileges for role %I in schema public revoke %s on tables from anon', owner_role, privs);
    execute format('alter default privileges for role %I in schema public revoke usage, update on sequences from anon', owner_role);
  end loop;
end $$;

-- ---- rollback (by hand, only to undo it) -----------------------------------------------------------------------------------
--   Nothing to undo in the data. To give anon its writes back (NOT recommended — RLS would be the only guard again):
--     1. per table of the list saved before running (do NOT use "on all tables" — some tables never had anon writes,
--        e.g. meta_connections, social_accounts, sale_refunds):
--          grant insert, update, delete, truncate, references, trigger on table public.<table> to anon;
--        sequences, if any had them: grant usage, update on sequence public.<sequence> to anon;
--     2. alter default privileges for role postgres in schema public grant insert, update, delete, truncate, references, trigger on tables to anon;
--        alter default privileges for role postgres in schema public grant usage, update on sequences to anon;
--        (Postgres 17: add maintain to the first one.)
-- ============================================================================================================================
