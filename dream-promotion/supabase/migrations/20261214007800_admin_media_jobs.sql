-- ============================================================================================================================
-- Migration 20261214007800 — admin media jobs (2.131.0): work the platform owner asks for by running SQL in the Supabase SQL
-- Editor, done by the existing every-minute timer (/api/cron/site-import, service_role). Two kinds:
--   'ig_posts'       pull every Instagram post and reel of the business's connected Instagram accounts into its media library
--                    (the same as the "משיכת פוסטים ורילס" button). days = how far back (null = the whole profile). state holds
--                    the resume cursor ({account, after}); the runner gives the job back as 'queued' with the new state until
--                    it is finished, and puts the counts in result. A job given back waits (not_before: 50 seconds by default,
--                    or the runner's back-off after a rate limit), so it never takes the next minute from the other jobs.
--   'copy_to_store'  copy one media-library file (media_id) into the business's store pictures (store_id; the store-media
--                    bucket, the same 400/800/1600 webp|jpg sizes as an upload). result_url = the /800 url. One copy per
--                    (store, media) — a request script run twice copies once. The media file and the store are of the job's
--                    business (refused at insert; a job that somehow is not is failed by the claim, never copied).
--   admin_media_jobs_claim(p_limit)                                   the timer takes due jobs (FOR UPDATE SKIP LOCKED).
--   admin_media_jobs_finish(p_id, p_status, p_state, p_result, p_result_url, p_error, p_not_before, p_permanent)
--                                                                     the timer reports back (back-off, permanent failure).
-- Fairness: the claim takes the least recently touched job first (updated_at — round-robin), and never a job before not_before.
--   admin_media_request_copy(p_business, p_store, p_media, p_label)   the owner's SQL convenience: the job's id (new or existing).
-- The table and the functions are the server's only: row-level security on with no policy, nothing granted to anon /
-- authenticated; executable by service_role (the SQL Editor runs as postgres — fine).
-- Prepared only: NOT applied to the live database (needs the owner's explicit approval; the SQL Editor, as ONE script).
-- Runs after 20261004002000 (media.business_id) and 20261005003400 (the stores): it stops at the top without them, changing
-- nothing. Replaces no existing function.
-- Additions only and idempotent (create … if not exists, create or replace): no existing table, column, function, policy or row
-- is touched. No drop and no delete statement (the word "delete" is in the foreign keys' "on delete", the grants and the notes
-- only). lock_timeout 5s — a busy table stops it, nothing changed, run it again.
-- Tested on a local Postgres 16: tests/sql/admin-media-jobs.check.sql (rows of two businesses in place, the migration run twice).
-- The rollback is at the end.
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. after 20261004002000 and 20261005003400 -------------------------------------------------------------------------------
do $$ begin
  if to_regclass('public.businesses') is null or to_regclass('public.stores') is null or to_regclass('public.media') is null
     or to_regprocedure('public.touch_updated_at()') is null
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'media' and column_name = 'business_id')
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'stores' and column_name = 'business_id') then
    raise exception 'migration 20261214007800 runs after 20261004002000 (media.business_id) and 20261005003400 (the store) — run those first; nothing was changed';
  end if;
end $$;

-- ---- 1. the jobs ------------------------------------------------------------------------------------------------------------------
create table if not exists public.admin_media_jobs (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  business_id uuid not null references public.businesses on delete cascade,
  kind        text not null check (kind in ('ig_posts', 'copy_to_store')),
  days        int check (days is null or days between 1 and 3650),                -- ig_posts: how far back (null = everything)
  media_id    uuid references public.media on delete cascade,                       -- copy_to_store: the file
  store_id    uuid references public.stores on delete cascade,                      -- copy_to_store: the store
  status      text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  attempts    int  not null default 0 check (attempts >= 0),
  error       text check (error is null or length(error) <= 2000),
  state       jsonb not null default '{}'::jsonb check (octet_length(state::text) <= 65536),
  result      jsonb not null default '{}'::jsonb check (octet_length(result::text) <= 65536),
  result_url  text check (result_url is null or length(result_url) <= 2000),
  label       text check (label is null or length(label) <= 200),                  -- a free note, e.g. 'before-after-1'
  not_before  timestamptz,                                                          -- not claimed before this (back-off / resume)
  constraint admin_media_jobs_copy_needs check (kind <> 'copy_to_store' or (media_id is not null and store_id is not null)),
  constraint admin_media_jobs_ig_alone check (kind <> 'ig_posts' or (media_id is null and store_id is null)),
  constraint admin_media_jobs_days_ig check (days is null or kind = 'ig_posts')
);
-- one copy per (store, media)
create unique index if not exists admin_media_jobs_copy_once on public.admin_media_jobs (store_id, media_id)
  where kind = 'copy_to_store';
-- one Instagram pull at a time per business (queued or running)
create unique index if not exists admin_media_jobs_ig_one_active on public.admin_media_jobs (business_id)
  where kind = 'ig_posts' and status in ('queued', 'running');
-- (a database that ran an earlier draft of this file: the column is added here)
alter table public.admin_media_jobs add column if not exists not_before timestamptz;
create index if not exists admin_media_jobs_due_idx on public.admin_media_jobs (status, updated_at);
create index if not exists admin_media_jobs_business_idx on public.admin_media_jobs (business_id, created_at desc);
create index if not exists admin_media_jobs_media_idx on public.admin_media_jobs (media_id) where media_id is not null;
create index if not exists admin_media_jobs_label_idx on public.admin_media_jobs (business_id, label) where label is not null;

-- the media file and the store are of the job's business (at insert); business, kind, media and store never change
create or replace function public.admin_media_jobs_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    if new.business_id is distinct from old.business_id or new.kind is distinct from old.kind
       or new.media_id is distinct from old.media_id or new.store_id is distinct from old.store_id then
      raise exception 'an admin media job keeps its business, kind, media and store' using errcode = '23514';
    end if;
    return new;
  end if;
  if new.kind = 'copy_to_store' then
    if not exists (select 1 from public.media m where m.id = new.media_id and m.business_id = new.business_id) then
      raise exception 'the media file is not of this business' using errcode = '23514';
    end if;
    if not exists (select 1 from public.stores s where s.id = new.store_id and s.business_id = new.business_id) then
      raise exception 'the store is not of this business' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.admin_media_jobs_guard() from public, anon, authenticated;
create or replace trigger a_admin_media_jobs_guard before insert or update on public.admin_media_jobs
  for each row execute function public.admin_media_jobs_guard();
create or replace trigger touch_admin_media_jobs before update on public.admin_media_jobs
  for each row execute function public.touch_updated_at();

-- ---- 2. the server's only: no policy, no grant for the browser ---------------------------------------------------------------------
alter table public.admin_media_jobs enable row level security;
revoke all on public.admin_media_jobs from anon, authenticated;
grant select, insert, update, delete on public.admin_media_jobs to service_role;

-- ---- 3. the timer takes due jobs -------------------------------------------------------------------------------------------------
-- due (and not_before null or reached): queued; failed with attempts < 3 and untouched for 2 minutes; running untouched for
-- 5 minutes (a runner that died) with attempts < 3. The least recently touched first (updated_at, then id) — round-robin: an
-- Instagram pull given back to the queue goes behind the others. A stale running job at 3 attempts is failed here ("timed out"). A copy whose file or store is not of the job's
-- business is failed here (attempts 3 — never retried) and not returned. Each returned job: running, attempts + 1.
-- Rows another claim holds are skipped (two timers at once never take the same job).
create or replace function public.admin_media_jobs_claim(p_limit int) returns setof public.admin_media_jobs
language plpgsql security definer set search_path = public as $$
begin
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'admin_media_jobs_claim: a limit of 1 to 100' using errcode = '22023';
  end if;
  update public.admin_media_jobs j
     set status = 'failed', error = 'timed out (running for more than 5 minutes, 3 attempts)'
   where j.id in (select x.id from public.admin_media_jobs x
                   where x.status = 'running' and x.attempts >= 3 and x.updated_at < now() - interval '5 minutes'
                   for update skip locked);
  return query
  with picked as (
    select x.id,
           (x.kind = 'copy_to_store' and (
              not exists (select 1 from public.media m where m.id = x.media_id and m.business_id = x.business_id)
              or not exists (select 1 from public.stores s where s.id = x.store_id and s.business_id = x.business_id))) as bad
      from public.admin_media_jobs x
     where (x.not_before is null or x.not_before <= now())
       and (x.status = 'queued'
            or (x.status = 'failed' and x.attempts < 3 and x.updated_at < now() - interval '2 minutes')
            or (x.status = 'running' and x.attempts < 3 and x.updated_at < now() - interval '5 minutes'))
     order by x.updated_at, x.id
     limit p_limit
     for update of x skip locked
  ), done as (
    update public.admin_media_jobs j
       set status   = case when p.bad then 'failed' else 'running' end,
           attempts = case when p.bad then greatest(j.attempts, 3) else j.attempts + 1 end,
           error    = case when p.bad then 'the media file or the store is not of this business' else j.error end
      from picked p
     where j.id = p.id
    returning j.*
  )
  select d.* from done d where d.status = 'running' order by d.id;
end $$;

-- ---- 4. the timer reports back ---------------------------------------------------------------------------------------------------
-- only a running job. p_status: 'done' | 'failed' | 'queued' (ig_posts only — not finished, resume with p_state; attempts go
-- back to 0: progress was made). null p_state / p_result / p_result_url keep the job's. A done copy needs its url.
-- 'done' clears the error. false = no running job with this id (nothing changed).
-- p_not_before: not claimed before then — 'queued' without it waits 50 seconds (the next minute goes to the other jobs first);
--   'failed' with it waits until then (and the 2 minutes); 'done' refuses it.
-- p_permanent: only with 'failed' — attempts become 3, never retried by the claim.
create or replace function public.admin_media_jobs_finish(p_id uuid, p_status text, p_state jsonb, p_result jsonb,
                                                          p_result_url text, p_error text,
                                                          p_not_before timestamptz default null, p_permanent boolean default false)
returns boolean
language plpgsql security definer set search_path = public as $$
declare k text;
begin
  if p_id is null or p_status is null or p_status not in ('done', 'failed', 'queued') then
    raise exception 'admin_media_jobs_finish: a job and a status (done, failed or queued)' using errcode = '22023';
  end if;
  if coalesce(p_permanent, false) and p_status <> 'failed' then
    raise exception 'admin_media_jobs_finish: only a failure is permanent' using errcode = '22023';
  end if;
  if p_not_before is not null and p_status = 'done' then
    raise exception 'admin_media_jobs_finish: a done job has no not_before' using errcode = '22023';
  end if;
  select j.kind into k from public.admin_media_jobs j where j.id = p_id and j.status = 'running' for update;
  if not found then return false; end if;
  if p_status = 'queued' and k <> 'ig_posts' then
    raise exception 'admin_media_jobs_finish: only an Instagram pull goes back to the queue' using errcode = '22023';
  end if;
  if p_status = 'done' and k = 'copy_to_store' and coalesce(p_result_url, '') = '' then
    raise exception 'admin_media_jobs_finish: a done copy has its url' using errcode = '22023';
  end if;
  update public.admin_media_jobs j
     set status     = p_status,
         state      = coalesce(p_state, j.state),
         result     = coalesce(p_result, j.result),
         result_url = coalesce(p_result_url, j.result_url),
         error      = case when p_status = 'done' then null else left(coalesce(p_error, j.error), 2000) end,
         attempts   = case when p_status = 'queued' then 0
                           when coalesce(p_permanent, false) then greatest(j.attempts, 3) else j.attempts end,
         not_before = case when p_status = 'queued' then coalesce(p_not_before, now() + interval '50 seconds')
                           else p_not_before end
   where j.id = p_id;
  return true;
end $$;

-- ---- 5. the owner's SQL convenience: ask for one copy -------------------------------------------------------------------------
-- the job's id: a new one, or the existing copy of this (store, media) — a copy that failed for good (3 attempts) is queued
-- again (attempts 0, no not_before). The label is set only on a new job, or on an existing one without a label.
-- Refused (23514) when the file or the store is not of the business.
create or replace function public.admin_media_request_copy(p_business uuid, p_store uuid, p_media uuid, p_label text)
returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  if p_business is null or p_store is null or p_media is null then
    raise exception 'admin_media_request_copy: a business, a store and a media file' using errcode = '22023';
  end if;
  insert into public.admin_media_jobs (business_id, kind, media_id, store_id, label)
  values (p_business, 'copy_to_store', p_media, p_store, nullif(btrim(p_label), ''))
  on conflict (store_id, media_id) where kind = 'copy_to_store' do nothing
  returning id into v;
  if v is not null then return v; end if;
  select j.id into v from public.admin_media_jobs j
   where j.kind = 'copy_to_store' and j.store_id = p_store and j.media_id = p_media for update;
  if v is null then   -- a concurrent request's row not yet visible: the insert again (it waits for it, then conflicts)
    raise exception 'admin_media_request_copy: try again' using errcode = '40001';
  end if;
  update public.admin_media_jobs j
     set status = case when j.status = 'failed' and j.attempts >= 3 then 'queued' else j.status end,
         attempts = case when j.status = 'failed' and j.attempts >= 3 then 0 else j.attempts end,
         not_before = case when j.status = 'failed' and j.attempts >= 3 then null else j.not_before end,
         label = coalesce(j.label, nullif(btrim(p_label), ''))
   where j.id = v
     and ((j.status = 'failed' and j.attempts >= 3) or (j.label is null and nullif(btrim(p_label), '') is not null));
  return v;
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.admin_media_jobs_claim(int)',
                           'public.admin_media_jobs_finish(uuid, text, jsonb, jsonb, text, text, timestamptz, boolean)',
                           'public.admin_media_request_copy(uuid, uuid, uuid, text)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- ============================================================================================================================
-- Examples (the SQL Editor):
--   insert into public.admin_media_jobs (business_id, kind, days) values ('<business id>', 'ig_posts', null);   -- the whole profile
--   select public.admin_media_request_copy('<business id>', '<store id>', '<media id>', 'before-after-1');
--   select status, result_url, error from public.admin_media_jobs where business_id = '<business id>' and label = 'before-after-1';
--
-- Rollback (by hand, in the SQL Editor; it removes the jobs' history — the media files and store pictures they made stay):
--   drop function if exists public.admin_media_request_copy(uuid, uuid, uuid, text);
--   drop function if exists public.admin_media_jobs_finish(uuid, text, jsonb, jsonb, text, text, timestamptz, boolean);
--   drop function if exists public.admin_media_jobs_claim(int);
--   drop table if exists public.admin_media_jobs;
--   drop function if exists public.admin_media_jobs_guard();
-- ============================================================================================================================
