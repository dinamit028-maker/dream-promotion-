-- Site import ("ייבוא אתר", migration 20261213007500) on a real Postgres (tests/sql/run.sh). Fixtures only (fictional:
-- example.test emails and sites, 03-00000NN phones):
--   "Shop75" (store A) and "Other75" (store B); the platform owner "admin75" runs the imports.
-- 0. With rows of both businesses in place (jobs, items, links, a redirect the owner made, a product, the stores), the migration
--    runs again twice: no error, and no row changes.
-- 1. The tables and functions are the server's only: RLS on, no permissive policy, nothing for anon / authenticated.
-- 2. The rules: a job's store is of its business, store_id / business_id never change, one active job per business, an item's
--    business is its job's, a link's jobs are of its business, the sizes and the lists.
-- 3. The lease: site_import_claim / site_import_release.
-- 0b. Migration 20261213007600 (run twice in 0 as well): the two partial indexes on site_import_links.first_job_id / last_job_id,
--    used by the "on delete set null" lookup; deleting a job keeps its links with the job columns null.
-- Every check raises "CHECK FAILED: …" when the database does not behave.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function pg_temp.check(ok boolean, msg text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'CHECK FAILED: %', msg; end if; end $$;
create or replace function pg_temp.refused(stmt text, msg text) returns void language plpgsql as $$
begin
  execute stmt;
  raise exception 'CHECK FAILED: % (it was allowed)', msg;
exception when others then
  if sqlerrm like 'CHECK FAILED%' then raise; end if;
end $$;
create or replace function pg_temp.as_user(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, true), set_config('request.jwt.claim.role', 'authenticated', true);
$$;

-- ---- the world --------------------------------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000750a1', 'owner-a@shop75.example.test'), ('00000000-0000-0000-0000-0000000750b1', 'owner-b@other75.example.test'),
  ('00000000-0000-0000-0000-0000000750f1', 'admin75@example.test');
insert into public.businesses (id, name, slug) values
  ('00000000-0000-0000-0000-00000075b001', 'Shop75', 'shop-75'), ('00000000-0000-0000-0000-00000075b002', 'Other75', 'other-75');
insert into public.business_members (business_id, user_id, role, access) values
  ('00000000-0000-0000-0000-00000075b001', '00000000-0000-0000-0000-0000000750a1', 'owner', 'full'),
  ('00000000-0000-0000-0000-00000075b002', '00000000-0000-0000-0000-0000000750b1', 'owner', 'full');
update public.profiles set current_business_id = '00000000-0000-0000-0000-00000075b001' where id = '00000000-0000-0000-0000-0000000750a1';
update public.profiles set current_business_id = '00000000-0000-0000-0000-00000075b002' where id = '00000000-0000-0000-0000-0000000750b1';
insert into public.stores (id, business_id, name, phone, email, slug) values
  ('00000000-0000-0000-0000-000000755001', '00000000-0000-0000-0000-00000075b001', 'Shop75', '03-0000001', 'shop@shop75.example.test', 'shop-75'),
  ('00000000-0000-0000-0000-000000755002', '00000000-0000-0000-0000-00000075b002', 'Other75', '03-0000002', '', 'other-75');
insert into public.catalog_items (id, user_id, business_id, name, price, kind, track_stock, stock_qty, slug, publish_online, sku, active, has_variants, tags) values
  ('00000000-0000-0000-0000-000000751001', '00000000-0000-0000-0000-0000000750a1', '00000000-0000-0000-0000-00000075b001', 'תיק בד', 50, 'product', false, 0, 'tote-75', false, 'TOTE75', true, false, '{}');
-- a redirect the owner made by hand
insert into public.store_redirects (id, business_id, store_id, from_path, to_path, created_by) values
  ('00000000-0000-0000-0000-000000758001', '00000000-0000-0000-0000-00000075b001', '00000000-0000-0000-0000-000000755001', '/product/old-tote', '/products/tote-75', '00000000-0000-0000-0000-0000000750a1');
-- an import of each business already in the tables: A's done, B's importing; their items and links
insert into public.site_import_jobs (id, business_id, store_id, platform, source_origin, status, consent_at, consent_by, consent_note,
                                     options, scan, progress, created_by, finished_at) values
  ('00000000-0000-0000-0000-000000757001', '00000000-0000-0000-0000-00000075b001', '00000000-0000-0000-0000-000000755001', 'woocommerce',
   'https://shop-a.example.test', 'done', now() - interval '2 days', '00000000-0000-0000-0000-0000000750f1', 'בעל העסק אישר בטלפון',
   '{"active": true}', '{"products": 1}', '{"products": {"created": 1}}', '00000000-0000-0000-0000-0000000750f1', now() - interval '1 day'),
  ('00000000-0000-0000-0000-000000757002', '00000000-0000-0000-0000-00000075b002', '00000000-0000-0000-0000-000000755002', 'shopify',
   'https://other-b.example.test', 'importing', now(), '00000000-0000-0000-0000-0000000750f1', '', '{}', null, '{}', '00000000-0000-0000-0000-0000000750f1', null);
insert into public.site_import_items (id, job_id, kind, source_id, source_url, position, source, state, dest_table, dest_id) values
  ('00000000-0000-0000-0000-000000757101', '00000000-0000-0000-0000-000000757001', 'product', 'p:11', 'https://shop-a.example.test/product/tote/', 1,
   '{"name": "Tote"}', 'created', 'catalog_items', '00000000-0000-0000-0000-000000751001'),
  ('00000000-0000-0000-0000-000000757102', '00000000-0000-0000-0000-000000757002', 'page', 'g:5', null, 0, '{}', 'pending', null, null);
insert into public.site_import_links (id, business_id, source_origin, platform, kind, source_id, dest_table, dest_id, state, applied, first_job_id, last_job_id) values
  ('00000000-0000-0000-0000-000000757201', '00000000-0000-0000-0000-00000075b001', 'https://shop-a.example.test', 'woocommerce', 'product', 'p:11',
   'catalog_items', '00000000-0000-0000-0000-000000751001', 'done', '{"name": "תיק בד"}', '00000000-0000-0000-0000-000000757001', '00000000-0000-0000-0000-000000757001');
select pg_temp.check((select business_id from public.site_import_items where id = '00000000-0000-0000-0000-000000757102') = '00000000-0000-0000-0000-00000075b002',
                     'an item gets its job''s business');

-- ---- 0. the migration again, twice, with the rows in place: nothing changes --------------------------------------------------------
create temp table t_rows (step text, k text, v jsonb);
grant select on t_rows to service_role;   -- compared inside the server's role below
create or replace function pg_temp.snap(p_step text) returns void language plpgsql as $$
begin
  insert into t_rows
    select p_step, 'job:' || id, to_jsonb(j) from public.site_import_jobs j
    union all select p_step, 'item:' || id, to_jsonb(i) from public.site_import_items i
    union all select p_step, 'link:' || id, to_jsonb(l) from public.site_import_links l
    union all select p_step, 'redirect:' || id, to_jsonb(r) from public.store_redirects r
    union all select p_step, 'store:' || id, to_jsonb(s) from public.stores s
    union all select p_step, 'catalog:' || id, to_jsonb(c) from public.catalog_items c where business_id in ('00000000-0000-0000-0000-00000075b001', '00000000-0000-0000-0000-00000075b002');
end $$;
select pg_temp.snap('before');
begin;
\ir ../../supabase/migrations/20261213007500_site_import.sql
\ir ../../supabase/migrations/20261213007500_site_import.sql
\ir ../../supabase/migrations/20261213007600_site_import_indexes.sql
\ir ../../supabase/migrations/20261213007600_site_import_indexes.sql
commit;
select pg_temp.snap('after');
select pg_temp.check((select count(*) from t_rows where step = 'before' and k like 'job:%') >= 2
                     and (select count(*) from t_rows where step = 'before' and k like 'redirect:%') >= 1, 'the snapshot has the rows');
select pg_temp.check(not exists (
  (select k, v from t_rows where step = 'before' except select k, v from t_rows where step = 'after')
  union all (select k, v from t_rows where step = 'after' except select k, v from t_rows where step = 'before')), 'no row changed by running it again');

-- ---- 0b. migration 20261213007600: the two indexes of the links' jobs (on delete set null — a deleted job finds its links by them) --
select pg_temp.check((select count(*) from pg_indexes where schemaname = 'public' and tablename = 'site_import_links'
                       and indexname in ('site_import_links_first_job_idx', 'site_import_links_last_job_idx')) = 2, '7600: the two indexes are there');
select pg_temp.check((select indexdef from pg_indexes where schemaname = 'public' and indexname = 'site_import_links_first_job_idx')
                     = 'CREATE INDEX site_import_links_first_job_idx ON public.site_import_links USING btree (first_job_id) WHERE (first_job_id IS NOT NULL)',
                     '7600: first_job_id — partial, not null only');
select pg_temp.check((select indexdef from pg_indexes where schemaname = 'public' and indexname = 'site_import_links_last_job_idx')
                     = 'CREATE INDEX site_import_links_last_job_idx ON public.site_import_links USING btree (last_job_id) WHERE (last_job_id IS NOT NULL)',
                     '7600: last_job_id — partial, not null only');
select pg_temp.check((select bool_and(i.indisvalid and i.indisready and not i.indisunique) from pg_index i
                       where i.indexrelid in ('public.site_import_links_first_job_idx'::regclass, 'public.site_import_links_last_job_idx'::regclass)),
                     '7600: both valid, not unique');
select pg_temp.check((select count(*) from pg_indexes where schemaname = 'public' and tablename = 'site_import_links') = 5,
                     '7600: the links have 5 indexes (pkey, once, dest, first_job, last_job) — nothing else added or lost');
-- the lookup of the foreign key's "set null" (a generic plan, "= $1" as the trigger asks) uses each index
create temp table t_plan (line text);
do $$
declare c text; r text;
begin
  set local enable_seqscan = off;
  set local plan_cache_mode = force_generic_plan;
  foreach c in array array['first_job_id', 'last_job_id'] loop
    execute format('prepare p_%s(uuid) as update only public.site_import_links set %I = null where $1 = %I', c, c, c);
    delete from t_plan;
    for r in execute format('explain execute p_%s(%L)', c, '00000000-0000-0000-0000-000000757001') loop insert into t_plan values (r); end loop;
    execute format('deallocate p_%s', c);
    perform pg_temp.check(exists (select 1 from t_plan where line like '%site_import_links_' || replace(c, '_id', '') || '_idx%'),
                          '7600: the set-null lookup of ' || c || ' uses its index');
  end loop;
end $$;
-- deleting a job: its links stay, their job columns become null (another business's link untouched); rolled back
begin;
insert into public.site_import_links (id, business_id, source_origin, platform, kind, source_id, dest_table, dest_id, state, first_job_id, last_job_id) values
  ('00000000-0000-0000-0000-000000757209', '00000000-0000-0000-0000-00000075b002', 'https://other-b.example.test', 'shopify', 'page', 'g:9',
   'store_pages', '00000000-0000-0000-0000-000000751009', 'done', '00000000-0000-0000-0000-000000757002', '00000000-0000-0000-0000-000000757002');
delete from public.site_import_jobs where id = '00000000-0000-0000-0000-000000757001';
select pg_temp.check((select first_job_id is null and last_job_id is null and dest_id = '00000000-0000-0000-0000-000000751001'
                        from public.site_import_links where id = '00000000-0000-0000-0000-000000757201'), '7600: a deleted job — its link stays, the job columns null');
select pg_temp.check((select first_job_id = '00000000-0000-0000-0000-000000757002' and last_job_id = '00000000-0000-0000-0000-000000757002'
                        from public.site_import_links where id = '00000000-0000-0000-0000-000000757209'), '7600: another business''s link untouched');
rollback;
select pg_temp.check((select first_job_id = '00000000-0000-0000-0000-000000757001' from public.site_import_links
                       where id = '00000000-0000-0000-0000-000000757201'), '7600: the delete was rolled back');

-- ---- 1. the server's only ------------------------------------------------------------------------------------------------------------
select pg_temp.check((select relrowsecurity from pg_class where oid = ('public.' || t)::regclass), t || ': row-level security on'),
       pg_temp.check(not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and permissive = 'PERMISSIVE'), t || ': no policy that lets anyone in (a re-run of 6000 adds only the restrictive _calendar_only)'),
       pg_temp.check(not has_table_privilege(r, 'public.' || t, p), t || ': nothing for ' || r || ' (' || p || ')'),
       pg_temp.check(has_table_privilege('service_role', 'public.' || t, p), t || ': service_role ' || p)
  from unnest(array['site_import_jobs', 'site_import_items', 'site_import_links']) t, unnest(array['anon', 'authenticated']) r,
       unnest(array['select', 'insert', 'update', 'delete']) p;
select pg_temp.check(not has_function_privilege(r, f, 'execute') and has_function_privilege('service_role', f, 'execute'), f || ' — the server only (' || r || ')')
  from unnest(array['public.site_import_claim(uuid, uuid, int)', 'public.site_import_release(uuid, uuid)']) f, unnest(array['public', 'anon', 'authenticated']) r
 where r <> 'public';
select pg_temp.check(not exists (select 1 from pg_proc p, aclexplode(p.proacl) a
                                  where p.oid in ('public.site_import_claim(uuid, uuid, int)'::regprocedure, 'public.site_import_release(uuid, uuid)'::regprocedure)
                                    and a.grantee = 0), 'the functions: nothing for public');
select pg_temp.check((select prosecdef and proconfig::text like '%search_path=public%' from pg_proc where oid = f::regprocedure), f || ': definer, search_path')
  from unnest(array['public.site_import_claim(uuid, uuid, int)', 'public.site_import_release(uuid, uuid)']) f;
select pg_temp.check(not has_function_privilege(r, f, 'execute'), f || ' — not ' || r)
  from unnest(array['public.site_import_jobs_guard()', 'public.site_import_items_fill()', 'public.site_import_links_guard()']) f, unnest(array['anon', 'authenticated']) r;
-- a business's owner (and the browser) sees nothing and writes nothing, even of their own business
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000750a1');
select pg_temp.refused('select 1 from public.site_import_jobs', 'the owner reads the jobs');
select pg_temp.refused('select 1 from public.site_import_links', 'the owner reads the links');
select pg_temp.refused($$update public.site_import_jobs set status = 'cancelled'$$, 'the owner changes a job');
select pg_temp.refused($$select public.site_import_claim('00000000-0000-0000-0000-000000757002', gen_random_uuid(), 60)$$, 'the owner claims a job');
reset role;
set local role anon;
select pg_temp.refused('select 1 from public.site_import_items', 'anon reads the items');
reset role;
rollback;

-- ---- 2. the rules ------------------------------------------------------------------------------------------------------------------
begin;
set local role service_role;
-- another business's store
select pg_temp.refused($$insert into public.site_import_jobs (business_id, store_id, platform, source_origin, consent_at, consent_by)
  values ('00000000-0000-0000-0000-00000075b001', '00000000-0000-0000-0000-000000755002', 'woocommerce', 'https://shop-a.example.test', now(),
          '00000000-0000-0000-0000-0000000750f1')$$, 'a job with another business''s store');
-- one active job per business: A's old one is done, so a new one opens; a second one is refused
insert into public.site_import_jobs (id, business_id, store_id, platform, source_origin, consent_at, consent_by, created_by) values
  ('00000000-0000-0000-0000-000000757003', '00000000-0000-0000-0000-00000075b001', '00000000-0000-0000-0000-000000755001', 'woocommerce',
   'https://shop-a.example.test', now(), '00000000-0000-0000-0000-0000000750f1', '00000000-0000-0000-0000-0000000750f1');
select pg_temp.check((select status = 'scanning' and next_run_at <= now() and attempts = 0 and options = '{}' and progress = '{}'
                        and lease_token is null and last_error is null from public.site_import_jobs where id = '00000000-0000-0000-0000-000000757003'), 'a new job: the defaults');
select pg_temp.refused($$insert into public.site_import_jobs (business_id, store_id, platform, source_origin, consent_at, consent_by)
  values ('00000000-0000-0000-0000-00000075b001', '00000000-0000-0000-0000-000000755001', 'shopify', 'https://another.example.test', now(),
          '00000000-0000-0000-0000-0000000750f1')$$, 'a second active job of the same business');
update public.site_import_jobs set status = 'paused' where id = '00000000-0000-0000-0000-000000757003';
select pg_temp.refused($$insert into public.site_import_jobs (business_id, store_id, platform, source_origin, consent_at, consent_by)
  values ('00000000-0000-0000-0000-00000075b001', '00000000-0000-0000-0000-000000755001', 'shopify', 'https://another.example.test', now(),
          '00000000-0000-0000-0000-0000000750f1')$$, 'a new job while one is paused');
update public.site_import_jobs set status = 'scanned' where id = '00000000-0000-0000-0000-000000757003';
select pg_temp.refused($$insert into public.site_import_jobs (business_id, store_id, platform, source_origin, consent_at, consent_by)
  values ('00000000-0000-0000-0000-00000075b001', '00000000-0000-0000-0000-000000755001', 'shopify', 'https://another.example.test', now(),
          '00000000-0000-0000-0000-0000000750f1')$$, 'a new job while one is scanned');
-- the job never changes its business or store
select pg_temp.refused($$update public.site_import_jobs set business_id = '00000000-0000-0000-0000-00000075b002', store_id = '00000000-0000-0000-0000-000000755002'
  where id = '00000000-0000-0000-0000-000000757003'$$, 'a job moved to another business and store');
select pg_temp.refused($$update public.site_import_jobs set store_id = '00000000-0000-0000-0000-000000755002' where id = '00000000-0000-0000-0000-000000757003'$$, 'a job moved to another store');
-- the lists and the sizes
select pg_temp.refused(format($$insert into public.site_import_jobs (business_id, store_id, platform, source_origin, consent_at, consent_by)
  values ('00000000-0000-0000-0000-00000075b002', '00000000-0000-0000-0000-000000755002', %L, %L, now(), '00000000-0000-0000-0000-0000000750f1')$$, p, o),
  'a job of ' || p || ' ' || o)
  from (values ('wix', 'https://site.example.test'), ('shopify', 'http://site.example.test'), ('shopify', 'https://Site.example.test'),
               ('shopify', 'https://site.example.test/'), ('shopify', 'https://site.example.test:8443'), ('shopify', 'https://a.b')) x(p, o);
select pg_temp.refused($$insert into public.site_import_jobs (business_id, store_id, platform, source_origin, consent_at, consent_by)
  values ('00000000-0000-0000-0000-00000075b002', '00000000-0000-0000-0000-000000755002', 'shopify', 'https://x.example.test', null, '00000000-0000-0000-0000-0000000750f1')$$, 'a job without consent');
update public.site_import_jobs set status = 'done' where id = '00000000-0000-0000-0000-000000757003';
select pg_temp.refused(format($$update public.site_import_jobs set %s where id = '00000000-0000-0000-0000-000000757003'$$, s), 'a job: ' || left(s, 40))
  from unnest(array[format('consent_note = %L', repeat('א', 201)), format('last_error = %L', repeat('x', 1001)),
                    format('scan = %L::jsonb', jsonb_build_object('t', repeat('x', 307200))), $$status = 'running'$$, 'attempts = -1',
                    'consent_by = null']) s;
update public.site_import_jobs set consent_note = repeat('א', 200), last_error = repeat('x', 1000),
                                   scan = jsonb_build_object('t', repeat('x', 300000)) where id = '00000000-0000-0000-0000-000000757003';
-- items: the job's business, always
insert into public.site_import_items (id, job_id, business_id, kind, source_id) values
  ('00000000-0000-0000-0000-000000757103', '00000000-0000-0000-0000-000000757003', '00000000-0000-0000-0000-00000075b001', 'collection', 'c:1');
select pg_temp.check((select state = 'pending' and position = 0 and source = '{}' and attempts = 0 from public.site_import_items
                       where id = '00000000-0000-0000-0000-000000757103'), 'a new item: the defaults');
select pg_temp.refused($$insert into public.site_import_items (job_id, business_id, kind, source_id) values
  ('00000000-0000-0000-0000-000000757003', '00000000-0000-0000-0000-00000075b002', 'product', 'p:1')$$, 'an item with another business than its job''s');
select pg_temp.refused($$insert into public.site_import_items (job_id, kind, source_id) values
  ('00000000-0000-0000-0000-000000757009', 'product', 'p:1')$$, 'an item of no job');
select pg_temp.refused($$update public.site_import_items set business_id = '00000000-0000-0000-0000-00000075b002' where id = '00000000-0000-0000-0000-000000757103'$$, 'an item moved to another business');
select pg_temp.refused($$update public.site_import_items set job_id = '00000000-0000-0000-0000-000000757002' where id = '00000000-0000-0000-0000-000000757103'$$, 'an item moved to another job');
select pg_temp.refused($$insert into public.site_import_items (job_id, kind, source_id) values ('00000000-0000-0000-0000-000000757003', 'collection', 'c:1')$$, 'the same item twice in a job');
select pg_temp.refused(format($$insert into public.site_import_items (job_id, kind, source_id, %s) values ('00000000-0000-0000-0000-000000757003', %s)$$, c, v), 'an item: ' || left(c || ' ' || v, 50))
  from (values ('state', $$'product', 'p:2', 'done'$$), ('reason', format($$'product', 'p:2', %L$$, repeat('x', 501))),
               ('dest_table', $$'product', 'p:2', 'documents'$$), ('source', format($$'product', 'p:2', %L::jsonb$$, jsonb_build_object('t', repeat('x', 65536)))),
               ('source_url', format($$'product', 'p:2', %L$$, repeat('x', 2001))), ('parent_source_id', $$'product', 'p:2', ''$$),
               ('position', $$'menu', 'm:1', 0$$), ('position', $$'product', '', 0$$), ('position', format($$'product', %L, 0$$, repeat('x', 201)))) x(c, v);
insert into public.site_import_items (job_id, kind, source_id, parent_source_id, source_url, source, reason, dest_table) values
  ('00000000-0000-0000-0000-000000757003', 'variant', repeat('v', 200), 'p:1', repeat('x', 2000), jsonb_build_object('t', repeat('x', 60000)), repeat('x', 500), 'catalog_variants');
-- links
select pg_temp.refused($$insert into public.site_import_links (business_id, source_origin, platform, kind, source_id, dest_table, dest_id) values
  ('00000000-0000-0000-0000-00000075b001', 'https://shop-a.example.test', 'woocommerce', 'product', 'p:11', 'catalog_items', gen_random_uuid())$$, 'the same link twice');
select pg_temp.refused($$insert into public.site_import_links (business_id, source_origin, platform, kind, source_id, dest_table, dest_id, first_job_id) values
  ('00000000-0000-0000-0000-00000075b001', 'https://shop-a.example.test', 'woocommerce', 'page', 'g:1', 'store_pages', gen_random_uuid(),
   '00000000-0000-0000-0000-000000757002')$$, 'a link with another business''s job');
select pg_temp.refused($$update public.site_import_links set last_job_id = '00000000-0000-0000-0000-000000757002' where id = '00000000-0000-0000-0000-000000757201'$$, 'a link moved to another business''s job');
select pg_temp.refused($$update public.site_import_links set business_id = '00000000-0000-0000-0000-00000075b002' where id = '00000000-0000-0000-0000-000000757201'$$, 'a link moved to another business');
select pg_temp.refused($$update public.site_import_links set source_id = 'p:12' where id = '00000000-0000-0000-0000-000000757201'$$, 'a link''s source changed');
select pg_temp.refused($$update public.site_import_links set state = 'gone' where id = '00000000-0000-0000-0000-000000757201'$$, 'a link''s state not in the list');
-- the same source thing in another business: its own link
insert into public.site_import_links (business_id, source_origin, platform, kind, source_id, dest_table, dest_id, first_job_id, last_job_id) values
  ('00000000-0000-0000-0000-00000075b002', 'https://shop-a.example.test', 'woocommerce', 'product', 'p:11', 'catalog_items', gen_random_uuid(),
   '00000000-0000-0000-0000-000000757002', '00000000-0000-0000-0000-000000757002');
select pg_temp.check((select state = 'creating' and applied = '{}' from public.site_import_links
                       where business_id = '00000000-0000-0000-0000-00000075b002' and source_id = 'p:11'), 'a new link: creating, nothing applied yet');
update public.site_import_links set state = 'done', applied = '{"name": "x"}', last_job_id = '00000000-0000-0000-0000-000000757003'
 where id = '00000000-0000-0000-0000-000000757201';
-- a business's other rows are untouched by all this
select pg_temp.check((select to_jsonb(r) = (select v from t_rows where step = 'before' and k = 'redirect:00000000-0000-0000-0000-000000758001')
                        from public.store_redirects r where id = '00000000-0000-0000-0000-000000758001'), 'the owner''s redirect untouched');
reset role;
rollback;

-- ---- 3. the lease ----------------------------------------------------------------------------------------------------------------------
begin;
set local role service_role;
-- B's job is importing and due
select pg_temp.check(public.site_import_claim('00000000-0000-0000-0000-000000757002', '00000000-0000-0000-0000-0000000759a1', 60), 'claim: a free, due job');
select pg_temp.check((select lease_token = '00000000-0000-0000-0000-0000000759a1' and lease_until > now() + interval '55 seconds'
                        and lease_until <= now() + interval '60 seconds' from public.site_import_jobs where id = '00000000-0000-0000-0000-000000757002'), 'claim: the token and the time');
select pg_temp.check(not public.site_import_claim('00000000-0000-0000-0000-000000757002', '00000000-0000-0000-0000-0000000759b1', 60), 'claim: another runner while it is held');
select pg_temp.check(public.site_import_claim('00000000-0000-0000-0000-000000757002', '00000000-0000-0000-0000-0000000759a1', 120), 'claim: the holder extends it');
select pg_temp.check((select lease_until > now() + interval '115 seconds' from public.site_import_jobs where id = '00000000-0000-0000-0000-000000757002'), 'claim: extended');
select pg_temp.check(not public.site_import_release('00000000-0000-0000-0000-000000757002', '00000000-0000-0000-0000-0000000759b1'), 'release: not by another runner');
select pg_temp.check((select lease_token = '00000000-0000-0000-0000-0000000759a1' from public.site_import_jobs where id = '00000000-0000-0000-0000-000000757002'), 'release: still held');
-- an expired lease: another runner takes it
update public.site_import_jobs set lease_until = now() - interval '1 second' where id = '00000000-0000-0000-0000-000000757002';
select pg_temp.check(public.site_import_claim('00000000-0000-0000-0000-000000757002', '00000000-0000-0000-0000-0000000759b1', 60), 'claim: an expired lease');
select pg_temp.check(not public.site_import_release('00000000-0000-0000-0000-000000757002', '00000000-0000-0000-0000-0000000759a1'), 'release: the old holder cannot');
select pg_temp.check(public.site_import_release('00000000-0000-0000-0000-000000757002', '00000000-0000-0000-0000-0000000759b1'), 'release: the holder');
select pg_temp.check((select lease_token is null and lease_until is null and status = 'importing' from public.site_import_jobs
                       where id = '00000000-0000-0000-0000-000000757002'), 'release: the lease is gone, the status as it was');
select pg_temp.check(not public.site_import_release('00000000-0000-0000-0000-000000757002', '00000000-0000-0000-0000-0000000759b1'), 'release: twice — false');
-- not due: next_run_at in the future (a 429 pause)
update public.site_import_jobs set next_run_at = now() + interval '5 minutes' where id = '00000000-0000-0000-0000-000000757002';
select pg_temp.check(not public.site_import_claim('00000000-0000-0000-0000-000000757002', '00000000-0000-0000-0000-0000000759a1', 60), 'claim: not before next_run_at');
update public.site_import_jobs set next_run_at = now() where id = '00000000-0000-0000-0000-000000757002';
-- only scanning / importing
do $$
declare s text;
begin
  foreach s in array array['scanned', 'paused', 'done', 'failed', 'cancelled'] loop
    update public.site_import_jobs set status = s where id = '00000000-0000-0000-0000-000000757002';
    perform pg_temp.check(not public.site_import_claim('00000000-0000-0000-0000-000000757002', '00000000-0000-0000-0000-0000000759a1', 60), 'claim: not when ' || s);
  end loop;
end $$;
update public.site_import_jobs set status = 'scanning' where id = '00000000-0000-0000-0000-000000757002';
select pg_temp.check(public.site_import_claim('00000000-0000-0000-0000-000000757002', '00000000-0000-0000-0000-0000000759a1', 60), 'claim: scanning');
select pg_temp.check(not public.site_import_claim('00000000-0000-0000-0000-000000757009', '00000000-0000-0000-0000-0000000759a1', 60), 'claim: no such job');
-- bad arguments
select pg_temp.refused($$select public.site_import_claim('00000000-0000-0000-0000-000000757002', null, 60)$$, 'claim without a token');
select pg_temp.refused($$select public.site_import_claim('00000000-0000-0000-0000-000000757002', gen_random_uuid(), 0)$$, 'claim of 0 seconds');
select pg_temp.refused($$select public.site_import_claim('00000000-0000-0000-0000-000000757002', gen_random_uuid(), 901)$$, 'claim of 901 seconds');
select pg_temp.refused($$select public.site_import_release('00000000-0000-0000-0000-000000757002', null)$$, 'release without a token');
reset role;
rollback;

select 'site-import: ok';
