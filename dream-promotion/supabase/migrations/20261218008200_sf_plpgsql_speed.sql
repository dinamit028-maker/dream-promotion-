-- ============================================================================================================================
-- Migration 20261218008200 — a faster storefront (2.141.2): seven small SQL helpers of the site rewritten in plpgsql.
-- Run on the live database 18.12.2026.
--
-- Why: a "language sql" function that is security definer is never inlined, and Postgres plans its query again on every call.
-- The product list calls sf_card once per product (and sf_card calls sf_prices → sf_stock → stock_at / stock_ship_location,
-- sf_reserved, sf_image): measured on the live database, 44 calls of sf_card ≈ 106ms, the same function in plpgsql ≈ 29ms
-- (the same output, md5 checked). A plpgsql function keeps its plans for the session.
--
-- What changes: ONLY the language. Each function keeps its signature (argument names too), its return type, stable, security
-- definer, set search_path = public, not strict, and its grants (create or replace keeps them; the same revoke / grant said
-- again below). Each body is the same query as before, returned with "return (select …)" — no row gives null exactly as the
-- SQL function did; every query returns at most one row (a primary key, "limit 1", an aggregate or a single expression).
-- STABLE plpgsql reads the snapshot of the calling statement exactly like STABLE sql — the callers (sf_products, sf_product,
-- sf_collections, sf_cart_view_at, sf_cart_set, sf_checkout_start, sf_order_paid, sf_prices, reserved_stock, stock_move_at,
-- stock_adjust, stock_transfer_send, stock_count_lines, stock_reserved_conflict_at, serial_receive) see the same numbers.
-- No index, constraint, policy or view uses any of them (pg_depend / pg_policy / views checked) — nothing blocks the change.
-- sf_card: sf_prices was already computed once (a sub-select); now into a variable.
--
-- It replaces seven functions with the same signature — md5 of prosrc, old (compare with the live database BEFORE running)
-- → new (AFTER):
--   select p.oid::regprocedure, l.lanname, md5(replace(p.prosrc, E'\r', '')) from pg_proc p join pg_language l on l.oid = p.prolang
--    where p.proname in ('sf_card', 'sf_image', 'sf_in_collection', 'sf_stock', 'sf_reserved', 'stock_at', 'stock_ship_location')
--      and p.pronamespace = 'public'::regnamespace;
--   sf_card(catalog_items, boolean)                       of 7900  sql e5071d8d2da64d41352d07bd991785df → plpgsql f4098980eda3141d629d231c06a8498c
--   sf_image(uuid, text)                                  of 3400  sql e6b0ab596c479971f03d84611fbcc67a → plpgsql cace5becbe93959c97123a5b5a93d338
--   sf_in_collection(catalog_collections, catalog_items)  of 3400  sql 3f4086943024451b169b6fa7f03dcbaa → plpgsql c6770603d5e0edfcbd105c410472af21
--   sf_reserved(uuid, uuid)                               of 3500  sql df1c5ec8d87d77e3fb8b7587295274b8 → plpgsql 68cc63e606a7f99e88c664b3b4ed385a
--   stock_at(uuid, uuid, uuid)                            of 4700  sql 285a9570f6fd9960b07b518262c20ccd → plpgsql cbe9100cea708a2d8aeafd810cebbdd0
--   sf_stock(uuid, uuid)                                  of 4700  sql ab43dc0225727739f37d1e6eae24aa4b → plpgsql 24c1ad70305884df7c06f8b1a22da7bc
--   stock_ship_location(uuid)                             of 4700  sql a4fec69d72d4f118b7b1108c5f10b2f7 → plpgsql 42ebda166853861e711131b5007b67df
-- It stops at the top, changing nothing, when any of the seven is missing, or its text is neither the old one above nor this
-- file's (someone changed it since — look first). Running 3400 / 3500 / 4700 / 5400 / 7900 again after it brings back the SQL
-- versions (the same answers, only slower); after 3400 or 5400 run 7900 first (their sf_card is older), then this one again.
-- Tested on a local Postgres 16: tests/sql/sf-plpgsql-speed.check.sql (two businesses, variants, stock at the shipping location,
-- held / paid / expired reservations; the answers before and after the same; the file run twice). The rollback is at the end.
-- ============================================================================================================================

-- ---- 0. the seven as 3400 / 3500 / 4700 / 7900 left them (or as this file leaves them) ------------------------------------------
do $$
declare
  f record;
  cur text;
begin
  for f in select * from (values
      ('public.sf_card(public.catalog_items, boolean)', 'e5071d8d2da64d41352d07bd991785df', 'f4098980eda3141d629d231c06a8498c'),
      ('public.sf_image(uuid, text)', 'e6b0ab596c479971f03d84611fbcc67a', 'cace5becbe93959c97123a5b5a93d338'),
      ('public.sf_in_collection(public.catalog_collections, public.catalog_items)', '3f4086943024451b169b6fa7f03dcbaa', 'c6770603d5e0edfcbd105c410472af21'),
      ('public.sf_reserved(uuid, uuid)', 'df1c5ec8d87d77e3fb8b7587295274b8', '68cc63e606a7f99e88c664b3b4ed385a'),
      ('public.stock_at(uuid, uuid, uuid)', '285a9570f6fd9960b07b518262c20ccd', 'cbe9100cea708a2d8aeafd810cebbdd0'),
      ('public.sf_stock(uuid, uuid)', 'ab43dc0225727739f37d1e6eae24aa4b', '24c1ad70305884df7c06f8b1a22da7bc'),
      ('public.stock_ship_location(uuid)', 'a4fec69d72d4f118b7b1108c5f10b2f7', '42ebda166853861e711131b5007b67df')) x(sig, old_md5, new_md5)
  loop
    if to_regprocedure(f.sig) is null then
      raise exception 'Run the earlier migrations first (3400, 3500, 4700, 7900): % is missing', f.sig;
    end if;
    select md5(replace(p.prosrc, E'\r', '')) into cur from pg_proc p where p.oid = to_regprocedure(f.sig);
    if cur not in (f.old_md5, f.new_md5) then
      raise exception '% was changed after its migration (md5 %) — this file would overwrite it; check it first', f.sig, cur;
    end if;
  end loop;
end $$;

-- ---- 1. the seven, in plpgsql -------------------------------------------------------------------------------------------------
-- 4700: the location the site ships from — the store's own, else the business's main location (its id)
create or replace function public.stock_ship_location(p_business uuid) returns uuid
language plpgsql stable security definer set search_path = public as $$
begin
  return coalesce((select s.location_id from public.stores s where s.business_id = p_business limit 1), p_business);
end $$;

-- 4700: the count of an item (or one variant) at one location — the main location holds the total less the other locations
create or replace function public.stock_at(p_location uuid, p_item uuid, p_variant uuid) returns int
language plpgsql stable security definer set search_path = public as $$
begin
  return (
    select case when p_location = i.business_id then
             coalesce(case when p_variant is null then i.stock_qty
                           else (select v.stock_qty from public.catalog_variants v where v.id = p_variant and v.item_id = i.id) end, 0)
             - coalesce((select sum(s.qty) from public.stock_levels s where s.item_id = i.id and s.variant_id is not distinct from p_variant), 0)::int
           else coalesce((select s.qty from public.stock_levels s
                           where s.location_id = p_location and s.item_id = i.id and s.variant_id is not distinct from p_variant), 0) end
      from public.catalog_items i where i.id = p_item);
end $$;

-- 4700: the site's stock — at the shipping location
create or replace function public.sf_stock(p_item uuid, p_variant uuid) returns int
language plpgsql stable security definer set search_path = public as $$
begin
  return (select public.stock_at(public.stock_ship_location(i.business_id), i.id, p_variant) from public.catalog_items i where i.id = p_item);
end $$;

-- 3500: units held for the site — paid, or held and not yet expired
create or replace function public.sf_reserved(p_item uuid, p_variant uuid) returns int
language plpgsql stable security definer set search_path = public as $$
begin
  return (
    select coalesce(sum(r.qty), 0)::int from public.stock_reservations r
     where r.item_id = p_item and (p_variant is null or r.variant_id = p_variant)
       and (r.status = 'paid' or (r.status = 'held' and r.expires_at > now())));
end $$;

-- 3400: the item's first image, else its image_url when it is https
create or replace function public.sf_image(p_item uuid, p_fallback text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  return coalesce(
    (select jsonb_build_object('url', m.url, 'sizes', m.sizes, 'alt', m.alt, 'width', m.width, 'height', m.height)
       from public.catalog_media m where m.item_id = p_item order by m.position, m.created_at, m.id limit 1),
    case when p_fallback ~ '^https://' then jsonb_build_object('url', p_fallback, 'sizes', '{}'::jsonb, 'alt', '', 'width', null, 'height', null) end);
end $$;

-- 3400: is the item in the collection — a manual list, or by its tags
create or replace function public.sf_in_collection(c public.catalog_collections, i public.catalog_items) returns boolean
language plpgsql stable security definer set search_path = public as $$
begin
  return case when c.kind = 'manual' then exists (select 1 from public.catalog_collection_items ci where ci.collection_id = c.id and ci.item_id = i.id)
              else i.tags && public.sf_rule_tags(c.rules) end;
end $$;

-- 7900: a product card of the list — sf_prices once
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

-- the grants as before (create or replace keeps them; said again so a fresh database ends the same)
revoke execute on function public.sf_image(uuid, text) from public, anon, authenticated;
revoke execute on function public.sf_card(public.catalog_items, boolean) from public, anon, authenticated;
revoke execute on function public.sf_in_collection(public.catalog_collections, public.catalog_items) from public, anon, authenticated;
revoke execute on function public.sf_reserved(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.stock_ship_location(uuid), public.stock_at(uuid, uuid, uuid), public.sf_stock(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.stock_at(uuid, uuid, uuid), public.stock_ship_location(uuid) to service_role;

-- ---- rollback (by hand, only to undo it) -----------------------------------------------------------------------------------
-- Nothing to undo in the data — only the language of the seven. To bring back the SQL versions (the same answers, slower), run
-- these statements again — each one ALONE, not its whole file:
--   "create or replace function public.sf_image" and "… public.sf_in_collection" (and their revokes) of 20261005003400_commerce_store.sql
--   "create or replace function public.sf_reserved" (and its revoke) of 20261006003500_commerce_checkout.sql
--   "create or replace function public.stock_ship_location", "… public.stock_at", "… public.sf_stock" and the revoke / grant
--      after them, of 20261011004700_stock_locations.sql
--   "create or replace function public.sf_card" (and its revoke) of 20261216007900_store_languages.sql
-- (create or replace may change the language back — same signature, same return type; nothing to drop.)
