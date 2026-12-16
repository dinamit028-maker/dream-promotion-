-- The store in more than one language (migration 20261216007900) on a real Postgres (tests/sql/run.sh). Fixtures only (fictional:
-- 03-00000NN phones, example.test emails):
--   "Shop79" owner A, viewer V — a store on the air       "Other79" owner B — a store not yet on the air
-- 0. With rows of both businesses in place, the database as it was before it (the new columns and checks taken away, the old
--    lang check back, the seven functions as they were: 3400's sf_collections / sf_sitemap — their text below, checked by md5 —
--    3800's sf_page, 5400's sf_card / sf_product / sf_products, 7400's sf_store) and after it (the file run twice): the same
--    answers and the same rows — nothing translated = nothing new.
-- 1. The checks of the columns. 2. Who writes them. 3. What the site gets. 4. The order's language. 5. Who may call what.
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
create or replace function pg_temp.md5of(f text) returns text language sql as $$
  select md5(replace(p.prosrc, E'\r', '')) from pg_proc p where p.oid = f::regprocedure
$$;

-- ---- the world --------------------------------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000790a1', 'owner-a@shop79.example.test'), ('00000000-0000-0000-0000-0000000790c1', 'viewer@shop79.example.test'),
  ('00000000-0000-0000-0000-0000000790b1', 'owner-b@other79.example.test');
insert into public.businesses (id, name, slug) values
  ('00000000-0000-0000-0000-00000079b001', 'Shop79', 'shop-79'), ('00000000-0000-0000-0000-00000079b002', 'Other79', 'other-79');
insert into public.business_members (business_id, user_id, role, access) values
  ('00000000-0000-0000-0000-00000079b001', '00000000-0000-0000-0000-0000000790a1', 'owner', 'full'),
  ('00000000-0000-0000-0000-00000079b001', '00000000-0000-0000-0000-0000000790c1', 'viewer', 'full'),
  ('00000000-0000-0000-0000-00000079b002', '00000000-0000-0000-0000-0000000790b1', 'owner', 'full');
update public.profiles set current_business_id = '00000000-0000-0000-0000-00000079b001'
 where id in ('00000000-0000-0000-0000-0000000790a1', '00000000-0000-0000-0000-0000000790c1');
update public.profiles set current_business_id = '00000000-0000-0000-0000-00000079b002' where id = '00000000-0000-0000-0000-0000000790b1';
insert into public.catalog_items (id, user_id, business_id, name, price, kind, track_stock, stock_qty, slug, publish_online, online_price, sku,
                                  active, has_variants, tags, description) values
  ('00000000-0000-0000-0000-000000791001', '00000000-0000-0000-0000-0000000790a1', '00000000-0000-0000-0000-00000079b001', 'שקית בד', 50, 'product', false, 0, 'tote', true, 40, 'TOTE79', true, false, '{בד}', 'כותנה'),
  ('00000000-0000-0000-0000-000000791002', '00000000-0000-0000-0000-0000000790a1', '00000000-0000-0000-0000-00000079b001', 'שקית נייר', 10, 'product', false, 0, 'paper', true, null, 'PAPER79', true, false, '{נייר}', ''),
  ('00000000-0000-0000-0000-000000791009', '00000000-0000-0000-0000-0000000790b1', '00000000-0000-0000-0000-00000079b002', 'שקית של אחר', 20, 'product', false, 0, 'other-bag', true, null, 'OB79', true, false, '{}', '');
insert into public.stores (id, business_id, name, phone, email, slug) values
  ('00000000-0000-0000-0000-000000795001', '00000000-0000-0000-0000-00000079b001', 'Shop79', '03-0000001', 'shop@shop79.example.test', 'shop-79'),
  ('00000000-0000-0000-0000-000000795002', '00000000-0000-0000-0000-00000079b002', 'Other79', '03-0000002', '', 'other-79');
set session_replication_role = replica;
update public.stores set status = 'published', published_at = now() where id = '00000000-0000-0000-0000-000000795001';
set session_replication_role = origin;
insert into public.catalog_collections (id, user_id, business_id, title, slug, kind, publish_online, position) values
  ('00000000-0000-0000-0000-000000797001', '00000000-0000-0000-0000-0000000790a1', '00000000-0000-0000-0000-00000079b001', 'אקולוגי', 'eco', 'manual', true, 1),
  ('00000000-0000-0000-0000-000000797009', '00000000-0000-0000-0000-0000000790b1', '00000000-0000-0000-0000-00000079b002', 'של אחר', 'other', 'manual', true, 1);
insert into public.catalog_collection_items (collection_id, item_id, position) values
  ('00000000-0000-0000-0000-000000797001', '00000000-0000-0000-0000-000000791001', 1),
  ('00000000-0000-0000-0000-000000797009', '00000000-0000-0000-0000-000000791009', 1);
insert into public.store_pages (id, store_id, kind, policy, slug, title, body, published) values
  ('00000000-0000-0000-0000-000000798001', '00000000-0000-0000-0000-000000795001', 'policy', 'returns', 'returns', 'ביטולים והחזרות', 'ביטול תוך 14 יום', true),
  ('00000000-0000-0000-0000-000000798002', '00000000-0000-0000-0000-000000795001', 'page', null, 'about', 'עלינו', 'שקיות ממותגות', true),
  ('00000000-0000-0000-0000-000000798003', '00000000-0000-0000-0000-000000795001', 'page', null, 'draft', 'טיוטה', 'עוד לא', false),
  ('00000000-0000-0000-0000-000000798009', '00000000-0000-0000-0000-000000795002', 'page', null, 'about', 'עלינו של אחר', 'טקסט', true);
insert into public.store_menus (store_id, kind, items) values
  ('00000000-0000-0000-0000-000000795001', 'main', '[{"label": "חנות", "href": "/collections/all"}, {"label": "עלינו", "href": "/pages/about"}]');
-- orders: Shop79 — one open and unpaid (two lines), one paid; Other79 — one open
insert into public.orders (id, business_id, store_id, number, token_hash, subtotal, total, customer_name, customer_phone, customer_email, delivery_method,
                           terms_accepted_at, provider, expires_at, payment_status) values
  ('00000000-0000-0000-0000-000000799001', '00000000-0000-0000-0000-00000079b001', '00000000-0000-0000-0000-000000795001', 1, repeat('7', 64), 50, 50,
   'קונה בדויה', '0500000071', 'buyer1@example.test', 'pickup', now(), 'mock', now() + interval '15 minutes', 'pending'),
  ('00000000-0000-0000-0000-000000799002', '00000000-0000-0000-0000-00000079b001', '00000000-0000-0000-0000-000000795001', 2, repeat('8', 64), 40, 40,
   'קונה בדוי', '0500000072', 'buyer2@example.test', 'pickup', now(), 'mock', now() + interval '15 minutes', 'test_paid'),
  ('00000000-0000-0000-0000-000000799009', '00000000-0000-0000-0000-00000079b002', '00000000-0000-0000-0000-000000795002', 1, repeat('9', 64), 20, 20,
   'קונה של אחר', '0500000073', 'buyer3@example.test', 'pickup', now(), 'mock', now() + interval '15 minutes', 'pending');
insert into public.order_lines (order_id, business_id, item_id, name, unit_price, qty, line_total, position) values
  ('00000000-0000-0000-0000-000000799001', '00000000-0000-0000-0000-00000079b001', '00000000-0000-0000-0000-000000791001', 'שקית בד', 40, 1, 40, 0),
  ('00000000-0000-0000-0000-000000799001', '00000000-0000-0000-0000-00000079b001', '00000000-0000-0000-0000-000000791002', 'שקית נייר', 10, 1, 10, 1),
  ('00000000-0000-0000-0000-000000799002', '00000000-0000-0000-0000-00000079b001', '00000000-0000-0000-0000-000000791001', 'שקית בד', 40, 1, 40, 0),
  ('00000000-0000-0000-0000-000000799009', '00000000-0000-0000-0000-00000079b002', '00000000-0000-0000-0000-000000791009', 'שקית של אחר', 20, 1, 20, 0);

-- ---- 0. before and after the migration: the same answers, no row changed --------------------------------------------------------
create temp table t_out (step text, k text, v jsonb);
create temp table t_rows (step text, k text, v jsonb);
create or replace function pg_temp.snap(p_step text) returns void language plpgsql as $$
declare a uuid := '00000000-0000-0000-0000-000000795001'; b uuid := '00000000-0000-0000-0000-000000795002';
        new_keys text[] := array['languages', 'translations', 'lang', 'shopper_name'];
begin
  insert into t_out select p_step, x.k, x.v from (values
    ('store A', public.sf_store(a, false)), ('store A preview', public.sf_store(a, true)),
    ('store B', public.sf_store(b, false)), ('store B preview', public.sf_store(b, true)),
    ('product tote', public.sf_product(a, 'tote')), ('product paper', public.sf_product(a, 'paper')),
    ('product other', public.sf_product(b, 'other-bag', true)),
    ('list A', public.sf_products(a, '{}')), ('list A eco', public.sf_products(a, '{"collection": "eco"}')),
    ('list A q', public.sf_products(a, '{"q": "שקית"}')), ('list B', public.sf_products(b, '{}', true)),
    ('collections A', public.sf_collections(a)), ('collections B', public.sf_collections(b, true)),
    ('policy returns', public.sf_page(a, 'policy', 'returns')), ('page about', public.sf_page(a, 'page', 'about')),
    ('page draft preview', public.sf_page(a, 'page', 'draft', true)), ('page B', public.sf_page(b, 'page', 'about', true)),
    ('sitemap A', public.sf_sitemap(a) - 'store'), ('sitemap B', public.sf_sitemap(b))) x(k, v);
  insert into t_rows
    select p_step, 'store:' || id, to_jsonb(s) - new_keys from public.stores s where business_id in ('00000000-0000-0000-0000-00000079b001', '00000000-0000-0000-0000-00000079b002')
    union all select p_step, 'item:' || id, to_jsonb(i) - new_keys from public.catalog_items i where business_id in ('00000000-0000-0000-0000-00000079b001', '00000000-0000-0000-0000-00000079b002')
    union all select p_step, 'collection:' || id, to_jsonb(c) - new_keys from public.catalog_collections c where business_id in ('00000000-0000-0000-0000-00000079b001', '00000000-0000-0000-0000-00000079b002')
    union all select p_step, 'page:' || id, to_jsonb(g) - new_keys from public.store_pages g where business_id in ('00000000-0000-0000-0000-00000079b001', '00000000-0000-0000-0000-00000079b002')
    union all select p_step, 'menu:' || id, to_jsonb(m) from public.store_menus m where business_id in ('00000000-0000-0000-0000-00000079b001', '00000000-0000-0000-0000-00000079b002')
    union all select p_step, 'order:' || id, to_jsonb(o) - new_keys from public.orders o where business_id in ('00000000-0000-0000-0000-00000079b001', '00000000-0000-0000-0000-00000079b002')
    union all select p_step, 'line:' || id, to_jsonb(l) - new_keys from public.order_lines l where business_id in ('00000000-0000-0000-0000-00000079b001', '00000000-0000-0000-0000-00000079b002');
end $$;

begin;
-- the database as before it: no new column, no new check, the old lang check (he / en)
alter table public.stores drop constraint stores_lang_he_en_ar_check;
alter table public.stores add constraint stores_lang_check check (lang in ('he', 'en'));
alter table public.stores drop column languages, drop column translations;
alter table public.catalog_items drop column translations;
alter table public.catalog_collections drop column translations;
alter table public.store_pages drop column translations;
alter table public.store_menus drop constraint store_menus_tr_check;
alter table public.orders drop column lang;
alter table public.order_lines drop column shopper_name;
-- the seven functions as before it: 3400's sf_collections and sf_sitemap (their text, exactly — the md5 below) ...
create or replace function public.sf_collections(p_store uuid, p_preview boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.stores;
begin
  select * into s from public.stores where id = p_store;
  if s.id is null or (s.status <> 'published' and not p_preview) then return null; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('slug', c.slug, 'title', c.title, 'description', c.description,
                     'image_url', coalesce(nullif(c.image_url, ''), (
                        select public.sf_image(i.id, i.image_url)->>'url' from public.catalog_items i
                         where i.business_id = s.business_id and i.publish_online and i.active and i.slug is not null and public.sf_in_collection(c, i)
                         order by i.name, i.id limit 1), ''),
                     'count', (select count(*) from public.catalog_items i
                                where i.business_id = s.business_id and i.publish_online and i.active and i.slug is not null and public.sf_in_collection(c, i)))
                   order by c.position, c.title)
                     from public.catalog_collections c where c.business_id = s.business_id and c.publish_online), '[]'::jsonb);
end $$;

create or replace function public.sf_sitemap(p_store uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.stores;
begin
  select * into s from public.stores where id = p_store;
  if s.id is null or s.status <> 'published' then return null; end if;
  return jsonb_build_object(
    'store', s.updated_at,
    'products', coalesce((select jsonb_agg(jsonb_build_object('slug', i.slug, 'updated_at', i.updated_at) order by i.slug)
                            from public.catalog_items i
                           where i.business_id = s.business_id and i.publish_online and i.active and i.slug is not null
                             and public.sf_prices(i)->>'price' is not null), '[]'::jsonb),
    'collections', coalesce((select jsonb_agg(jsonb_build_object('slug', c.slug, 'updated_at', c.updated_at) order by c.slug)
                               from public.catalog_collections c where c.business_id = s.business_id and c.publish_online), '[]'::jsonb),
    'pages', coalesce((select jsonb_agg(jsonb_build_object('kind', g.kind, 'slug', g.slug, 'policy', g.policy, 'updated_at', g.updated_at) order by g.kind, g.slug)
                         from public.store_pages g where g.store_id = s.id and g.published), '[]'::jsonb));
end $$;
-- ... 3800's sf_page, 5400's sf_card / sf_product / sf_products, 7400's sf_store (their files run again — the later ones last)
\ir ../../supabase/migrations/20261006003800_store_kits.sql
\ir ../../supabase/migrations/20261017005400_quote_mode.sql
\ir ../../supabase/migrations/20261212007400_store_seo_quote_tiers.sql
select pg_temp.check(pg_temp.md5of('public.sf_store(uuid, boolean)') = 'e2368581c9e6998c72d994743afa9e03', 'before: sf_store is 7400''s');
select pg_temp.check(pg_temp.md5of('public.sf_card(public.catalog_items, boolean)') = '3c21e74ee62677acb420e44238a821fa', 'before: sf_card is 5400''s');
select pg_temp.check(pg_temp.md5of('public.sf_product(uuid, text, boolean)') = 'cc67209103e0ea3a45d22211915e743f', 'before: sf_product is 5400''s');
select pg_temp.check(pg_temp.md5of('public.sf_products(uuid, jsonb, boolean)') = 'a494e80742196e79d926a69a0704d45b', 'before: sf_products is 5400''s');
select pg_temp.check(pg_temp.md5of('public.sf_collections(uuid, boolean)') = '990a60080ec51ec27c5f812d6d394933', 'before: sf_collections is 3400''s');
select pg_temp.check(pg_temp.md5of('public.sf_page(uuid, text, text, boolean)') = 'e122cf1e359007828256a7ecafa74430', 'before: sf_page is 3800''s');
select pg_temp.check(pg_temp.md5of('public.sf_sitemap(uuid)') = '15a5237627fb1f9e5f6d7d6416e5dbbf', 'before: sf_sitemap is 3400''s');
select pg_temp.snap('before');
-- this migration, twice (idempotent), with the rows in place
\ir ../../supabase/migrations/20261216007900_store_languages.sql
\ir ../../supabase/migrations/20261216007900_store_languages.sql
select pg_temp.snap('after');
commit;
select pg_temp.check(pg_temp.md5of('public.sf_store(uuid, boolean)') = '4ea67f603c2d52732639fe0d81fba80a', 'after: sf_store is 7900''s');
select pg_temp.check(pg_temp.md5of('public.sf_card(public.catalog_items, boolean)') = 'e5071d8d2da64d41352d07bd991785df', 'after: sf_card is 7900''s');
select pg_temp.check(pg_temp.md5of('public.sf_product(uuid, text, boolean)') = 'b937db18d3b15ceaf5e0c905ea022eb4', 'after: sf_product is 7900''s');
select pg_temp.check(pg_temp.md5of('public.sf_products(uuid, jsonb, boolean)') = 'c1e0cf25b1d01a2bd49ea79a8624b10b', 'after: sf_products is 7900''s');
select pg_temp.check(pg_temp.md5of('public.sf_collections(uuid, boolean)') = 'ed1dd850d42970c2e2b4f04a7344f554', 'after: sf_collections is 7900''s');
select pg_temp.check(pg_temp.md5of('public.sf_page(uuid, text, text, boolean)') = '56ec4f4961399d9ab20537bd59bc0777', 'after: sf_page is 7900''s');
select pg_temp.check(pg_temp.md5of('public.sf_sitemap(uuid)') = '2beb2288d1d03831a3a6dcd36bd80c88', 'after: sf_sitemap is 7900''s');
select pg_temp.check((select count(*) from t_out where step = 'before') = 19 and (select count(*) from t_rows where step = 'before') >= 18, 'the snapshot has the rows');
select pg_temp.check(not exists (
  (select k, v from t_out where step = 'before' except select k, v from t_out where step = 'after')
  union all (select k, v from t_out where step = 'after' except select k, v from t_out where step = 'before')),
  'the site''s answers are the same before and after: ' || coalesce((select string_agg(distinct a.k, ', ') from t_out a join t_out b on a.k = b.k and a.step = 'before' and b.step = 'after' and a.v is distinct from b.v), ''));
select pg_temp.check(not exists (
  (select k, v from t_rows where step = 'before' except select k, v from t_rows where step = 'after')
  union all (select k, v from t_rows where step = 'after' except select k, v from t_rows where step = 'before')),
  'no row changed: ' || coalesce((select string_agg(distinct a.k, ', ') from t_rows a join t_rows b on a.k = b.k and a.step = 'before' and b.step = 'after' and a.v is distinct from b.v), ''));
select pg_temp.check((select bool_and(languages = '{}' and translations = '{}') from public.stores), 'every store: no languages, no translations');
select pg_temp.check((select bool_and(translations = '{}') from public.catalog_items) and (select bool_and(translations = '{}') from public.catalog_collections)
                     and (select bool_and(translations = '{}') from public.store_pages), 'every product, collection and page: no translations');
select pg_temp.check((select bool_and(lang is null) from public.orders) and (select bool_and(shopper_name is null) from public.order_lines), 'every order: no language, no shopper name');
select pg_temp.check((select count(*) from pg_constraint where conrelid = 'public.stores'::regclass and contype = 'c'
                        and pg_get_constraintdef(oid) like '%lang%' and pg_get_constraintdef(oid) not like '%languages%') = 1
                     and exists (select 1 from pg_constraint where conname = 'stores_lang_he_en_ar_check'), 'one check of lang: he / en / ar (the old one gone)');

-- ---- 1. the checks of the columns ----------------------------------------------------------------------------------------------
select pg_temp.check((select is_nullable = 'NO' and udt_name = '_text' from information_schema.columns
                        where table_schema = 'public' and table_name = 'stores' and column_name = 'languages'), 'stores.languages: text[] not null');
select pg_temp.check((select count(*) from information_schema.columns where table_schema = 'public' and column_name = 'translations' and is_nullable = 'NO'
                        and data_type = 'jsonb' and table_name in ('stores', 'catalog_items', 'catalog_collections', 'store_pages')) = 4, 'translations: jsonb not null, on four tables');
select pg_temp.check((select is_nullable = 'YES' from information_schema.columns where table_schema = 'public' and table_name = 'orders' and column_name = 'lang')
                     and (select is_nullable = 'YES' from information_schema.columns where table_schema = 'public' and table_name = 'order_lines' and column_name = 'shopper_name'),
                     'orders.lang and order_lines.shopper_name: nullable');
-- i18n_ok: what is accepted and what is not
select pg_temp.check(public.i18n_ok(t, '{"name": 5, "published": "bool", "glossary": "object"}') is true, 'i18n accepted: ' || coalesce(t::text, 'null')) from unnest(array[
  null, '{}', '{"en": {}}', '{"en": {"name": "Shop"}}', '{"he": {"name": ""}, "en": {"name": "12345"}, "ar": {"name": "متجر"}}',
  '{"en": {"published": true}}', '{"ar": {"published": false, "name": "x"}}', '{"en": {"glossary": {}}}']::jsonb[]) t;
select pg_temp.check(public.i18n_ok(t, '{"name": 5, "published": "bool", "glossary": "object"}') is false, 'i18n refused: ' || t::text) from unnest(array[
  '[]', '"x"', '5', 'null', '{"fr": {"name": "x"}}', '{"EN": {"name": "x"}}', '{"en": "x"}', '{"en": []}', '{"en": null}',
  '{"en": {"name": "123456"}}', '{"en": {"name": 5}}', '{"en": {"name": null}}', '{"en": {"title": "x"}}', '{"en": {"published": "true"}}',
  '{"en": {"published": 1}}', '{"en": {"glossary": "x"}}', '{"en": {"glossary": []}}']::jsonb[]) t;
select pg_temp.check(public.i18n_ok('{"en": {"name": "x"}}', s) is false, 'a broken spec refuses: ' || coalesce(s::text, 'null'))
  from unnest(array[null, '[]', '{"name": "text"}', '{"name": null}']::jsonb[]) s;
-- the glossary
select pg_temp.check(public.store_glossary_ok(t) is true, 'glossary accepted: ' || coalesce(left(t::text, 60), 'null')) from unnest(array[
  null, '{}', '{"en": {"name": "x"}}', '{"en": {"glossary": {}}}', '{"en": {"glossary": {"שקית": "bag"}}, "ar": {"glossary": {"שקית": "كيس"}}}',
  jsonb_build_object('en', jsonb_build_object('glossary', jsonb_build_object(repeat('א', 60), repeat('b', 60)))),
  jsonb_build_object('en', jsonb_build_object('glossary', (select jsonb_object_agg('t' || n, 'x') from generate_series(1, 300) n)))]::jsonb[]) t;
select pg_temp.check(public.store_glossary_ok(t) is false, 'glossary refused: ' || left(t::text, 60)) from unnest(array[
  '[]', '{"en": {"glossary": []}}', '{"en": {"glossary": {"שקית": ""}}}', '{"en": {"glossary": {"": "bag"}}}', '{"en": {"glossary": {"שקית": 5}}}',
  jsonb_build_object('en', jsonb_build_object('glossary', jsonb_build_object(repeat('א', 61), 'b'))),
  jsonb_build_object('en', jsonb_build_object('glossary', jsonb_build_object('a', repeat('b', 61)))),
  jsonb_build_object('en', jsonb_build_object('glossary', (select jsonb_object_agg('t' || n, 'x') from generate_series(1, 301) n)))]::jsonb[]) t;
-- a menu link's "t"
select pg_temp.check(public.store_links_tr_ok(p) is true, 'link t accepted: ' || p::text) from unnest(array[
  '[]', '[{"label": "a", "href": "/"}]', '[{"label": "a", "href": "/", "t": {}}]', '[{"label": "a", "href": "/", "t": {"en": "Shop", "ar": "المتجر", "he": "חנות"}}]',
  jsonb_build_array(jsonb_build_object('label', 'a', 'href', '/', 't', jsonb_build_object('en', repeat('x', 40))))]::jsonb[]) p;
select pg_temp.check(public.store_links_tr_ok(p) is false, 'link t refused: ' || p::text) from unnest(array[
  '{}', '[{"label": "a", "href": "/", "t": "Shop"}]', '[{"label": "a", "href": "/", "t": {"fr": "x"}}]', '[{"label": "a", "href": "/", "t": {"en": ""}}]',
  '[{"label": "a", "href": "/", "t": {"en": 5}}]', '[{"label": "a", "href": "/", "t": null}]',
  jsonb_build_array(jsonb_build_object('label', 'a', 'href', '/', 't', jsonb_build_object('en', repeat('x', 41))))]::jsonb[]) p;
-- the languages of a store
select pg_temp.check(public.store_languages_ok(p, l) is true, 'languages accepted: ' || p::text || ' / ' || l) from (values
  ('{}'::text[], 'he'), ('{en}', 'he'), ('{en,ar}', 'he'), ('{ar,en}', 'he'), ('{he}', 'en'), ('{he,en}', 'ar')) x(p, l);
select pg_temp.check(public.store_languages_ok(p, l) is false, 'languages refused: ' || coalesce(p::text, 'null') || ' / ' || l) from (values
  (null::text[], 'he'), ('{he}', 'he'), ('{en,en}', 'he'), ('{en,ar,he}', 'fr'), ('{fr}', 'he'), ('{EN}', 'he'), ('{en,NULL}', 'he'),
  ('{{en},{ar}}', 'he'), ('{en,ar}', 'ar')) x(p, l);
-- on the tables
begin;
update public.stores set lang = 'ar' where id = '00000000-0000-0000-0000-000000795002';
select pg_temp.check((select lang = 'ar' from public.stores where id = '00000000-0000-0000-0000-000000795002'), 'Arabic may be the default language');
update public.stores set languages = '{he,en}' where id = '00000000-0000-0000-0000-000000795002';
select pg_temp.refused($$update public.stores set languages = '{ar}' where id = '00000000-0000-0000-0000-000000795002'$$, 'not the default language again');
rollback;
select pg_temp.refused($$update public.stores set lang = 'fr' where id = '00000000-0000-0000-0000-000000795002'$$, 'a default language is he / en / ar');
select pg_temp.refused($$update public.stores set languages = '{en,en}' where id = '00000000-0000-0000-0000-000000795001'$$, 'no language twice');
select pg_temp.refused($$update public.stores set languages = '{he}' where id = '00000000-0000-0000-0000-000000795001'$$, 'not the default language');
select pg_temp.refused($$update public.stores set languages = null where id = '00000000-0000-0000-0000-000000795001'$$, 'languages is never null');
select pg_temp.refused($$update public.stores set translations = '{"en": {"name": "x", "phone": "1"}}' where id = '00000000-0000-0000-0000-000000795001'$$, 'a store: only its fields');
select pg_temp.refused($$update public.stores set translations = jsonb_build_object('en', jsonb_build_object('seo_title', repeat('x', 71))) where id = '00000000-0000-0000-0000-000000795001'$$, 'a store''s SEO title: up to 70');
select pg_temp.refused($$update public.stores set translations = '{"en": {"glossary": {"x": ""}}}' where id = '00000000-0000-0000-0000-000000795001'$$, 'the table checks the glossary');
select pg_temp.refused($$update public.stores set translations = (select jsonb_object_agg(l, jsonb_build_object('glossary', (select jsonb_object_agg(l || n, repeat('ב', 60)) from generate_series(1, 300) n)))
                           from unnest(array['en', 'ar']) l) where id = '00000000-0000-0000-0000-000000795001'$$, 'a store''s translations: up to 60000 bytes');
select pg_temp.refused($$update public.catalog_items set translations = jsonb_build_object('en', jsonb_build_object('name', repeat('x', 81))) where id = '00000000-0000-0000-0000-000000791001'$$, 'a product name: up to 80');
select pg_temp.refused($$update public.catalog_items set translations = '{"en": {"sku": "x"}}' where id = '00000000-0000-0000-0000-000000791001'$$, 'a product: only its fields');
select pg_temp.refused($$update public.catalog_items set translations = '{"en": {"name": "x", "published": true}}' where id = '00000000-0000-0000-0000-000000791001'$$, 'a product has no published flag');
select pg_temp.refused($$update public.catalog_collections set translations = jsonb_build_object('en', jsonb_build_object('title', repeat('x', 81))) where id = '00000000-0000-0000-0000-000000797001'$$, 'a collection title: up to 80');
select pg_temp.refused($$update public.catalog_collections set translations = (select jsonb_object_agg(l, jsonb_build_object('description', repeat('😀', 2000))) from unnest(array['he', 'en', 'ar']) l)
                          where id = '00000000-0000-0000-0000-000000797001'$$, 'a collection''s translations: up to 20000 bytes');
select pg_temp.refused($$update public.store_pages set translations = '{"en": {"title": "x", "published": "yes"}}' where id = '00000000-0000-0000-0000-000000798002'$$, 'a page: published is true / false');
select pg_temp.refused($$update public.store_pages set translations = jsonb_build_object('en', jsonb_build_object('body', repeat('x', 30001))) where id = '00000000-0000-0000-0000-000000798002'$$, 'a page body: up to 30000');
select pg_temp.refused($$update public.store_pages set translations = (select jsonb_object_agg(l, jsonb_build_object('body', repeat('😀', 30000))) from unnest(array['he', 'en', 'ar']) l)
                          where id = '00000000-0000-0000-0000-000000798002'$$, 'a page''s translations: up to 200000 bytes');
-- two full bodies in Hebrew / Arabic letters (2 bytes each) fit
update public.store_pages set translations = (select jsonb_object_agg(l, jsonb_build_object('body', repeat('ب', 30000))) from unnest(array['en', 'ar']) l)
  where id = '00000000-0000-0000-0000-000000798002';
update public.store_pages set translations = '{}' where id = '00000000-0000-0000-0000-000000798002';
select pg_temp.refused($$update public.store_menus set items = '[{"label": "a", "href": "/", "t": {"en": ""}}]' where kind = 'main' and store_id = '00000000-0000-0000-0000-000000795001'$$, 'a menu link''s t: 1–40');
select pg_temp.refused($$update public.orders set lang = 'fr' where id = '00000000-0000-0000-0000-000000799001'$$, 'an order''s language: he / en / ar');
select pg_temp.refused($$update public.order_lines set shopper_name = repeat('x', 201) where order_id = '00000000-0000-0000-0000-000000799001'$$, 'a shopper name: up to 200');
begin;
-- the largest that fits
update public.catalog_items set translations = (select jsonb_object_agg(l, jsonb_build_object('name', repeat('ب', 80), 'description', repeat('ب', 5000),
                                                 'seo_title', repeat('ب', 120), 'seo_description', repeat('ب', 320))) from unnest(array['he', 'en', 'ar']) l)
 where id = '00000000-0000-0000-0000-000000791001';
update public.store_pages set translations = jsonb_build_object('en', jsonb_build_object('title', repeat('x', 120), 'body', repeat('x', 30000), 'published', true))
 where id = '00000000-0000-0000-0000-000000798002';
rollback;

-- ---- 2. who writes them: the owner, through the tables' own rules --------------------------------------------------------------
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000790a1');
update public.stores set languages = '{en,ar}', translations = '{"en": {"name": "Shop79", "description": "Branded bags", "glossary": {"שקית": "bag"}}, "ar": {"name": "متجر"}}'
 where id = '00000000-0000-0000-0000-000000795001';
update public.catalog_items set translations = '{"en": {"name": "Tote bag", "description": "Cotton"}, "ar": {"name": "حقيبة", "description": ""}}'
 where id = '00000000-0000-0000-0000-000000791001';
update public.catalog_items set translations = '{"en": {"name": "   "}}' where id = '00000000-0000-0000-0000-000000791002';
update public.catalog_collections set translations = '{"en": {"title": "Eco", "description": "Green"}}' where id = '00000000-0000-0000-0000-000000797001';
update public.store_pages set translations = '{"en": {"title": "Returns", "body": "14 days", "published": true}, "ar": {"title": "الإرجاع", "body": "١٤ يوما", "published": false}}'
 where id = '00000000-0000-0000-0000-000000798001';
update public.store_pages set translations = '{"en": {"title": "About", "body": "We", "published": true}, "ar": {"title": "من نحن", "body": "", "published": true}}'
 where id = '00000000-0000-0000-0000-000000798002';
update public.store_pages set translations = '{"en": {"title": "Draft", "body": "Soon", "published": true}}' where id = '00000000-0000-0000-0000-000000798003';
update public.store_menus set items = '[{"label": "חנות", "href": "/collections/all", "t": {"en": "Shop", "ar": "المتجر"}}, {"label": "עלינו", "href": "/pages/about"}]'
 where store_id = '00000000-0000-0000-0000-000000795001' and kind = 'main';
-- another business's rows are not even seen
update public.catalog_items set translations = '{"en": {"name": "x"}}' where id = '00000000-0000-0000-0000-000000791009';
update public.stores set languages = '{en}' where id = '00000000-0000-0000-0000-000000795002';
commit;
select pg_temp.check((select languages = '{en,ar}' from public.stores where id = '00000000-0000-0000-0000-000000795001'), 'the owner sets the languages');
select pg_temp.check((select translations->'en'->>'name' = 'Tote bag' from public.catalog_items where id = '00000000-0000-0000-0000-000000791001'), 'the owner translates a product');
select pg_temp.check((select translations = '{}' from public.catalog_items where id = '00000000-0000-0000-0000-000000791009')
                     and (select languages = '{}' from public.stores where id = '00000000-0000-0000-0000-000000795002'), 'another business''s rows are untouched');
-- a viewer reads only (3200's write gate)
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000790c1');
update public.catalog_items set translations = '{"en": {"name": "viewer"}}' where id = '00000000-0000-0000-0000-000000791001';
update public.stores set languages = '{}' where id = '00000000-0000-0000-0000-000000795001';
commit;
select pg_temp.check((select translations->'en'->>'name' = 'Tote bag' from public.catalog_items where id = '00000000-0000-0000-0000-000000791001')
                     and (select languages = '{en,ar}' from public.stores where id = '00000000-0000-0000-0000-000000795001'), 'a viewer cannot write them');
-- Other79 (not on the air): its own languages and translations
update public.stores set languages = '{en}', translations = '{"en": {"name": "Other79 EN", "description": "not yet"}}' where id = '00000000-0000-0000-0000-000000795002';

-- ---- 3. what the site gets ---------------------------------------------------------------------------------------------------------
create temp table t_site (k text primary key, v jsonb);
grant select on t_site to service_role;
insert into t_site values
  ('store', public.sf_store('00000000-0000-0000-0000-000000795001', false)),
  ('store preview', public.sf_store('00000000-0000-0000-0000-000000795001', true)),
  ('store B', public.sf_store('00000000-0000-0000-0000-000000795002', false)),
  ('store B preview', public.sf_store('00000000-0000-0000-0000-000000795002', true)),
  ('tote', public.sf_product('00000000-0000-0000-0000-000000795001', 'tote')),
  ('paper', public.sf_product('00000000-0000-0000-0000-000000795001', 'paper')),
  ('list', public.sf_products('00000000-0000-0000-0000-000000795001', '{"sort": "name"}')),
  ('list eco', public.sf_products('00000000-0000-0000-0000-000000795001', '{"collection": "eco"}')),
  ('q tote', public.sf_products('00000000-0000-0000-0000-000000795001', '{"q": "TOTE BAG"}')),
  ('q ar', public.sf_products('00000000-0000-0000-0000-000000795001', '{"q": "حقيبة"}')),
  ('q other', public.sf_products('00000000-0000-0000-0000-000000795001', '{"q": "x"}')),
  ('collections', public.sf_collections('00000000-0000-0000-0000-000000795001')),
  ('returns', public.sf_page('00000000-0000-0000-0000-000000795001', 'policy', 'returns')),
  ('returns preview', public.sf_page('00000000-0000-0000-0000-000000795001', 'policy', 'returns', true)),
  ('about', public.sf_page('00000000-0000-0000-0000-000000795001', 'page', 'about')),
  ('draft', public.sf_page('00000000-0000-0000-0000-000000795001', 'page', 'draft')),
  ('draft preview', public.sf_page('00000000-0000-0000-0000-000000795001', 'page', 'draft', true)),
  ('sitemap', public.sf_sitemap('00000000-0000-0000-0000-000000795001'));
create or replace function pg_temp.s(k text) returns jsonb language sql as $$ select v from t_site where t_site.k = $1 $$;
-- the store
select pg_temp.check(pg_temp.s('store')->'languages' = '["en", "ar"]', 'sf_store: languages');
select pg_temp.check(pg_temp.s('store')->'translations' = (select translations from public.stores where id = '00000000-0000-0000-0000-000000795001'), 'sf_store: the translations, with the glossary');
select pg_temp.check(pg_temp.s('store')->'policies' = '[{"policy": "returns", "title": "ביטולים והחזרות", "tr": {"en": {"title": "Returns"}}}]', 'sf_store: a policy''s title, in its published languages');
select pg_temp.check(pg_temp.s('store preview')->'policies'->0->'tr' = '{"en": {"title": "Returns"}, "ar": {"title": "الإرجاع"}}', 'sf_store preview: every language');
select pg_temp.check(pg_temp.s('store')->'collections' = '[{"slug": "eco", "title": "אקולוגי", "image_url": "", "tr": {"en": {"title": "Eco"}}}]', 'sf_store: a collection''s title');
select pg_temp.check(pg_temp.s('store')->'menus'->'main' = '[{"label": "חנות", "href": "/collections/all", "t": {"en": "Shop", "ar": "المتجر"}}, {"label": "עלינו", "href": "/pages/about"}]',
  'sf_store: the menu link''s t comes through');
select pg_temp.check((pg_temp.s('store') - array['languages', 'translations', 'policies', 'collections', 'menus'])
                     = ((select v from t_out where step = 'after' and k = 'store A') - array['policies', 'collections', 'menus']), 'sf_store: the rest as before');
select pg_temp.check(pg_temp.s('store B') = (select v from t_out where step = 'after' and k = 'store B')
                       || '{"languages": ["en"], "translations": {"en": {"name": "Other79 EN"}}}', 'not on the air: the languages and the names only');
select pg_temp.check(pg_temp.s('store B preview')->'translations' = '{"en": {"name": "Other79 EN", "description": "not yet"}}', 'not on the air, preview: all of it');
-- a product, a card, a list
select pg_temp.check(pg_temp.s('tote')->'tr' = '{"en": {"name": "Tote bag", "description": "Cotton"}, "ar": {"name": "حقيبة"}}', 'sf_product: tr, only non-empty');
select pg_temp.check(pg_temp.s('tote')->'collection' = '{"slug": "eco", "title": "אקולוגי", "tr": {"en": {"title": "Eco"}}}', 'sf_product: the collection''s tr');
select pg_temp.check(not (pg_temp.s('paper') ? 'tr'), 'sf_product: spaces only = no tr');
select pg_temp.check((pg_temp.s('tote') - array['tr', 'updated_at']) = ((select v from t_out where step = 'after' and k = 'product tote') - 'updated_at')
                       || jsonb_build_object('collection', pg_temp.s('tote')->'collection'), 'sf_product: the rest as before (updated_at: the translation is an edit)');
select pg_temp.check((select string_agg(coalesce(e->'tr'->'en'->>'name', '-'), ',' order by n) from jsonb_array_elements(pg_temp.s('list')->'items') with ordinality x(e, n)) = 'Tote bag,-', 'a card: tr');
select pg_temp.check((select count(*) from jsonb_array_elements(pg_temp.s('list')->'items') e where e ? 'tr') = 1, 'a card without a translation: no tr');
select pg_temp.check(pg_temp.s('list eco')->'collection'->'tr' = '{"en": {"title": "Eco", "description": "Green"}}', 'sf_products: the collection''s tr');
select pg_temp.check((pg_temp.s('q tote')->>'total')::int = 1 and pg_temp.s('q tote')#>>'{items,0,slug}' = 'tote', 'the search finds a translated name (any case)');
select pg_temp.check((pg_temp.s('q ar')->>'total')::int = 1 and pg_temp.s('q ar')#>>'{items,0,slug}' = 'tote', 'the search finds an Arabic name');
select pg_temp.check((pg_temp.s('q other')->>'total')::int = 0, 'another business''s translation is never searched');
select pg_temp.check(pg_temp.s('collections')->0->'tr' = '{"en": {"title": "Eco", "description": "Green"}}', 'sf_collections: tr');
-- pages: published languages only, unless preview
select pg_temp.check(pg_temp.s('returns')->'tr' = '{"en": {"title": "Returns", "body": "14 days"}}', 'sf_page: the published language only');
select pg_temp.check(pg_temp.s('returns preview')->'tr' = '{"en": {"title": "Returns", "body": "14 days"}, "ar": {"title": "الإرجاع", "body": "١٤ يوما"}}', 'sf_page preview: every language');
select pg_temp.check(pg_temp.s('about')->'tr' = '{"en": {"title": "About", "body": "We"}, "ar": {"title": "من نحن"}}', 'sf_page: a published language with an empty body');
select pg_temp.check(pg_temp.s('draft') is null and pg_temp.s('draft preview')->'tr'->'en'->>'title' = 'Draft', 'a page not published: nothing, whatever its translations say');
-- the sitemap: the store's languages the address is translated into
select pg_temp.check((select jsonb_object_agg(e->>'slug', coalesce(e->'langs', '[]')) from jsonb_array_elements(pg_temp.s('sitemap')->'products') e) = '{"tote": ["en", "ar"], "paper": []}',
  'sitemap: a product''s languages (a name)');
select pg_temp.check((select jsonb_object_agg(e->>'slug', coalesce(e->'langs', '[]')) from jsonb_array_elements(pg_temp.s('sitemap')->'collections') e) = '{"eco": ["en"]}', 'sitemap: a collection''s languages');
select pg_temp.check((select jsonb_object_agg(e->>'slug', coalesce(e->'langs', '[]')) from jsonb_array_elements(pg_temp.s('sitemap')->'pages') e) = '{"returns": ["en"], "about": ["en"]}',
  'sitemap: a page''s languages (published, title and body)');
begin;
update public.stores set languages = '{ar}' where id = '00000000-0000-0000-0000-000000795001';
select pg_temp.check((select jsonb_agg(e->'langs' order by e->>'slug') from jsonb_array_elements(public.sf_sitemap('00000000-0000-0000-0000-000000795001')->'products') e) = '[null, ["ar"]]',
  'sitemap: only the languages the store has');
update public.stores set languages = '{}' where id = '00000000-0000-0000-0000-000000795001';
select pg_temp.check(not (public.sf_store('00000000-0000-0000-0000-000000795001') ? 'languages')
                     and not exists (select 1 from jsonb_array_elements(public.sf_sitemap('00000000-0000-0000-0000-000000795001')->'products') e where e ? 'langs'),
  'no languages: no languages key, no langs');
rollback;
-- the names for the cart / the order page
select pg_temp.check(public.sf_item_names('00000000-0000-0000-0000-000000795001', array['00000000-0000-0000-0000-000000791001', '00000000-0000-0000-0000-000000791002',
                       '00000000-0000-0000-0000-000000791009']::uuid[]) = '{"00000000-0000-0000-0000-000000791001": {"en": "Tote bag", "ar": "حقيبة"}}',
  'sf_item_names: the store''s products with a name only (never another business''s)');
select pg_temp.check(public.sf_item_names('00000000-0000-0000-0000-000000795001', null) = '{}' and public.sf_item_names(null, array['00000000-0000-0000-0000-000000791001']::uuid[]) = '{}',
  'sf_item_names: nothing asked, nothing given');

-- ---- 4. the order's language ------------------------------------------------------------------------------------------------------
select pg_temp.check(public.sf_order_lang('00000000-0000-0000-0000-000000795001', '00000000-0000-0000-0000-000000799001', 'fr') = '{"ok": false, "error": "lang"}', 'an unknown language');
begin;
update public.stores set languages = '{en}' where id = '00000000-0000-0000-0000-000000795001';
select pg_temp.check(public.sf_order_lang('00000000-0000-0000-0000-000000795001', '00000000-0000-0000-0000-000000799001', 'ar') = '{"ok": false, "error": "lang"}', 'a language the store does not have');
rollback;
select pg_temp.check(public.sf_order_lang('00000000-0000-0000-0000-000000795001', '00000000-0000-0000-0000-000000799009', 'en') = '{"ok": false, "error": "not_found"}', 'another store''s order');
select pg_temp.check(public.sf_order_lang('00000000-0000-0000-0000-000000795009', '00000000-0000-0000-0000-000000799001', 'en') = '{"ok": false, "error": "store"}', 'no such store');
select pg_temp.check(public.sf_order_lang('00000000-0000-0000-0000-000000795001', '00000000-0000-0000-0000-000000799002', 'en') = '{"ok": false, "error": "state"}', 'a paid order keeps its language');
begin;
select pg_temp.check(public.sf_order_lang('00000000-0000-0000-0000-000000795001', '00000000-0000-0000-0000-000000799001', 'he') = '{"ok": true, "lang": "he", "changed": true}', 'the default language');
select pg_temp.check((select bool_and(shopper_name is null) from public.order_lines where order_id = '00000000-0000-0000-0000-000000799001'), 'the default language: no shopper name');
rollback;
select pg_temp.check(public.sf_order_lang('00000000-0000-0000-0000-000000795001', '00000000-0000-0000-0000-000000799001', 'ar') = '{"ok": true, "lang": "ar", "changed": true}', 'Arabic, set');
select pg_temp.check((select lang = 'ar' from public.orders where id = '00000000-0000-0000-0000-000000799001'), 'the order is in Arabic');
select pg_temp.check((select string_agg(coalesce(shopper_name, '-') || '/' || name, ',' order by position) from public.order_lines where order_id = '00000000-0000-0000-0000-000000799001')
                     = 'حقيبة/שקית בד,-/שקית נייר', 'the shopper names: from the translations, the name (the invoice''s) unchanged');
select pg_temp.check(public.sf_order_lang('00000000-0000-0000-0000-000000795001', '00000000-0000-0000-0000-000000799001', 'en') = '{"ok": true, "lang": "ar", "changed": false}', 'once only');
select pg_temp.check((select lang = 'ar' from public.orders where id = '00000000-0000-0000-0000-000000799001')
                     and (select lang is null from public.orders where id = '00000000-0000-0000-0000-000000799002')
                     and (select lang is null from public.orders where id = '00000000-0000-0000-0000-000000799009'), 'no other order changed');

-- ---- 5. who may call what ------------------------------------------------------------------------------------------------------
select pg_temp.check(not has_function_privilege(r, f, 'execute') , r || ' may not run ' || f)
  from unnest(array['anon', 'authenticated']) r,
       unnest(array['public.sf_item_names(uuid, uuid[])', 'public.sf_order_lang(uuid, uuid, text)', 'public.sf_store(uuid, boolean)',
                    'public.sf_card(public.catalog_items, boolean)', 'public.sf_product(uuid, text, boolean)', 'public.sf_products(uuid, jsonb, boolean)',
                    'public.sf_collections(uuid, boolean)', 'public.sf_page(uuid, text, text, boolean)', 'public.sf_sitemap(uuid)',
                    'public.sf_opt(text, jsonb)', 'public.sf_tr(jsonb, text[])', 'public.sf_tr_published(jsonb, boolean)', 'public.sf_tr_langs(jsonb, text[], text[])']) f;
select pg_temp.check(has_function_privilege('service_role', f, 'execute'), 'the storefront runs ' || f)
  from unnest(array['public.sf_item_names(uuid, uuid[])', 'public.sf_order_lang(uuid, uuid, text)', 'public.sf_store(uuid, boolean)',
                    'public.sf_product(uuid, text, boolean)', 'public.sf_products(uuid, jsonb, boolean)', 'public.sf_collections(uuid, boolean)',
                    'public.sf_page(uuid, text, text, boolean)', 'public.sf_sitemap(uuid)']) f;
select pg_temp.check(has_function_privilege(r, f, 'execute') and not has_function_privilege('anon', f, 'execute'), r || ' runs the check ' || f)
  from unnest(array['authenticated', 'service_role']) r,
       unnest(array['public.i18n_ok(jsonb, jsonb)', 'public.store_glossary_ok(jsonb)', 'public.store_links_tr_ok(jsonb)', 'public.store_languages_ok(text[], text)']) f;
begin;
set local role service_role;
select pg_temp.check(public.sf_item_names('00000000-0000-0000-0000-000000795001', array['00000000-0000-0000-0000-000000791001']::uuid[]) ? '00000000-0000-0000-0000-000000791001'
                     and (public.sf_store('00000000-0000-0000-0000-000000795001')->'collections'->0->'tr') is not null, 'as the storefront''s role');
rollback;
