-- ============================================================================================================================
-- Migration 20261221008500 — "Shop the Look": a store's looks (a picture of a model and the products worn in it), for every
-- store of Dream.
-- Applied on the live database 21.12.2026, with the owner's approval (md5 of every function checked). Run in the SQL Editor as ONE script, lock_timeout 5s. The word
-- "delete" is in it (the foreign keys' "on delete", the delete grant and the _viewer_delete / _business_delete policies — as
-- every store table of 3400), so the MCP stops on it: the owner runs it in the SQL Editor. No `drop` / `delete` statement
-- anywhere (only in the rollback notes at the end).
-- Runs after 20261005003400 (the store, store_touch), 20261017005400 (catalog_items.quote_mode), 20261105006400
-- (calendar_member()) and 20261216007900 (i18n_ok, sf_opt, sf_tr): it stops at the top without them, changing nothing.
-- Additions only and idempotent: two new tables, four new functions (store_look_url_ok, the two guards, sf_looks); no existing table, column, function, policy or row is
-- touched; no function replaced.
--
--   store_looks        a look of a store: audience women / men / mixed, title ≤ 80, caption ≤ 300, alt ≤ 200, the picture —
--                      image (https, ≤ 1000) + sizes {"<width>": url} as /api/store/media answers (`sizes`) —, position,
--                      published (off by default), translations {<lang>: {title ≤ 80, caption ≤ 300, alt ≤ 200}} (i18n_ok,
--                      as the content tables of 7900), created_at / updated_at (store_touch of 3400).
--                      a_store_looks_guard (BEFORE INSERT / UPDATE, invoker): the store is of the row's business (business_id
--                      left empty = the store's; another one — refused), a look stays with its store and its business; the
--                      picture and every size are files of the business's own folder in the public store-media bucket:
--                      '/storage/v1/object/public/store-media/<business_id>/' (storeFolder in src/features/catalog/images.ts:
--                      `<business>/store/<upload>`), never '..'.
--   store_look_items   the products of a look (unique per look): item, an optional default variant (of that item), position.
--                      a_store_look_items_guard (BEFORE INSERT / UPDATE, invoker): the look, the item and the variant of the
--                      same business (business_id filled from the look); never a package; a row keeps its look and item; up
--                      to 8 products a look — counted under the look's lock (for no key update), so two at once never make 9.
--   RLS                as the store's tables of 3400: _business_gate (current_business_id + accessible_business_ids),
--                      _cashier_none (my_access() <> 'register'), _business_read / _insert / _update / _delete,
--                      _viewer_insert / _update / _delete (can_write()), + _calendar_only (calendar_member(), as 6000 gives
--                      every table). authenticated: select, insert, update, delete; anon: nothing (8300); service_role: all.
--   sf_looks(p_store uuid, p_audience text default null, p_preview boolean default false) → jsonb
--                      null — no such store, or not published and not the owner's preview (as sf_collections).
--                      else up to 60 looks of the store by position: published ones (the preview: every one), of the audience
--                      (null = every audience; women / men / mixed = that one only; anything else = []):
--                      [{id, audience, title, caption, alt, image, sizes, translations, items: [{item_id, slug, variant_id,
--                      position}]}] — translations: sf_tr (only non-empty strings), {} when none; items: only products the
--                      site sells — publish_online, active, a slug, not by a quote, not a package, with a price
--                      (sf_prices(i)->>'price' — the rule of sf_products / sf_product) —, by position; variant_id only when
--                      it is still an active variant of the item, else null. A look with no such product is left out (the
--                      preview keeps it, with items []). plpgsql, stable, security definer, search_path = public; execute
--                      for service_role only (as every sf_*).
--
-- md5 of prosrc (new), select p.oid::regprocedure, md5(replace(p.prosrc, E'\r', '')) from pg_proc p where p.oid in (
--   'public.store_looks_guard()'::regprocedure, 'public.store_look_items_guard()'::regprocedure,
--   'public.sf_looks(uuid, text, boolean)'::regprocedure);
--   store_look_url_ok(text, uuid)   new   7627e67a1231cdf4b1d694a413e8b9f9
--   store_looks_guard()             new   59c00bbbd50325eed2973a86b4843aec
--   store_look_items_guard()        new   ef4382f43512463dd11404f1f0422ca3
--   sf_looks(uuid, text, boolean)   new   a824a2b01f57a575dcb09d7a30d1c14f
-- Tested on a local Postgres 16: tests/sql/store-looks.check.sql (rows of two businesses in place, the file run twice — no row
-- changes). The rollback is at the end.
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. after 3400, 5400, 6400 and 7900 ---------------------------------------------------------------------------------------
do $$ begin
  if to_regclass('public.stores') is null or to_regclass('public.catalog_items') is null or to_regclass('public.catalog_variants') is null
     or to_regprocedure('public.store_touch()') is null
     or to_regprocedure('public.sf_prices(public.catalog_items)') is null
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'catalog_items' and column_name = 'quote_mode')
     or to_regprocedure('public.calendar_member()') is null or to_regprocedure('public.can_write()') is null
     or to_regprocedure('public.my_access()') is null or to_regprocedure('public.current_business_id()') is null
     or to_regprocedure('public.accessible_business_ids()') is null
     or to_regprocedure('public.i18n_ok(jsonb, jsonb)') is null or to_regprocedure('public.sf_tr(jsonb, text[])') is null then
    raise exception 'migration 20261221008500 runs after 20261005003400, 20261017005400, 20261105006400 and 20261216007900 — run them first; nothing was changed';
  end if;
end $$;

-- ---- 1. the tables ------------------------------------------------------------------------------------------------------------
create table if not exists public.store_looks (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references public.businesses on delete cascade,
  user_id      uuid references auth.users on delete set null default auth.uid(),      -- who made it
  store_id     uuid not null references public.stores on delete cascade,
  audience     text not null check (audience in ('women', 'men', 'mixed')),
  title        text not null default '' check (length(title) <= 80),
  caption      text not null default '' check (length(caption) <= 300),
  image        text not null check (image ~ '^https://' and length(image) <= 1000),
  sizes        jsonb not null default '{}' check (jsonb_typeof(sizes) = 'object'),
  alt          text not null default '' check (length(alt) <= 200),
  position     int  not null default 0,
  published    boolean not null default false,
  translations jsonb not null default '{}'::jsonb check (jsonb_typeof(translations) = 'object'
                 and octet_length(translations::text) <= 20000
                 and public.i18n_ok(translations, '{"title": 80, "caption": 300, "alt": 200}')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists store_looks_store_idx    on public.store_looks (store_id, audience, position);
create index if not exists store_looks_business_idx on public.store_looks (business_id);

create table if not exists public.store_look_items (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  look_id     uuid not null references public.store_looks on delete cascade,
  item_id     uuid not null references public.catalog_items on delete cascade,
  variant_id  uuid references public.catalog_variants on delete set null,             -- the panel's default choice
  position    int  not null default 0,
  unique (look_id, item_id)
);
create index if not exists store_look_items_item_idx     on public.store_look_items (item_id);
create index if not exists store_look_items_variant_idx  on public.store_look_items (variant_id) where variant_id is not null;
create index if not exists store_look_items_business_idx on public.store_look_items (business_id);

-- ---- 2. the rules ---------------------------------------------------------------------------------------------------------------
-- a file of the business's own folder in the public store-media bucket (getPublicUrl: <url>/storage/v1/object/public/<bucket>/<path>,
-- the path <business>/store/<upload>/<size>.<type> — storeFolder)
create or replace function public.store_look_url_ok(p_url text, p_business uuid) returns boolean
language sql immutable set search_path = public as $$
  select p_url is not null and p_business is not null
     and length(p_url) <= 1000
     and p_url ~ '^https://[^/?#[:space:]<>"''\\]+/'
     and p_url !~ '[[:space:]<>"''\\]'
     and strpos(p_url, '..') = 0
     and strpos(p_url, '/storage/v1/object/public/store-media/' || p_business::text || '/') > 0
$$;
revoke execute on function public.store_look_url_ok(text, uuid) from public, anon;
grant execute on function public.store_look_url_ok(text, uuid) to authenticated, service_role;

-- a look: of its store's business, and stays with it; its picture is the business's own. Invoker: an app user sees only the
-- stores of the business they work in, so a look can never be attached to another business's store.
create or replace function public.store_looks_guard() returns trigger
language plpgsql set search_path = public as $$
declare b uuid; k text; v jsonb; n int := 0;
begin
  if tg_op = 'UPDATE' then
    if new.store_id is distinct from old.store_id or new.business_id is distinct from old.business_id then
      raise exception 'a look stays with its store' using errcode = '23514';
    end if;
  else
    select s.business_id into b from public.stores s where s.id = new.store_id;
    if b is null then raise exception 'store not found' using errcode = '23503'; end if;
    if new.business_id is null then new.business_id := b;
    elsif new.business_id <> b then raise exception 'the store is not of this business' using errcode = '23514';
    end if;
  end if;
  if not public.store_look_url_ok(new.image, new.business_id) then
    raise exception 'look_image: the picture is not of this business''s store pictures' using errcode = '23514';
  end if;
  if jsonb_typeof(new.sizes) is distinct from 'object' then raise exception 'look_sizes: an object' using errcode = '23514'; end if;
  for k, v in select e.key, e.value from jsonb_each(new.sizes) e loop
    n := n + 1;
    if n > 12 or k !~ '^[0-9]{2,4}$' or jsonb_typeof(v) <> 'string' or not public.store_look_url_ok(v #>> '{}', new.business_id) then
      raise exception 'look_sizes: every size is a picture of this business''s store pictures' using errcode = '23514';
    end if;
  end loop;
  return new;
end $$;
revoke execute on function public.store_looks_guard() from public, anon, authenticated;
create or replace trigger a_store_looks_guard before insert or update on public.store_looks
  for each row execute function public.store_looks_guard();
-- edits stamp updated_at (3400's store_touch: only updated_at for this table)
create or replace trigger b_store_touch before update on public.store_looks for each row execute function public.store_touch();

-- a product of a look: the look's business, never a package, its variant its own; up to 8 a look (under the look's lock)
create or replace function public.store_look_items_guard() returns trigger
language plpgsql set search_path = public as $$
declare b uuid; k text; n int;
begin
  if tg_op = 'UPDATE' and (new.look_id is distinct from old.look_id or new.item_id is distinct from old.item_id
                           or new.business_id is distinct from old.business_id) then
    raise exception 'move a product by removing and adding it' using errcode = '23514';
  end if;
  select l.business_id into b from public.store_looks l where l.id = new.look_id for no key update;
  if b is null then raise exception 'look not found' using errcode = '23503'; end if;
  if new.business_id is null then new.business_id := b;
  elsif new.business_id <> b then raise exception 'the look is not of this business' using errcode = '23514';
  end if;
  select i.kind into k from public.catalog_items i where i.id = new.item_id and i.business_id = b;
  if k is null then raise exception 'the product is not of this business' using errcode = '23514'; end if;
  if k = 'package' then raise exception 'look_package: a package is not worn in a look' using errcode = '23514'; end if;
  if new.variant_id is not null and not exists (select 1 from public.catalog_variants v where v.id = new.variant_id and v.item_id = new.item_id) then
    raise exception 'the variant is not of this product' using errcode = '23514';
  end if;
  if tg_op = 'INSERT' then
    -- the others: an upsert of a product already in the look (insert … on conflict (look_id, item_id) do update — the dashboard
    -- saves a look so) runs this BEFORE INSERT before the conflict is found, and must not count itself
    select count(*) into n from public.store_look_items x where x.look_id = new.look_id and x.item_id <> new.item_id;
    if n >= 8 then raise exception 'look_items_limit: up to 8 products a look' using errcode = '23514'; end if;
  end if;
  return new;
end $$;
revoke execute on function public.store_look_items_guard() from public, anon, authenticated;
create or replace trigger a_store_look_items_guard before insert or update on public.store_look_items
  for each row execute function public.store_look_items_guard();

-- ---- 3. row-level security (3400's pattern for the store's tables + 6000's _calendar_only) ----------------------------------------
do $$
declare
  t text; op text;
  gate        constant text := 'business_id = (select public.current_business_id()) and business_id in (select public.accessible_business_ids())';
  full_access constant text := '(select public.my_access()) <> ''register''';
  writer      constant text := '(select public.can_write())';
  cal         constant text := 'not (select public.calendar_member())';
begin
  foreach t in array array['store_looks', 'store_look_items'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke all on public.%I from authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_business_gate') then
      execute format('create policy %I on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t || '_business_gate', t, gate, gate);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_cashier_none') then
      execute format('create policy %I on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t || '_cashier_none', t, full_access, full_access);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_calendar_only') then
      execute format('create policy %I on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t || '_calendar_only', t, cal, cal);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_business_read') then
      execute format('create policy %I on public.%I for select to authenticated using (%s)', t || '_business_read', t, gate);
    end if;
    foreach op in array array['insert', 'update', 'delete'] loop
      if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_business_' || op) then
        execute format('create policy %I on public.%I for %s to authenticated %s', t || '_business_' || op, t, op,
          case op when 'insert' then format('with check (%s)', gate) when 'update' then format('using (%s) with check (%s)', gate, gate) else format('using (%s)', gate) end);
      end if;
      if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_viewer_' || op) then
        execute format('create policy %I on public.%I as restrictive for %s to authenticated %s', t || '_viewer_' || op, t, op,
          case op when 'insert' then format('with check (%s)', writer) when 'update' then format('using (%s) with check (%s)', writer, writer) else format('using (%s)', writer) end);
      end if;
    end loop;
  end loop;
end $$;

-- ---- 4. the storefront's door: sf_looks (service_role only) -------------------------------------------------------------------
create or replace function public.sf_looks(p_store uuid, p_audience text default null, p_preview boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.stores; prev boolean := coalesce(p_preview, false);
begin
  select * into s from public.stores where id = p_store;
  if s.id is null or (s.status <> 'published' and not prev) then return null; end if;
  if p_audience is not null and p_audience not in ('women', 'men', 'mixed') then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(x.look order by x.position, x.created_at, x.id)
      from (select l.id, l.position, l.created_at,
                   jsonb_build_object('id', l.id, 'audience', l.audience, 'title', l.title, 'caption', l.caption, 'alt', l.alt,
                     'image', l.image, 'sizes', l.sizes,
                     'translations', coalesce(public.sf_tr(l.translations, array['title', 'caption', 'alt']), '{}'::jsonb),
                     'items', it.items) as look
              from public.store_looks l
              cross join lateral (
                select coalesce(jsonb_agg(jsonb_build_object(
                         'item_id', i.id, 'slug', i.slug,
                         'variant_id', case when i.has_variants and exists (select 1 from public.catalog_variants v
                                                where v.id = li.variant_id and v.item_id = i.id and v.active) then li.variant_id end,
                         'position', li.position) order by li.position, li.id), '[]'::jsonb) as items,
                       count(*) as n
                  from public.store_look_items li
                  join public.catalog_items i on i.id = li.item_id
                 where li.look_id = l.id and i.business_id = s.business_id
                   and i.publish_online and i.active and i.slug is not null and not i.quote_mode and i.kind <> 'package'
                   and public.sf_prices(i)->>'price' is not null) it
             where l.store_id = s.id and l.business_id = s.business_id
               and (prev or l.published)
               and (p_audience is null or l.audience = p_audience)
               and (prev or it.n > 0)
             order by l.position, l.created_at, l.id
             limit 60) x), '[]'::jsonb);
end $$;
revoke execute on function public.sf_looks(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.sf_looks(uuid, text, boolean) to service_role;

-- ---- rollback (by hand, only to undo it — the looks are lost) ---------------------------------------------------------------------
--   Nothing else reads them: the storefront's look carousel (sf_looks) and the dashboard's looks screen. In the SQL Editor:
--     drop function if exists public.sf_looks(uuid, text, boolean);
--     drop table if exists public.store_look_items;
--     drop table if exists public.store_looks;
--     drop function if exists public.store_look_items_guard();
--     drop function if exists public.store_looks_guard();
--     drop function if exists public.store_look_url_ok(text, uuid);
