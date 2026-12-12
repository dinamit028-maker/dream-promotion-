-- ============================================================================================================================
-- Migration 20261212007400 — the store's home-page SEO, tab icon and share image; price tiers of a product sold by a quote; the
-- country of a request from the site.
-- Prepared only: NOT applied to the live database (needs the owner's explicit approval; the SQL Editor). Runs after 20261017005600
-- (the accessibility menu — sf_store's latest text) and 20261017005400 (quote mode — sf_quote, site_requests, sf_lead_request): it
-- stops at the top without them, changing nothing. Additions only and idempotent: no drop and no delete statement (the words are
-- in the rollback notes at the end only). New columns are nullable or have a default; no existing row is changed.
--
--   stores            + seo_title (the home page's <title>, up to 70 characters), favicon_url (the tab icon), og_image_url (the
--                        default share image) — nullable; an address is https:// and up to 500 characters, as logo_url. Written by
--                        the dashboard as every other column of stores (the table's own policies — nothing new for the browser).
--                        The contact email of the store is the existing stores.email (no new column).
--   sf_store          + 'seo_title', 'favicon_url', 'og_image_url' — each only when set (a store that sets none gets exactly the
--                        answer it got before); 'favicon_url' also while the store is not on the air (the password / "soon" page).
--   catalog_items     + quote_tiers (jsonb, nullable): the price tiers of a product sold by a quote — an array of up to 10
--                        {"min": whole number ≥ 1, "price": number ≥ 0, up to 2 decimals}, min strictly increasing, no other key;
--                        checked by catalog_quote_tiers_ok() (immutable) in catalog_items_quote_tiers_check. Shown only, as
--                        quote_from: never converted, never charged. Written by the dashboard as the other quote_* columns.
--   sf_quote          + 'tiers' [{min, price}] — only when the product has tiers (a product without them: the same object as
--                        before). sf_card and sf_product (the site's list and product) carry it through sf_quote, unchanged.
--   site_requests     + country (text, default '', up to 60 characters).
--   sf_lead_request   + p_details.country (optional; spaces trimmed and collapsed; longer than 60 → error 'details', field
--                        'country'): kept on the request and written into the note of the contact ("מדינה: …"), as qty / topic.
--
-- It replaces three functions with the same signatures — md5 of prosrc, old (the live text it replaces) → new. BEFORE running,
-- compare the old one with the live database; AFTER, the new one:
--   select p.oid::regprocedure, md5(replace(p.prosrc, E'\r', '')) from pg_proc p where p.oid in (
--     'public.sf_store(uuid, boolean)'::regprocedure, 'public.sf_quote(public.catalog_items)'::regprocedure,
--     'public.sf_lead_request(uuid, uuid, text, uuid, jsonb, jsonb, boolean)'::regprocedure);
--   sf_store(uuid, boolean)                                    of 5600   47dafc0db62b82969f3391b20695ae06 → e2368581c9e6998c72d994743afa9e03
--   sf_quote(catalog_items)                                    of 5400   0fe82a2d5588dc34495b5c486cbe4e39 → dd2e76927ff75b700796be0c19648181
--   sf_lead_request(uuid, uuid, text, uuid, jsonb, jsonb, boolean)  of 5400   225e31896b1edca3720639d6cc6ebb7d → 14f36aeb89061b17218e8ed893cc0851
--   catalog_quote_tiers_ok(jsonb)                              new                                       → 57d2821b95c8715555ba81770d4812d2
-- Running 20261017005600 again after it brings back sf_store without the three fields, and 20261017005400 again brings back
-- sf_quote without tiers and sf_lead_request without the country — then run this one again.
-- Tested on a local Postgres: tests/sql/store-seo-quote-tiers.check.sql. RUN IT AS ONE SCRIPT IN THE SQL EDITOR.
-- The rollback is at the end.
-- ============================================================================================================================
set lock_timeout = '5s';

-- ---- 0. after 20261017005600 and 20261017005400 --------------------------------------------------------------------------------
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'stores' and column_name = 'a11y_widget')
     or to_regprocedure('public.sf_quote(public.catalog_items)') is null or to_regclass('public.site_requests') is null
     or to_regprocedure('public.sf_lead_request(uuid, uuid, text, uuid, jsonb, jsonb, boolean)') is null then
    raise exception 'migration 20261212007400 runs after 20261017005600 (the accessibility menu) and 20261017005400 (quote mode) — run them first; nothing was changed';
  end if;
end $$;

-- ---- 1. the store's home page: SEO title, tab icon, share image ----------------------------------------------------------------
alter table public.stores add column if not exists seo_title    text;
alter table public.stores add column if not exists favicon_url  text;
alter table public.stores add column if not exists og_image_url text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'stores_seo_check' and conrelid = 'public.stores'::regclass) then
    alter table public.stores add constraint stores_seo_check check (
      (seo_title is null or length(seo_title) <= 70)
      and (favicon_url is null or favicon_url = '' or (favicon_url ~ '^https://' and length(favicon_url) <= 500))
      and (og_image_url is null or og_image_url = '' or (og_image_url ~ '^https://' and length(og_image_url) <= 500)));
  end if;
end $$;

-- the store (5600's, unchanged) + the three fields, each only when set
create or replace function public.sf_store(p_store uuid, p_preview boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.stores; r public.register_settings; th public.store_theme_versions; prim text; acc jsonb; seo jsonb;
begin
  select * into s from public.stores where id = p_store;
  if s.id is null then return null; end if;
  select domain into prim from public.store_domains where store_id = s.id and is_primary;
  acc := jsonb_build_object('mode', public.store_access(s),
                            'key', case when public.store_access(s) = 'password' then public.store_access_key(s) end);
  seo := jsonb_strip_nulls(jsonb_build_object('seo_title', nullif(btrim(s.seo_title), ''), 'favicon_url', nullif(s.favicon_url, ''),
                                              'og_image_url', nullif(s.og_image_url, '')));
  if s.status <> 'published' and not p_preview then
    return jsonb_build_object('id', s.id, 'status', s.status, 'name', s.name, 'lang', s.lang, 'logo_url', s.logo_url, 'primary_domain', prim,
                              'slug', s.slug, 'access', acc)
           || case when seo ? 'favicon_url' then jsonb_build_object('favicon_url', seo->'favicon_url') else '{}'::jsonb end;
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
    'policies', coalesce((select jsonb_agg(jsonb_build_object('policy', g.policy, 'title', g.title) order by g.policy)
                            from public.store_pages g where g.store_id = s.id and g.kind = 'policy' and g.published), '[]'::jsonb),
    'collections', coalesce((select jsonb_agg(jsonb_build_object('slug', c.slug, 'title', c.title, 'image_url', c.image_url) order by c.position, c.title)
                               from public.catalog_collections c where c.business_id = s.business_id and c.publish_online), '[]'::jsonb),
    'can_buy', public.sf_can_buy(s),
    'a11y_widget', s.a11y_widget,
    'slug', s.slug, 'access', acc) || seo;
end $$;
revoke execute on function public.sf_store(uuid, boolean) from public, anon, authenticated;
grant execute on function public.sf_store(uuid, boolean) to service_role;

-- ---- 2. price tiers of a product sold by a quote ------------------------------------------------------------------------------
-- null, or an array of up to 10 {"min": whole ≥ 1 (≤ 10,000,000), "price": ≥ 0 (≤ 10,000,000, up to 2 decimals)}, min strictly
-- increasing, no other key ([] = no tiers). Never raises: a value it cannot read is false.
create or replace function public.catalog_quote_tiers_ok(t jsonb) returns boolean
language plpgsql immutable set search_path = public as $$
declare e jsonb; prev numeric := 0; m numeric; p numeric;
begin
  if t is null then return true; end if;
  if jsonb_typeof(t) <> 'array' or jsonb_array_length(t) > 10 then return false; end if;
  for e in select x.v from jsonb_array_elements(t) with ordinality as x(v, n) order by x.n loop
    if jsonb_typeof(e) <> 'object' or jsonb_typeof(e->'min') is distinct from 'number' or jsonb_typeof(e->'price') is distinct from 'number'
       or exists (select 1 from jsonb_object_keys(e) k where k not in ('min', 'price')) then
      return false;
    end if;
    m := (e->>'min')::numeric;
    p := (e->>'price')::numeric;
    if m <> trunc(m) or m < 1 or m > 10000000 or m <= prev then return false; end if;
    if p < 0 or p > 10000000 or p <> round(p, 2) then return false; end if;
    prev := m;
  end loop;
  return true;
end $$;
-- in a CHECK, so whoever writes catalog_items runs it (it reads nothing — only its argument)
revoke execute on function public.catalog_quote_tiers_ok(jsonb) from public, anon;
grant execute on function public.catalog_quote_tiers_ok(jsonb) to authenticated, service_role;

alter table public.catalog_items add column if not exists quote_tiers jsonb;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'catalog_items_quote_tiers_check' and conrelid = 'public.catalog_items'::regclass) then
    alter table public.catalog_items add constraint catalog_items_quote_tiers_check check (public.catalog_quote_tiers_ok(quote_tiers));
  end if;
end $$;

-- as 20261017005400_quote_mode, + 'tiers' only when the product has tiers (sf_card and sf_product read it through this)
create or replace function public.sf_quote(i public.catalog_items) returns jsonb
language sql immutable set search_path = public as $$
  select case when i.quote_mode then
    jsonb_build_object('from', trim_scale(i.quote_from), 'currency', i.quote_currency, 'min', i.quote_min_qty)
    || case when jsonb_typeof(i.quote_tiers) = 'array' and jsonb_array_length(i.quote_tiers) > 0 then jsonb_build_object('tiers',
         (select jsonb_agg(jsonb_build_object('min', (x.v->>'min')::numeric::int, 'price', trim_scale((x.v->>'price')::numeric)) order by x.n)
            from jsonb_array_elements(i.quote_tiers) with ordinality as x(v, n)))
       else '{}'::jsonb end
  end
$$;
revoke execute on function public.sf_quote(public.catalog_items) from public, anon, authenticated;

-- ---- 3. the country of a request from the site ----------------------------------------------------------------------------------
alter table public.site_requests add column if not exists country text not null default '';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'site_requests_country_check' and conrelid = 'public.site_requests'::regclass) then
    alter table public.site_requests add constraint site_requests_country_check check (length(country) <= 60);
  end if;
end $$;

-- as 20261017005400_quote_mode, + p_details.country (kept on the request and written into the contact's note, as qty / topic)
create or replace function public.sf_lead_request(p_store uuid, p_request uuid, p_kind text, p_item uuid, p_customer jsonb,
                                                  p_details jsonb, p_preview boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s public.stores; i public.catalog_items; r public.site_requests; who uuid; found uuid; fresh boolean := false; pk text;
  fields text[] := '{}'; body text; tags text[];
  nm text := btrim(regexp_replace(coalesce(p_customer->>'name', ''), '\s+', ' ', 'g'));
  ph text := regexp_replace(coalesce(p_customer->>'phone', ''), '[^0-9+]', '', 'g');
  em text := lower(btrim(coalesce(p_customer->>'email', '')));
  qty_text text := btrim(coalesce(p_details->>'qty', ''));
  qty int;
  topic text := btrim(regexp_replace(coalesce(p_details->>'topic', ''), '\s+', ' ', 'g'));
  country text := btrim(regexp_replace(coalesce(p_details->>'country', ''), '\s+', ' ', 'g'));
  notes text := btrim(coalesce(p_details->>'notes', ''));
  model text := btrim(coalesce(p_details->>'model', ''));
  page text := btrim(coalesce(p_details->>'page', ''));
  is_preview boolean;
begin
  select * into s from public.stores where id = p_store;
  if s.id is null or (s.status <> 'published' and not p_preview) then return jsonb_build_object('ok', false, 'error', 'store'); end if;
  is_preview := s.status <> 'published';
  if p_request is null or coalesce(p_kind, '') not in ('quote', 'contact') then return jsonb_build_object('ok', false, 'error', 'bad_request'); end if;
  select * into r from public.site_requests where id = p_request;
  if r.id is not null then
    if r.store_id <> s.id then return jsonb_build_object('ok', false, 'error', 'bad_request'); end if;
    return jsonb_build_object('ok', true, 'request', r.id, 'already', true);
  end if;

  -- the details, as the checkout checks them
  if length(nm) not between 2 and 80 then fields := array_append(fields, 'name'); end if;
  if ph ~ '^\+?972[0-9]{8,9}$' then ph := regexp_replace(ph, '^\+?972', '0'); end if;   -- +972 50… → 050…
  if ph !~ '^0[0-9]{8,9}$' and ph !~ '^\+[0-9]{9,15}$' then fields := array_append(fields, 'phone'); end if;
  if em <> '' and (length(em) > 120 or em !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$') then fields := array_append(fields, 'email'); end if;
  if qty_text <> '' then
    if qty_text ~ '^[0-9]{1,8}$' and qty_text::int between 1 and 10000000 then qty := qty_text::int; else fields := array_append(fields, 'qty'); end if;
  end if;
  if length(topic) > 60 then fields := array_append(fields, 'topic'); end if;
  if length(country) > 60 then fields := array_append(fields, 'country'); end if;
  if length(notes) > 1000 then fields := array_append(fields, 'notes'); end if;
  if model <> '' and model !~ '^[A-Za-z0-9א-ת][A-Za-z0-9א-ת ._/-]{0,79}$' then fields := array_append(fields, 'model'); end if;
  if cardinality(fields) > 0 then return jsonb_build_object('ok', false, 'error', 'details', 'fields', to_jsonb(fields)); end if;
  if length(page) > 300 or page !~ '^/[^[:space:]]*$' then page := ''; end if;

  -- a request of a product: one sold by a quote, shown on this store
  if p_kind = 'quote' then
    select * into i from public.catalog_items c
     where c.id = p_item and c.business_id = s.business_id and c.publish_online and c.active and c.slug is not null and c.quote_mode;
    if i.id is null then return jsonb_build_object('ok', false, 'error', 'item'); end if;
    model := left(coalesce(nullif(btrim(i.sku), ''), i.slug), 80);
  end if;

  who := public.commerce_owner(s.business_id);
  if who is null then return jsonb_build_object('ok', false, 'error', 'store'); end if;
  perform pg_advisory_xact_lock(hashtextextended('dp-lead:' || s.business_id::text, 0));
  -- the same request once more, now that this is the only writer of the business
  select * into r from public.site_requests where id = p_request;
  if r.id is not null then return jsonb_build_object('ok', true, 'request', r.id, 'already', true); end if;
  -- the same person asked many times within minutes: a guard, not a gate (the storefront also counts per shopper)
  if (select count(*) from public.site_requests x
       where x.store_id = s.id and public.phone_key(x.phone) = public.phone_key(ph) and x.created_at > now() - interval '10 minutes') >= 5 then
    return jsonb_build_object('ok', false, 'error', 'too_many');
  end if;

  body := concat_ws(E'\n',
    case when p_kind = 'quote' then 'בקשת הצעת מחיר מהאתר' else 'פנייה מהאתר' end
      || case when is_preview then ' (נשלחה מהתצוגה המקדימה — בדיקה)' else '' end,
    case when p_kind = 'quote' then format('דגם: %s — %s', model, i.name) when model <> '' then format('דגם: %s', model) end,
    case when qty is not null then format('כמות משוערת: %s', qty) end,
    case when topic <> '' then format('נושא: %s', topic) end,
    case when country <> '' then format('מדינה: %s', country) end,
    case when em <> '' then format('אימייל: %s', em) end,
    case when notes <> '' then format('הערות: %s', notes) end,
    case when page <> '' then format('מהעמוד: %s', page) end);
  tags := array['פנייה מהאתר'] || case when p_kind = 'quote' then array['הצעת מחיר'] else array[]::text[] end
          || case when is_preview then array['בדיקה'] else array[]::text[] end;

  pk := public.phone_key(ph);
  select l.id into found from public.leads l
   where l.business_id = s.business_id and coalesce(l.phone, '') <> '' and public.phone_key(l.phone) = pk
   order by l.created_at, l.id limit 1;
  if found is null and em <> '' then
    select l.id into found from public.leads l
     where l.business_id = s.business_id and l.email <> '' and lower(btrim(l.email)) = em
     order by l.created_at, l.id limit 1;
  end if;
  if found is null then
    insert into public.leads (user_id, business_id, name, phone, email, source, status, notes, tags, date, external_source, external_id)
    values (who, s.business_id, nm, ph, em, 'אתר', 'חדש', body, tags, (now() at time zone 'Asia/Jerusalem')::date, 'site', p_request::text)
    returning id into found;
    fresh := true;
  else
    insert into public.lead_activities (user_id, business_id, lead_id, kind, body) values (who, s.business_id, found, 'note', body);
  end if;

  insert into public.site_requests (id, business_id, store_id, kind, item_id, model, item_name, lead_id, new_contact, name, phone, email,
                                    qty, topic, notes, page, preview, country)
  values (p_request, s.business_id, s.id, p_kind, i.id, model, coalesce(i.name, ''), found, fresh, nm, ph, em,
          qty, topic, notes, page, is_preview, country);
  return jsonb_build_object('ok', true, 'request', p_request);
end $$;
revoke execute on function public.sf_lead_request(uuid, uuid, text, uuid, jsonb, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.sf_lead_request(uuid, uuid, text, uuid, jsonb, jsonb, boolean) to service_role;

-- ---- rollback (by hand, only to undo it) -------------------------------------------------------------------------------------
--   run 20261017005600 and 20261017005400 again, whole (both idempotent): sf_store without the three fields, sf_quote without
--   tiers and sf_lead_request without the country come back;
--   alter table public.catalog_items drop constraint if exists catalog_items_quote_tiers_check;
--   drop function if exists public.catalog_quote_tiers_ok(jsonb);
--   alter table public.stores drop constraint if exists stores_seo_check;
--   alter table public.site_requests drop constraint if exists site_requests_country_check;
--   (the columns stores.seo_title / favicon_url / og_image_url, catalog_items.quote_tiers and site_requests.country can stay —
--    nothing reads them without the functions; to remove them: alter table … drop column if exists …, which loses what was written)
