-- A faster storefront (migration 20261218008200): seven SQL helpers of the site rewritten in plpgsql, on a real Postgres
-- (tests/sql/run.sh). Fixtures only (fictional: 050-00000NN phones, example.test emails):
--   "Shop82" owner A — a published store that ships from its branch (stock at the main location, the branch and a warehouse),
--                      showing the stock count; simple, variant, untracked, quote and unpublished items; a manual and an auto
--                      collection; reservations held (live and expired), paid, used and released.
--   "Other82" owner B — a published store with no shipping location (the main one), not showing the count; a simple item and
--                      a variant item whose units are all held.
-- 0. With rows of both businesses in place: the seven as they were (their text below, checked by md5 — 3400's sf_image /
--    sf_in_collection, 3500's sf_reserved, 4700's stock_at / sf_stock / stock_ship_location, 7900's sf_card) and after the
--    migration (the file run twice): the same answers of sf_products / sf_product / sf_collections / sf_card / sf_prices and of
--    the seven themselves, for every item, variant, location and collection — and no row changed.
-- 1. The seven are plpgsql, stable, security definer, search_path = public, not strict, with the same grants as before.
-- 2. A function changed since its migration stops the file before it changes anything.
-- The whole file runs in one transaction and is rolled back: no fixture and no function text stays for the next check files.
-- Every check raises "CHECK FAILED: …" when the database does not behave.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function pg_temp.check(ok boolean, msg text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'CHECK FAILED: %', msg; end if; end $$;
create or replace function pg_temp.md5of(f text) returns text language sql as $$
  select md5(replace(p.prosrc, E'\r', '')) from pg_proc p where p.oid = f::regprocedure
$$;

begin;
-- ---- the world --------------------------------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000820a1', 'owner-a@shop82.example.test'), ('00000000-0000-0000-0000-0000000820b1', 'owner-b@other82.example.test');
insert into public.businesses (id, name, slug) values
  ('00000000-0000-0000-0000-00000082b001', 'Shop82', 'shop-82'), ('00000000-0000-0000-0000-00000082b002', 'Other82', 'other-82');
insert into public.business_members (business_id, user_id, role, access) values
  ('00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-0000000820a1', 'owner', 'full'),
  ('00000000-0000-0000-0000-00000082b002', '00000000-0000-0000-0000-0000000820b1', 'owner', 'full');
insert into public.business_locations (id, business_id, name, kind, sort) values
  ('00000000-0000-0000-0000-00000082c001', '00000000-0000-0000-0000-00000082b001', 'סניף', 'store', 1),
  ('00000000-0000-0000-0000-00000082c002', '00000000-0000-0000-0000-00000082b001', 'מחסן', 'warehouse', 2);
insert into public.stores (id, business_id, name, phone, email, slug) values
  ('00000000-0000-0000-0000-000000825001', '00000000-0000-0000-0000-00000082b001', 'Shop82', '03-0000082', 'shop@shop82.example.test', 'shop-82'),
  ('00000000-0000-0000-0000-000000825002', '00000000-0000-0000-0000-00000082b002', 'Other82', '03-0000083', '', 'other-82');

-- items, variants, levels, media, orders and reservations — straight in (replica: no guard / fill triggers; this check reads them)
set session_replication_role = replica;
update public.stores set status = 'published', published_at = now(), show_stock_count = true, location_id = '00000000-0000-0000-0000-00000082c001'
 where id = '00000000-0000-0000-0000-000000825001';
update public.stores set status = 'published', published_at = now(), show_stock_count = false where id = '00000000-0000-0000-0000-000000825002';
insert into public.catalog_items (id, user_id, business_id, name, price, online_price, compare_at_price, kind, track_stock, stock_qty, slug,
                                  publish_online, active, has_variants, tags, description, image_url, quote_mode, quote_from, quote_min_qty,
                                  quote_tiers, translations, created_at) values
  ('00000000-0000-0000-0000-000000821001', '00000000-0000-0000-0000-0000000820a1', '00000000-0000-0000-0000-00000082b001', 'קרם', 50, null, null, 'product', true, 20, 'cream', true, true, false, '{טיפוח}', 'קרם ידיים', '', false, null, null, null, '{}', now() - interval '6 days'),
  ('00000000-0000-0000-0000-000000821002', '00000000-0000-0000-0000-0000000820a1', '00000000-0000-0000-0000-00000082b001', 'חולצה', 70, null, 90, 'product', true, 0, 'shirt', true, true, true, '{בגדים,מבצע}', 'כותנה', '', false, null, null, null, '{"en": {"name": "Shirt"}}', now() - interval '5 days'),
  ('00000000-0000-0000-0000-000000821003', '00000000-0000-0000-0000-0000000820a1', '00000000-0000-0000-0000-00000082b001', 'שקית', 100, 80, 120, 'product', false, 0, 'bag', true, true, false, '{}', '', 'https://img.example.test/bag.jpg', false, null, null, null, '{}', now() - interval '4 days'),
  ('00000000-0000-0000-0000-000000821004', '00000000-0000-0000-0000-0000000820a1', '00000000-0000-0000-0000-00000082b001', 'שלט', 300, null, null, 'product', false, 0, 'sign', true, true, false, '{}', '', '', true, 250, 10, '[{"min": 10, "price": 250}, {"min": 50, "price": 200}]', '{"en": {"name": "Sign"}}', now() - interval '3 days'),
  ('00000000-0000-0000-0000-000000821005', '00000000-0000-0000-0000-0000000820a1', '00000000-0000-0000-0000-00000082b001', 'סבון', 20, null, null, 'product', true, 0, 'soap', true, true, false, '{מבצע}', '', '', false, null, null, null, '{}', now() - interval '2 days'),
  ('00000000-0000-0000-0000-000000821006', '00000000-0000-0000-0000-0000000820a1', '00000000-0000-0000-0000-00000082b001', 'טיוטה', 10, null, null, 'product', true, 3, 'draft-82', false, true, false, '{מבצע}', '', '', false, null, null, null, '{}', now() - interval '1 days'),
  ('00000000-0000-0000-0000-000000821007', '00000000-0000-0000-0000-0000000820a1', '00000000-0000-0000-0000-00000082b001', 'כובע', 40, null, null, 'product', false, 0, 'hat', true, true, true, '{בגדים}', '', '', false, null, null, null, '{}', now() - interval '7 days'),
  ('00000000-0000-0000-0000-000000821011', '00000000-0000-0000-0000-0000000820b1', '00000000-0000-0000-0000-00000082b002', 'מסכה', 80, null, null, 'product', true, 5, 'mask', true, true, false, '{}', '', '', false, null, null, null, '{}', now() - interval '3 days'),
  ('00000000-0000-0000-0000-000000821012', '00000000-0000-0000-0000-0000000820b1', '00000000-0000-0000-0000-00000082b002', 'גרביים', 15, null, null, 'product', true, 0, 'socks', true, true, true, '{}', '', '', false, null, null, null, '{}', now() - interval '2 days');
insert into public.catalog_variants (id, item_id, business_id, option1, price, online_price, compare_at_price, stock_qty, active, position) values
  ('00000000-0000-0000-0000-000000822021', '00000000-0000-0000-0000-000000821002', '00000000-0000-0000-0000-00000082b001', 'S', null, 60, null, 10, true, 1),
  ('00000000-0000-0000-0000-000000822022', '00000000-0000-0000-0000-000000821002', '00000000-0000-0000-0000-00000082b001', 'M', 75, null, null, 4, true, 2),
  ('00000000-0000-0000-0000-000000822023', '00000000-0000-0000-0000-000000821002', '00000000-0000-0000-0000-00000082b001', 'L', 70, null, null, 9, false, 3),
  ('00000000-0000-0000-0000-000000822071', '00000000-0000-0000-0000-000000821007', '00000000-0000-0000-0000-00000082b001', 'אדום', 35, null, 50, 0, true, 1),
  ('00000000-0000-0000-0000-000000822072', '00000000-0000-0000-0000-000000821007', '00000000-0000-0000-0000-00000082b001', 'כחול', 45, null, null, 0, true, 2),
  ('00000000-0000-0000-0000-000000822121', '00000000-0000-0000-0000-000000821012', '00000000-0000-0000-0000-00000082b002', 'אחד', null, null, null, 3, true, 1);
insert into public.catalog_options (business_id, item_id, position, name, choices) values
  ('00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-000000821002', 1, 'מידה', '{S,M,L}'),
  ('00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-000000821007', 1, 'צבע', '{אדום,כחול}');
insert into public.stock_levels (business_id, location_id, item_id, variant_id, qty) values
  ('00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-00000082c001', '00000000-0000-0000-0000-000000821001', null, 7),
  ('00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-00000082c002', '00000000-0000-0000-0000-000000821001', null, 6),
  ('00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-00000082c001', '00000000-0000-0000-0000-000000821002', '00000000-0000-0000-0000-000000822021', 5),
  ('00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-00000082c002', '00000000-0000-0000-0000-000000821002', '00000000-0000-0000-0000-000000822022', 4),
  ('00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-00000082c001', '00000000-0000-0000-0000-000000821002', '00000000-0000-0000-0000-000000822023', 9),
  ('00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-00000082c001', '00000000-0000-0000-0000-000000821006', null, 3);
insert into public.catalog_media (id, business_id, item_id, path, url, sizes, width, height, alt, position, created_at) values
  ('00000000-0000-0000-0000-000000823031', '00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-000000821003', 'a/bag-2.webp', 'https://img.example.test/bag-2.webp', '{"400": "https://img.example.test/bag-2-400.webp"}', 800, 600, 'שקית מהצד', 1, now() - interval '1 day'),
  ('00000000-0000-0000-0000-000000823032', '00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-000000821003', 'a/bag-1.webp', 'https://img.example.test/bag-1.webp', '{}', null, null, '', 0, now()),
  ('00000000-0000-0000-0000-000000823021', '00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-000000821002', 'a/shirt.webp', 'https://img.example.test/shirt.webp', '{}', 500, 500, 'חולצה', 0, now());
insert into public.orders (id, business_id, store_id, number, token_hash, subtotal, total, customer_name, customer_phone, customer_email, delivery_method,
                           terms_accepted_at, provider, expires_at) values
  ('00000000-0000-0000-0000-000000824001', '00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-000000825001', 1, md5('sf-plpgsql-speed a') || md5('sf-plpgsql-speed a2'), 100, 100, 'קונה א', '0500000011', 'a@buyer.example.test', 'pickup', now(), 'mock', now() + interval '15 minutes'),
  ('00000000-0000-0000-0000-000000824002', '00000000-0000-0000-0000-00000082b002', '00000000-0000-0000-0000-000000825002', 1, md5('sf-plpgsql-speed b') || md5('sf-plpgsql-speed b2'), 100, 100, 'קונה ב', '0500000012', 'b@buyer.example.test', 'pickup', now(), 'mock', now() + interval '15 minutes');
insert into public.stock_reservations (business_id, order_id, item_id, variant_id, qty, status, expires_at) values
  -- cream: held 2 (live) + paid 1 = 3; the expired hold, used and released do not count
  ('00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-000000824001', '00000000-0000-0000-0000-000000821001', null, 2, 'held', now() + interval '15 minutes'),
  ('00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-000000824001', '00000000-0000-0000-0000-000000821001', null, 3, 'held', now() - interval '1 minute'),
  ('00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-000000824001', '00000000-0000-0000-0000-000000821001', null, 1, 'paid', now() - interval '1 hour'),
  ('00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-000000824001', '00000000-0000-0000-0000-000000821001', null, 4, 'released', now() + interval '1 hour'),
  ('00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-000000824001', '00000000-0000-0000-0000-000000821001', null, 1, 'used', now() + interval '1 hour'),
  -- shirt S: held 2 + paid 1; M: an expired hold
  ('00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-000000824001', '00000000-0000-0000-0000-000000821002', '00000000-0000-0000-0000-000000822021', 2, 'held', now() + interval '15 minutes'),
  ('00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-000000824001', '00000000-0000-0000-0000-000000821002', '00000000-0000-0000-0000-000000822021', 1, 'paid', now() - interval '1 hour'),
  ('00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-000000824001', '00000000-0000-0000-0000-000000821002', '00000000-0000-0000-0000-000000822022', 1, 'held', now() - interval '1 minute'),
  -- B: the mask — held 1 + paid 2; the socks — every unit held (and more)
  ('00000000-0000-0000-0000-00000082b002', '00000000-0000-0000-0000-000000824002', '00000000-0000-0000-0000-000000821011', null, 1, 'held', now() + interval '15 minutes'),
  ('00000000-0000-0000-0000-00000082b002', '00000000-0000-0000-0000-000000824002', '00000000-0000-0000-0000-000000821011', null, 2, 'paid', now() - interval '1 hour'),
  ('00000000-0000-0000-0000-00000082b002', '00000000-0000-0000-0000-000000824002', '00000000-0000-0000-0000-000000821012', '00000000-0000-0000-0000-000000822121', 5, 'held', now() + interval '15 minutes');
set session_replication_role = origin;
insert into public.catalog_collections (id, user_id, business_id, title, slug, kind, rules, publish_online, position) values
  ('00000000-0000-0000-0000-000000827001', '00000000-0000-0000-0000-0000000820a1', '00000000-0000-0000-0000-00000082b001', 'אקולוגי', 'eco', 'manual', '{}', true, 1),
  ('00000000-0000-0000-0000-000000827002', '00000000-0000-0000-0000-0000000820a1', '00000000-0000-0000-0000-00000082b001', 'מבצע', 'sale', 'auto', '{"tags": ["מבצע"]}', true, 2),
  ('00000000-0000-0000-0000-000000827003', '00000000-0000-0000-0000-0000000820a1', '00000000-0000-0000-0000-00000082b001', 'ריק', 'empty', 'auto', '{}', true, 3),
  ('00000000-0000-0000-0000-000000827009', '00000000-0000-0000-0000-0000000820b1', '00000000-0000-0000-0000-00000082b002', 'של אחר', 'other', 'manual', '{}', true, 1);
insert into public.catalog_collection_items (collection_id, item_id, position) values
  ('00000000-0000-0000-0000-000000827001', '00000000-0000-0000-0000-000000821003', 1),
  ('00000000-0000-0000-0000-000000827001', '00000000-0000-0000-0000-000000821001', 2),
  ('00000000-0000-0000-0000-000000827009', '00000000-0000-0000-0000-000000821011', 1);

-- the numbers the world was built for (the site sells what is at the shipping location, less what is held)
select pg_temp.check(public.sf_stock('00000000-0000-0000-0000-000000821001', null) = 7 and public.sf_reserved('00000000-0000-0000-0000-000000821001', null) = 3,
  'the world: the cream — 7 at the branch, 3 held (held + paid; expired / used / released not)');
select pg_temp.check(public.stock_at('00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-000000821001', null) = 7
  and public.stock_at('00000000-0000-0000-0000-00000082c002', '00000000-0000-0000-0000-000000821001', null) = 6, 'the world: main = 20 − 7 − 6, the warehouse 6');
select pg_temp.check(public.sf_stock('00000000-0000-0000-0000-000000821011', null) = 5 and public.sf_reserved('00000000-0000-0000-0000-000000821011', null) = 3,
  'the world: B ships from its main location');

-- ---- 0. before and after the migration: the same answers, no row changed --------------------------------------------------------
create temp table t_out (step text, k text, v jsonb);
create temp table t_rows (step text, k text, v jsonb);
create or replace function pg_temp.snap(p_step text) returns void language plpgsql as $$
declare
  a uuid := '00000000-0000-0000-0000-000000825001'; b uuid := '00000000-0000-0000-0000-000000825002';
  biz uuid[] := array['00000000-0000-0000-0000-00000082b001', '00000000-0000-0000-0000-00000082b002']::uuid[];
  nobody uuid := '00000000-0000-0000-0000-0000008200ff';
  o text; st uuid; pv boolean;
begin
  foreach st in array array[a, b] loop
    foreach pv in array array[false, true] loop
      foreach o in array array['{}', '{"collection": "eco"}', '{"collection": "sale"}', '{"collection": "empty"}', '{"collection": "other"}',
                               '{"collection": "eco", "sort": "manual"}', '{"sort": "price_asc"}', '{"sort": "price_desc", "in_stock": "1"}',
                               '{"sort": "name"}', '{"q": "חולצה"}', '{"q": "shirt"}', '{"min_price": "50", "max_price": "90"}',
                               '{"limit": "2", "offset": "1"}', '{"in_stock": "true"}', '{"options": {"מידה": ["S"]}}',
                               '{"in_stock": "1", "options": {"מידה": ["M", "L"]}}', '{"options": {"צבע": ["כחול"]}}'] loop
        insert into t_out values (p_step, 'products ' || st || ' ' || pv || ' ' || o, public.sf_products(st, o::jsonb, pv));
      end loop;
      insert into t_out values (p_step, 'collections ' || st || ' ' || pv, public.sf_collections(st, pv));
      foreach o in array array['cream', 'shirt', 'bag', 'sign', 'soap', 'draft-82', 'hat', 'mask', 'socks', 'nothing'] loop
        insert into t_out values (p_step, 'product ' || st || ' ' || pv || ' ' || o, public.sf_product(st, o, pv));
      end loop;
    end loop;
  end loop;
  insert into t_out
    select p_step, 'card ' || i.id || ' ' || sh, public.sf_card(i, sh) from public.catalog_items i, unnest(array[true, false]) sh where i.business_id = any (biz)
    union all select p_step, 'card null', public.sf_card(null, true)
    union all select p_step, 'prices ' || i.id, public.sf_prices(i) from public.catalog_items i where i.business_id = any (biz)
    union all select p_step, 'ship ' || coalesce(x::text, 'null'), to_jsonb(public.stock_ship_location(x))
      from unnest(biz || array[nobody, null]) x
    union all select p_step, 'stock ' || i.id || ' ' || coalesce(v::text, 'null'),
                     jsonb_build_array(public.sf_stock(i.id, v), public.sf_reserved(i.id, v))
      from public.catalog_items i, unnest(array[null, nobody]::uuid[] || array(select cv.id from public.catalog_variants cv where cv.business_id = any (biz))) v
     where i.business_id = any (biz)
    union all select p_step, 'stock missing', jsonb_build_array(public.sf_stock(nobody, null), public.sf_reserved(nobody, null), public.sf_stock(null, null), public.sf_reserved(null, null))
    union all select p_step, 'at ' || l || ' ' || i.id || ' ' || coalesce(v::text, 'null'), to_jsonb(public.stock_at(l, i.id, v))
      from public.catalog_items i,
           unnest(biz || array['00000000-0000-0000-0000-00000082c001', '00000000-0000-0000-0000-00000082c002', nobody]::uuid[]) l,
           unnest(array[null]::uuid[] || array(select cv.id from public.catalog_variants cv where cv.business_id = any (biz))) v
     where i.business_id = any (biz)
    union all select p_step, 'at missing', jsonb_build_array(public.stock_at(biz[1], nobody, null), public.stock_at(null, '00000000-0000-0000-0000-000000821001', null))
    union all select p_step, 'image ' || i.id || ' ' || coalesce(f, 'null'), public.sf_image(i.id, f)
      from public.catalog_items i, unnest(array[null, '', 'http://img.example.test/x.jpg', 'https://img.example.test/x.jpg']) f where i.business_id = any (biz)
    union all select p_step, 'image missing', jsonb_build_array(public.sf_image(nobody, 'https://img.example.test/y.jpg'), public.sf_image(null, null))
    union all select p_step, 'in ' || c.id || ' ' || i.id, to_jsonb(public.sf_in_collection(c, i))
      from public.catalog_collections c, public.catalog_items i where c.business_id = any (biz) and i.business_id = any (biz)
    union all select p_step, 'in null ' || i.id, to_jsonb(public.sf_in_collection(null, i)) from public.catalog_items i where i.business_id = any (biz);
  insert into t_rows
    select p_step, 'item:' || id, to_jsonb(i) from public.catalog_items i where business_id = any (biz)
    union all select p_step, 'variant:' || id, to_jsonb(v) from public.catalog_variants v where business_id = any (biz)
    union all select p_step, 'level:' || location_id || item_id || coalesce(variant_id::text, ''), to_jsonb(s) from public.stock_levels s where business_id = any (biz)
    union all select p_step, 'reservation:' || id, to_jsonb(r) from public.stock_reservations r where business_id = any (biz)
    union all select p_step, 'media:' || id, to_jsonb(m) from public.catalog_media m where business_id = any (biz)
    union all select p_step, 'store:' || id, to_jsonb(s) from public.stores s where business_id = any (biz)
    union all select p_step, 'collection:' || id, to_jsonb(c) from public.catalog_collections c where business_id = any (biz)
    union all select p_step, 'order:' || id, to_jsonb(od) from public.orders od where business_id = any (biz);
end $$;
create or replace function pg_temp.fn_meta() returns jsonb language sql as $$
  select jsonb_object_agg(p.oid::regprocedure::text, jsonb_build_array(p.provolatile, p.prosecdef, p.proconfig, p.proisstrict,
           p.proacl::text[], p.prorettype::regtype::text, p.proargnames, pg_get_function_arguments(p.oid)))
    from pg_proc p where p.pronamespace = 'public'::regnamespace
     and p.proname in ('sf_card', 'sf_image', 'sf_in_collection', 'sf_stock', 'sf_reserved', 'stock_at', 'stock_ship_location')
$$;
create temp table t_meta (step text, v jsonb);

-- (the whole file is one transaction, rolled back at the end: the next check files see the database as the migrations left it)
-- the seven as before it — their text exactly (the md5 below): 3400 / 3500 / 4700 / 7900
create or replace function public.stock_ship_location(p_business uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce((select s.location_id from public.stores s where s.business_id = p_business limit 1), p_business)
$$;
create or replace function public.stock_at(p_location uuid, p_item uuid, p_variant uuid) returns int
language sql stable security definer set search_path = public as $$
  select case when p_location = i.business_id then
           coalesce(case when p_variant is null then i.stock_qty
                         else (select v.stock_qty from public.catalog_variants v where v.id = p_variant and v.item_id = i.id) end, 0)
           - coalesce((select sum(s.qty) from public.stock_levels s where s.item_id = i.id and s.variant_id is not distinct from p_variant), 0)::int
         else coalesce((select s.qty from public.stock_levels s
                         where s.location_id = p_location and s.item_id = i.id and s.variant_id is not distinct from p_variant), 0) end
    from public.catalog_items i where i.id = p_item
$$;
create or replace function public.sf_stock(p_item uuid, p_variant uuid) returns int
language sql stable security definer set search_path = public as $$
  select public.stock_at(public.stock_ship_location(i.business_id), i.id, p_variant) from public.catalog_items i where i.id = p_item
$$;
create or replace function public.sf_reserved(p_item uuid, p_variant uuid) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(sum(r.qty), 0)::int from public.stock_reservations r
   where r.item_id = p_item and (p_variant is null or r.variant_id = p_variant)
     and (r.status = 'paid' or (r.status = 'held' and r.expires_at > now()))
$$;
create or replace function public.sf_image(p_item uuid, p_fallback text) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select jsonb_build_object('url', m.url, 'sizes', m.sizes, 'alt', m.alt, 'width', m.width, 'height', m.height)
       from public.catalog_media m where m.item_id = p_item order by m.position, m.created_at, m.id limit 1),
    case when p_fallback ~ '^https://' then jsonb_build_object('url', p_fallback, 'sizes', '{}'::jsonb, 'alt', '', 'width', null, 'height', null) end)
$$;
create or replace function public.sf_in_collection(c public.catalog_collections, i public.catalog_items) returns boolean
language sql stable security definer set search_path = public as $$
  select case when c.kind = 'manual' then exists (select 1 from public.catalog_collection_items ci where ci.collection_id = c.id and ci.item_id = i.id)
              else i.tags && public.sf_rule_tags(c.rules) end
$$;
create or replace function public.sf_card(i public.catalog_items, p_show_stock boolean) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('slug', i.slug, 'name', i.name, 'price', pr->'price', 'price_max', pr->'price_max',
           'compare_at', pr->'compare_at', 'in_stock', pr->'in_stock', 'stock', case when p_show_stock then pr->'stock' end,
           'image', public.sf_image(i.id, i.image_url), 'quote', public.sf_quote(i))
         || public.sf_opt('tr', public.sf_tr(i.translations, array['name']))
    from (select public.sf_prices(i) as pr) x
$$;
select pg_temp.check(pg_temp.md5of('public.sf_card(public.catalog_items, boolean)') = 'e5071d8d2da64d41352d07bd991785df', 'before: sf_card is 7900''s');
select pg_temp.check(pg_temp.md5of('public.sf_image(uuid, text)') = 'e6b0ab596c479971f03d84611fbcc67a', 'before: sf_image is 3400''s');
select pg_temp.check(pg_temp.md5of('public.sf_in_collection(public.catalog_collections, public.catalog_items)') = '3f4086943024451b169b6fa7f03dcbaa', 'before: sf_in_collection is 3400''s');
select pg_temp.check(pg_temp.md5of('public.sf_reserved(uuid, uuid)') = 'df1c5ec8d87d77e3fb8b7587295274b8', 'before: sf_reserved is 3500''s');
select pg_temp.check(pg_temp.md5of('public.stock_at(uuid, uuid, uuid)') = '285a9570f6fd9960b07b518262c20ccd', 'before: stock_at is 4700''s');
select pg_temp.check(pg_temp.md5of('public.sf_stock(uuid, uuid)') = 'ab43dc0225727739f37d1e6eae24aa4b', 'before: sf_stock is 4700''s');
select pg_temp.check(pg_temp.md5of('public.stock_ship_location(uuid)') = 'a4fec69d72d4f118b7b1108c5f10b2f7', 'before: stock_ship_location is 4700''s');
select pg_temp.check((select count(*) = 7 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prolang = (select oid from pg_language where lanname = 'sql')
                       and p.proname in ('sf_card', 'sf_image', 'sf_in_collection', 'sf_stock', 'sf_reserved', 'stock_at', 'stock_ship_location')), 'before: the seven are sql');
insert into t_meta select 'before', pg_temp.fn_meta();
select pg_temp.snap('before');

\ir ../../supabase/migrations/20261218008200_sf_plpgsql_speed.sql
\ir ../../supabase/migrations/20261218008200_sf_plpgsql_speed.sql
select pg_temp.snap('after');
insert into t_meta select 'after', pg_temp.fn_meta();


-- ---- 1. what changed: only the language ---------------------------------------------------------------------------------------
select pg_temp.check(pg_temp.md5of('public.sf_card(public.catalog_items, boolean)') = 'f4098980eda3141d629d231c06a8498c', 'after: sf_card is 8200''s');
select pg_temp.check(pg_temp.md5of('public.sf_image(uuid, text)') = 'cace5becbe93959c97123a5b5a93d338', 'after: sf_image is 8200''s');
select pg_temp.check(pg_temp.md5of('public.sf_in_collection(public.catalog_collections, public.catalog_items)') = 'c6770603d5e0edfcbd105c410472af21', 'after: sf_in_collection is 8200''s');
select pg_temp.check(pg_temp.md5of('public.sf_reserved(uuid, uuid)') = '68cc63e606a7f99e88c664b3b4ed385a', 'after: sf_reserved is 8200''s');
select pg_temp.check(pg_temp.md5of('public.stock_at(uuid, uuid, uuid)') = 'cbe9100cea708a2d8aeafd810cebbdd0', 'after: stock_at is 8200''s');
select pg_temp.check(pg_temp.md5of('public.sf_stock(uuid, uuid)') = '24c1ad70305884df7c06f8b1a22da7bc', 'after: sf_stock is 8200''s');
select pg_temp.check(pg_temp.md5of('public.stock_ship_location(uuid)') = '42ebda166853861e711131b5007b67df', 'after: stock_ship_location is 8200''s');
select pg_temp.check((select count(*) = 7 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prolang = (select oid from pg_language where lanname = 'plpgsql')
                       and p.proname in ('sf_card', 'sf_image', 'sf_in_collection', 'sf_stock', 'sf_reserved', 'stock_at', 'stock_ship_location')), 'after: the seven are plpgsql');
select pg_temp.check((select count(*) = 7 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.provolatile = 's' and p.prosecdef
                       and p.proconfig = array['search_path=public'] and not p.proisstrict
                       and p.proname in ('sf_card', 'sf_image', 'sf_in_collection', 'sf_stock', 'sf_reserved', 'stock_at', 'stock_ship_location')),
  'after: stable, security definer, search_path = public, not strict');
select pg_temp.check((select v from t_meta where step = 'before') = (select v from t_meta where step = 'after'),
  'the same signatures, argument names, return types, volatility, security, settings and grants');
select pg_temp.check(not has_function_privilege('anon', 'public.sf_card(public.catalog_items, boolean)', 'execute')
  and not has_function_privilege('authenticated', 'public.sf_stock(uuid, uuid)', 'execute')
  and not has_function_privilege('anon', 'public.stock_at(uuid, uuid, uuid)', 'execute')
  and has_function_privilege('service_role', 'public.stock_at(uuid, uuid, uuid)', 'execute')
  and has_function_privilege('service_role', 'public.stock_ship_location(uuid)', 'execute'), 'the grants: servers only, as before');

-- ---- 0 (cont.). the same answers, no row changed ---------------------------------------------------------------------------------
select pg_temp.check((select count(*) from t_out where step = 'before') > 600 and (select count(*) from t_rows where step = 'before') >= 40, 'the snapshot has the answers and the rows');
select pg_temp.check((select count(*) from t_out where step = 'before') = (select count(*) from t_out where step = 'after'), 'as many answers before and after');
select pg_temp.check(not exists (
  (select k, v from t_out where step = 'before' except select k, v from t_out where step = 'after')
  union all (select k, v from t_out where step = 'after' except select k, v from t_out where step = 'before')),
  'the site''s answers are the same before and after: ' || coalesce((select string_agg(distinct a.k, ', ') from t_out a join t_out b on a.k = b.k and a.step = 'before' and b.step = 'after' and a.v is distinct from b.v), ''));
select pg_temp.check(not exists (
  (select k, v from t_rows where step = 'before' except select k, v from t_rows where step = 'after')
  union all (select k, v from t_rows where step = 'after' except select k, v from t_rows where step = 'before')),
  'no row changed: ' || coalesce((select string_agg(distinct a.k, ', ') from t_rows a join t_rows b on a.k = b.k and a.step = 'before' and b.step = 'after' and a.v is distinct from b.v), ''));
-- the snapshot saw what it was built for (so "the same" is not "the same nothing")
select pg_temp.check((select v->'items' from t_out where step = 'after' and k = 'products 00000000-0000-0000-0000-000000825001 false {}') is not null
  and (select jsonb_array_length(v->'items') from t_out where step = 'after' and k = 'products 00000000-0000-0000-0000-000000825001 false {}') = 6,
  'A''s list: the six published items (not the draft)');
select pg_temp.check((select v from t_out where step = 'after' and k = 'card 00000000-0000-0000-0000-000000821001 true')
  @> '{"slug": "cream", "price": 50, "in_stock": true, "stock": 4}', 'the cream''s card: 7 at the branch − 3 held = 4');
select pg_temp.check((select v from t_out where step = 'after' and k = 'card 00000000-0000-0000-0000-000000821001 false')->'stock' = 'null', 'no count when the store hides it');
select pg_temp.check((select v from t_out where step = 'after' and k = 'card 00000000-0000-0000-0000-000000821002 true')
  @> '{"price": 60, "price_max": 75, "stock": 2, "tr": {"en": {"name": "Shirt"}}}', 'the shirt: S 60 (5 − 3 held), M 75 (0 at the branch), L inactive');
select pg_temp.check((select v from t_out where step = 'after' and k = 'card 00000000-0000-0000-0000-000000821003 true')
  @> '{"price": 80, "compare_at": 120, "in_stock": true, "image": {"url": "https://img.example.test/bag-1.webp"}}', 'the bag: the first picture');
select pg_temp.check((select v from t_out where step = 'after' and k = 'card 00000000-0000-0000-0000-000000821004 true')->'quote' @> '{"from": 250, "min": 10}'
  and (select v from t_out where step = 'after' and k = 'card 00000000-0000-0000-0000-000000821004 true')->'image' = 'null', 'the sign: a quote, no https picture');
select pg_temp.check((select v from t_out where step = 'after' and k = 'card 00000000-0000-0000-0000-000000821012 true') @> '{"in_stock": false, "stock": 0}', 'B''s socks: every unit held');
select pg_temp.check((select v from t_out where step = 'after' and k = 'card 00000000-0000-0000-0000-000000821011 true') @> '{"in_stock": true, "stock": 2}', 'B''s mask: 5 − 3 held');
select pg_temp.check((select v from t_out where step = 'after' and k = 'card null') = (select v from t_out where step = 'before' and k = 'card null'), 'a null item: as before');
select pg_temp.check((select jsonb_array_length(v->'items') from t_out where step = 'after' and k = 'products 00000000-0000-0000-0000-000000825001 false {"collection": "sale"}') = 2,
  'the auto collection: the shirt and the soap (not the draft)');
select pg_temp.check((select v from t_out where step = 'after' and k = 'stock 00000000-0000-0000-0000-000000821002 00000000-0000-0000-0000-000000822021') = '[5, 3]', 'S: 5 at the branch, 3 held');

-- ---- 2. a function changed since its migration: the file stops before it changes anything -----------------------------------------
\set mig `cat supabase/migrations/20261218008200_sf_plpgsql_speed.sql`
savepoint changed;
select set_config('dp.mig', :'mig', true);
create or replace function public.sf_reserved(p_item uuid, p_variant uuid) returns int
language sql stable security definer set search_path = public as $$ select 0 $$;
create or replace function public.stock_ship_location(p_business uuid) returns uuid
language sql stable security definer set search_path = public as $$ select p_business $$;  -- someone's change, after 4700
do $$ begin
  execute current_setting('dp.mig');
  raise exception 'CHECK FAILED: the file ran over a changed function';
exception when others then
  if sqlerrm like 'CHECK FAILED%' then raise; end if;
  if sqlerrm not like '%was changed after its migration%' then raise exception 'CHECK FAILED: the wrong stop: %', sqlerrm; end if;
end $$;
select pg_temp.check(pg_temp.md5of('public.stock_ship_location(uuid)') = md5(' select p_business '), 'the changed function is left as it was');
select pg_temp.check((select l.lanname = 'sql' from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = 'public.sf_reserved(uuid, uuid)'::regprocedure),
  'nothing before it was changed either (the stop is at the top)');
rollback to savepoint changed;
select pg_temp.check(pg_temp.md5of('public.stock_ship_location(uuid)') = '42ebda166853861e711131b5007b67df', 'after the test: 8200''s again');
rollback;
