-- Admin media jobs (migration 20261214007800) on a real Postgres (tests/sql/run.sh). Fixtures only (fictional: example.test
-- emails, 03-00000NN phones):
--   "Shop78" (business A, store A, two media files) and "Other78" (business B, store B, one media file).
-- 0. With jobs of both businesses in place (and their media and stores), the migration runs again twice: no error, no row changes.
-- 1. The table and functions are the server's only: RLS on, no policy, nothing for anon / authenticated; functions — service_role.
-- 2. The rules: kinds, the copy's media + store, cross-business media / store refused, business / kind / media / store never
--    change, one copy per (store, media) — admin_media_request_copy twice = one job, one Instagram pull at a time per business.
-- 3. The claim: queued, failed (attempts < 3, 2 minutes), stale running (5 minutes); a stale running at 3 attempts → failed;
--    a copy whose media is not of its business → failed, never returned; two claims at once (dblink) never take the same job.
-- 4. The finish: ig_posts back to queued with its state (attempts 0) and waits (not_before: 50 seconds, or the back-off);
--    fairness — a just-resumed pull does not starve a new copy; round-robin by updated_at; a permanent failure (attempts 3)
--    is never claimed again; copy done needs the url, only a running job.
-- Every check raises "CHECK FAILED: …" when the database does not behave.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function pg_temp.check(ok boolean, msg text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'CHECK FAILED: %', msg; end if; end $$;
create or replace function pg_temp.refused(stmt text, code text, msg text) returns void language plpgsql as $$
begin
  execute stmt;
  raise exception 'CHECK FAILED: % (it was allowed)', msg;
exception when others then
  if sqlerrm like 'CHECK FAILED%' then raise; end if;
  if code is not null and sqlstate <> code then raise exception 'CHECK FAILED: % (refused with % "%", expected %)', msg, sqlstate, sqlerrm, code; end if;
end $$;
-- move a job's clock back (the touch trigger would set updated_at = now(): triggers off for this one update)
create or replace function pg_temp.age(p_id uuid, p_status text, p_attempts int, p_minutes int) returns void language plpgsql as $$
begin
  set local session_replication_role = replica;
  update public.admin_media_jobs set status = p_status, attempts = p_attempts, updated_at = now() - make_interval(mins => p_minutes)
   where id = p_id;
  set local session_replication_role = origin;
end $$;
-- set a job's updated_at / not_before as they are (triggers off)
create or replace function pg_temp.touched(p_id uuid, p_minutes int) returns void language plpgsql as $$
begin
  set local session_replication_role = replica;
  update public.admin_media_jobs set updated_at = now() - make_interval(mins => p_minutes) where id = p_id;
  set local session_replication_role = origin;
end $$;
create or replace function pg_temp.nb(p_id uuid, p_at timestamptz) returns void language plpgsql as $$
begin
  set local session_replication_role = replica;
  update public.admin_media_jobs set not_before = p_at where id = p_id;
  set local session_replication_role = origin;
end $$;

-- ---- the world --------------------------------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-a7e8-0000000780a1', 'owner-a@amj-shop78.example.test'), ('00000000-0000-0000-a7e8-0000000780b1', 'owner-b@amj-other78.example.test');
insert into public.businesses (id, name, slug) values
  ('00000000-0000-0000-a7e8-00000078b001', 'Shop78', 'amj-shop-78'), ('00000000-0000-0000-a7e8-00000078b002', 'Other78', 'amj-other-78');
insert into public.business_members (business_id, user_id, role, access) values
  ('00000000-0000-0000-a7e8-00000078b001', '00000000-0000-0000-a7e8-0000000780a1', 'owner', 'full'),
  ('00000000-0000-0000-a7e8-00000078b002', '00000000-0000-0000-a7e8-0000000780b1', 'owner', 'full');
insert into public.stores (id, business_id, name, phone, email, slug) values
  ('00000000-0000-0000-a7e8-000000785001', '00000000-0000-0000-a7e8-00000078b001', 'Shop78', '03-0000078', 'shop@amj-shop78.example.test', 'amj-shop-78'),
  ('00000000-0000-0000-a7e8-000000785002', '00000000-0000-0000-a7e8-00000078b002', 'Other78', '03-0000079', '', 'amj-other-78');
insert into public.media (id, user_id, business_id, url, name, kind, source) values
  ('00000000-0000-0000-a7e8-000000786001', '00000000-0000-0000-a7e8-0000000780a1', '00000000-0000-0000-a7e8-00000078b001', 'https://files.example.test/a1.jpg', 'a1', 'image', 'instagram'),
  ('00000000-0000-0000-a7e8-000000786002', '00000000-0000-0000-a7e8-0000000780a1', '00000000-0000-0000-a7e8-00000078b001', 'https://files.example.test/a2.jpg', 'a2', 'image', 'upload'),
  ('00000000-0000-0000-a7e8-000000786003', '00000000-0000-0000-a7e8-0000000780b1', '00000000-0000-0000-a7e8-00000078b002', 'https://files.example.test/b1.jpg', 'b1', 'image', 'upload');
-- jobs of both businesses already in the table
insert into public.admin_media_jobs (id, business_id, kind, days, status, attempts, state, result, created_at) values
  ('00000000-0000-0000-a7e8-000000787001', '00000000-0000-0000-a7e8-00000078b001', 'ig_posts', 30, 'done', 1,
   '{"account": "acc-1", "after": "c-9"}', '{"posts": 12, "reels": 3}', now() - interval '1 day');
insert into public.admin_media_jobs (id, business_id, kind, media_id, store_id, status, attempts, result_url, label, created_at) values
  ('00000000-0000-0000-a7e8-000000787002', '00000000-0000-0000-a7e8-00000078b002', 'copy_to_store', '00000000-0000-0000-a7e8-000000786003',
   '00000000-0000-0000-a7e8-000000785002', 'done', 1, 'https://files.example.test/store/b1/800.webp', 'before-after-1', now() - interval '1 day');
select pg_temp.check((select count(*) from public.admin_media_jobs where business_id in ('00000000-0000-0000-a7e8-00000078b001', '00000000-0000-0000-a7e8-00000078b002')) = 2,
                     'the fixture jobs are there');

-- ---- 0. the migration again, twice, with the rows in place: nothing changes --------------------------------------------------------
create temp table t_rows (step text, k text, v jsonb);
create or replace function pg_temp.snap(p_step text) returns void language plpgsql as $$
begin
  insert into t_rows
    select p_step, 'job:' || id, to_jsonb(j) from public.admin_media_jobs j
    union all select p_step, 'media:' || id, to_jsonb(m) from public.media m
    union all select p_step, 'store:' || id, to_jsonb(s) from public.stores s;
end $$;
select pg_temp.snap('before');
begin;
\ir ../../supabase/migrations/20261214007800_admin_media_jobs.sql
\ir ../../supabase/migrations/20261214007800_admin_media_jobs.sql
commit;
select pg_temp.snap('after');
select pg_temp.check((select count(*) from t_rows where step = 'before' and k like 'job:%') >= 2
                     and (select count(*) from t_rows where step = 'before' and k like 'media:%') >= 3, 'the snapshot has the rows');
select pg_temp.check(not exists (
  (select k, v from t_rows where step = 'before' except select k, v from t_rows where step = 'after')
  union all (select k, v from t_rows where step = 'after' except select k, v from t_rows where step = 'before')), 'no row changed by running it again');
select pg_temp.check((select count(*) from pg_indexes where schemaname = 'public' and tablename = 'admin_media_jobs') = 7,
                     'the jobs have 7 indexes (pkey, copy_once, ig_one_active, due, business, media, label) — none doubled');
select pg_temp.check((select count(*) from pg_trigger where tgrelid = 'public.admin_media_jobs'::regclass and not tgisinternal) = 2,
                     'two triggers (guard, touch)');

-- ---- 1. the server's only ------------------------------------------------------------------------------------------------------
select pg_temp.check((select relrowsecurity from pg_class where oid = 'public.admin_media_jobs'::regclass), 'RLS on');
select pg_temp.check(not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'admin_media_jobs'), 'no policy');
select pg_temp.check(not has_table_privilege(r, 'public.admin_media_jobs', p), 'no ' || p || ' for ' || r)
  from unnest(array['anon', 'authenticated']) r, unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p;
select pg_temp.check(has_table_privilege('service_role', 'public.admin_media_jobs', p), p || ' for service_role')
  from unnest(array['select', 'insert', 'update', 'delete']) p;
select pg_temp.check(not has_function_privilege(r, f, 'execute') and has_function_privilege('service_role', f, 'execute'),
                     f || ': service_role only (not ' || r || ')')
  from unnest(array['anon', 'authenticated', 'public']) r,
       unnest(array['public.admin_media_jobs_claim(int)', 'public.admin_media_jobs_finish(uuid, text, jsonb, jsonb, text, text, timestamptz, boolean)',
                    'public.admin_media_request_copy(uuid, uuid, uuid, text)']) f
 where r <> 'public';
select pg_temp.check(not exists (select 1 from pg_proc p, aclexplode(p.proacl) a
                                  where p.oid in ('public.admin_media_jobs_claim(int)'::regprocedure,
                                                  'public.admin_media_jobs_finish(uuid, text, jsonb, jsonb, text, text, timestamptz, boolean)'::regprocedure,
                                                  'public.admin_media_request_copy(uuid, uuid, uuid, text)'::regprocedure,
                                                  'public.admin_media_jobs_guard()'::regprocedure)
                                    and a.grantee = 0 and a.privilege_type = 'EXECUTE'), 'no function executable by public');
select pg_temp.check((select bool_and(prosecdef and proconfig::text like '%search_path=public%') from pg_proc
                       where oid in ('public.admin_media_jobs_claim(int)'::regprocedure,
                                     'public.admin_media_jobs_finish(uuid, text, jsonb, jsonb, text, text, timestamptz, boolean)'::regprocedure,
                                     'public.admin_media_request_copy(uuid, uuid, uuid, text)'::regprocedure)),
                     'the three functions: security definer, search_path set');
-- the browser's roles are refused
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-a7e8-0000000780a1', true);
select pg_temp.refused('select count(*) from public.admin_media_jobs', '42501', 'authenticated reads the jobs');
select pg_temp.refused('select * from public.admin_media_jobs_claim(1)', '42501', 'authenticated claims');
select pg_temp.refused($$select public.admin_media_request_copy('00000000-0000-0000-a7e8-00000078b001', '00000000-0000-0000-a7e8-000000785001',
                         '00000000-0000-0000-a7e8-000000786001', null)$$, '42501', 'authenticated asks for a copy');
rollback;
begin;
set local role anon;
select pg_temp.refused('select count(*) from public.admin_media_jobs', '42501', 'anon reads the jobs');
rollback;

-- ---- 2. the rules ------------------------------------------------------------------------------------------------------------------
select pg_temp.refused($$insert into public.admin_media_jobs (business_id, kind) values ('00000000-0000-0000-a7e8-00000078b001', 'video')$$,
                       '23514', 'an unknown kind');
select pg_temp.refused($$insert into public.admin_media_jobs (business_id, kind, store_id) values
                         ('00000000-0000-0000-a7e8-00000078b001', 'copy_to_store', '00000000-0000-0000-a7e8-000000785001')$$, '23514', 'a copy without media');
select pg_temp.refused($$insert into public.admin_media_jobs (business_id, kind, media_id) values
                         ('00000000-0000-0000-a7e8-00000078b001', 'copy_to_store', '00000000-0000-0000-a7e8-000000786001')$$, '23514', 'a copy without a store');
select pg_temp.refused($$insert into public.admin_media_jobs (business_id, kind, media_id) values
                         ('00000000-0000-0000-a7e8-00000078b001', 'ig_posts', '00000000-0000-0000-a7e8-000000786001')$$, '23514', 'an Instagram pull with a media file');
select pg_temp.refused($$insert into public.admin_media_jobs (business_id, kind, days, media_id, store_id) values
                         ('00000000-0000-0000-a7e8-00000078b001', 'copy_to_store', 7, '00000000-0000-0000-a7e8-000000786001', '00000000-0000-0000-a7e8-000000785001')$$,
                       '23514', 'days on a copy');
select pg_temp.refused($$insert into public.admin_media_jobs (business_id, kind, days) values ('00000000-0000-0000-a7e8-00000078b001', 'ig_posts', 0)$$,
                       '23514', 'days 0');
select pg_temp.refused($$insert into public.admin_media_jobs (business_id, kind, status) values ('00000000-0000-0000-a7e8-00000078b001', 'ig_posts', 'paused')$$,
                       '23514', 'an unknown status');
select pg_temp.refused($$insert into public.admin_media_jobs (business_id, kind, attempts) values ('00000000-0000-0000-a7e8-00000078b001', 'ig_posts', -1)$$,
                       '23514', 'negative attempts');
select pg_temp.refused($$insert into public.admin_media_jobs (business_id, kind) values ('00000000-0000-0000-a7e8-00000078b009', 'ig_posts')$$,
                       '23503', 'a business that does not exist');
-- cross-business: B's media into A's store, A's media into B's store, A's media with B's business
select pg_temp.refused($$insert into public.admin_media_jobs (business_id, kind, media_id, store_id) values
                         ('00000000-0000-0000-a7e8-00000078b001', 'copy_to_store', '00000000-0000-0000-a7e8-000000786003', '00000000-0000-0000-a7e8-000000785001')$$,
                       '23514', 'another business''s media file');
select pg_temp.refused($$insert into public.admin_media_jobs (business_id, kind, media_id, store_id) values
                         ('00000000-0000-0000-a7e8-00000078b001', 'copy_to_store', '00000000-0000-0000-a7e8-000000786001', '00000000-0000-0000-a7e8-000000785002')$$,
                       '23514', 'another business''s store');
select pg_temp.refused($$select public.admin_media_request_copy('00000000-0000-0000-a7e8-00000078b001', '00000000-0000-0000-a7e8-000000785001',
                         '00000000-0000-0000-a7e8-000000786003', 'x')$$, '23514', 'admin_media_request_copy with another business''s media');
select pg_temp.refused($$select public.admin_media_request_copy('00000000-0000-0000-a7e8-00000078b002', '00000000-0000-0000-a7e8-000000785001',
                         '00000000-0000-0000-a7e8-000000786003', 'x')$$, '23514', 'admin_media_request_copy with another business''s store');
select pg_temp.refused($$select public.admin_media_request_copy(null, '00000000-0000-0000-a7e8-000000785001', '00000000-0000-0000-a7e8-000000786001', 'x')$$,
                       '22023', 'admin_media_request_copy without a business');
-- the guard never changes business / kind / media / store
select pg_temp.refused($$update public.admin_media_jobs set business_id = '00000000-0000-0000-a7e8-00000078b001' where id = '00000000-0000-0000-a7e8-000000787002'$$,
                       '23514', 'a job moves to another business');
select pg_temp.refused($$update public.admin_media_jobs set media_id = '00000000-0000-0000-a7e8-000000786001' where id = '00000000-0000-0000-a7e8-000000787002'$$,
                       '23514', 'a job changes its media');
select pg_temp.refused($$update public.admin_media_jobs set kind = 'copy_to_store' where id = '00000000-0000-0000-a7e8-000000787001'$$,
                       '23514', 'a job changes its kind');
-- one copy per (store, media): a direct second insert is refused; the request function returns the existing id
select pg_temp.refused($$insert into public.admin_media_jobs (business_id, kind, media_id, store_id) values
                         ('00000000-0000-0000-a7e8-00000078b002', 'copy_to_store', '00000000-0000-0000-a7e8-000000786003', '00000000-0000-0000-a7e8-000000785002')$$,
                       '23505', 'a second copy of the same media to the same store');
select pg_temp.check(public.admin_media_request_copy('00000000-0000-0000-a7e8-00000078b002', '00000000-0000-0000-a7e8-000000785002',
                       '00000000-0000-0000-a7e8-000000786003', 'other-label') = '00000000-0000-0000-a7e8-000000787002',
                     'admin_media_request_copy of an existing copy: its id');
select pg_temp.check((select status = 'done' and label = 'before-after-1' and result_url like '%/800.webp' from public.admin_media_jobs
                       where id = '00000000-0000-0000-a7e8-000000787002'), 'the existing done copy unchanged (status, label, url)');
create temp table t_ids (k text primary key, id uuid);
insert into t_ids values ('copyA1', public.admin_media_request_copy('00000000-0000-0000-a7e8-00000078b001', '00000000-0000-0000-a7e8-000000785001',
                                                                    '00000000-0000-0000-a7e8-000000786001', '  before-after-2 '));
select pg_temp.check((select id from t_ids where k = 'copyA1') = public.admin_media_request_copy('00000000-0000-0000-a7e8-00000078b001',
                       '00000000-0000-0000-a7e8-000000785001', '00000000-0000-0000-a7e8-000000786001', 'before-after-2'), 'asked twice: the same job');
select pg_temp.check((select count(*) from public.admin_media_jobs where media_id = '00000000-0000-0000-a7e8-000000786001') = 1, 'asked twice: one row');
select pg_temp.check((select status = 'queued' and attempts = 0 and label = 'before-after-2' and kind = 'copy_to_store'
                             and business_id = '00000000-0000-0000-a7e8-00000078b001' and state = '{}' and result = '{}' and result_url is null
                        from public.admin_media_jobs j join t_ids t on t.id = j.id and t.k = 'copyA1'), 'a new copy: queued, trimmed label, defaults');
-- one Instagram pull at a time per business
with x as (insert into public.admin_media_jobs (business_id, kind) values ('00000000-0000-0000-a7e8-00000078b001', 'ig_posts') returning id)
insert into t_ids select 'igA', id from x;
select pg_temp.refused($$insert into public.admin_media_jobs (business_id, kind, days) values ('00000000-0000-0000-a7e8-00000078b001', 'ig_posts', 7)$$,
                       '23505', 'a second Instagram pull of the same business while one is queued');
-- (B may have its own)
with x as (insert into public.admin_media_jobs (business_id, kind, days) values ('00000000-0000-0000-a7e8-00000078b002', 'ig_posts', 7) returning id)
insert into t_ids select 'igB', id from x;
-- updated_at follows the updates
select pg_temp.age((select id from t_ids where k = 'igB'), 'queued', 0, 30);
update public.admin_media_jobs set label = 'b-pull' where id = (select id from t_ids where k = 'igB');
select pg_temp.check((select updated_at > now() - interval '1 minute' from public.admin_media_jobs where id = (select id from t_ids where k = 'igB')),
                     'updated_at set by the touch trigger');

-- ---- 3. the claim ------------------------------------------------------------------------------------------------------------------
select pg_temp.refused('select * from public.admin_media_jobs_claim(0)', '22023', 'claim of 0');
select pg_temp.refused('select * from public.admin_media_jobs_claim(null)', '22023', 'claim of null');
-- more jobs (A's second media file, the copy B→… made with a media file that is later moved to B — the "bad" copy)
insert into t_ids values ('copyA2', public.admin_media_request_copy('00000000-0000-0000-a7e8-00000078b001', '00000000-0000-0000-a7e8-000000785001',
                                                                    '00000000-0000-0000-a7e8-000000786002', null));
insert into public.media (id, user_id, business_id, url, name, kind, source) values
  ('00000000-0000-0000-a7e8-000000786004', '00000000-0000-0000-a7e8-0000000780a1', '00000000-0000-0000-a7e8-00000078b001', 'https://files.example.test/a4.jpg', 'a4', 'image', 'upload'),
  ('00000000-0000-0000-a7e8-000000786005', '00000000-0000-0000-a7e8-0000000780a1', '00000000-0000-0000-a7e8-00000078b001', 'https://files.example.test/a5.jpg', 'a5', 'image', 'upload'),
  ('00000000-0000-0000-a7e8-000000786006', '00000000-0000-0000-a7e8-0000000780a1', '00000000-0000-0000-a7e8-00000078b001', 'https://files.example.test/a6.jpg', 'a6', 'image', 'upload'),
  ('00000000-0000-0000-a7e8-000000786007', '00000000-0000-0000-a7e8-0000000780a1', '00000000-0000-0000-a7e8-00000078b001', 'https://files.example.test/a7.jpg', 'a7', 'image', 'upload'),
  ('00000000-0000-0000-a7e8-000000786008', '00000000-0000-0000-a7e8-0000000780a1', '00000000-0000-0000-a7e8-00000078b001', 'https://files.example.test/a8.jpg', 'a8', 'image', 'upload'),
  ('00000000-0000-0000-a7e8-000000786009', '00000000-0000-0000-a7e8-0000000780a1', '00000000-0000-0000-a7e8-00000078b001', 'https://files.example.test/a9.jpg', 'a9', 'image', 'upload');
insert into t_ids
  select k, public.admin_media_request_copy('00000000-0000-0000-a7e8-00000078b001', '00000000-0000-0000-a7e8-000000785001', m::uuid, k)
    from (values ('failRecent', '00000000-0000-0000-a7e8-000000786004'), ('failOld', '00000000-0000-0000-a7e8-000000786005'),
                 ('failMax', '00000000-0000-0000-a7e8-000000786006'), ('runFresh', '00000000-0000-0000-a7e8-000000786007'),
                 ('runStale', '00000000-0000-0000-a7e8-000000786008'), ('runDead', '00000000-0000-0000-a7e8-000000786009')) v(k, m);
select pg_temp.age((select id from t_ids where k = 'failRecent'), 'failed', 1, 0);
select pg_temp.age((select id from t_ids where k = 'failOld'),    'failed', 2, 3);
select pg_temp.age((select id from t_ids where k = 'failMax'),    'failed', 3, 10);
select pg_temp.age((select id from t_ids where k = 'runFresh'),   'running', 1, 1);
select pg_temp.age((select id from t_ids where k = 'runStale'),   'running', 1, 6);
select pg_temp.age((select id from t_ids where k = 'runDead'),    'running', 3, 6);
-- the "bad" copy: A's job, its media file later moved to B (triggers off — only the claim's own check can catch it)
insert into public.media (id, user_id, business_id, url, name, kind, source) values
  ('00000000-0000-0000-a7e8-00000078600a', '00000000-0000-0000-a7e8-0000000780a1', '00000000-0000-0000-a7e8-00000078b001', 'https://files.example.test/aa.jpg', 'aa', 'image', 'upload');
insert into t_ids values ('bad', public.admin_media_request_copy('00000000-0000-0000-a7e8-00000078b001', '00000000-0000-0000-a7e8-000000785001',
                                                                 '00000000-0000-0000-a7e8-00000078600a', 'bad'));
update public.media set business_id = '00000000-0000-0000-a7e8-00000078b002' where id = '00000000-0000-0000-a7e8-00000078600a';
-- the claim goes by updated_at (least recently touched first): igA, copyA1 … — give the queued ones a known order
select pg_temp.touched(t.id, o.n) from (values ('igA', 50), ('copyA1', 40), ('igB', 30), ('copyA2', 20), ('bad', 10)) o(k, n)
  join t_ids t on t.k = o.k;

-- two claims at once: connection 1 takes 1 (the oldest queued: igA) and holds it; this session's claim skips it
create extension if not exists dblink;
select dblink_connect('c78', 'dbname=' || current_database());
select dblink_exec('c78', 'begin');
create temp table t_c1 as select * from dblink('c78', 'select id, status, attempts from public.admin_media_jobs_claim(1)') as r(id uuid, status text, attempts int);
select pg_temp.check((select count(*) from t_c1) = 1 and (select id from t_c1) = (select id from t_ids where k = 'igA')
                     and (select status = 'running' and attempts = 1 from t_c1), 'claim(1): the oldest queued, running, attempts 1');
create temp table t_c2 as select id, status, attempts from public.admin_media_jobs_claim(100);
select dblink_exec('c78', 'commit');
select dblink_disconnect('c78');
select pg_temp.check(not exists (select 1 from t_c2 where id = (select id from t_ids where k = 'igA')), 'the second claim skipped the locked job');
select pg_temp.check((select array_agg(t.k order by t.k) from t_c2 c join t_ids t on t.id = c.id)
                     = array['copyA1', 'copyA2', 'failOld', 'igB', 'runStale'],
                     'claimed: the other queued, the old failed (attempts < 3), the stale running — not the recent failed, the failed at 3, the fresh running, the dead running, the bad copy, done jobs: '
                     || coalesce((select string_agg(t.k, ',' order by t.k) from t_c2 c join t_ids t on t.id = c.id), '-'));
select pg_temp.check((select bool_and(status = 'running') from t_c2), 'every claimed job is running');
select pg_temp.check((select attempts from t_c2 c join t_ids t on t.id = c.id and t.k = 'failOld') = 3
                     and (select attempts from t_c2 c join t_ids t on t.id = c.id and t.k = 'runStale') = 2
                     and (select attempts from t_c2 c join t_ids t on t.id = c.id and t.k = 'copyA1') = 1, 'attempts + 1');
select pg_temp.check((select status = 'failed' and attempts = 3 and error like 'timed out%' from public.admin_media_jobs where id = (select id from t_ids where k = 'runDead')),
                     'a stale running job at 3 attempts: failed, timed out');
select pg_temp.check((select status = 'failed' and attempts = 3 and error like '%not of this business%' from public.admin_media_jobs where id = (select id from t_ids where k = 'bad')),
                     'a copy whose media is of another business: failed for good, never returned');
select pg_temp.check((select status = 'failed' and attempts = 1 from public.admin_media_jobs where id = (select id from t_ids where k = 'failRecent')), 'the recent failed: untouched');
select pg_temp.check((select status = 'failed' and attempts = 3 from public.admin_media_jobs where id = (select id from t_ids where k = 'failMax')), 'the failed at 3: untouched');
select pg_temp.check((select status = 'running' and attempts = 1 from public.admin_media_jobs where id = (select id from t_ids where k = 'runFresh')), 'the fresh running: untouched');
select pg_temp.check((select status = 'done' from public.admin_media_jobs where id = '00000000-0000-0000-a7e8-000000787001')
                     and (select status = 'done' from public.admin_media_jobs where id = '00000000-0000-0000-a7e8-000000787002'), 'done jobs: untouched');
select pg_temp.check(not exists (select 1 from public.admin_media_jobs_claim(100)), 'nothing more is due');

-- ---- 4. the finish ------------------------------------------------------------------------------------------------------------------
select pg_temp.refused($$select public.admin_media_jobs_finish((select id from t_ids where k = 'igA'), 'running', null, null, null, null)$$, '22023', 'finish as running');
select pg_temp.refused($$select public.admin_media_jobs_finish((select id from t_ids where k = 'copyA1'), 'queued', null, null, null, null)$$, '22023',
                       'a copy back to the queue');
select pg_temp.refused($$select public.admin_media_jobs_finish((select id from t_ids where k = 'copyA1'), 'done', null, null, null, null)$$, '22023',
                       'a done copy without its url');
-- ig_posts: not finished → queued with the cursor, attempts 0
select pg_temp.check(public.admin_media_jobs_finish((select id from t_ids where k = 'igA'), 'queued', '{"account": "acc-1", "after": "c-2"}',
                       '{"posts": 25, "reels": 4}', null, null), 'ig_posts back to the queue');
select pg_temp.check((select status = 'queued' and attempts = 0 and state = '{"account": "acc-1", "after": "c-2"}' and result = '{"posts": 25, "reels": 4}'
                        from public.admin_media_jobs where id = (select id from t_ids where k = 'igA')), 'its state and counts kept, attempts 0');
select pg_temp.check(public.admin_media_jobs_finish((select id from t_ids where k = 'igA'), 'done', null, null, null, null) = false,
                     'finish of a job that is not running: false');
select pg_temp.check((select status from public.admin_media_jobs where id = (select id from t_ids where k = 'igA')) = 'queued', '… and nothing changed');
select pg_temp.check((select not_before between now() + interval '49 seconds' and now() + interval '51 seconds'
                        from public.admin_media_jobs where id = (select id from t_ids where k = 'igA')), 'a resumed pull waits 50 seconds (not_before)');
-- fairness: the pull just given back (older, queued) + a new copy → the copy is taken, not the pull
insert into public.media (id, user_id, business_id, url, name, kind, source) values
  ('00000000-0000-0000-a7e8-00000078600b', '00000000-0000-0000-a7e8-0000000780a1', '00000000-0000-0000-a7e8-00000078b001', 'https://files.example.test/ab.jpg', 'ab', 'image', 'upload');
insert into t_ids values ('fairCopy', public.admin_media_request_copy('00000000-0000-0000-a7e8-00000078b001', '00000000-0000-0000-a7e8-000000785001',
                                                                      '00000000-0000-0000-a7e8-00000078600b', 'fair'));
select pg_temp.touched((select id from t_ids where k = 'igA'), 10);   -- the pull is the older one
select pg_temp.check((select array_agg(id) from public.admin_media_jobs_claim(1)) = array[(select id from t_ids where k = 'fairCopy')],
                     'fairness: a just-resumed pull does not starve a new copy — the copy is claimed');
select pg_temp.check(not exists (select 1 from public.admin_media_jobs_claim(5)), '… and the pull is not taken before its 50 seconds');
-- its 50 seconds passed: taken again
select pg_temp.nb((select id from t_ids where k = 'igA'), now() - interval '1 second');
select pg_temp.check((select array_agg(id) from public.admin_media_jobs_claim(5)) = array[(select id from t_ids where k = 'igA')], 'its 50 seconds passed: the pull is taken again');
-- back-off: given back with not_before in 5 minutes → not taken until then
select pg_temp.check(public.admin_media_jobs_finish((select id from t_ids where k = 'igA'), 'queued', '{"account": "acc-1", "after": "c-2", "rateLimited": 1}',
                       null, null, 'rate limited', now() + interval '5 minutes'), 'rate limited: back to the queue with a back-off');
select pg_temp.check((select status = 'queued' and attempts = 0 and not_before > now() + interval '4 minutes' and error = 'rate limited'
                        and state ->> 'rateLimited' = '1' and result = '{"posts": 25, "reels": 4}'
                        from public.admin_media_jobs where id = (select id from t_ids where k = 'igA')), 'the back-off stored; the counts kept');
select pg_temp.touched((select id from t_ids where k = 'igA'), 60);
select pg_temp.check(not exists (select 1 from public.admin_media_jobs_claim(5)), 'not_before honoured (even when it is the oldest)');
select pg_temp.nb((select id from t_ids where k = 'igA'), now() - interval '1 second');
select pg_temp.check((select array_agg(id) from public.admin_media_jobs_claim(5)) = array[(select id from t_ids where k = 'igA')], 'not_before reached: taken');
select pg_temp.refused($$select public.admin_media_jobs_finish((select id from t_ids where k = 'igA'), 'done', null, null, null, null, now())$$, '22023',
                       'done with a not_before');
select pg_temp.refused($$select public.admin_media_jobs_finish((select id from t_ids where k = 'igA'), 'queued', null, null, null, null, null, true)$$, '22023',
                       'a permanent queued');
select pg_temp.check(public.admin_media_jobs_finish((select id from t_ids where k = 'igA'), 'done', null, '{"posts": 30, "reels": 5}', null, null), 'pull done (the 6-argument call)');
-- permanent failure: attempts 3, never claimed again
select pg_temp.check(public.admin_media_jobs_finish((select id from t_ids where k = 'fairCopy'), 'failed', null, null, null, 'not an image',
                       null, true), 'a permanent failure');
select pg_temp.check((select status = 'failed' and attempts = 3 and error = 'not an image' and not_before is null
                        from public.admin_media_jobs where id = (select id from t_ids where k = 'fairCopy')), 'permanent: failed, attempts 3');
select pg_temp.touched((select id from t_ids where k = 'fairCopy'), 30);
select pg_temp.check(not exists (select 1 from public.admin_media_jobs_claim(100) c where c.id = (select id from t_ids where k = 'fairCopy')),
                     'a permanent failure is never claimed again');
select pg_temp.check((select status = 'done' and attempts = 1 and state ->> 'after' = 'c-2' and result = '{"posts": 30, "reels": 5}' and error is null
                             and not_before is null
                        from public.admin_media_jobs where id = (select id from t_ids where k = 'igA')), 'done: null state kept, the new counts');
-- now a new pull of A may be queued
insert into public.admin_media_jobs (business_id, kind) values ('00000000-0000-0000-a7e8-00000078b001', 'ig_posts');
-- a copy done with its url; a copy failed (retried after 2 minutes, until 3 attempts)
select pg_temp.check(public.admin_media_jobs_finish((select id from t_ids where k = 'copyA1'), 'done', null, null,
                       'https://files.example.test/store/a1/800.webp', 'ignored'), 'copy done');
select pg_temp.check((select status = 'done' and result_url = 'https://files.example.test/store/a1/800.webp' and error is null
                        from public.admin_media_jobs where id = (select id from t_ids where k = 'copyA1')), 'done copy: the url, no error');
select pg_temp.check(public.admin_media_jobs_finish((select id from t_ids where k = 'copyA2'), 'failed', null, null, null, repeat('x', 3000),
                       now() + interval '10 minutes'), 'copy failed (retry not before 10 minutes)');
select pg_temp.check((select status = 'failed' and attempts = 1 and length(error) = 2000 from public.admin_media_jobs where id = (select id from t_ids where k = 'copyA2')),
                     'failed: attempts kept, the error cut to 2000');
select pg_temp.check(not exists (select 1 from public.admin_media_jobs_claim(100) c where c.id = (select id from t_ids where k = 'copyA2')),
                     'a failed job is not retried before 2 minutes');
select pg_temp.age((select id from t_ids where k = 'copyA2'), 'failed', 1, 3);
select pg_temp.check(not exists (select 1 from public.admin_media_jobs_claim(100) c where c.id = (select id from t_ids where k = 'copyA2')),
                     'a failed job with not_before: not retried before it, even after 2 minutes');
select pg_temp.nb((select id from t_ids where k = 'copyA2'), null);
select pg_temp.check(exists (select 1 from public.admin_media_jobs_claim(100) c where c.id = (select id from t_ids where k = 'copyA2') and c.attempts = 2),
                     'after 2 minutes it is retried (attempts 2)');
select pg_temp.check(public.admin_media_jobs_finish((select id from t_ids where k = 'copyA2'), 'failed', null, null, null, 'boom'), 'failed again');
select pg_temp.age((select id from t_ids where k = 'copyA2'), 'failed', 3, 30);
select pg_temp.check(not exists (select 1 from public.admin_media_jobs_claim(100) c where c.id = (select id from t_ids where k = 'copyA2')),
                     'at 3 attempts: never retried');
-- asking again for a copy that failed for good queues it again (the same job)
select pg_temp.check(public.admin_media_request_copy('00000000-0000-0000-a7e8-00000078b001', '00000000-0000-0000-a7e8-000000785001',
                       '00000000-0000-0000-a7e8-000000786002', 'retry-label') = (select id from t_ids where k = 'copyA2'), 'asked again: the same job');
select pg_temp.check((select status = 'queued' and attempts = 0 and label = 'retry-label' from public.admin_media_jobs where id = (select id from t_ids where k = 'copyA2')),
                     'a copy failed for good: queued again, attempts 0, the label set (it had none)');
-- …but a done copy is never queued again, and a label is not replaced
select public.admin_media_request_copy('00000000-0000-0000-a7e8-00000078b001', '00000000-0000-0000-a7e8-000000785001', '00000000-0000-0000-a7e8-000000786001', 'new');
select pg_temp.check((select status = 'done' and label = 'before-after-2' from public.admin_media_jobs where id = (select id from t_ids where k = 'copyA1')),
                     'a done copy stays done, its label stays');

-- deleting a media file removes its copy jobs (on delete cascade); the other business's jobs untouched — rolled back
begin;
delete from public.media where id = '00000000-0000-0000-a7e8-000000786001';
select pg_temp.check(not exists (select 1 from public.admin_media_jobs where id = (select id from t_ids where k = 'copyA1')), 'a deleted media file: its copy job goes');
select pg_temp.check(exists (select 1 from public.admin_media_jobs where id = '00000000-0000-0000-a7e8-000000787002'), '… B''s copy stays');
rollback;
