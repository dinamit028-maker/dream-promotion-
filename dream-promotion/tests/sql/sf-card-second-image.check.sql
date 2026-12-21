-- The second picture of a product card (migration 20261221008800), on a real Postgres (tests/sql/run.sh).
-- Fixtures only (fictional: 03-00000NN phones, example.test emails and pictures):
--   "Shop88" owner A — a published store showing the stock count: an item with no picture at all, one with image_url only
--                      (https), one with one picture, one with three pictures (positions 0, 1, 1 — the tie by created_at),
--                      a variant item with two pictures and an unpublished item with two pictures.
--   "Other88" owner B — a published store not showing the count: an item with two pictures (position tie, created_at tie → id)
--                      and an item with one picture.
-- 0. With rows of both businesses in place: sf_card as 8200 left it (its text below, checked by md5) and after the migration
--    (the file run twice): every card without a second picture is the same, bit for bit (no "image2" key); a card with one
--    gets "image2" — the second row in sf_image's order, in sf_image's shape — and the rest of it is the same; the same for
--    sf_products' lists; no row changed.
-- 1. sf_card and sf_image2 are plpgsql, stable, security definer, search_path = public, not strict; the same signature,
--    argument names and grants as 8200's sf_card; anon / authenticated may not run them.
-- 2. sf_card or sf_image2 changed since: the file stops before it changes anything.
-- The whole file runs in one transaction and is rolled back. Every check raises "CHECK FAILED: …" when the database does not behave.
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
  ('00000000-0000-0000-0000-0000000880a1', 'owner-a@shop88.example.test'), ('00000000-0000-0000-0000-0000000880b1', 'owner-b@other88.example.test');
insert into public.businesses (id, name, slug) values
  ('00000000-0000-0000-0000-00000088b001', 'Shop88', 'shop-88'), ('00000000-0000-0000-0000-00000088b002', 'Other88', 'other-88');
insert into public.business_members (business_id, user_id, role, access) values
  ('00000000-0000-0000-0000-00000088b001', '00000000-0000-0000-0000-0000000880a1', 'owner', 'full'),
  ('00000000-0000-0000-0000-00000088b002', '00000000-0000-0000-0000-0000000880b1', 'owner', 'full');
insert into public.stores (id, business_id, name, phone, email, slug) values
  ('00000000-0000-0000-0000-000000885001', '00000000-0000-0000-0000-00000088b001', 'Shop88', '03-0000088', 'shop@shop88.example.test', 'shop-88'),
  ('00000000-0000-0000-0000-000000885002', '00000000-0000-0000-0000-00000088b002', 'Other88', '03-0000089', '', 'other-88');

set session_replication_role = replica;
update public.stores set status = 'published', published_at = now(), show_stock_count = true where id = '00000000-0000-0000-0000-000000885001';
update public.stores set status = 'published', published_at = now(), show_stock_count = false where id = '00000000-0000-0000-0000-000000885002';
insert into public.catalog_items (id, user_id, business_id, name, price, online_price, compare_at_price, kind, track_stock, stock_qty, slug,
                                  publish_online, active, has_variants, tags, description, image_url, quote_mode, quote_from, quote_min_qty,
                                  quote_tiers, translations, created_at) values
  -- A
  ('00000000-0000-0000-0000-000000881001', '00000000-0000-0000-0000-0000000880a1', '00000000-0000-0000-0000-00000088b001', 'בלי תמונה', 10, null, null, 'product', true, 5, 'none', true, true, false, '{}', '', '', false, null, null, null, '{}', now() - interval '6 days'),
  ('00000000-0000-0000-0000-000000881002', '00000000-0000-0000-0000-0000000880a1', '00000000-0000-0000-0000-00000088b001', 'קישור בלבד', 20, null, 30, 'product', false, 0, 'url-only', true, true, false, '{}', '', 'https://img.example.test/url-only.jpg', false, null, null, null, '{"en": {"name": "Url only"}}', now() - interval '5 days'),
  ('00000000-0000-0000-0000-000000881003', '00000000-0000-0000-0000-0000000880a1', '00000000-0000-0000-0000-00000088b001', 'תמונה אחת', 30, null, null, 'product', true, 2, 'one', true, true, false, '{}', '', 'https://img.example.test/one-old.jpg', false, null, null, null, '{}', now() - interval '4 days'),
  ('00000000-0000-0000-0000-000000881004', '00000000-0000-0000-0000-0000000880a1', '00000000-0000-0000-0000-00000088b001', 'שלוש', 40, 35, 50, 'product', true, 7, 'three', true, true, false, '{}', '', '', false, null, null, null, '{"en": {"name": "Three"}}', now() - interval '3 days'),
  ('00000000-0000-0000-0000-000000881005', '00000000-0000-0000-0000-0000000880a1', '00000000-0000-0000-0000-00000088b001', 'חולצה', 70, null, null, 'product', true, 0, 'shirt-88', true, true, true, '{}', '', '', false, null, null, null, '{}', now() - interval '2 days'),
  ('00000000-0000-0000-0000-000000881006', '00000000-0000-0000-0000-0000000880a1', '00000000-0000-0000-0000-00000088b001', 'טיוטה', 15, null, null, 'product', true, 3, 'draft-88', false, true, false, '{}', '', '', false, null, null, null, '{}', now() - interval '1 days'),
  -- B
  ('00000000-0000-0000-0000-000000881011', '00000000-0000-0000-0000-0000000880b1', '00000000-0000-0000-0000-00000088b002', 'שתיים', 60, null, null, 'product', true, 4, 'two', true, true, false, '{}', '', '', false, null, null, null, '{}', now() - interval '3 days'),
  ('00000000-0000-0000-0000-000000881012', '00000000-0000-0000-0000-0000000880b1', '00000000-0000-0000-0000-00000088b002', 'אחת ב', 25, null, null, 'product', false, 0, 'one-b', true, true, false, '{}', '', '', false, null, null, null, '{}', now() - interval '2 days');
insert into public.catalog_variants (id, item_id, business_id, option1, price, online_price, compare_at_price, stock_qty, active, position) values
  ('00000000-0000-0000-0000-000000882051', '00000000-0000-0000-0000-000000881005', '00000000-0000-0000-0000-00000088b001', 'S', 60, null, null, 3, true, 1),
  ('00000000-0000-0000-0000-000000882052', '00000000-0000-0000-0000-000000881005', '00000000-0000-0000-0000-00000088b001', 'M', 75, null, null, 1, true, 2);
insert into public.catalog_media (id, business_id, item_id, path, url, sizes, width, height, alt, position, created_at) values
  -- one: a single picture
  ('00000000-0000-0000-0000-000000883031', '00000000-0000-0000-0000-00000088b001', '00000000-0000-0000-0000-000000881003', 'a/one.webp', 'https://img.example.test/one.webp', '{}', 300, 300, 'אחת', 0, now()),
  -- three: position 0 is first; the two at position 1 — the older (created_at) is second, whatever the ids say
  ('00000000-0000-0000-0000-000000883043', '00000000-0000-0000-0000-00000088b001', '00000000-0000-0000-0000-000000881004', 'a/three-c.webp', 'https://img.example.test/three-c.webp', '{}', null, null, '', 1, now()),
  ('00000000-0000-0000-0000-000000883049', '00000000-0000-0000-0000-00000088b001', '00000000-0000-0000-0000-000000881004', 'a/three-b.webp', 'https://img.example.test/three-b.webp', '{"400": "https://img.example.test/three-b-400.webp", "800": "https://img.example.test/three-b-800.webp"}', 800, 1000, 'מהצד', 1, now() - interval '1 hour'),
  ('00000000-0000-0000-0000-000000883048', '00000000-0000-0000-0000-00000088b001', '00000000-0000-0000-0000-000000881004', 'a/three-a.webp', 'https://img.example.test/three-a.webp', '{"400": "https://img.example.test/three-a-400.webp"}', 800, 1000, 'מלפנים', 0, now()),
  -- the shirt (variants): two
  ('00000000-0000-0000-0000-000000883051', '00000000-0000-0000-0000-00000088b001', '00000000-0000-0000-0000-000000881005', 'a/shirt-1.webp', 'https://img.example.test/shirt-1.webp', '{}', 500, 500, 'חולצה', 0, now()),
  ('00000000-0000-0000-0000-000000883052', '00000000-0000-0000-0000-00000088b001', '00000000-0000-0000-0000-000000881005', 'a/shirt-2.webp', 'https://img.example.test/shirt-2.webp', '{}', 500, 500, 'גב', 1, now()),
  -- the draft: two (not in the list, but its card)
  ('00000000-0000-0000-0000-000000883061', '00000000-0000-0000-0000-00000088b001', '00000000-0000-0000-0000-000000881006', 'a/draft-1.webp', 'https://img.example.test/draft-1.webp', '{}', null, null, '', 0, now()),
  ('00000000-0000-0000-0000-000000883062', '00000000-0000-0000-0000-00000088b001', '00000000-0000-0000-0000-000000881006', 'a/draft-2.webp', 'https://img.example.test/draft-2.webp', '{}', null, null, '', 5, now()),
  -- B two: the same position and created_at — the id decides (…112 before …113)
  ('00000000-0000-0000-0000-000000883113', '00000000-0000-0000-0000-00000088b002', '00000000-0000-0000-0000-000000881011', 'b/two-y.webp', 'https://img.example.test/two-y.webp', '{}', 640, 480, 'ב', 2, '2026-12-01 10:00:00+00'),
  ('00000000-0000-0000-0000-000000883112', '00000000-0000-0000-0000-00000088b002', '00000000-0000-0000-0000-000000881011', 'b/two-x.webp', 'https://img.example.test/two-x.webp', '{}', 640, 480, 'א', 2, '2026-12-01 10:00:00+00'),
  -- B one
  ('00000000-0000-0000-0000-000000883121', '00000000-0000-0000-0000-00000088b002', '00000000-0000-0000-0000-000000881012', 'b/one.webp', 'https://img.example.test/b-one.webp', '{}', null, null, '', 0, now());
set session_replication_role = origin;

-- ---- 0. before and after the migration --------------------------------------------------------------------------------------
create temp table t_out (step text, k text, v jsonb);
create temp table t_rows (step text, k text, v jsonb);
create or replace function pg_temp.snap(p_step text) returns void language plpgsql as $$
declare
  biz uuid[] := array['00000000-0000-0000-0000-00000088b001', '00000000-0000-0000-0000-00000088b002']::uuid[];
  st uuid; pv boolean; o text;
begin
  insert into t_out
    select p_step, 'card ' || i.slug || ' ' || sh, public.sf_card(i, sh) from public.catalog_items i, unnest(array[true, false]) sh where i.business_id = any (biz)
    union all select p_step, 'card null', public.sf_card(null, true);
  foreach st in array array['00000000-0000-0000-0000-000000885001', '00000000-0000-0000-0000-000000885002']::uuid[] loop
    foreach pv in array array[false, true] loop
      foreach o in array array['{}', '{"sort": "price_asc"}', '{"limit": "2", "offset": "1"}'] loop
        insert into t_out values (p_step, 'products ' || st || ' ' || pv || ' ' || o, public.sf_products(st, o::jsonb, pv));
      end loop;
    end loop;
  end loop;
  insert into t_rows
    select p_step, 'item:' || id, to_jsonb(i) from public.catalog_items i where business_id = any (biz)
    union all select p_step, 'variant:' || id, to_jsonb(v) from public.catalog_variants v where business_id = any (biz)
    union all select p_step, 'media:' || id, to_jsonb(m) from public.catalog_media m where business_id = any (biz)
    union all select p_step, 'store:' || id, to_jsonb(s) from public.stores s where business_id = any (biz);
end $$;
create or replace function pg_temp.fn_meta(f text) returns jsonb language sql as $$
  select jsonb_build_array(l.lanname, p.provolatile, p.prosecdef, p.proconfig, p.proisstrict, p.proacl::text[],
                           p.prorettype::regtype::text, p.proargnames, pg_get_function_arguments(p.oid))
    from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = f::regprocedure
$$;
create temp table t_meta (step text, v jsonb);

-- sf_card as 8200 left it — its text exactly (the md5 below). The migrations of run.sh already ran 8800: put 8200's back.
create or replace function public.sf_card(i public.catalog_items, p_show_stock boolean) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare pr jsonb;
begin
  pr := public.sf_prices(i);
  return jsonb_build_object('slug', i.slug, 'name', i.name, 'price', pr->'price', 'price_max', pr->'price_max',
           'compare_at', pr->'compare_at', 'in_stock', pr->'in_stock', 'stock', case when p_show_stock then pr->'stock' end,
           'image', public.sf_image(i.id, i.image_url), 'quote', public.sf_quote(i))
         || public.sf_opt('tr', public.sf_tr(i.translations, array['name']));
end $$;
select pg_temp.check(pg_temp.md5of('public.sf_card(public.catalog_items, boolean)') = 'f4098980eda3141d629d231c06a8498c', 'before: sf_card is 8200''s');
insert into t_meta select 'before', pg_temp.fn_meta('public.sf_card(public.catalog_items, boolean)');
select pg_temp.snap('before');
select pg_temp.check(not exists (select 1 from t_out where step = 'before' and k like 'card %' and v ? 'image2'), 'before: no card has image2');

\ir ../../supabase/migrations/20261221008800_sf_card_second_image.sql
\ir ../../supabase/migrations/20261221008800_sf_card_second_image.sql
select pg_temp.snap('after');
insert into t_meta select 'after', pg_temp.fn_meta('public.sf_card(public.catalog_items, boolean)');

-- ---- 1. the functions ---------------------------------------------------------------------------------------------------------
select pg_temp.check(pg_temp.md5of('public.sf_card(public.catalog_items, boolean)') = '8e49b640b2583e55c37c9cf0704b829a', 'after: sf_card is 8800''s');
select pg_temp.check(pg_temp.md5of('public.sf_image2(uuid)') = '1527784f0130f39327c47cab2e2f5dd8', 'after: sf_image2 is 8800''s');
select pg_temp.check((select v from t_meta where step = 'before') = (select v from t_meta where step = 'after'),
  'sf_card: the same language, signature, argument names, return type, volatility, security, settings and grants');
select pg_temp.check((select l.lanname = 'plpgsql' and p.provolatile = 's' and p.prosecdef and p.proconfig = array['search_path=public'] and not p.proisstrict
                        and p.prorettype = 'jsonb'::regtype and p.proargnames = array['p_item']
                        from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = 'public.sf_image2(uuid)'::regprocedure),
  'sf_image2: plpgsql, stable, security definer, search_path = public, not strict, jsonb, (p_item)');
select pg_temp.check(not has_function_privilege('anon', 'public.sf_card(public.catalog_items, boolean)', 'execute')
  and not has_function_privilege('authenticated', 'public.sf_card(public.catalog_items, boolean)', 'execute')
  and not has_function_privilege('anon', 'public.sf_image2(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.sf_image2(uuid)', 'execute')
  and (select p.proacl is not distinct from q.proacl from pg_proc p, pg_proc q
        where p.oid = 'public.sf_image2(uuid)'::regprocedure and q.oid = 'public.sf_image(uuid, text)'::regprocedure),
  'the grants: servers only; sf_image2 like sf_image');
select pg_temp.check(public.sf_image2(null) is null and public.sf_image2('00000000-0000-0000-0000-0000008800ff') is null, 'sf_image2: nothing → null');

-- ---- 0 (cont.). the cards --------------------------------------------------------------------------------------------------------
select pg_temp.check((select count(*) from t_out where step = 'before') = 29 and (select count(*) from t_out where step = 'after') = 29
  and (select count(*) from t_rows where step = 'before') = 23, 'the snapshot has every card, list and row');
-- no second picture: bit for bit the same (none, url-only, one, B's one-b, the null item)
select pg_temp.check(not exists (
  select 1 from t_out a join t_out b on b.k = a.k and b.step = 'after'
   where a.step = 'before' and a.k like 'card %'
     and split_part(a.k, ' ', 2) not in ('three', 'shirt-88', 'draft-88', 'two')
     and a.v::text is distinct from b.v::text),
  'a card without a second picture is the same, bit for bit: ' || coalesce((select string_agg(a.k, ', ') from t_out a join t_out b on b.k = a.k and b.step = 'after'
   where a.step = 'before' and a.k like 'card %' and split_part(a.k, ' ', 2) not in ('three', 'shirt-88', 'draft-88', 'two') and a.v::text is distinct from b.v::text), ''));
select pg_temp.check((select count(*) from t_out where step = 'after' and k like 'card %' and v ? 'image2') = 8, 'image2 on 4 items × 2 only');
-- with one: the rest of the card is the same
select pg_temp.check(not exists (
  select 1 from t_out a join t_out b on b.k = a.k and b.step = 'after'
   where a.step = 'before' and a.k like 'card %' and (b.v - 'image2') is distinct from a.v),
  'the rest of every card is the same');
select pg_temp.check((select v->'image2' from t_out where step = 'after' and k = 'card three true')
  = '{"url": "https://img.example.test/three-b.webp", "sizes": {"400": "https://img.example.test/three-b-400.webp", "800": "https://img.example.test/three-b-800.webp"}, "alt": "מהצד", "width": 800, "height": 1000}'::jsonb,
  'three: the second is position 1, the older one (created_at), with its sizes, alt, width and height');
select pg_temp.check((select v->'image'->>'url' from t_out where step = 'after' and k = 'card three true') = 'https://img.example.test/three-a.webp', 'three: the first stays the first');
select pg_temp.check((select v->'image2' from t_out where step = 'after' and k = 'card three false') = (select v->'image2' from t_out where step = 'after' and k = 'card three true'),
  'image2 does not depend on the count');
select pg_temp.check((select v->'image2' from t_out where step = 'after' and k = 'card shirt-88 true')
  = '{"url": "https://img.example.test/shirt-2.webp", "sizes": {}, "alt": "גב", "width": 500, "height": 500}'::jsonb, 'the variant item: its second picture');
select pg_temp.check((select v->'image2' from t_out where step = 'after' and k = 'card draft-88 true')
  = '{"url": "https://img.example.test/draft-2.webp", "sizes": {}, "alt": "", "width": null, "height": null}'::jsonb, 'nulls kept as null (like sf_image)');
select pg_temp.check((select v->'image2'->>'url' from t_out where step = 'after' and k = 'card two false') = 'https://img.example.test/two-y.webp'
  and (select v->'image'->>'url' from t_out where step = 'after' and k = 'card two false') = 'https://img.example.test/two-x.webp', 'B: a full tie — by id');
select pg_temp.check(not ((select v from t_out where step = 'after' and k = 'card url-only true') ? 'image2')
  and (select v->'image'->>'url' from t_out where step = 'after' and k = 'card url-only true') = 'https://img.example.test/url-only.jpg',
  'image_url only: image as before, no image2');
select pg_temp.check(not ((select v from t_out where step = 'after' and k = 'card one true') ? 'image2')
  and not ((select v from t_out where step = 'after' and k = 'card one-b false') ? 'image2')
  and not ((select v from t_out where step = 'after' and k = 'card none true') ? 'image2'), 'one picture or none: no image2');
-- the image key of each card is sf_image's, and image2 is sf_image2's
select pg_temp.check(not exists (select 1 from public.catalog_items i, unnest(array[true, false]) sh
                                  where i.business_id in ('00000000-0000-0000-0000-00000088b001', '00000000-0000-0000-0000-00000088b002')
                                    and (public.sf_card(i, sh)->'image2' is distinct from public.sf_image2(i.id)
                                         or public.sf_card(i, sh)->'image' is distinct from coalesce(public.sf_image(i.id, i.image_url), 'null'::jsonb))), 'the card reads sf_image / sf_image2');
-- the lists: each item is its card (image2 only where it is)
select pg_temp.check(not exists (
  select 1 from t_out a join t_out b on b.k = a.k and b.step = 'after'
   where a.step = 'before' and a.k like 'products %'
     and ((select coalesce(jsonb_agg(x - 'image2' order by n), '[]') from jsonb_array_elements(b.v->'items') with ordinality e(x, n))
            is distinct from (a.v->'items')
          or (b.v - 'items') is distinct from (a.v - 'items'))),
  'the lists: the same, but image2');
select pg_temp.check((select count(*) from t_out, jsonb_array_elements(v->'items') x where step = 'after' and k = 'products 00000000-0000-0000-0000-000000885001 false {}' and x ? 'image2') = 2
  and (select jsonb_array_length(v->'items') from t_out where step = 'after' and k = 'products 00000000-0000-0000-0000-000000885001 false {}') = 5,
  'A''s list: five published items, two with image2 (the draft not listed)');
select pg_temp.check(not exists (
  (select k, v from t_rows where step = 'before' except select k, v from t_rows where step = 'after')
  union all (select k, v from t_rows where step = 'after' except select k, v from t_rows where step = 'before')), 'no row changed');

-- ---- 2. changed since: the file stops before it changes anything -------------------------------------------------------------
\set mig `cat supabase/migrations/20261221008800_sf_card_second_image.sql`
select set_config('dp.mig', :'mig', true);
savepoint changed;
create or replace function public.sf_card(i public.catalog_items, p_show_stock boolean) returns jsonb
language plpgsql stable security definer set search_path = public as $$ begin return '{}'::jsonb; end $$;  -- someone's change
create or replace function public.sf_image2(p_item uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$ begin return null; end $$;
do $$ begin
  execute current_setting('dp.mig');
  raise exception 'CHECK FAILED: the file ran over a changed sf_card';
exception when others then
  if sqlerrm like 'CHECK FAILED%' then raise; end if;
  if sqlerrm not like '%sf_card%was changed after 20261218008200%' then raise exception 'CHECK FAILED: the wrong stop: %', sqlerrm; end if;
end $$;
select pg_temp.check(pg_temp.md5of('public.sf_image2(uuid)') = md5(' begin return null; end '), 'nothing changed (sf_image2 left as it was)');
rollback to savepoint changed;
savepoint changed2;
create or replace function public.sf_image2(p_item uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$ begin return null; end $$;  -- someone else's sf_image2
do $$ begin
  execute current_setting('dp.mig');
  raise exception 'CHECK FAILED: the file ran over another sf_image2';
exception when others then
  if sqlerrm like 'CHECK FAILED%' then raise; end if;
  if sqlerrm not like '%sf_image2(uuid) exists with another text%' then raise exception 'CHECK FAILED: the wrong stop: %', sqlerrm; end if;
end $$;
select pg_temp.check(pg_temp.md5of('public.sf_image2(uuid)') = md5(' begin return null; end '), 'the other sf_image2 is left as it was');
rollback to savepoint changed2;
-- from 8200's sf_card (as on the live database today) it runs; from 7900's it stops
savepoint from7900;
create or replace function public.sf_card(i public.catalog_items, p_show_stock boolean) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('slug', i.slug, 'name', i.name, 'price', pr->'price', 'price_max', pr->'price_max',
           'compare_at', pr->'compare_at', 'in_stock', pr->'in_stock', 'stock', case when p_show_stock then pr->'stock' end,
           'image', public.sf_image(i.id, i.image_url), 'quote', public.sf_quote(i))
         || public.sf_opt('tr', public.sf_tr(i.translations, array['name']))
    from (select public.sf_prices(i) as pr) x
$$;
select pg_temp.check(pg_temp.md5of('public.sf_card(public.catalog_items, boolean)') = 'e5071d8d2da64d41352d07bd991785df', '7900''s sf_card');
do $$ begin
  execute current_setting('dp.mig');
  raise exception 'CHECK FAILED: the file ran over 7900''s sf_card';
exception when others then
  if sqlerrm like 'CHECK FAILED%' then raise; end if;
  if sqlerrm not like '%was changed after 20261218008200%' then raise exception 'CHECK FAILED: the wrong stop: %', sqlerrm; end if;
end $$;
rollback to savepoint from7900;
select pg_temp.check(pg_temp.md5of('public.sf_card(public.catalog_items, boolean)') = '8e49b640b2583e55c37c9cf0704b829a', 'after the test: 8800''s again');
rollback;
