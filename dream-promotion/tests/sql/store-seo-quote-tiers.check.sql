-- The store's home-page SEO / tab icon / share image, the price tiers of a product sold by a quote, and the country of a request
-- from the site (migration 20261212007400) on a real Postgres (tests/sql/run.sh). Fixtures only (fictional: 050-00000NN phones,
-- example.test emails):
--   "Shop74" owner A, viewer V — a store on the air       "Other74" owner B — a store not yet on the air
-- 0. With rows of both businesses in place, the functions as they were before it (5600's sf_store, 5400's sf_quote and
--    sf_lead_request — their files run again) and after it (this file run again, twice) give exactly the same answers, and no row
--    changes: nothing set = nothing new.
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
  ('00000000-0000-0000-0000-0000000740a1', 'owner-a@shop74.example.test'), ('00000000-0000-0000-0000-0000000740c1', 'viewer@shop74.example.test'),
  ('00000000-0000-0000-0000-0000000740b1', 'owner-b@other74.example.test');
insert into public.businesses (id, name, slug) values
  ('00000000-0000-0000-0000-00000074b001', 'Shop74', 'shop-74'), ('00000000-0000-0000-0000-00000074b002', 'Other74', 'other-74');
insert into public.business_members (business_id, user_id, role, access) values
  ('00000000-0000-0000-0000-00000074b001', '00000000-0000-0000-0000-0000000740a1', 'owner', 'full'),
  ('00000000-0000-0000-0000-00000074b001', '00000000-0000-0000-0000-0000000740c1', 'viewer', 'full'),
  ('00000000-0000-0000-0000-00000074b002', '00000000-0000-0000-0000-0000000740b1', 'owner', 'full');
update public.profiles set current_business_id = '00000000-0000-0000-0000-00000074b001'
 where id in ('00000000-0000-0000-0000-0000000740a1', '00000000-0000-0000-0000-0000000740c1');
update public.profiles set current_business_id = '00000000-0000-0000-0000-00000074b002' where id = '00000000-0000-0000-0000-0000000740b1';
-- Shop74: a tote sold as before, a bag by a quote (from $3.50), a box by a quote with a minimum; Other74: a bag by a quote
insert into public.catalog_items (id, user_id, business_id, name, price, kind, track_stock, stock_qty, slug, publish_online, online_price, sku,
                                  active, has_variants, tags, quote_mode, quote_from, quote_currency, quote_min_qty) values
  ('00000000-0000-0000-0000-000000741001', '00000000-0000-0000-0000-0000000740a1', '00000000-0000-0000-0000-00000074b001', 'שקית בד', 50, 'product', false, 0, 'tote', true, 40, 'TOTE74', true, false, '{בד}', false, null, '', null),
  ('00000000-0000-0000-0000-000000741002', '00000000-0000-0000-0000-0000000740a1', '00000000-0000-0000-0000-00000074b001', 'שקית נייר – דגם 001', 0, 'product', false, 0, 'bag-001', true, null, 'bag-001', true, false, '{נייר}', true, 3.5, 'USD', null),
  ('00000000-0000-0000-0000-000000741003', '00000000-0000-0000-0000-0000000740a1', '00000000-0000-0000-0000-00000074b001', 'קופסה – דגם 031', 0, 'product', false, 0, 'box-031', true, null, 'box-031', true, false, '{קופסאות}', true, 6, 'USD', 300),
  ('00000000-0000-0000-0000-000000741009', '00000000-0000-0000-0000-0000000740b1', '00000000-0000-0000-0000-00000074b002', 'שקית של אחר', 0, 'product', false, 0, 'other-bag', true, null, 'OB74', true, false, '{}', true, 1, 'USD', null);
insert into public.stores (id, business_id, name, phone, email, slug) values
  ('00000000-0000-0000-0000-000000745001', '00000000-0000-0000-0000-00000074b001', 'Shop74', '03-0000001', 'shop@shop74.example.test', 'shop-74'),
  ('00000000-0000-0000-0000-000000745002', '00000000-0000-0000-0000-00000074b002', 'Other74', '03-0000002', '', 'other-74');
set session_replication_role = replica;
update public.stores set status = 'published', published_at = now() where id = '00000000-0000-0000-0000-000000745001';
set session_replication_role = origin;
-- a customer Shop74 already knows
insert into public.leads (id, user_id, business_id, name, phone, source, status) values
  ('00000000-0000-0000-0000-000000746001', '00000000-0000-0000-0000-0000000740a1', '00000000-0000-0000-0000-00000074b001', 'רינה ותיקה', '050-0000011', 'ידני', 'נסגר');

-- ---- 0. before and after the migration: the same answers, no row changed --------------------------------------------------------
create temp table t_out (step text, k text, v jsonb);
create temp table t_rows (step text, k text, v jsonb);
grant select on t_out to service_role;   -- compared inside the storefront's role below
create or replace function pg_temp.snap(p_step text) returns void language plpgsql as $$
begin
  insert into t_out select p_step, x.k, x.v from (values
    ('store A',          public.sf_store('00000000-0000-0000-0000-000000745001', false)),
    ('store A preview',  public.sf_store('00000000-0000-0000-0000-000000745001', true)),
    ('store B',          public.sf_store('00000000-0000-0000-0000-000000745002', false)),
    ('store B preview',  public.sf_store('00000000-0000-0000-0000-000000745002', true)),
    ('product tote',     public.sf_product('00000000-0000-0000-0000-000000745001', 'tote')),
    ('product bag',      public.sf_product('00000000-0000-0000-0000-000000745001', 'bag-001')),
    ('product box',      public.sf_product('00000000-0000-0000-0000-000000745001', 'box-031')),
    ('product other',    public.sf_product('00000000-0000-0000-0000-000000745002', 'other-bag', true)),
    ('list A',           public.sf_products('00000000-0000-0000-0000-000000745001', '{}')),
    ('list A by price',  public.sf_products('00000000-0000-0000-0000-000000745001', '{"sort": "price_asc"}')),
    ('list B',           public.sf_products('00000000-0000-0000-0000-000000745002', '{}', true))) x(k, v);
  insert into t_rows
    select p_step, 'stores:' || id, to_jsonb(s) - 'updated_at' from public.stores s where business_id in ('00000000-0000-0000-0000-00000074b001', '00000000-0000-0000-0000-00000074b002')
    union all select p_step, 'item:' || id, to_jsonb(i) from public.catalog_items i where business_id in ('00000000-0000-0000-0000-00000074b001', '00000000-0000-0000-0000-00000074b002')
    union all select p_step, 'lead:' || id, to_jsonb(l) from public.leads l where business_id in ('00000000-0000-0000-0000-00000074b001', '00000000-0000-0000-0000-00000074b002')
    union all select p_step, 'activity:' || id, to_jsonb(a) from public.lead_activities a where business_id in ('00000000-0000-0000-0000-00000074b001', '00000000-0000-0000-0000-00000074b002')
    union all select p_step, 'request:' || id, to_jsonb(r) from public.site_requests r where business_id in ('00000000-0000-0000-0000-00000074b001', '00000000-0000-0000-0000-00000074b002');
end $$;

begin;
-- the functions as before it
\ir ../../supabase/migrations/20261017005600_store_accessibility.sql
\ir ../../supabase/migrations/20261017005400_quote_mode.sql
select pg_temp.check(md5(prosrc) = '47dafc0db62b82969f3391b20695ae06', 'before: sf_store is 5600''s') from pg_proc where oid = 'public.sf_store(uuid, boolean)'::regprocedure;
select pg_temp.check(md5(prosrc) = '0fe82a2d5588dc34495b5c486cbe4e39', 'before: sf_quote is 5400''s') from pg_proc where oid = 'public.sf_quote(public.catalog_items)'::regprocedure;
select pg_temp.check(md5(prosrc) = '225e31896b1edca3720639d6cc6ebb7d', 'before: sf_lead_request is 5400''s')
  from pg_proc where oid = 'public.sf_lead_request(uuid, uuid, text, uuid, jsonb, jsonb, boolean)'::regprocedure;
-- requests sent before it: a new person, and the known one (a note on her card)
select pg_temp.check((public.sf_lead_request('00000000-0000-0000-0000-000000745001', '00000000-0000-0000-0000-000000747001', 'quote',
  '00000000-0000-0000-0000-000000741002', '{"name": "דנה בדויה", "phone": "050-0000012", "email": "dana@example.test"}', '{"qty": "500", "topic": "אריזה"}')->>'ok')::boolean, 'before: a request');
select pg_temp.check((public.sf_lead_request('00000000-0000-0000-0000-000000745001', '00000000-0000-0000-0000-000000747002', 'contact', null,
  '{"name": "רינה", "phone": "0500000011"}', '{"notes": "שאלה"}')->>'ok')::boolean, 'before: a request of a known contact');
select pg_temp.snap('before');
-- this migration, twice (idempotent), with the rows in place
\ir ../../supabase/migrations/20261212007400_store_seo_quote_tiers.sql
\ir ../../supabase/migrations/20261212007400_store_seo_quote_tiers.sql
select pg_temp.snap('after');
commit;
select pg_temp.check(md5(prosrc) = 'e2368581c9e6998c72d994743afa9e03', 'after: sf_store is 7400''s') from pg_proc where oid = 'public.sf_store(uuid, boolean)'::regprocedure;
select pg_temp.check(md5(prosrc) = 'dd2e76927ff75b700796be0c19648181', 'after: sf_quote is 7400''s') from pg_proc where oid = 'public.sf_quote(public.catalog_items)'::regprocedure;
select pg_temp.check(md5(prosrc) = '14f36aeb89061b17218e8ed893cc0851', 'after: sf_lead_request is 7400''s')
  from pg_proc where oid = 'public.sf_lead_request(uuid, uuid, text, uuid, jsonb, jsonb, boolean)'::regprocedure;
select pg_temp.check(md5(prosrc) = '57d2821b95c8715555ba81770d4812d2', 'after: catalog_quote_tiers_ok') from pg_proc where oid = 'public.catalog_quote_tiers_ok(jsonb)'::regprocedure;
select pg_temp.check((select count(*) from t_out where step = 'before') = 11 and (select count(*) from t_rows where step = 'before') >= 9, 'the snapshot has the rows');
select pg_temp.check(not exists (
  (select k, v from t_out where step = 'before' except select k, v from t_out where step = 'after')
  union all (select k, v from t_out where step = 'after' except select k, v from t_out where step = 'before')),
  'the site''s answers are the same before and after: ' || coalesce((select string_agg(distinct a.k, ', ') from t_out a join t_out b on a.k = b.k and a.step = 'before' and b.step = 'after' and a.v is distinct from b.v), ''));
select pg_temp.check(not exists (
  (select k, v from t_rows where step = 'before' except select k, v from t_rows where step = 'after')
  union all (select k, v from t_rows where step = 'after' except select k, v from t_rows where step = 'before')), 'no row changed');
select pg_temp.check((select bool_and(seo_title is null and favicon_url is null and og_image_url is null) from public.stores), 'every store: the three new fields empty');
select pg_temp.check((select bool_and(quote_tiers is null) from public.catalog_items), 'every product: no tiers');
select pg_temp.check((select bool_and(country = '') from public.site_requests), 'every earlier request: no country');

-- ---- 1. the store's SEO title, tab icon and share image --------------------------------------------------------------------------
select pg_temp.check((select is_nullable = 'YES' and data_type = 'text' from information_schema.columns
                        where table_schema = 'public' and table_name = 'stores' and column_name = c) , 'stores.' || c || ' is nullable text')
  from unnest(array['seo_title', 'favicon_url', 'og_image_url']) c;
-- the owner writes them as any column of the store (the table's own policies)
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000740a1');
update public.stores set seo_title = 'שקיות ואריזות ממותגות — Shop74', favicon_url = 'https://cdn.example.test/fav.png',
                         og_image_url = 'https://cdn.example.test/share.jpg' where id = '00000000-0000-0000-0000-000000745001';
select pg_temp.check((select seo_title = 'שקיות ואריזות ממותגות — Shop74' from public.stores where id = '00000000-0000-0000-0000-000000745001'), 'the owner sets them');
-- another business's store is not even seen
update public.stores set seo_title = 'x' where id = '00000000-0000-0000-0000-000000745002';
reset role;
select pg_temp.check((select seo_title is null from public.stores where id = '00000000-0000-0000-0000-000000745002'), 'another business''s store is untouched');
set local role service_role;
select pg_temp.check(public.sf_store('00000000-0000-0000-0000-000000745001')->>'seo_title' = 'שקיות ואריזות ממותגות — Shop74', 'the site gets the SEO title');
select pg_temp.check(public.sf_store('00000000-0000-0000-0000-000000745001')->>'favicon_url' = 'https://cdn.example.test/fav.png', 'the site gets the tab icon');
select pg_temp.check(public.sf_store('00000000-0000-0000-0000-000000745001')->>'og_image_url' = 'https://cdn.example.test/share.jpg', 'the site gets the share image');
select pg_temp.check((select count(*) from jsonb_object_keys(public.sf_store('00000000-0000-0000-0000-000000745001'))) = 26, 'three keys more than 5600 (23)');
select pg_temp.check(public.sf_store('00000000-0000-0000-0000-000000745001')->'contact'->>'email' = 'shop@shop74.example.test', 'the contact email: stores.email, as before');
select pg_temp.check((public.sf_store('00000000-0000-0000-0000-000000745001') - array['seo_title', 'favicon_url', 'og_image_url'])
                     = (select v from t_out where step = 'before' and k = 'store A'), 'the rest of the store as before');
rollback;

-- a store not on the air: only the tab icon of the three (its "soon" / password page)
begin;
update public.stores set seo_title = 'בקרוב', favicon_url = 'https://cdn.example.test/b.png', og_image_url = 'https://cdn.example.test/b.jpg'
 where id = '00000000-0000-0000-0000-000000745002';
select pg_temp.check(public.sf_store('00000000-0000-0000-0000-000000745002', false)->>'favicon_url' = 'https://cdn.example.test/b.png', 'not on the air: the tab icon');
select pg_temp.check(not (public.sf_store('00000000-0000-0000-0000-000000745002', false) ?| array['seo_title', 'og_image_url', 'description']), 'not on the air: nothing else');
select pg_temp.check((public.sf_store('00000000-0000-0000-0000-000000745002', false) - 'favicon_url') = (select v from t_out where step = 'before' and k = 'store B'), 'not on the air: the rest as before');
select pg_temp.check(public.sf_store('00000000-0000-0000-0000-000000745002', true) ?& array['seo_title', 'favicon_url', 'og_image_url'], 'the owner''s preview: all three');
-- empty / spaces only = not set
update public.stores set seo_title = '   ', favicon_url = '', og_image_url = '' where id = '00000000-0000-0000-0000-000000745002';
select pg_temp.check(not (public.sf_store('00000000-0000-0000-0000-000000745002', true) ?| array['seo_title', 'favicon_url', 'og_image_url']), 'empty = not set');
rollback;

-- what may be written
select pg_temp.refused($$update public.stores set seo_title = repeat('א', 71) where id = '00000000-0000-0000-0000-000000745001'$$, 'an SEO title is up to 70 characters');
select pg_temp.refused($$update public.stores set favicon_url = 'http://cdn.example.test/f.png' where id = '00000000-0000-0000-0000-000000745001'$$, 'a tab icon is https://');
select pg_temp.refused($$update public.stores set favicon_url = 'javascript:alert(1)' where id = '00000000-0000-0000-0000-000000745001'$$, 'never a script');
select pg_temp.refused($$update public.stores set og_image_url = 'https://cdn.example.test/' || repeat('a', 480) where id = '00000000-0000-0000-0000-000000745001'$$, 'an address is up to 500 characters');
begin;
update public.stores set seo_title = repeat('א', 70) where id = '00000000-0000-0000-0000-000000745001';
select pg_temp.check((select length(seo_title) = 70 from public.stores where id = '00000000-0000-0000-0000-000000745001'), '70 characters are fine');
rollback;
-- a viewer reads only (3200's write gate)
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000740c1');
update public.stores set seo_title = 'x' where id = '00000000-0000-0000-0000-000000745001';   -- the row is not writable: 0 rows
reset role;
select pg_temp.check((select seo_title is null from public.stores where id = '00000000-0000-0000-0000-000000745001'), 'a viewer cannot write the store');
rollback;

-- ---- 2. the price tiers ---------------------------------------------------------------------------------------------------------
select pg_temp.check((select is_nullable = 'YES' and data_type = 'jsonb' from information_schema.columns
                        where table_schema = 'public' and table_name = 'catalog_items' and column_name = 'quote_tiers'), 'catalog_items.quote_tiers is nullable jsonb');
select pg_temp.check(public.catalog_quote_tiers_ok(t) is true, 'tiers accepted: ' || coalesce(t::text, 'null')) from unnest(array[
  null, '[]', '[{"min": 1, "price": 0}]', '[{"min": 100, "price": 4.5}, {"min": 500, "price": 3.25}, {"min": 1000, "price": 2}]',
  '[{"price": 1, "min": 10}]', '[{"min": 10000000, "price": 10000000}]', '[{"min": 5.0, "price": 1.10}]',
  (select jsonb_agg(jsonb_build_object('min', n, 'price', 1)) from generate_series(1, 10) n)]::jsonb[]) t;
select pg_temp.check(public.catalog_quote_tiers_ok(t) is false, 'tiers refused: ' || t::text) from unnest(array[
  '{}', '"x"', '5', 'null', '[1]', '[null]', '[{"min": 1}]', '[{"price": 1}]', '[{"min": 0, "price": 1}]', '[{"min": -1, "price": 1}]',
  '[{"min": 1.5, "price": 1}]', '[{"min": "1", "price": 1}]', '[{"min": 1, "price": "1"}]', '[{"min": 1, "price": -0.01}]',
  '[{"min": 1, "price": 1.005}]', '[{"min": 1, "price": 10000000.01}]', '[{"min": 10000001, "price": 1}]', '[{"min": 1e30, "price": 1}]',
  '[{"min": 1, "price": 1, "note": "x"}]', '[{"min": 5, "price": 1}, {"min": 5, "price": 1}]', '[{"min": 10, "price": 1}, {"min": 5, "price": 1}]',
  (select jsonb_agg(jsonb_build_object('min', n, 'price', 1)) from generate_series(1, 11) n)]::jsonb[]) t;
select pg_temp.refused($$update public.catalog_items set quote_tiers = '[{"min": 10, "price": 1}, {"min": 5, "price": 1}]' where id = '00000000-0000-0000-0000-000000741002'$$,
  'the table refuses tiers out of order');
select pg_temp.refused($$update public.catalog_items set quote_tiers = '{"min": 10}' where id = '00000000-0000-0000-0000-000000741002'$$, 'the table refuses a non-array');

begin;
-- the owner writes them from the product editor, as the other quote_* columns (the check runs as the browser's role)
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000740a1');
update public.catalog_items set quote_tiers = '[{"min": 100, "price": 4.50}, {"min": 500, "price": 3.25}, {"min": 1000, "price": 2}]'
 where id = '00000000-0000-0000-0000-000000741002';
update public.catalog_items set quote_tiers = '[{"min": 1, "price": 9}]' where id = '00000000-0000-0000-0000-000000741001';   -- not by a quote
select pg_temp.check((select jsonb_array_length(quote_tiers) = 3 from public.catalog_items where id = '00000000-0000-0000-0000-000000741002'), 'the owner sets tiers');
select pg_temp.refused($$update public.catalog_items set quote_tiers = '[{"min": 0, "price": 1}]' where id = '00000000-0000-0000-0000-000000741003'$$, 'the browser is refused too');
select pg_temp.as_user('00000000-0000-0000-0000-0000000740b1');
update public.catalog_items set quote_tiers = '[{"min": 1, "price": 1}]' where id = '00000000-0000-0000-0000-000000741002';
reset role;
select pg_temp.check((select quote_tiers->0->>'min' = '100' from public.catalog_items where id = '00000000-0000-0000-0000-000000741002'), 'another business cannot change them');
set local role service_role;
select pg_temp.check(public.sf_product('00000000-0000-0000-0000-000000745001', 'bag-001')->'quote' =
  '{"from": 3.5, "currency": "USD", "min": null, "tiers": [{"min": 100, "price": 4.5}, {"min": 500, "price": 3.25}, {"min": 1000, "price": 2}]}'::jsonb,
  'the product carries its tiers, in order: ' || (public.sf_product('00000000-0000-0000-0000-000000745001', 'bag-001')->>'quote'));
select pg_temp.check((select c->'quote'->'tiers' from jsonb_array_elements(public.sf_products('00000000-0000-0000-0000-000000745001', '{}')->'items') c
                        where c->>'slug' = 'bag-001') = '[{"min": 100, "price": 4.5}, {"min": 500, "price": 3.25}, {"min": 1000, "price": 2}]'::jsonb, 'the card of the list carries them');
select pg_temp.check(public.sf_product('00000000-0000-0000-0000-000000745001', 'box-031')->'quote' = '{"from": 6, "currency": "USD", "min": 300}'::jsonb,
  'a product without tiers: the quote exactly as before');
select pg_temp.check(jsonb_typeof(public.sf_product('00000000-0000-0000-0000-000000745001', 'tote')->'quote') = 'null', 'a product not by a quote shows no tiers');
select pg_temp.check((public.sf_product('00000000-0000-0000-0000-000000745001', 'tote') - 'updated_at') = ((select v from t_out where step = 'before' and k = 'product tote') - 'updated_at'),
  'a product not by a quote: as before');
reset role;
update public.catalog_items set quote_tiers = '[]' where id = '00000000-0000-0000-0000-000000741002';
select pg_temp.check(not (public.sf_product('00000000-0000-0000-0000-000000745001', 'bag-001')->'quote' ? 'tiers'), '[] = no tiers');
rollback;
-- a viewer reads only
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000740c1');
update public.catalog_items set quote_tiers = '[{"min": 1, "price": 1}]' where id = '00000000-0000-0000-0000-000000741002';   -- 0 rows
reset role;
select pg_temp.check((select quote_tiers is null from public.catalog_items where id = '00000000-0000-0000-0000-000000741002'), 'a viewer cannot write tiers');
rollback;

-- ---- 3. the country of a request ------------------------------------------------------------------------------------------------
select pg_temp.check((select is_nullable = 'NO' and column_default = '''''::text' from information_schema.columns
                        where table_schema = 'public' and table_name = 'site_requests' and column_name = 'country'), 'site_requests.country: text, default empty');
begin;
set local role service_role;
-- a new person, with a country (spaces trimmed and collapsed)
select pg_temp.check((public.sf_lead_request('00000000-0000-0000-0000-000000745001', '00000000-0000-0000-0000-000000747101', 'quote',
  '00000000-0000-0000-0000-000000741003', '{"name": "יעל בדויה", "phone": "050-0000013"}', '{"qty": "300", "topic": "קופסאות", "country": "  ארצות   הברית "}')->>'ok')::boolean,
  'a request with a country');
-- the known person, with a country
select pg_temp.check((public.sf_lead_request('00000000-0000-0000-0000-000000745001', '00000000-0000-0000-0000-000000747102', 'contact', null,
  '{"name": "רינה", "phone": "0500000011"}', '{"country": "Israel"}')->>'ok')::boolean, 'a request of a known contact with a country');
-- no country: as before
select pg_temp.check((public.sf_lead_request('00000000-0000-0000-0000-000000745001', '00000000-0000-0000-0000-000000747103', 'contact', null,
  '{"name": "נוי בדויה", "phone": "0500000014"}', '{"topic": "אחר"}')->>'ok')::boolean, 'a request without a country');
-- too long: refused with the field's name; 60 is fine
select pg_temp.check(public.sf_lead_request('00000000-0000-0000-0000-000000745001', '00000000-0000-0000-0000-000000747104', 'contact', null,
  '{"name": "טל בדוי", "phone": "0500000015"}', jsonb_build_object('country', repeat('א', 61)))->'fields' = '["country"]'::jsonb, 'a country is up to 60 characters');
select pg_temp.check((public.sf_lead_request('00000000-0000-0000-0000-000000745001', '00000000-0000-0000-0000-000000747105', 'contact', null,
  '{"name": "טל בדוי", "phone": "0500000015"}', jsonb_build_object('country', repeat('א', 60)))->>'ok')::boolean, '60 characters are fine');
reset role;
select pg_temp.check((select country = 'ארצות הברית' and qty = 300 and topic = 'קופסאות' from public.site_requests where id = '00000000-0000-0000-0000-000000747101'),
  'the request keeps the country, as qty and topic');
select pg_temp.check((select notes like '%כמות משוערת: 300%' and notes like '%נושא: קופסאות' || E'\n' || 'מדינה: ארצות הברית%' from public.leads
                        where external_id = '00000000-0000-0000-0000-000000747101'), 'the new contact''s note shows the country, after the topic');
select pg_temp.check((select count(*) from public.lead_activities where id is not null and lead_id = '00000000-0000-0000-0000-000000746001'
                        and body like '%מדינה: Israel%') = 1, 'the known contact''s note shows the country');
select pg_temp.check((select country = '' from public.site_requests where id = '00000000-0000-0000-0000-000000747103')
                     and (select notes not like '%מדינה%' from public.leads where external_id = '00000000-0000-0000-0000-000000747103'), 'no country: as before');
select pg_temp.check((select length(country) = 60 from public.site_requests where id = '00000000-0000-0000-0000-000000747105'), '60 characters kept');
rollback;

-- ---- 4. who runs what -------------------------------------------------------------------------------------------------------------
select pg_temp.check(not has_function_privilege(r, f, 'execute') and has_function_privilege('service_role', f, 'execute'), f || ' — the storefront''s server only (' || r || ')')
  from unnest(array['public.sf_store(uuid, boolean)', 'public.sf_lead_request(uuid, uuid, text, uuid, jsonb, jsonb, boolean)']) f, unnest(array['anon', 'authenticated']) r;
select pg_temp.check(not has_function_privilege(r, 'public.sf_quote(public.catalog_items)', 'execute'), 'sf_quote — not the browser (' || r || ')') from unnest(array['anon', 'authenticated']) r;
select pg_temp.check(not has_function_privilege('anon', 'public.catalog_quote_tiers_ok(jsonb)', 'execute')
                     and has_function_privilege('authenticated', 'public.catalog_quote_tiers_ok(jsonb)', 'execute'), 'the tiers'' check: the dashboard''s users write through it, not anon');
select pg_temp.check((select provolatile = 'i' and not prosecdef from pg_proc where oid = 'public.catalog_quote_tiers_ok(jsonb)'::regprocedure), 'the tiers'' check is immutable, not a definer');
select pg_temp.check((select prosecdef and provolatile = 's' and proconfig::text like '%search_path=public%' from pg_proc where oid = 'public.sf_store(uuid, boolean)'::regprocedure), 'sf_store: definer, stable, search_path');
select pg_temp.check((select prosecdef and proconfig::text like '%search_path=public%' from pg_proc where oid = 'public.sf_lead_request(uuid, uuid, text, uuid, jsonb, jsonb, boolean)'::regprocedure), 'sf_lead_request: definer, search_path');

select 'store-seo-quote-tiers: ok';
