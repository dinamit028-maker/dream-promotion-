-- ============================================================================================================================
-- Migration 20261221008800 — the second picture of a product card (2.146): on the site's lists, the card shows the product's
-- second picture when the mouse is over it. Applied to the live database on 21.12.2026.
--
-- What it does: sf_card(i catalog_items, p_show_stock boolean) also returns the key "image2" — the item's SECOND row of
-- catalog_media in the order of sf_image (position, created_at, id; offset 1), in the same shape (url, sizes, alt, width,
-- height). No second picture (no media, one media row, or only image_url) → the key is not there at all (sf_opt, like "tr"):
-- every card without a second picture is exactly today's card, bit for bit.
-- A new helper, sf_image2(p_item uuid) → jsonb (plpgsql, stable, security definer, search_path = public, not strict; execute
-- for the servers only — like sf_image).
--
-- It replaces sf_card of 20261218008200_sf_plpgsql_speed.sql (the same signature, argument names, plpgsql, stable, security
-- definer, set search_path = public, grants). md5 of prosrc — md5(replace(prosrc, E'\r', '')):
--   select p.oid::regprocedure, md5(replace(p.prosrc, E'\r', '')) from pg_proc p
--    where p.proname in ('sf_card', 'sf_image2') and p.pronamespace = 'public'::regnamespace;
--   sf_card(catalog_items, boolean)  of 8200  f4098980eda3141d629d231c06a8498c → 8800 8e49b640b2583e55c37c9cf0704b829a
--   sf_image2(uuid)                  new                                      →      1527784f0130f39327c47cab2e2f5dd8
-- It stops at the top, changing nothing, when sf_card is missing or its text is neither 8200's nor this file's, when sf_image /
-- sf_prices / sf_quote / sf_opt / sf_tr are missing, or when sf_image2 exists with a text other than this file's.
-- Running 7900 or 8200 again after it brings back the card without "image2" — then run this file (8800) again.
-- No table, column, index, policy or row touched. Safe to run twice.
-- Run it as ONE script (SQL Editor, or the MCP — neither of the two words the MCP stops on is in this file).
-- Tested on a local Postgres 16: tests/sql/sf-card-second-image.check.sql (rows of two businesses in place: no picture,
-- image_url only, one, two and three pictures, position and created_at ties; the cards before and after; the file run twice —
-- no row changes). The rollback is at the end.
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. sf_card as 8200 left it (or as this file leaves it) -------------------------------------------------------------------
do $$
declare
  cur text;
  s text;
begin
  foreach s in array array['public.sf_image(uuid, text)', 'public.sf_prices(public.catalog_items)', 'public.sf_quote(public.catalog_items)',
                           'public.sf_opt(text, jsonb)', 'public.sf_tr(jsonb, text[])', 'public.sf_card(public.catalog_items, boolean)'] loop
    if to_regprocedure(s) is null then
      raise exception 'Run the earlier migrations first (7900, 8200): % is missing. Nothing was changed', s;
    end if;
  end loop;
  select md5(replace(p.prosrc, E'\r', '')) into cur from pg_proc p where p.oid = to_regprocedure('public.sf_card(public.catalog_items, boolean)');
  if cur not in ('f4098980eda3141d629d231c06a8498c', '8e49b640b2583e55c37c9cf0704b829a') then
    raise exception 'public.sf_card(public.catalog_items, boolean) was changed after 20261218008200 (md5 %) — this file would overwrite it; check it first. Nothing was changed', cur;
  end if;
  if to_regprocedure('public.sf_image2(uuid)') is not null then
    select md5(replace(p.prosrc, E'\r', '')) into cur from pg_proc p where p.oid = to_regprocedure('public.sf_image2(uuid)');
    if cur <> '1527784f0130f39327c47cab2e2f5dd8' then
      raise exception 'public.sf_image2(uuid) exists with another text (md5 %) — check it first. Nothing was changed', cur;
    end if;
  end if;
end $$;

-- ---- 1. the item's second picture ----------------------------------------------------------------------------------------------
-- the second row of catalog_media, in sf_image's order; null when there is none (image_url is never a second picture)
create or replace function public.sf_image2(p_item uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  return (select jsonb_build_object('url', m.url, 'sizes', m.sizes, 'alt', m.alt, 'width', m.width, 'height', m.height)
            from public.catalog_media m where m.item_id = p_item order by m.position, m.created_at, m.id offset 1 limit 1);
end $$;

-- ---- 2. the card: 8200's, and "image2" only when there is a second picture -------------------------------------------------
create or replace function public.sf_card(i public.catalog_items, p_show_stock boolean) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare pr jsonb;
begin
  pr := public.sf_prices(i);
  return jsonb_build_object('slug', i.slug, 'name', i.name, 'price', pr->'price', 'price_max', pr->'price_max',
           'compare_at', pr->'compare_at', 'in_stock', pr->'in_stock', 'stock', case when p_show_stock then pr->'stock' end,
           'image', public.sf_image(i.id, i.image_url), 'quote', public.sf_quote(i))
         || public.sf_opt('tr', public.sf_tr(i.translations, array['name']))
         || public.sf_opt('image2', public.sf_image2(i.id));
end $$;

-- the grants as 8200's (create or replace keeps sf_card's; the new helper gets the same)
revoke execute on function public.sf_image2(uuid) from public, anon, authenticated;
revoke execute on function public.sf_card(public.catalog_items, boolean) from public, anon, authenticated;

-- ---- rollback (by hand, only to undo it) -----------------------------------------------------------------------------------
-- Nothing to undo in the data. To bring back the card without "image2", run again ONLY the statement
-- "create or replace function public.sf_card" (and its revoke) of 20261218008200_sf_plpgsql_speed.sql — sf_card is then
-- f4098980eda3141d629d231c06a8498c again. sf_image2 may stay (nothing calls it then; no one but the servers may run it).
