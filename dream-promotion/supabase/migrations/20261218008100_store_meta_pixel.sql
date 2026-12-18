-- ============================================================================================================================
-- Migration 20261218008100 — Meta Pixel per store (Facebook / Instagram ads: which ads bring the site's visitors and leads),
-- exactly like stores.ga4_id (Google Analytics 4).
-- APPLIED to the live database on 2026-12-18 (via the MCP; md5 checked). Runs after 20261216007900 (sf_store's latest text — stores.languages / translations
-- and the sf_tr helpers): it stops at the top without it, changing nothing.
-- Additions only and idempotent (add column if not exists, a check added only when missing, create or replace). No row
-- changes: the new column has a default ('' — no pixel), so every existing store reads '' and its storefront answer is the same.
-- lock_timeout 5s — a busy table stops it, run it again.
--
--   stores          + meta_pixel_id text not null default '' — '' or 10–20 digits (stores_meta_pixel_id_check).
--                     The dashboard writes it like ga4_id: authenticated has a table-wide "grant insert, update on
--                     public.stores" (3400) and the store's RLS / guard triggers list no columns — nothing else to open.
--   sf_store        the same object as 7900's, plus 'meta_pixel_id' — only on the published (or preview) answer, beside
--                   'ga4_id', and only when it is not '' (a store without a pixel gets exactly the JSON it got before;
--                   ga4_id itself is unchanged and still always there).
--
-- It replaces one function with the same signature — md5 of prosrc, old (7900's text; compare with the live database BEFORE
-- running) → new (AFTER):
--   select md5(replace(p.prosrc, E'\r', '')) from pg_proc p where p.oid = 'public.sf_store(uuid, boolean)'::regprocedure;
--   sf_store(uuid, boolean)   of 7900   4ea67f603c2d52732639fe0d81fba80a → a21415f39fe06a4424c328003bbfc158
-- Running 20261216007900 (or 7400 / 5600 / 5500 / 3800 / 3700 / 3500 / 3400) again after it brings back sf_store without
-- 'meta_pixel_id' — then run this one again.
-- Tested on a local Postgres 16: tests/sql/store-meta-pixel.check.sql (stores of two businesses in place, the file run twice).
-- The rollback is at the end.
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. after 20261216007900 --------------------------------------------------------------------------------------------------
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'stores' and column_name = 'ga4_id')
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'stores' and column_name = 'translations')
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'stores' and column_name = 'og_image_url')
     or to_regprocedure('public.sf_opt(text, jsonb)') is null
     or to_regprocedure('public.sf_tr(jsonb, text[])') is null
     or to_regprocedure('public.sf_tr_published(jsonb, boolean)') is null
     or to_regprocedure('public.sf_menu_visible(uuid, jsonb, boolean)') is null
     or to_regprocedure('public.sf_store(uuid, boolean)') is null then
    raise exception 'migration 20261218008100 runs after 20261216007900 (the store''s languages) — run it first; nothing was changed';
  end if;
end $$;

-- ---- 1. the column ---------------------------------------------------------------------------------------------------------------
alter table public.stores add column if not exists meta_pixel_id text not null default '';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'stores_meta_pixel_id_check' and conrelid = 'public.stores'::regclass) then
    alter table public.stores add constraint stores_meta_pixel_id_check check (meta_pixel_id = '' or meta_pixel_id ~ '^[0-9]{10,20}$');
  end if;
end $$;

-- ---- 2. sf_store ---------------------------------------------------------------------------------------------------------------
-- as 20261216007900_store_languages — 8100: + 'meta_pixel_id' beside 'ga4_id', only when it is not ''. Nothing else changes.
create or replace function public.sf_store(p_store uuid, p_preview boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.stores; r public.register_settings; th public.store_theme_versions; prim text; acc jsonb; seo jsonb; i18n jsonb;
begin
  select * into s from public.stores where id = p_store;
  if s.id is null then return null; end if;
  select domain into prim from public.store_domains where store_id = s.id and is_primary;
  acc := jsonb_build_object('mode', public.store_access(s),
                            'key', case when public.store_access(s) = 'password' then public.store_access_key(s) end);
  seo := jsonb_strip_nulls(jsonb_build_object('seo_title', nullif(btrim(s.seo_title), ''), 'favicon_url', nullif(s.favicon_url, ''),
                                              'og_image_url', nullif(s.og_image_url, '')));
  i18n := case when cardinality(s.languages) > 0 then jsonb_build_object('languages', to_jsonb(s.languages)) else '{}'::jsonb end;
  if s.status <> 'published' and not p_preview then
    return jsonb_build_object('id', s.id, 'status', s.status, 'name', s.name, 'lang', s.lang, 'logo_url', s.logo_url, 'primary_domain', prim,
                              'slug', s.slug, 'access', acc)
           || case when seo ? 'favicon_url' then jsonb_build_object('favicon_url', seo->'favicon_url') else '{}'::jsonb end
           || i18n
           || public.sf_opt('translations', public.sf_tr(s.translations, array['name']));
  end if;
  if p_preview then select * into th from public.store_theme_versions where store_id = s.id and status = 'draft'; end if;
  if th.id is null then select * into th from public.store_theme_versions where store_id = s.id and status = 'published'; end if;
  select * into r from public.register_settings where business_id = s.business_id;
  return jsonb_build_object(
    'id', s.id, 'status', s.status, 'name', s.name, 'template', coalesce(th.template, s.template), 'lang', s.lang,
    'currency', s.currency, 'country', s.country, 'logo_url', s.logo_url, 'description', s.description,
    'contact', jsonb_build_object('phone', s.phone, 'whatsapp', s.whatsapp, 'email', s.email, 'address', s.address),
    'ga4_id', s.ga4_id, 'gsc_code', s.gsc_code, 'show_stock_count', s.show_stock_count, 'primary_domain', prim,
    'theme', jsonb_build_object('version', th.version, 'settings', coalesce(th.settings, '{}'::jsonb)),
    'legal', case when btrim(s.legal_name) <> '' then jsonb_build_object(
      'name', btrim(s.legal_name),
      'number', s.legal_number,
      'number_kind', case when s.legal_number = '' then '' else s.legal_number_kind end,
      'address', btrim(s.legal_address),
      'country', coalesce(nullif(s.legal_country, ''), s.country))
    else jsonb_build_object(
      'name', coalesce(nullif(btrim(r.legal_name), ''), s.name),
      'number', case when coalesce(r.entity_type, '') = 'company' and coalesce(r.company_number, '') <> '' then r.company_number
                     else coalesce(nullif(r.dealer_number, ''), nullif(r.company_number, ''), '') end,
      'number_kind', case when coalesce(r.entity_type, '') = 'company' or (coalesce(r.dealer_number, '') = '' and coalesce(r.company_number, '') <> '') then 'company' else 'dealer' end,
      'address', btrim(concat_ws(', ', nullif(btrim(concat_ws(' ', nullif(r.street, ''), nullif(r.house_no, ''))), ''), nullif(r.city, ''))),
      'country', s.country) end,
    'menus', jsonb_build_object(
      'main',   public.sf_menu_visible(s.id, (select m.items from public.store_menus m where m.store_id = s.id and m.kind = 'main'), p_preview),
      'footer', public.sf_menu_visible(s.id, (select m.items from public.store_menus m where m.store_id = s.id and m.kind = 'footer'), p_preview)),
    'policies', coalesce((select jsonb_agg(jsonb_build_object('policy', g.policy, 'title', g.title)
                                           || public.sf_opt('tr', public.sf_tr(public.sf_tr_published(g.translations, p_preview), array['title']))
                                           order by g.policy)
                            from public.store_pages g where g.store_id = s.id and g.kind = 'policy' and g.published), '[]'::jsonb),
    'collections', coalesce((select jsonb_agg(jsonb_build_object('slug', c.slug, 'title', c.title, 'image_url', c.image_url)
                                              || public.sf_opt('tr', public.sf_tr(c.translations, array['title']))
                                              order by c.position, c.title)
                               from public.catalog_collections c where c.business_id = s.business_id and c.publish_online), '[]'::jsonb),
    'can_buy', public.sf_can_buy(s),
    'a11y_widget', s.a11y_widget,
    'slug', s.slug, 'access', acc) || seo || i18n
    || case when s.translations <> '{}'::jsonb then jsonb_build_object('translations', s.translations) else '{}'::jsonb end
    -- 8100: the Meta Pixel, beside ga4_id — only when set (a store without one: the same JSON as before)
    || case when s.meta_pixel_id <> '' then jsonb_build_object('meta_pixel_id', s.meta_pixel_id) else '{}'::jsonb end;
end $$;
-- the servers only, as before (create or replace keeps the grants; said again so a fresh database ends the same)
revoke execute on function public.sf_store(uuid, boolean) from public, anon, authenticated;
grant execute on function public.sf_store(uuid, boolean) to service_role;

-- ---- rollback (by hand, only to undo it) -----------------------------------------------------------------------------------
--   1. run the "create or replace function public.sf_store" of 20261216007900_store_languages.sql again (that statement and
--      its revoke / grant only — NOT the whole file): the storefront gets the object without 'meta_pixel_id'.
--   2. the column can stay (nothing reads it without the function); to remove it as well:
--        alter table public.stores drop constraint if exists stores_meta_pixel_id_check;
--        alter table public.stores drop column if exists meta_pixel_id;
--      (the dashboard must stop writing meta_pixel_id first, or its store saves fail.)
