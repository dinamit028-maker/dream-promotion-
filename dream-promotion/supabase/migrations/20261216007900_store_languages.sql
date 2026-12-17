-- ============================================================================================================================
-- Migration 20261216007900 — the store in more than one language (he / en / ar), phase 1 (2.136.0): the translations of the
-- store, its products, collections, pages and menu links, and the shopper's language of an order.
-- APPLIED to the live database on 2026-12-17 (owner's approval), via the MCP — all of it except the stores.lang check swap in section 2, which the owner runs in the SQL Editor. Runs after
-- 20261212007400 (sf_store's latest text) and 20261214007700 (the orders as they are now): it stops at the top without them,
-- changing nothing.
-- Additions only and idempotent (add column if not exists, create or replace, constraints added only when missing). ONE
-- exception, decided by the owner: the inline check of stores.lang (its real name: stores_lang_check, from 20261005003400 —
-- lang in ('he', 'en')) is replaced by stores_lang_he_en_ar_check (lang in ('he', 'en', 'ar')), so Arabic may be a store's
-- default language too. The new check is added FIRST, then the old one is dropped — the column is never without a check; no row
-- changes (every store is 'he' or 'en'). On a second run the old one is already gone and the new one is there: nothing happens.
-- New columns are nullable or have a default; no existing row is changed. lock_timeout 5s — a busy table stops it, run it again.
--
--   i18n_ok(t, spec)        immutable, never raises: null, or an object whose keys are he / en / ar, each an object with only the
--                           keys of spec; spec: {"key": <max length>} (a string up to that length), "bool" (true / false) or
--                           "object" (any object — checked elsewhere). In the CHECKs below.
--   store_glossary_ok(t)    translations.<lang>.glossary: an object of up to 300 terms, each term and its translation 1–60 chars.
--   store_links_tr_ok(p)    a menu link's optional "t": {"en": "Shop", "ar": "المتجر"} — keys he / en / ar, each 1–40 chars.
--   store_languages_ok(p, lang)  stores.languages: up to 2 of he / en / ar, no repeats, no null, not the default language.
--   stores                  + languages text[] not null default '{}' (the languages besides lang — the default, unprefixed)
--                           + translations jsonb not null default '{}': {<lang>: {name ≤80, description ≤320, seo_title ≤70,
--                             address ≤200, glossary {term: translation}}}, up to 60000 bytes
--                           lang: he / en / ar (above).
--   catalog_items           + translations {<lang>: {name ≤80, description ≤5000, seo_title ≤120, seo_description ≤320}}, ≤120000
--                             bytes (the limits of catalog.ts LIMITS). The register, the documents and the money never read it.
--   catalog_collections     + translations {<lang>: {title ≤80, description ≤2000, seo_title ≤120, seo_description ≤320}}, ≤20000
--   store_pages             + translations {<lang>: {title ≤120, body ≤30000, seo_title ≤120, seo_description ≤320,
--                             published true/false}}, ≤200000 (Hebrew / Arabic are 2 bytes a letter: two full bodies fit) — a translation is shown only when the page is published AND its
--                             language's published is true (the owner's preview: every language).
--   store_menus             + store_menus_tr_check (store_links_tr_ok(items)) — sf_menu_visible passes the "t" through unchanged.
--   orders                  + lang text null (he / en / ar): the shopper's language, set once by sf_order_lang (null = the store's).
--   order_lines             + shopper_name text null (≤200): the product's name in the shopper's language (name — the invoice's —
--                             is unchanged; null = name).
-- The storefront's functions (same signatures; only NEW keys, and each new key only when there is something to put in it — a store
-- with no languages and no translations gets exactly the answer it got before):
--   sf_store        + 'languages' [..] when set; + 'translations' (the column) when not {} — while the store is not on the air,
--                     only {<lang>: {name}}; policies[i] + 'tr' {<lang>: {title}}; collections[i] + 'tr' {<lang>: {title}}
--   sf_card         + 'tr' {<lang>: {name}}                                (so every list, related products and search)
--   sf_product      + 'tr' {<lang>: {name, description, seo_title, seo_description}}; collection + 'tr' {<lang>: {title}}
--   sf_products     the search (q) also matches a translated name; collection + 'tr' {<lang>: {title, description, seo_title,
--                     seo_description}}
--   sf_collections  [i] + 'tr' {<lang>: {title, description}}
--   sf_page         + 'tr' {<lang>: {title, body, seo_title, seo_description}} — the published languages only, unless preview
--   sf_sitemap      products / collections / pages [i] + 'langs' [..] — the store's languages (stores.languages) the entity is
--                     translated into (product: name; collection: title; page: published + title + body)
--   in every 'tr' only non-empty strings; a language with nothing is left out; no 'tr' at all when nothing.
-- New, the storefront's server only (service_role):
--   sf_item_names(p_store, p_items uuid[])  → {"<item id>": {"en": "...", "ar": "..."}} — the translated names of the store's
--                                              products (the cart / order page); up to 200 ids; an item with none is left out.
--   sf_order_lang(p_store, p_order, p_lang) → {ok, lang, changed} | {ok: false, error: store|lang|not_found|state}: sets
--                                              orders.lang once, while the order is open and unpaid, and fills order_lines.
--                                              shopper_name from the products' translations; p_lang ∈ [lang, ...languages].
-- sf_cart and sf_checkout_start are NOT changed.
--
-- It replaces seven functions with the same signatures — md5 of prosrc, old (the text it replaces; compare with the live database
-- BEFORE running) → new (AFTER):
--   select p.oid::regprocedure, md5(replace(p.prosrc, E'\r', '')), md5(pg_get_functiondef(p.oid)) from pg_proc p where p.oid in (
--     'public.sf_store(uuid, boolean)'::regprocedure, 'public.sf_card(public.catalog_items, boolean)'::regprocedure,
--     'public.sf_product(uuid, text, boolean)'::regprocedure, 'public.sf_products(uuid, jsonb, boolean)'::regprocedure,
--     'public.sf_collections(uuid, boolean)'::regprocedure, 'public.sf_page(uuid, text, text, boolean)'::regprocedure,
--     'public.sf_sitemap(uuid)'::regprocedure);
--   sf_store(uuid, boolean)                    of 7400  e2368581c9e6998c72d994743afa9e03 → 4ea67f603c2d52732639fe0d81fba80a
--   sf_card(catalog_items, boolean)            of 5400  3c21e74ee62677acb420e44238a821fa → e5071d8d2da64d41352d07bd991785df
--   sf_product(uuid, text, boolean)            of 5400  cc67209103e0ea3a45d22211915e743f → b937db18d3b15ceaf5e0c905ea022eb4
--   sf_products(uuid, jsonb, boolean)          of 5400  a494e80742196e79d926a69a0704d45b → c1e0cf25b1d01a2bd49ea79a8624b10b
--   sf_collections(uuid, boolean)              of 3400  990a60080ec51ec27c5f812d6d394933 → ed1dd850d42970c2e2b4f04a7344f554
--   sf_page(uuid, text, text, boolean)         of 3800  e122cf1e359007828256a7ecafa74430 → 56ec4f4961399d9ab20537bd59bc0777
--   sf_sitemap(uuid)                           of 3400  15a5237627fb1f9e5f6d7d6416e5dbbf → 2beb2288d1d03831a3a6dcd36bd80c88
-- Running 20261005003400, 20261006003800, 20261017005400 or 20261212007400 again after it brings back the functions without the
-- translations — then run this one again (STATUS.md).
-- Tested on a local Postgres 16: tests/sql/store-languages.check.sql (rows of two businesses in place, the migration run twice).
-- The rollback is at the end.
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. after 20261212007400 and 20261214007700 --------------------------------------------------------------------------------
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'stores' and column_name = 'og_image_url')
     or to_regprocedure('public.catalog_quote_tiers_ok(jsonb)') is null
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'orders' and column_name = 'invoice_external')
     or to_regprocedure('public.sf_menu_visible(uuid, jsonb, boolean)') is null then
    raise exception 'migration 20261216007900 runs after 20261212007400 (the store''s SEO) and 20261214007700 (external invoices) — run them first; nothing was changed';
  end if;
end $$;

-- ---- 1. the checks' helpers ------------------------------------------------------------------------------------------------------
create or replace function public.i18n_ok(t jsonb, spec jsonb) returns boolean
language plpgsql immutable set search_path = public as $$
declare l text; v jsonb; k text; f jsonb; sp jsonb;
begin
  if t is null then return true; end if;
  if jsonb_typeof(t) is distinct from 'object' or jsonb_typeof(spec) is distinct from 'object' then return false; end if;
  for l, v in select e.key, e.value from jsonb_each(t) e loop
    if l not in ('he', 'en', 'ar') or jsonb_typeof(v) <> 'object' then return false; end if;
    for k, f in select e.key, e.value from jsonb_each(v) e loop
      sp := spec -> k;
      if sp is null then return false; end if;
      if jsonb_typeof(sp) = 'number' then
        if jsonb_typeof(f) <> 'string' or length(f #>> '{}') > (sp #>> '{}')::numeric then return false; end if;
      elsif sp = '"bool"'::jsonb then
        if jsonb_typeof(f) <> 'boolean' then return false; end if;
      elsif sp = '"object"'::jsonb then
        if jsonb_typeof(f) <> 'object' then return false; end if;
      else
        return false;
      end if;
    end loop;
  end loop;
  return true;
end $$;

create or replace function public.store_glossary_ok(t jsonb) returns boolean
language plpgsql immutable set search_path = public as $$
declare v jsonb; g jsonb; k text; f jsonb; n int;
begin
  if t is null then return true; end if;
  if jsonb_typeof(t) <> 'object' then return false; end if;
  for v in select e.value from jsonb_each(t) e loop
    if jsonb_typeof(v) <> 'object' or not (v ? 'glossary') then continue; end if;
    g := v -> 'glossary';
    if jsonb_typeof(g) <> 'object' then return false; end if;
    n := 0;
    for k, f in select e.key, e.value from jsonb_each(g) e loop
      n := n + 1;
      if n > 300 or length(k) not between 1 and 60 or jsonb_typeof(f) <> 'string' or length(f #>> '{}') not between 1 and 60 then
        return false;
      end if;
    end loop;
  end loop;
  return true;
end $$;

create or replace function public.store_links_tr_ok(p jsonb) returns boolean
language plpgsql immutable set search_path = public as $$
declare e jsonb; l text; f jsonb;
begin
  if p is null then return true; end if;
  if jsonb_typeof(p) <> 'array' then return false; end if;
  for e in select x.value from jsonb_array_elements(p) x loop
    if jsonb_typeof(e) <> 'object' or not (e ? 't') then continue; end if;
    if jsonb_typeof(e -> 't') <> 'object' then return false; end if;
    for l, f in select x.key, x.value from jsonb_each(e -> 't') x loop
      if l not in ('he', 'en', 'ar') or jsonb_typeof(f) <> 'string' or length(f #>> '{}') not between 1 and 40 then return false; end if;
    end loop;
  end loop;
  return true;
end $$;

create or replace function public.store_languages_ok(p text[], p_lang text) returns boolean
language sql immutable set search_path = public as $$
  select p is not null
     and coalesce(array_ndims(p), 1) = 1
     and coalesce(cardinality(p), 0) <= 2
     and array_position(p, null) is null
     and p <@ array['he', 'en', 'ar']::text[]
     and not (p_lang = any(p))
     and coalesce(cardinality(p), 0) = (select count(distinct x) from unnest(p) x)
$$;

-- in CHECKs, so whoever writes the tables runs them (they read nothing — only their arguments)
do $$
declare f text;
begin
  foreach f in array array['public.i18n_ok(jsonb, jsonb)', 'public.store_glossary_ok(jsonb)', 'public.store_links_tr_ok(jsonb)',
                           'public.store_languages_ok(text[], text)'] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end $$;

-- ---- 2. the columns and their checks ----------------------------------------------------------------------------------------------
-- stores.lang: he / en / ar — the new check first, then the old inline one (he / en) goes
do $$
declare c record;
begin
  if not exists (select 1 from pg_constraint where conname = 'stores_lang_he_en_ar_check' and conrelid = 'public.stores'::regclass) then
    alter table public.stores add constraint stores_lang_he_en_ar_check check (lang in ('he', 'en', 'ar'));
  end if;
  for c in select k.conname from pg_constraint k
            where k.conrelid = 'public.stores'::regclass and k.contype = 'c' and k.conname <> 'stores_lang_he_en_ar_check'
              and k.conkey = array[(select a.attnum from pg_attribute a where a.attrelid = 'public.stores'::regclass and a.attname = 'lang')]::int2[]
              and pg_get_constraintdef(k.oid) not like '%''ar''%' loop
    execute format('alter table public.stores drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.stores add column if not exists languages    text[] not null default '{}';
alter table public.stores add column if not exists translations jsonb  not null default '{}';
alter table public.catalog_items       add column if not exists translations jsonb not null default '{}';
alter table public.catalog_collections add column if not exists translations jsonb not null default '{}';
alter table public.store_pages         add column if not exists translations jsonb not null default '{}';
alter table public.orders      add column if not exists lang         text;
alter table public.order_lines add column if not exists shopper_name text;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'stores_languages_check' and conrelid = 'public.stores'::regclass) then
    alter table public.stores add constraint stores_languages_check check (public.store_languages_ok(languages, lang));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'stores_translations_check' and conrelid = 'public.stores'::regclass) then
    alter table public.stores add constraint stores_translations_check check (
      octet_length(translations::text) <= 60000
      and public.i18n_ok(translations, '{"name": 80, "description": 320, "seo_title": 70, "address": 200, "glossary": "object"}')
      and public.store_glossary_ok(translations));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'catalog_items_translations_check' and conrelid = 'public.catalog_items'::regclass) then
    alter table public.catalog_items add constraint catalog_items_translations_check check (
      octet_length(translations::text) <= 120000
      and public.i18n_ok(translations, '{"name": 80, "description": 5000, "seo_title": 120, "seo_description": 320}'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'catalog_collections_translations_check' and conrelid = 'public.catalog_collections'::regclass) then
    alter table public.catalog_collections add constraint catalog_collections_translations_check check (
      octet_length(translations::text) <= 20000
      and public.i18n_ok(translations, '{"title": 80, "description": 2000, "seo_title": 120, "seo_description": 320}'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'store_pages_translations_check' and conrelid = 'public.store_pages'::regclass) then
    alter table public.store_pages add constraint store_pages_translations_check check (
      octet_length(translations::text) <= 200000
      and public.i18n_ok(translations, '{"title": 120, "body": 30000, "seo_title": 120, "seo_description": 320, "published": "bool"}'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'store_menus_tr_check' and conrelid = 'public.store_menus'::regclass) then
    alter table public.store_menus add constraint store_menus_tr_check check (public.store_links_tr_ok(items));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'orders_lang_check' and conrelid = 'public.orders'::regclass) then
    alter table public.orders add constraint orders_lang_check check (lang is null or lang in ('he', 'en', 'ar'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'order_lines_shopper_name_check' and conrelid = 'public.order_lines'::regclass) then
    alter table public.order_lines add constraint order_lines_shopper_name_check check (shopper_name is null or length(shopper_name) <= 200);
  end if;
end $$;

-- ---- 3. the storefront's helpers (the functions' own — nobody else calls them) ---------------------------------------------------
-- {k: v} — or {} when v is null (a new key only when there is something to put in it)
create or replace function public.sf_opt(k text, v jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select case when v is null then '{}'::jsonb else jsonb_build_object(k, v) end
$$;

-- {<lang>: {key: text}} with only the given keys that are non-empty strings, a language with none left out; null when nothing
create or replace function public.sf_tr(t jsonb, p_keys text[]) returns jsonb
language sql immutable set search_path = public as $$
  select jsonb_object_agg(l.key, f.obj order by l.key)
    from jsonb_each(case when jsonb_typeof(t) = 'object' then t else '{}'::jsonb end) l
    cross join lateral (select jsonb_object_agg(k, l.value -> k order by k) as obj from unnest(p_keys) k
                         where jsonb_typeof(l.value) = 'object' and jsonb_typeof(l.value -> k) = 'string' and btrim(l.value ->> k) <> '') f
   where l.key in ('he', 'en', 'ar') and f.obj is not null
$$;

-- a page's translations: only the languages whose published is true — every language for the owner's preview (p_all)
create or replace function public.sf_tr_published(t jsonb, p_all boolean) returns jsonb
language sql immutable set search_path = public as $$
  select case when p_all then t else coalesce(
    (select jsonb_object_agg(l.key, l.value)
       from jsonb_each(case when jsonb_typeof(t) = 'object' then t else '{}'::jsonb end) l
      where jsonb_typeof(l.value) = 'object' and l.value -> 'published' = 'true'::jsonb), '{}'::jsonb) end
$$;

-- the languages of p_langs (in their order) in which every one of p_keys is a non-empty string; null when none
create or replace function public.sf_tr_langs(t jsonb, p_langs text[], p_keys text[]) returns jsonb
language sql immutable set search_path = public as $$
  select jsonb_agg(x.l order by x.n)
    from unnest(coalesce(p_langs, '{}'::text[])) with ordinality as x(l, n)
   where jsonb_typeof(t -> x.l) = 'object'
     and not exists (select 1 from unnest(p_keys) k
                      where jsonb_typeof(t -> x.l -> k) is distinct from 'string' or btrim(t -> x.l ->> k) = '')
$$;

do $$
declare f text;
begin
  foreach f in array array['public.sf_opt(text, jsonb)', 'public.sf_tr(jsonb, text[])', 'public.sf_tr_published(jsonb, boolean)', 'public.sf_tr_langs(jsonb, text[], text[])'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
end $$;

-- ---- 4. the storefront's functions: the same, with the translations ---------------------------------------------------------------
-- the store (7400's) + 'languages' / 'translations' when set, + 'tr' on policies and collections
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
    || case when s.translations <> '{}'::jsonb then jsonb_build_object('translations', s.translations) else '{}'::jsonb end;
end $$;
revoke execute on function public.sf_store(uuid, boolean) from public, anon, authenticated;
grant execute on function public.sf_store(uuid, boolean) to service_role;

-- a card (5400's) + 'tr' {<lang>: {name}}
create or replace function public.sf_card(i public.catalog_items, p_show_stock boolean) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('slug', i.slug, 'name', i.name, 'price', pr->'price', 'price_max', pr->'price_max',
           'compare_at', pr->'compare_at', 'in_stock', pr->'in_stock', 'stock', case when p_show_stock then pr->'stock' end,
           'image', public.sf_image(i.id, i.image_url), 'quote', public.sf_quote(i))
         || public.sf_opt('tr', public.sf_tr(i.translations, array['name']))
    from (select public.sf_prices(i) as pr) x
$$;
revoke execute on function public.sf_card(public.catalog_items, boolean) from public, anon, authenticated;

-- a product (5400's) + 'tr', and its collection + 'tr' {<lang>: {title}}
create or replace function public.sf_product(p_store uuid, p_slug text, p_preview boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.stores; i public.catalog_items; pr jsonb; col jsonb;
begin
  select * into s from public.stores where id = p_store;
  if s.id is null or (s.status <> 'published' and not p_preview) then return null; end if;
  select * into i from public.catalog_items c where c.business_id = s.business_id and c.slug = p_slug and c.publish_online and c.active;
  if i.id is null then return null; end if;
  pr := public.sf_prices(i);
  if pr->>'price' is null then return null; end if;
  select jsonb_build_object('slug', c.slug, 'title', c.title)
         || public.sf_opt('tr', public.sf_tr(c.translations, array['title'])) into col
    from public.catalog_collections c
   where c.business_id = s.business_id and c.publish_online and public.sf_in_collection(c, i)
   order by c.position, c.title limit 1;
  return jsonb_build_object(
    'id', i.id, 'slug', i.slug, 'name', i.name, 'kind', i.kind, 'description', i.description,
    'seo_title', i.seo_title, 'seo_description', i.seo_description,
    'price', pr->'price', 'price_max', pr->'price_max', 'compare_at', pr->'compare_at', 'in_stock', pr->'in_stock',
    'stock', case when s.show_stock_count then pr->'stock' end,
    'sku', i.sku, 'barcode', i.barcode, 'tags', to_jsonb(i.tags), 'manufacturer', i.manufacturer, 'country_of_origin', i.country_of_origin,
    'updated_at', i.updated_at,
    'images', coalesce(
      (select jsonb_agg(jsonb_build_object('id', m.id, 'url', m.url, 'sizes', m.sizes, 'alt', m.alt, 'width', m.width, 'height', m.height,
                                           'variant', m.variant_id) order by m.position, m.created_at, m.id)
         from public.catalog_media m where m.item_id = i.id),
      case when i.image_url ~ '^https://' then jsonb_build_array(jsonb_build_object('url', i.image_url, 'sizes', '{}'::jsonb, 'alt', '')) else '[]'::jsonb end),
    'options', case when i.has_variants then coalesce(
      (select jsonb_agg(jsonb_build_object('name', o.name, 'position', o.position, 'values', coalesce(
                 (select jsonb_agg(z.val order by array_position(o.choices, z.val) nulls last, z.val) from (
                    select distinct case o.position when 1 then v.option1 when 2 then v.option2 else v.option3 end as val
                      from public.catalog_variants v where v.item_id = i.id and v.active) z where z.val <> ''), '[]'::jsonb))
              order by o.position)
         from public.catalog_options o where o.item_id = i.id), '[]'::jsonb) else '[]'::jsonb end,
    'variants', case when i.has_variants then coalesce(
      (select jsonb_agg(jsonb_build_object(
                'id', v.id, 'options', jsonb_build_array(v.option1, v.option2, v.option3),
                'price', trim_scale(coalesce(v.online_price, i.online_price, v.price, i.price)),
                'compare_at', case when coalesce(v.compare_at_price, i.compare_at_price) > coalesce(v.online_price, i.online_price, v.price, i.price)
                                   then trim_scale(coalesce(v.compare_at_price, i.compare_at_price)) end,
                'in_stock', not i.track_stock or public.sf_stock(i.id, v.id) - public.sf_reserved(i.id, v.id) > 0,
                'stock', case when s.show_stock_count and i.track_stock then greatest(public.sf_stock(i.id, v.id) - public.sf_reserved(i.id, v.id), 0) end,
                'sku', v.sku, 'barcode', v.barcode, 'image', v.media_id) order by v.position, v.id)
         from public.catalog_variants v where v.item_id = i.id and v.active), '[]'::jsonb) else '[]'::jsonb end,
    'fields', coalesce(
      (select jsonb_agg(jsonb_build_object('label', d.label, 'value', i.custom_fields->>d.field_key, 'kind', d.kind) order by d.position, d.label)
         from public.catalog_field_defs d
        where d.business_id = s.business_id and d.show_online and coalesce(btrim(i.custom_fields->>d.field_key), '') <> ''), '[]'::jsonb),
    'collection', col,
    'related', coalesce(
      (select jsonb_agg(public.sf_card(r.x, s.show_stock_count) order by (r.x).name, (r.x).id) from (
         select x from public.catalog_items x
          where x.business_id = s.business_id and x.publish_online and x.active and x.slug is not null and x.id <> i.id
            and (x.tags && i.tags or exists (select 1 from public.catalog_collection_items a join public.catalog_collection_items b
                                              on b.collection_id = a.collection_id where a.item_id = i.id and b.item_id = x.id))
            and public.sf_prices(x)->>'price' is not null
          order by x.name, x.id limit 4) r), '[]'::jsonb),
    'can_buy', public.sf_can_buy(s),
    'quote', public.sf_quote(i))
    || public.sf_opt('tr', public.sf_tr(i.translations, array['name', 'description', 'seo_title', 'seo_description']));
end $$;

-- the list (5400's): the search also matches a translated name; the collection + 'tr'
create or replace function public.sf_products(p_store uuid, p_opts jsonb default '{}', p_preview boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s public.stores;
  col public.catalog_collections;
  col_slug text := nullif(btrim(coalesce(p_opts->>'collection', '')), '');
  q text := nullif(left(btrim(coalesce(p_opts->>'q', '')), 80), '');
  lim int := least(greatest(coalesce(public.sf_num(p_opts->>'limit')::int, 24), 1), 48);
  off int := least(coalesce(public.sf_num(p_opts->>'offset')::int, 0), 5000);
  srt text := coalesce(p_opts->>'sort', '');
  only_stock boolean := coalesce(p_opts->>'in_stock', '') in ('1', 'true');
  lo numeric := public.sf_num(p_opts->>'min_price');
  hi numeric := public.sf_num(p_opts->>'max_price');
  opts jsonb := case when jsonb_typeof(p_opts->'options') = 'object' then p_opts->'options' else '{}'::jsonb end;
  result jsonb;
begin
  select * into s from public.stores where id = p_store;
  if s.id is null or (s.status <> 'published' and not p_preview) then return null; end if;
  if col_slug is not null and col_slug <> 'all' then
    select * into col from public.catalog_collections c where c.business_id = s.business_id and c.slug = col_slug and c.publish_online;
    if col.id is null then return null; end if;
  end if;
  if srt not in ('manual', 'newest', 'price_asc', 'price_desc', 'name') then srt := coalesce(col.sort, 'newest'); end if;
  if srt = 'manual' and (col.id is null or col.kind <> 'manual') then srt := 'newest'; end if;

  with scope as (
    select i as itm, i.id, i.name, i.track_stock, i.quote_mode as quote, coalesce(i.published_at, i.created_at) as since, public.sf_prices(i) as pr,
           (select ci.position from public.catalog_collection_items ci where ci.collection_id = col.id and ci.item_id = i.id) as pos
      from public.catalog_items i
     where i.business_id = s.business_id and i.publish_online and i.active and i.slug is not null
       and (col.id is null or public.sf_in_collection(col, i))
       and (q is null or strpos(lower(i.name), lower(q)) > 0 or strpos(lower(i.description), lower(q)) > 0
            or exists (select 1 from unnest(i.tags) t where strpos(lower(t), lower(q)) > 0)
            or (i.sku <> '' and lower(i.sku) = lower(q))
            or exists (select 1 from jsonb_each(case when jsonb_typeof(i.translations) = 'object' then i.translations else '{}'::jsonb end) tl
                        where jsonb_typeof(tl.value) = 'object' and jsonb_typeof(tl.value->'name') = 'string'
                          and strpos(lower(tl.value->>'name'), lower(q)) > 0))
  ), priced as (
    select * from scope where scope.pr->>'price' is not null
  ), hit as (
    select p.* from priced p
     where (lo is null or (not p.quote and (p.pr->>'price')::numeric >= lo))
       and (hi is null or (not p.quote and (p.pr->>'price')::numeric <= hi))
       and (not only_stock or (p.pr->>'in_stock')::boolean)
       and (opts = '{}'::jsonb or exists (
             select 1 from public.catalog_variants v
              where v.item_id = p.id and v.active and (not only_stock or not p.track_stock or public.sf_stock(p.id, v.id) > 0)
                and not exists (
                  select 1 from jsonb_each(opts) f
                   where jsonb_typeof(f.value) <> 'array' or not exists (
                     select 1 from public.catalog_options o
                      where o.item_id = p.id and o.name = f.key
                        and (case o.position when 1 then v.option1 when 2 then v.option2 else v.option3 end)
                            in (select jsonb_array_elements_text(f.value))))))
  ), page as (
    select h.*, row_number() over (order by
             case when srt = 'manual' then h.pos end asc nulls last,
             case when srt = 'price_asc' and not h.quote then (h.pr->>'price')::numeric end asc nulls last,
             case when srt = 'price_desc' and not h.quote then (h.pr->>'price')::numeric end desc nulls last,
             case when srt = 'newest' then h.since end desc,
             h.name, h.id) as rn
      from hit h
  )
  select jsonb_build_object(
    'total', (select count(*) from hit),
    'sort', srt,
    'items', coalesce((select jsonb_agg(public.sf_card(pg.itm, s.show_stock_count) order by pg.rn)
                         from page pg where pg.rn > off and pg.rn <= off + lim), '[]'::jsonb),
    'facets', jsonb_build_object(
      'options', coalesce((select jsonb_object_agg(b.name, b.vals) from (
          select a.name, jsonb_agg(a.val order by a.rk, a.val) as vals from (
            select o.name, x.val, min(coalesce(array_position(o.choices, x.val), 999)) as rk
              from priced p
              join public.catalog_options o on o.item_id = p.id
              join public.catalog_variants v on v.item_id = p.id and v.active
              cross join lateral (select case o.position when 1 then v.option1 when 2 then v.option2 else v.option3 end as val) x
             where x.val <> ''
             group by o.name, x.val) a
          group by a.name) b), '{}'::jsonb),
      'price', jsonb_build_object('min', (select min((p.pr->>'price')::numeric) from priced p where not p.quote),
                                  'max', (select max((p.pr->>'price_max')::numeric) from priced p where not p.quote))),
    'collection', case when col.id is not null then jsonb_build_object('slug', col.slug, 'title', col.title, 'description', col.description,
      'image_url', col.image_url, 'seo_title', col.seo_title, 'seo_description', col.seo_description, 'updated_at', col.updated_at)
      || public.sf_opt('tr', public.sf_tr(col.translations, array['title', 'description', 'seo_title', 'seo_description'])) end)
  into result;
  return result;
end $$;

-- the published collections (3400's) + 'tr' {<lang>: {title, description}}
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
                     || public.sf_opt('tr', public.sf_tr(c.translations, array['title', 'description']))
                   order by c.position, c.title)
                     from public.catalog_collections c where c.business_id = s.business_id and c.publish_online), '[]'::jsonb);
end $$;

-- a page (3800's) + 'tr' — the languages whose translation is published (the owner's preview: every language)
create or replace function public.sf_page(p_store uuid, p_kind text, p_slug text, p_preview boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.stores;
begin
  select * into s from public.stores where id = p_store;
  if s.id is null or (s.status <> 'published' and not p_preview) then return null; end if;
  return (select jsonb_build_object('slug', g.slug, 'kind', g.kind, 'policy', g.policy, 'title', g.title, 'body', g.body,
                   'seo_title', g.seo_title, 'seo_description', g.seo_description, 'updated_at', g.updated_at)
                 || public.sf_opt('tr', public.sf_tr(public.sf_tr_published(g.translations, p_preview),
                                                                   array['title', 'body', 'seo_title', 'seo_description']))
            from public.store_pages g
           where g.store_id = s.id and (g.published or p_preview)
             and ((p_kind = 'policy' and g.kind = 'policy' and g.policy = p_slug) or (p_kind = 'page' and g.kind = 'page' and g.slug = p_slug)));
end $$;

-- the sitemap (3400's) + 'langs' per address: the store's languages it is translated into
create or replace function public.sf_sitemap(p_store uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.stores;
begin
  select * into s from public.stores where id = p_store;
  if s.id is null or s.status <> 'published' then return null; end if;
  return jsonb_build_object(
    'store', s.updated_at,
    'products', coalesce((select jsonb_agg(jsonb_build_object('slug', i.slug, 'updated_at', i.updated_at)
                                           || public.sf_opt('langs', public.sf_tr_langs(i.translations, s.languages, array['name']))
                                           order by i.slug)
                            from public.catalog_items i
                           where i.business_id = s.business_id and i.publish_online and i.active and i.slug is not null
                             and public.sf_prices(i)->>'price' is not null), '[]'::jsonb),
    'collections', coalesce((select jsonb_agg(jsonb_build_object('slug', c.slug, 'updated_at', c.updated_at)
                                              || public.sf_opt('langs', public.sf_tr_langs(c.translations, s.languages, array['title']))
                                              order by c.slug)
                               from public.catalog_collections c where c.business_id = s.business_id and c.publish_online), '[]'::jsonb),
    'pages', coalesce((select jsonb_agg(jsonb_build_object('kind', g.kind, 'slug', g.slug, 'policy', g.policy, 'updated_at', g.updated_at)
                                        || public.sf_opt('langs', public.sf_tr_langs(public.sf_tr_published(g.translations, false), s.languages,
                                                                                                    array['title', 'body']))
                                        order by g.kind, g.slug)
                         from public.store_pages g where g.store_id = s.id and g.published), '[]'::jsonb));
end $$;

-- ---- 5. new: the translated names of products (the cart, the order page) --------------------------------------------------------
create or replace function public.sf_item_names(p_store uuid, p_items uuid[]) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(i.id::text, t.names), '{}'::jsonb)
    from public.stores s
    join public.catalog_items i on i.business_id = s.business_id
    cross join lateral (select jsonb_object_agg(l.key, btrim(l.value->>'name') order by l.key) as names
                          from jsonb_each(case when jsonb_typeof(i.translations) = 'object' then i.translations else '{}'::jsonb end) l
                         where l.key in ('he', 'en', 'ar') and jsonb_typeof(l.value->'name') = 'string' and btrim(l.value->>'name') <> '') t
   where s.id = p_store and i.id = any((coalesce(p_items, '{}'::uuid[]))[1:200]) and t.names is not null
$$;

-- ---- 6. new: the shopper's language of an order (once, while it is open and unpaid) -------------------------------------------
create or replace function public.sf_order_lang(p_store uuid, p_order uuid, p_lang text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.stores; o public.orders;
begin
  select * into s from public.stores where id = p_store;
  if s.id is null then return jsonb_build_object('ok', false, 'error', 'store'); end if;
  if p_lang is null or not (p_lang = s.lang or p_lang = any(s.languages)) then return jsonb_build_object('ok', false, 'error', 'lang'); end if;
  select * into o from public.orders where id = p_order and store_id = s.id for update;
  if o.id is null then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  if o.lang is not null then return jsonb_build_object('ok', true, 'lang', o.lang, 'changed', false); end if;
  if o.payment_status <> 'pending' or o.state <> 'open' then return jsonb_build_object('ok', false, 'error', 'state'); end if;
  update public.orders set lang = p_lang where id = o.id;
  if p_lang <> s.lang then
    update public.order_lines l set shopper_name = left(btrim(i.translations->p_lang->>'name'), 200)
      from public.catalog_items i
     where l.order_id = o.id and l.item_id = i.id and i.business_id = s.business_id and l.shopper_name is null
       and jsonb_typeof(i.translations->p_lang->'name') = 'string' and btrim(i.translations->p_lang->>'name') <> '';
  end if;
  return jsonb_build_object('ok', true, 'lang', p_lang, 'changed', true);
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.sf_product(uuid, text, boolean)', 'public.sf_products(uuid, jsonb, boolean)',
                           'public.sf_collections(uuid, boolean)', 'public.sf_page(uuid, text, text, boolean)', 'public.sf_sitemap(uuid)',
                           'public.sf_item_names(uuid, uuid[])', 'public.sf_order_lang(uuid, uuid, text)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- ---- rollback (by hand, only to undo it) -------------------------------------------------------------------------------------
--   run 20261005003400's sf_collections and sf_sitemap, 20261006003800's sf_page, 20261017005400's sf_card / sf_product /
--   sf_products and 20261212007400's sf_store again (copy the "create or replace function" of each — NOT the whole 3400 file,
--   which would bring back older texts of other functions too): the answers without the translations come back;
--   drop function if exists public.sf_order_lang(uuid, uuid, text);
--   drop function if exists public.sf_item_names(uuid, uuid[]);
--   drop function if exists public.sf_tr_langs(jsonb, text[], text[]);   -- after the functions above no longer call them
--   drop function if exists public.sf_tr_published(jsonb, boolean);
--   drop function if exists public.sf_tr(jsonb, text[]);
--   drop function if exists public.sf_opt(text, jsonb);
--   alter table public.store_menus drop constraint if exists store_menus_tr_check;
--   alter table public.store_pages drop constraint if exists store_pages_translations_check;
--   alter table public.catalog_collections drop constraint if exists catalog_collections_translations_check;
--   alter table public.catalog_items drop constraint if exists catalog_items_translations_check;
--   alter table public.stores drop constraint if exists stores_translations_check;
--   alter table public.stores drop constraint if exists stores_languages_check;
--   alter table public.orders drop constraint if exists orders_lang_check;
--   alter table public.order_lines drop constraint if exists order_lines_shopper_name_check;
--   drop function if exists public.store_languages_ok(text[], text); drop function if exists public.store_links_tr_ok(jsonb);
--   drop function if exists public.store_glossary_ok(jsonb); drop function if exists public.i18n_ok(jsonb, jsonb);
--   the default language back to he / en — only when no store is 'ar' (select count(*) from public.stores where lang = 'ar'):
--   alter table public.stores add constraint stores_lang_check check (lang in ('he', 'en'));
--   alter table public.stores drop constraint if exists stores_lang_he_en_ar_check;
--   (the columns stores.languages / translations, catalog_items / catalog_collections / store_pages.translations, orders.lang
--    and order_lines.shopper_name can stay — nothing reads them without the functions; to remove them: alter table … drop column
--    if exists …, which loses every translation written)
