-- ============================================================================================================================
-- Migration 20261213007500 — site import ("ייבוא אתר", 2.127.0): the platform owner copies a WooCommerce / Shopify site into a
-- business's Dream store as drafts. These three tables are the importer's own bookkeeping; the products, collections, pages and
-- redirects it creates are ordinary rows of the existing tables, written by the dashboard's server (service_role).
-- Prepared only: NOT applied to the live database (needs the owner's explicit approval; the SQL Editor, as ONE script).
-- Runs after 20261005003300 (the catalog) and 20261005003400 (the store): it stops at the top without them, changing nothing.
-- Additions only and idempotent (create … if not exists, create or replace): no existing table, column, function, policy or row
-- is touched. No drop and no delete statement (the word "delete" is in the foreign keys' "on delete" and the grants only).
-- Tested on a local Postgres 16: tests/sql/site-import.check.sql (rows of two businesses in place, the migration run twice).
--
--   site_import_jobs    one import of one site into one business's store: the owner's consent (when, who, how), the scan's
--                       result (the preview — up to 300KB), the progress, the runner's cursor and its lease (lease_token /
--                       lease_until: one runner at a time), next_run_at (a pause after 429 / 503), the last error.
--                       Its store is of its business; store_id and business_id never change. One active job per business
--                       (scanning / scanned / importing / paused) — a new one is refused (23505) until it is done / failed /
--                       cancelled.
--   site_import_items   every thing found in the source (collection, product, variant, picture, page, …) of one job: the
--                       source's text (up to 64KB), the plan, its state (pending → created / updated / unchanged / linked /
--                       skipped / failed) and where it went (dest_table + dest_id). Its business_id is the job's, always.
--   site_import_links   across runs: which Dream row a source thing became (per business + source site + kind + source id),
--                       and the columns as the importer last wrote them (applied — the three-way merge on the next run).
--   site_import_claim(p_job, p_token, p_seconds)  the runner takes the job's lease (or extends its own); false = not now.
--   site_import_release(p_job, p_token)           the runner gives its lease back.
-- The tables and the functions are the server's only: row-level security on with no policy, nothing granted to anon /
-- authenticated (the pattern of 5300 / 5400). The admin screens go through /api/admin/site-import (the platform owner only).
-- The rollback is at the end.
-- ============================================================================================================================

-- ---- 0. after 20261005003300 and 20261005003400 -------------------------------------------------------------------------------
do $$ begin
  if to_regclass('public.businesses') is null or to_regclass('public.stores') is null or to_regclass('public.store_redirects') is null
     or to_regclass('public.store_pages') is null or to_regclass('public.store_theme_versions') is null
     or to_regclass('public.catalog_collections') is null or to_regclass('public.catalog_media') is null
     or to_regclass('public.catalog_variants') is null or to_regprocedure('public.touch_updated_at()') is null then
    raise exception 'migration 20261213007500 runs after 20261005003300 (the catalog) and 20261005003400 (the store) — run those first; nothing was changed';
  end if;
end $$;

-- ---- 1. the jobs ------------------------------------------------------------------------------------------------------------------
create table if not exists public.site_import_jobs (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references public.businesses on delete cascade,
  store_id      uuid not null references public.stores on delete cascade,
  platform      text not null check (platform in ('woocommerce', 'shopify')),
  source_origin text not null check (source_origin ~ '^https://[a-z0-9.-]{4,253}$'),
  status        text not null default 'scanning'
                check (status in ('scanning', 'scanned', 'importing', 'paused', 'done', 'failed', 'cancelled')),
  consent_at    timestamptz not null,
  consent_by    uuid not null,                              -- the platform owner who ticked it (kept even if the user goes)
  consent_note  text not null default '' check (length(consent_note) <= 200),    -- "מי אישר ואיך"
  options       jsonb not null default '{}'::jsonb,
  scan          jsonb check (scan is null or octet_length(scan::text) <= 307200),  -- the preview, up to 300KB
  progress      jsonb not null default '{}'::jsonb,
  cursor        jsonb,
  lease_until   timestamptz,
  lease_token   uuid,
  next_run_at   timestamptz not null default now(),
  attempts      int  not null default 0 check (attempts >= 0),
  last_error    text check (last_error is null or length(last_error) <= 1000),
  created_by    uuid references auth.users on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  started_at    timestamptz,
  finished_at   timestamptz
);
-- one active job per business
create unique index if not exists site_import_jobs_one_active on public.site_import_jobs (business_id)
  where status in ('scanning', 'scanned', 'importing', 'paused');
create index if not exists site_import_jobs_due_idx on public.site_import_jobs (status, next_run_at);
create index if not exists site_import_jobs_business_idx on public.site_import_jobs (business_id, created_at desc);

-- the store is of the job's business; store_id and business_id never change
create or replace function public.site_import_jobs_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    if new.business_id is distinct from old.business_id or new.store_id is distinct from old.store_id then
      raise exception 'an import job stays with its business and store' using errcode = '23514';
    end if;
  elsif not exists (select 1 from public.stores s where s.id = new.store_id and s.business_id = new.business_id) then
    raise exception 'the store is not of this business' using errcode = '23514';
  end if;
  return new;
end $$;
revoke execute on function public.site_import_jobs_guard() from public, anon, authenticated;
create or replace trigger a_site_import_jobs_guard before insert or update on public.site_import_jobs
  for each row execute function public.site_import_jobs_guard();
create or replace trigger touch_site_import_jobs before update on public.site_import_jobs
  for each row execute function public.touch_updated_at();

-- ---- 2. the items of a job --------------------------------------------------------------------------------------------------------
create table if not exists public.site_import_items (
  id               uuid primary key default gen_random_uuid(),
  job_id           uuid not null references public.site_import_jobs on delete cascade,
  business_id      uuid not null references public.businesses on delete cascade,   -- the job's (filled by the trigger)
  kind             text not null check (kind in ('collection', 'product', 'variant', 'image', 'page', 'page_image', 'setting', 'form', 'redirect')),
  source_id        text not null check (length(source_id) between 1 and 200),
  parent_source_id text check (parent_source_id is null or length(parent_source_id) between 1 and 200),
  source_url       text check (source_url is null or length(source_url) <= 2000),
  position         int  not null default 0,
  source           jsonb not null default '{}'::jsonb check (octet_length(source::text) <= 65536),   -- up to 64KB
  plan             jsonb,
  state            text not null default 'pending'
                   check (state in ('pending', 'created', 'updated', 'unchanged', 'linked', 'skipped', 'failed')),
  reason           text check (reason is null or length(reason) <= 500),
  dest_table       text check (dest_table is null or dest_table in ('catalog_items', 'catalog_variants', 'catalog_media',
                     'catalog_collections', 'store_pages', 'stores', 'store_theme_versions', 'store_redirects')),
  dest_id          uuid,
  attempts         int  not null default 0 check (attempts >= 0),
  compare          jsonb,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint site_import_items_once unique (job_id, kind, source_id)
);
create index if not exists site_import_items_work_idx on public.site_import_items (job_id, state, kind, position);
create index if not exists site_import_items_business_idx on public.site_import_items (business_id);

-- an item's business is its job's: filled when missing, refused when different; job_id and business_id never change
create or replace function public.site_import_items_fill() returns trigger
language plpgsql set search_path = public as $$
declare b uuid;
begin
  if tg_op = 'UPDATE' then
    if new.job_id is distinct from old.job_id or new.business_id is distinct from old.business_id then
      raise exception 'an import item stays with its job and business' using errcode = '23514';
    end if;
    return new;
  end if;
  select j.business_id into b from public.site_import_jobs j where j.id = new.job_id;
  if b is null then raise exception 'import job not found' using errcode = '23503'; end if;
  if new.business_id is not null and new.business_id <> b then
    raise exception 'the item is not of the job''s business' using errcode = '23514';
  end if;
  new.business_id := b;
  return new;
end $$;
revoke execute on function public.site_import_items_fill() from public, anon, authenticated;
create or replace trigger a_site_import_items_fill before insert or update on public.site_import_items
  for each row execute function public.site_import_items_fill();
create or replace trigger touch_site_import_items before update on public.site_import_items
  for each row execute function public.touch_updated_at();

-- ---- 3. the links, across runs ------------------------------------------------------------------------------------------------------
create table if not exists public.site_import_links (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references public.businesses on delete cascade,
  source_origin text not null check (source_origin ~ '^https://[a-z0-9.-]{4,253}$'),
  platform      text not null check (platform in ('woocommerce', 'shopify')),
  kind          text not null check (kind in ('collection', 'product', 'variant', 'image', 'page', 'page_image', 'setting', 'form', 'redirect')),
  source_id     text not null check (length(source_id) between 1 and 200),
  dest_table    text not null check (dest_table in ('catalog_items', 'catalog_variants', 'catalog_media',
                  'catalog_collections', 'store_pages', 'stores', 'store_theme_versions', 'store_redirects')),
  dest_id       uuid not null,
  state         text not null default 'creating' check (state in ('creating', 'done')),   -- written before the row it names
  applied       jsonb not null default '{}'::jsonb check (octet_length(applied::text) <= 65536),  -- the columns as last written
  first_job_id  uuid references public.site_import_jobs on delete set null,
  last_job_id   uuid references public.site_import_jobs on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint site_import_links_once unique (business_id, source_origin, kind, source_id)
);
create index if not exists site_import_links_dest_idx on public.site_import_links (business_id, dest_table, dest_id);

-- a link's jobs are of its business; its business and source key never change
create or replace function public.site_import_links_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE' and (new.business_id is distinct from old.business_id or new.source_origin is distinct from old.source_origin
                           or new.kind is distinct from old.kind or new.source_id is distinct from old.source_id) then
    raise exception 'an import link keeps its business and source' using errcode = '23514';
  end if;
  if exists (select 1 from public.site_import_jobs j
              where j.id in (new.first_job_id, new.last_job_id) and j.business_id <> new.business_id) then
    raise exception 'the job is not of the link''s business' using errcode = '23514';
  end if;
  return new;
end $$;
revoke execute on function public.site_import_links_guard() from public, anon, authenticated;
create or replace trigger a_site_import_links_guard before insert or update on public.site_import_links
  for each row execute function public.site_import_links_guard();
create or replace trigger touch_site_import_links before update on public.site_import_links
  for each row execute function public.touch_updated_at();

-- ---- 4. the server's only: no policy, no grant for the browser (row-level security on, so even a grant given by mistake shows nothing)
do $$
declare t text;
begin
  foreach t in array array['site_import_jobs', 'site_import_items', 'site_import_links'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;

-- ---- 5. the runner's lease ------------------------------------------------------------------------------------------------------------
-- take the lease of a job that is due (scanning / importing, next_run_at reached) and free (no lease, an expired one, or this
-- runner's own — then it is extended). One update: two runners at once — one gets true, the other false.
create or replace function public.site_import_claim(p_job uuid, p_token uuid, p_seconds int) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if p_job is null or p_token is null then raise exception 'site_import_claim: a job and a token' using errcode = '22023'; end if;
  if p_seconds is null or p_seconds not between 1 and 900 then
    raise exception 'site_import_claim: a lease of 1 to 900 seconds' using errcode = '22023';
  end if;
  update public.site_import_jobs
     set lease_token = p_token, lease_until = now() + make_interval(secs => p_seconds)
   where id = p_job
     and status in ('scanning', 'importing')
     and next_run_at <= now()
     and (lease_until is null or lease_until <= now() or lease_token = p_token);
  return found;
end $$;

-- give the lease back (only its holder can); the status is the runner's to set, not this function's
create or replace function public.site_import_release(p_job uuid, p_token uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if p_job is null or p_token is null then raise exception 'site_import_release: a job and a token' using errcode = '22023'; end if;
  update public.site_import_jobs set lease_token = null, lease_until = null where id = p_job and lease_token = p_token;
  return found;
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.site_import_claim(uuid, uuid, int)', 'public.site_import_release(uuid, uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- ============================================================================================================================
-- Rollback (by hand, in the SQL Editor; it removes the import history — the products, pages and redirects it created stay):
--   drop function if exists public.site_import_release(uuid, uuid);
--   drop function if exists public.site_import_claim(uuid, uuid, int);
--   drop table if exists public.site_import_links;
--   drop table if exists public.site_import_items;
--   drop table if exists public.site_import_jobs;
--   drop function if exists public.site_import_links_guard();
--   drop function if exists public.site_import_items_fill();
--   drop function if exists public.site_import_jobs_guard();
-- ============================================================================================================================
