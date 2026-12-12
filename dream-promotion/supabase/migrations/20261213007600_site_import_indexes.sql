-- ============================================================================================================================
-- Migration 20261213007600 — site import, two indexes (a follow-up of 20261213007500, which is not changed).
-- site_import_links.first_job_id and .last_job_id reference site_import_jobs "on delete set null": deleting a job (or a business,
-- whose jobs go by cascade) looks for the links that name it in each of the two columns — without an index, a scan of the whole
-- table per deleted job. This adds one index on each column, partial ("where … is not null": a link whose job is gone keeps no
-- entry; the lookup "= the job's id" implies not null, so the index serves it).
-- Prepared only: NOT applied to the live database (needs the owner's explicit approval; the SQL Editor, as ONE script).
-- Runs after 20261213007500 (the site import): it stops at the top without it, changing nothing.
-- Additions only and idempotent (create index if not exists): no table, column, function, policy or row is touched; no drop and
-- no delete statement (the word "delete" is in these notes and in the rollback notes only). Plain create index (not concurrently —
-- the SQL Editor runs one transaction): it holds writes to site_import_links for the moment it takes (a small table);
-- lock_timeout 5s — a busy table stops it, nothing changed, run it again.
-- Tested on a local Postgres 16: tests/sql/site-import.check.sql (rows of two businesses in place, run twice — no row changes;
-- the two indexes as expected; a deleted job's links found by the index and set to null).
-- The rollback is at the end.
-- ============================================================================================================================
set lock_timeout = '5s';

-- ---- 0. after 20261213007500 ---------------------------------------------------------------------------------------------------
do $$ begin
  if to_regclass('public.site_import_links') is null or to_regclass('public.site_import_jobs') is null
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'site_import_links'
                    and column_name = 'first_job_id')
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'site_import_links'
                    and column_name = 'last_job_id') then
    raise exception 'migration 20261213007600 runs after 20261213007500 (the site import) — run that first; nothing was changed';
  end if;
end $$;

-- ---- 1. the two indexes -------------------------------------------------------------------------------------------------------
create index if not exists site_import_links_first_job_idx on public.site_import_links (first_job_id) where first_job_id is not null;
create index if not exists site_import_links_last_job_idx  on public.site_import_links (last_job_id)  where last_job_id is not null;

-- ============================================================================================================================
-- Verify (read-only, the SQL Editor) — two rows:
--   select indexname, indexdef from pg_indexes
--    where schemaname = 'public' and tablename = 'site_import_links'
--      and indexname in ('site_import_links_first_job_idx', 'site_import_links_last_job_idx') order by indexname;
-- Rollback (by hand, in the SQL Editor; no data is lost):
--   drop index if exists public.site_import_links_first_job_idx;
--   drop index if exists public.site_import_links_last_job_idx;
-- ============================================================================================================================
