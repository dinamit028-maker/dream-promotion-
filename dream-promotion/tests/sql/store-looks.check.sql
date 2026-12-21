-- "Shop the Look" (migration 20261221008500) on a real Postgres (tests/sql/run.sh). Fixtures only (fictional: example.test
-- emails, 03-00000NN phones, store-media addresses of the fixtures' own ids). Two businesses, one store each:
--   Look85a  owner OA, cashier KA (register), viewer VA, calendar member CA      Look85b  owner OB
-- A's products: a1 shirt (two variants: va1 active, va2 not), a2 pants, a3 not on the site, a4 by a quote, a5 a package,
-- a6 not active, a7–a10 more products on the site.        B's: b1 (the same slug as a1).
-- 0. Rows of both businesses in place, the file run twice — no row changes, the same functions.
-- 1. The looks' rules (store, business, picture, lengths, translations).  2. The products' rules (business, variant, package, 8).
-- 3. RLS between businesses and roles.  4. The server (service_role): the same rules.  5. sf_looks.  6. Who may call sf_looks.
-- Everything is rolled back at the end. Every check raises "CHECK FAILED: …" when the database does not behave.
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
create or replace function pg_temp.refused_with(stmt text, expect text, msg text) returns void language plpgsql as $$
begin
  execute stmt;
  raise exception 'CHECK FAILED: % (it was allowed)', msg;
exception when others then
  if sqlerrm like 'CHECK FAILED%' then raise; end if;
  if position(expect in sqlerrm) = 0 then raise exception 'CHECK FAILED: % (refused, but with "%")', msg, sqlerrm; end if;
end $$;
create or replace function pg_temp.affected(stmt text) returns int language plpgsql as $$
declare n int; begin execute stmt; get diagnostics n = row_count; return n; end $$;
create or replace function pg_temp.as_user(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, true), set_config('request.jwt.claim.role', 'authenticated', true);
$$;
-- a store-media address of a business (as getPublicUrl gives it)
create or replace function pg_temp.pic(biz text, size text) returns text language sql as $$
  select 'https://fixture85.supabase.test/storage/v1/object/public/store-media/' || biz || '/store/00000000-0000-0000-0000-0000000856ff/' || size || '.webp'
$$;
-- the slugs of a look's items, in order
create or replace function pg_temp.slugs(j jsonb) returns text language sql as $$
  select coalesce(string_agg(e->>'slug', ',' order by o), '') from jsonb_array_elements(coalesce(j, '[]'::jsonb)) with ordinality as x(e, o)
$$;
-- the titles of a list of looks, in order
create or replace function pg_temp.titles(j jsonb) returns text language sql as $$
  select coalesce(string_agg(e->>'title', ',' order by o), '') from jsonb_array_elements(coalesce(j, '[]'::jsonb)) with ordinality as x(e, o)
$$;

begin;
-- ---- the world --------------------------------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000850a1', 'owner-a@look85.example.test'), ('00000000-0000-0000-0000-0000000850c1', 'cashier-a@look85.example.test'),
  ('00000000-0000-0000-0000-0000000850f1', 'viewer-a@look85.example.test'), ('00000000-0000-0000-0000-0000000850d1', 'calendar-a@look85.example.test'),
  ('00000000-0000-0000-0000-0000000850a2', 'owner-b@look85.example.test');
insert into public.businesses (id, name, slug) values
  ('00000000-0000-0000-0000-00000085b001', 'Look85a', 'look-85a'), ('00000000-0000-0000-0000-00000085b002', 'Look85b', 'look-85b');
insert into public.business_members (business_id, user_id, role, access) values
  ('00000000-0000-0000-0000-00000085b001', '00000000-0000-0000-0000-0000000850a1', 'owner', 'full'),
  ('00000000-0000-0000-0000-00000085b001', '00000000-0000-0000-0000-0000000850c1', 'editor', 'register'),
  ('00000000-0000-0000-0000-00000085b001', '00000000-0000-0000-0000-0000000850f1', 'viewer', 'full'),
  ('00000000-0000-0000-0000-00000085b001', '00000000-0000-0000-0000-0000000850d1', 'editor', 'calendar'),
  ('00000000-0000-0000-0000-00000085b002', '00000000-0000-0000-0000-0000000850a2', 'owner', 'full');
insert into public.stores (id, business_id, name, phone, email, slug) values
  ('00000000-0000-0000-0000-000000855001', '00000000-0000-0000-0000-00000085b001', 'Look85a', '03-0000081', 'a@look85.example.test', 'look-85a'),
  ('00000000-0000-0000-0000-000000855002', '00000000-0000-0000-0000-00000085b002', 'Look85b', '03-0000082', 'b@look85.example.test', 'look-85b');
insert into public.catalog_items (id, user_id, business_id, name, price, kind, slug, publish_online, active, quote_mode) values
  ('00000000-0000-0000-0000-000000851001', '00000000-0000-0000-0000-0000000850a1', '00000000-0000-0000-0000-00000085b001', 'חולצה', 100, 'product', 'shirt', true, true, false),
  ('00000000-0000-0000-0000-000000851002', '00000000-0000-0000-0000-0000000850a1', '00000000-0000-0000-0000-00000085b001', 'מכנסיים', 150, 'product', 'pants', true, true, false),
  ('00000000-0000-0000-0000-000000851003', '00000000-0000-0000-0000-0000000850a1', '00000000-0000-0000-0000-00000085b001', 'נסתר', 50, 'product', 'hidden', false, true, false),
  ('00000000-0000-0000-0000-000000851004', '00000000-0000-0000-0000-0000000850a1', '00000000-0000-0000-0000-00000085b001', 'בהצעה', 70, 'product', 'quote', true, true, true),
  ('00000000-0000-0000-0000-000000851005', '00000000-0000-0000-0000-0000000850a1', '00000000-0000-0000-0000-00000085b001', 'חבילה', 300, 'package', 'pack', false, true, false),
  ('00000000-0000-0000-0000-000000851006', '00000000-0000-0000-0000-0000000850a1', '00000000-0000-0000-0000-00000085b001', 'ישן', 40, 'product', 'old', true, false, false),
  ('00000000-0000-0000-0000-000000851007', '00000000-0000-0000-0000-0000000850a1', '00000000-0000-0000-0000-00000085b001', 'חגורה', 60, 'product', 'belt', true, true, false),
  ('00000000-0000-0000-0000-000000851008', '00000000-0000-0000-0000-0000000850a1', '00000000-0000-0000-0000-00000085b001', 'כובע', 45, 'product', 'hat', true, true, false),
  ('00000000-0000-0000-0000-000000851009', '00000000-0000-0000-0000-0000000850a1', '00000000-0000-0000-0000-00000085b001', 'צעיף', 55, 'product', 'scarf', true, true, false),
  ('00000000-0000-0000-0000-000000851010', '00000000-0000-0000-0000-0000000850a1', '00000000-0000-0000-0000-00000085b001', 'גרביים', 20, 'product', 'socks', true, true, false),
  ('00000000-0000-0000-0000-000000852001', '00000000-0000-0000-0000-0000000850a2', '00000000-0000-0000-0000-00000085b002', 'חולצה', 90, 'product', 'shirt', true, true, false);
insert into public.catalog_options (item_id, position, name, choices) values ('00000000-0000-0000-0000-000000851001', 1, 'מידה', '{S,M}');
insert into public.catalog_variants (id, item_id, option1, active, position) values
  ('00000000-0000-0000-0000-000000853001', '00000000-0000-0000-0000-000000851001', 'S', true, 1),
  ('00000000-0000-0000-0000-000000853002', '00000000-0000-0000-0000-000000851001', 'M', false, 2);
select pg_temp.check((select has_variants from public.catalog_items where id = '00000000-0000-0000-0000-000000851001'), 'the fixture: a1 has variants');
-- a look of B in place (the server's role writes it — no RLS)
insert into public.store_looks (id, store_id, audience, title, image, sizes, position, published) values
  ('00000000-0000-0000-0000-000000857b01', '00000000-0000-0000-0000-000000855002', 'women', 'B look', pg_temp.pic('00000000-0000-0000-0000-00000085b002', '800'),
   jsonb_build_object('400', pg_temp.pic('00000000-0000-0000-0000-00000085b002', '400')), 1, true);
insert into public.store_look_items (look_id, item_id) values ('00000000-0000-0000-0000-000000857b01', '00000000-0000-0000-0000-000000852001');
select pg_temp.check((select business_id from public.store_looks where id = '00000000-0000-0000-0000-000000857b01') = '00000000-0000-0000-0000-00000085b002'
                     and (select business_id from public.store_look_items where look_id = '00000000-0000-0000-0000-000000857b01') = '00000000-0000-0000-0000-00000085b002',
                     'business_id left empty: the store''s / the look''s');

-- ---- 0. the file again, twice, over rows of both businesses ----------------------------------------------------------------------
create temp table rows85 as
  select 'stores' t, md5(string_agg(to_jsonb(s)::text, '|' order by s.id)) m from public.stores s where s.business_id::text like '00000000-0000-0000-0000-00000085b00%'
  union all select 'items', md5(string_agg(to_jsonb(i)::text, '|' order by i.id)) from public.catalog_items i where i.business_id::text like '00000000-0000-0000-0000-00000085b00%'
  union all select 'variants', md5(string_agg(to_jsonb(v)::text, '|' order by v.id)) from public.catalog_variants v where v.item_id::text like '00000000-0000-0000-0000-00000085100%'
  union all select 'looks', md5(string_agg(to_jsonb(l)::text, '|' order by l.id)) from public.store_looks l
  union all select 'look_items', md5(string_agg(to_jsonb(x)::text, '|' order by x.id)) from public.store_look_items x;
create temp table src85 as
  select p.oid::regprocedure::text f, md5(replace(p.prosrc, E'\r', '')) m from pg_proc p
   where p.oid in ('public.store_looks_guard()'::regprocedure, 'public.store_look_items_guard()'::regprocedure,
                   'public.sf_looks(uuid, text, boolean)'::regprocedure, 'public.store_look_url_ok(text, uuid)'::regprocedure);
create temp table pol85 as select tablename, policyname, cmd, permissive, qual, with_check from pg_policies where tablename in ('store_looks', 'store_look_items');
\i supabase/migrations/20261221008500_store_looks.sql
\i supabase/migrations/20261221008500_store_looks.sql
select pg_temp.check((select count(*) from rows85 r where r.m is distinct from (
    case r.t when 'stores' then (select md5(string_agg(to_jsonb(s)::text, '|' order by s.id)) from public.stores s where s.business_id::text like '00000000-0000-0000-0000-00000085b00%')
             when 'items' then (select md5(string_agg(to_jsonb(i)::text, '|' order by i.id)) from public.catalog_items i where i.business_id::text like '00000000-0000-0000-0000-00000085b00%')
             when 'variants' then (select md5(string_agg(to_jsonb(v)::text, '|' order by v.id)) from public.catalog_variants v where v.item_id::text like '00000000-0000-0000-0000-00000085100%')
             when 'looks' then (select md5(string_agg(to_jsonb(l)::text, '|' order by l.id)) from public.store_looks l)
             else (select md5(string_agg(to_jsonb(x)::text, '|' order by x.id)) from public.store_look_items x) end)) = 0,
  'the file run twice changes no row (stores, products, variants, looks, look items of both businesses)');
select pg_temp.check((select count(*) from src85) = 4 and not exists (
    select 1 from src85 s join pg_proc p on p.oid = s.f::regprocedure where s.m is distinct from md5(replace(p.prosrc, E'\r', ''))),
  'the same four functions after running the file twice');
select pg_temp.check((select count(*) from pol85) = 20 and (select count(*) from pg_policies where tablename in ('store_looks', 'store_look_items')) = 20
                     and not exists (select * from pol85 except select tablename, policyname, cmd, permissive, qual, with_check from pg_policies
                                      where tablename in ('store_looks', 'store_look_items')),
  '10 policies on each table, the same after running the file twice');
select pg_temp.check((select count(*) from pg_proc where proname = 'sf_looks') = 1, 'one sf_looks');
select pg_temp.check((select p.provolatile = 's' and p.prosecdef and l.lanname = 'plpgsql' and p.proconfig = array['search_path=public']
                        and p.prorettype = 'jsonb'::regtype
                        from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = 'public.sf_looks(uuid, text, boolean)'::regprocedure),
                     'sf_looks: plpgsql, stable, security definer, search_path = public, returns jsonb');
select pg_temp.check((select bool_and(c.relrowsecurity) from pg_class c where c.oid in ('public.store_looks'::regclass, 'public.store_look_items'::regclass)),
                     'RLS on both tables');
select pg_temp.check(not has_table_privilege('anon', 'public.store_looks', 'select') and not has_table_privilege('anon', 'public.store_look_items', 'select')
                 and not has_table_privilege('anon', 'public.store_looks', 'insert') and not has_table_privilege('anon', 'public.store_look_items', 'update')
                 and not has_table_privilege('anon', 'public.store_looks', 'delete') and not has_table_privilege('anon', 'public.store_look_items', 'truncate')
                 and not has_table_privilege('authenticated', 'public.store_looks', 'truncate')
                 and has_table_privilege('authenticated', 'public.store_looks', 'select,insert,update,delete')
                 and has_table_privilege('authenticated', 'public.store_look_items', 'select,insert,update,delete')
                 and has_table_privilege('service_role', 'public.store_looks', 'select,insert,update,delete'),
                     'grants: anon nothing; authenticated select / insert / update / delete (no truncate); service_role');
select pg_temp.check(exists (select 1 from pg_policies where tablename = 'store_looks' and policyname = 'store_looks_calendar_only' and permissive = 'RESTRICTIVE')
                 and exists (select 1 from pg_policies where tablename = 'store_look_items' and policyname = 'store_look_items_cashier_none' and permissive = 'RESTRICTIVE')
                 and exists (select 1 from pg_policies where tablename = 'store_look_items' and policyname = 'store_look_items_viewer_insert' and permissive = 'RESTRICTIVE'),
                     'the restrictive policies of a store table (+ _calendar_only)');

-- ---- 1. the looks: the owner of A (the dashboard's role) ----------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000850a1');
insert into public.store_looks (id, store_id, audience, title, caption, alt, image, sizes, position, published, translations) values
  ('00000000-0000-0000-0000-000000857a01', '00000000-0000-0000-0000-000000855001', 'women', 'לוק קיץ', 'קליל', 'דוגמנית בחולצה',
   pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800'),
   jsonb_build_object('400', pg_temp.pic('00000000-0000-0000-0000-00000085b001', '400'), '800', pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800')),
   1, true, '{"en": {"title": "Summer look", "caption": "", "alt": "a"}, "ar": {"title": "إطلالة"}}'),
  ('00000000-0000-0000-0000-000000857a02', '00000000-0000-0000-0000-000000855001', 'men', 'לוק ערב', '', '', pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800'), '{}', 2, false, '{}'),
  ('00000000-0000-0000-0000-000000857a03', '00000000-0000-0000-0000-000000855001', 'mixed', 'לוק בלי מוצרים באתר', '', '', pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800'), '{}', 3, true, '{}'),
  ('00000000-0000-0000-0000-000000857a04', '00000000-0000-0000-0000-000000855001', 'women', 'לוק מלא', '', '', pg_temp.pic('00000000-0000-0000-0000-00000085b001', '1600'), '{}', 4, true, '{}');
select pg_temp.check((select count(*) from public.store_looks where business_id = '00000000-0000-0000-0000-00000085b001') = 4, 'four looks of A, business_id filled');
select pg_temp.check((select user_id from public.store_looks where id = '00000000-0000-0000-0000-000000857a01') = '00000000-0000-0000-0000-0000000850a1', 'user_id = who made it');
select pg_temp.check((select count(*) from public.store_looks) = 4, 'the owner of A sees A''s looks only (not B''s)');
-- another business's store, or another business named
select pg_temp.refused_with(format($q$insert into public.store_looks (store_id, audience, image) values ('00000000-0000-0000-0000-000000855002', 'women', %L)$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b002', '800')), 'store not found', 'a look in another business''s store');
select pg_temp.refused_with(format($q$insert into public.store_looks (business_id, store_id, audience, image) values ('00000000-0000-0000-0000-00000085b002', '00000000-0000-0000-0000-000000855001', 'women', %L)$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b002', '800')), 'not of this business', 'a look of another business in A''s store');
-- the picture: the business's own store-media folder only
select pg_temp.refused_with(format($q$insert into public.store_looks (store_id, audience, image) values ('00000000-0000-0000-0000-000000855001', 'women', %L)$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b002', '800')), 'look_image', 'a picture of another business');
select pg_temp.refused_with(format($q$insert into public.store_looks (store_id, audience, image, sizes) values ('00000000-0000-0000-0000-000000855001', 'women', %L, %L)$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800'), jsonb_build_object('400', pg_temp.pic('00000000-0000-0000-0000-00000085b002', '400'))),
  'look_sizes', 'a size of another business');
select pg_temp.refused_with(format($q$insert into public.store_looks (store_id, audience, image, sizes) values ('00000000-0000-0000-0000-000000855001', 'women', %L, %L)$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800'), jsonb_build_object('big', pg_temp.pic('00000000-0000-0000-0000-00000085b001', '400'))),
  'look_sizes', 'a size is named by its width');
select pg_temp.refused_with(format($q$insert into public.store_looks (store_id, audience, image, sizes) values ('00000000-0000-0000-0000-000000855001', 'women', %L, '{"400": 400}')$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800')), 'look_sizes', 'a size is an address');
select pg_temp.refused($q$insert into public.store_looks (store_id, audience, image, sizes) values ('00000000-0000-0000-0000-000000855001', 'women',
  'https://fixture85.supabase.test/storage/v1/object/public/store-media/00000000-0000-0000-0000-00000085b001/store/x/800.webp', '[]')$q$, 'sizes is an object');
select pg_temp.refused($q$insert into public.store_looks (store_id, audience, image) values ('00000000-0000-0000-0000-000000855001', 'women',
  'http://fixture85.supabase.test/storage/v1/object/public/store-media/00000000-0000-0000-0000-00000085b001/store/x/800.webp')$q$, 'https only');
select pg_temp.refused_with($q$insert into public.store_looks (store_id, audience, image) values ('00000000-0000-0000-0000-000000855001', 'women',
  'https://elsewhere.example.test/pictures/00000000-0000-0000-0000-00000085b001/800.webp')$q$, 'look_image', 'a picture outside store-media');
select pg_temp.refused_with($q$insert into public.store_looks (store_id, audience, image) values ('00000000-0000-0000-0000-000000855001', 'women',
  'https://fixture85.supabase.test/storage/v1/object/public/store-media/00000000-0000-0000-0000-00000085b001/../00000000-0000-0000-0000-00000085b002/store/x/800.webp')$q$,
  'look_image', 'no ".." out of the folder');
select pg_temp.refused_with($q$insert into public.store_looks (store_id, audience, image) values ('00000000-0000-0000-0000-000000855001', 'women',
  'https://fixture85.supabase.test/storage/v1/object/public/assets/00000000-0000-0000-0000-00000085b001/store/x/800.webp')$q$, 'look_image', 'another bucket');
select pg_temp.refused(format($q$insert into public.store_looks (store_id, audience, image) values ('00000000-0000-0000-0000-000000855001', 'women', %L)$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b001', repeat('9', 1000))), 'the picture''s address ≤ 1000');
-- the fields
select pg_temp.refused(format($q$insert into public.store_looks (store_id, audience, image) values ('00000000-0000-0000-0000-000000855001', 'kids', %L)$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800')), 'audience: women / men / mixed');
select pg_temp.refused(format($q$insert into public.store_looks (store_id, audience, image, title) values ('00000000-0000-0000-0000-000000855001', 'men', %L, %L)$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800'), repeat('א', 81)), 'title ≤ 80');
select pg_temp.refused(format($q$insert into public.store_looks (store_id, audience, image, caption) values ('00000000-0000-0000-0000-000000855001', 'men', %L, %L)$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800'), repeat('א', 301)), 'caption ≤ 300');
select pg_temp.refused(format($q$insert into public.store_looks (store_id, audience, image, alt) values ('00000000-0000-0000-0000-000000855001', 'men', %L, %L)$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800'), repeat('א', 201)), 'alt ≤ 200');
select pg_temp.refused(format($q$insert into public.store_looks (store_id, audience, image, translations) values ('00000000-0000-0000-0000-000000855001', 'men', %L, '{"fr": {"title": "x"}}')$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800')), 'translations: he / en / ar only');
select pg_temp.refused(format($q$insert into public.store_looks (store_id, audience, image, translations) values ('00000000-0000-0000-0000-000000855001', 'men', %L, %L)$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800'), jsonb_build_object('en', jsonb_build_object('title', repeat('a', 81)))), 'a translated title ≤ 80');
select pg_temp.refused(format($q$insert into public.store_looks (store_id, audience, image, translations) values ('00000000-0000-0000-0000-000000855001', 'men', %L, %L)$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800'), jsonb_build_object('en', jsonb_build_object('caption', repeat('a', 301)))), 'a translated caption ≤ 300');
select pg_temp.refused(format($q$insert into public.store_looks (store_id, audience, image, translations) values ('00000000-0000-0000-0000-000000855001', 'men', %L, '{"en": {"body": "x"}}')$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800')), 'translations: title / caption / alt only');
select pg_temp.refused(format($q$insert into public.store_looks (store_id, audience, image, translations) values ('00000000-0000-0000-0000-000000855001', 'men', %L, '[]')$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800')), 'translations is an object');
-- an edit: the look stays with its store and business, the picture stays the business's
select pg_temp.refused_with($q$update public.store_looks set store_id = '00000000-0000-0000-0000-000000855002' where id = '00000000-0000-0000-0000-000000857a01'$q$,
  'stays with its store', 'a look does not move to another store');
select pg_temp.refused($q$update public.store_looks set business_id = '00000000-0000-0000-0000-00000085b002' where id = '00000000-0000-0000-0000-000000857a01'$q$,
  'a look does not move to another business');
select pg_temp.refused_with(format($q$update public.store_looks set image = %L where id = '00000000-0000-0000-0000-000000857a01'$q$, pg_temp.pic('00000000-0000-0000-0000-00000085b002', '800')),
  'look_image', 'an edit to another business''s picture');
select pg_temp.check(pg_temp.affected($q$update public.store_looks set caption = 'קליל ונוח', updated_at = '2000-01-01' where id = '00000000-0000-0000-0000-000000857a01'$q$) = 1
                     and (select updated_at > '2001-01-01' from public.store_looks where id = '00000000-0000-0000-0000-000000857a01'),
                     'the owner edits a look; updated_at is stamped by the database');
update public.store_looks set caption = 'קליל' where id = '00000000-0000-0000-0000-000000857a01';

-- ---- 2. the products of a look ------------------------------------------------------------------------------------------------
insert into public.store_look_items (look_id, item_id, variant_id, position) values
  ('00000000-0000-0000-0000-000000857a01', '00000000-0000-0000-0000-000000851001', '00000000-0000-0000-0000-000000853001', 1),
  ('00000000-0000-0000-0000-000000857a01', '00000000-0000-0000-0000-000000851002', null, 2),
  ('00000000-0000-0000-0000-000000857a01', '00000000-0000-0000-0000-000000851006', null, 3),   -- not active: kept, not shown
  ('00000000-0000-0000-0000-000000857a02', '00000000-0000-0000-0000-000000851002', null, 2),
  ('00000000-0000-0000-0000-000000857a02', '00000000-0000-0000-0000-000000851001', '00000000-0000-0000-0000-000000853002', 1),  -- a variant no longer active
  ('00000000-0000-0000-0000-000000857a03', '00000000-0000-0000-0000-000000851003', null, 1),   -- not on the site
  ('00000000-0000-0000-0000-000000857a03', '00000000-0000-0000-0000-000000851004', null, 2);   -- by a quote
select pg_temp.check((select count(*) from public.store_look_items where business_id = '00000000-0000-0000-0000-00000085b001') = 7, 'the products, business_id filled');
select pg_temp.refused_with($q$insert into public.store_look_items (look_id, item_id) values ('00000000-0000-0000-0000-000000857a01', '00000000-0000-0000-0000-000000851001')$q$,
  'store_look_items_look_id_item_id_key', 'a product once a look');
select pg_temp.refused_with($q$insert into public.store_look_items (look_id, item_id, variant_id) values ('00000000-0000-0000-0000-000000857a04', '00000000-0000-0000-0000-000000851002', '00000000-0000-0000-0000-000000853001')$q$,
  'variant is not of this product', 'a variant of another product');
select pg_temp.refused_with($q$insert into public.store_look_items (look_id, item_id) values ('00000000-0000-0000-0000-000000857a01', '00000000-0000-0000-0000-000000852001')$q$,
  'not of this business', 'a product of another business');
select pg_temp.refused_with($q$insert into public.store_look_items (look_id, item_id) values ('00000000-0000-0000-0000-000000857b01', '00000000-0000-0000-0000-000000851007')$q$,
  'look not found', 'a product into another business''s look');
select pg_temp.refused_with($q$insert into public.store_look_items (business_id, look_id, item_id) values ('00000000-0000-0000-0000-00000085b002', '00000000-0000-0000-0000-000000857a01', '00000000-0000-0000-0000-000000851007')$q$,
  'not of this business', 'another business named on a product of A''s look');
select pg_temp.refused_with($q$insert into public.store_look_items (look_id, item_id) values ('00000000-0000-0000-0000-000000857a01', '00000000-0000-0000-0000-000000851005')$q$,
  'look_package', 'a package is not in a look');
-- up to 8 a look
insert into public.store_look_items (look_id, item_id, position)
  select '00000000-0000-0000-0000-000000857a04', i, n from unnest(array['00000000-0000-0000-0000-000000851001', '00000000-0000-0000-0000-000000851002',
    '00000000-0000-0000-0000-000000851003', '00000000-0000-0000-0000-000000851004', '00000000-0000-0000-0000-000000851006', '00000000-0000-0000-0000-000000851007',
    '00000000-0000-0000-0000-000000851008', '00000000-0000-0000-0000-000000851009']::uuid[]) with ordinality as x(i, n);
select pg_temp.check((select count(*) from public.store_look_items where look_id = '00000000-0000-0000-0000-000000857a04') = 8, 'eight products in a look');
select pg_temp.refused_with($q$insert into public.store_look_items (look_id, item_id, position) values ('00000000-0000-0000-0000-000000857a04', '00000000-0000-0000-0000-000000851010', 9)$q$,
  'look_items_limit', 'a ninth product');
-- the dashboard saves a look's products again with an upsert (on conflict (look_id, item_id) do update): a full look re-saved is fine
insert into public.store_look_items (look_id, item_id, position)
  select '00000000-0000-0000-0000-000000857a04', x.item_id, x.position from public.store_look_items x where x.look_id = '00000000-0000-0000-0000-000000857a04'
  on conflict (look_id, item_id) do update set position = excluded.position;
select pg_temp.check((select count(*) from public.store_look_items where look_id = '00000000-0000-0000-0000-000000857a04') = 8, 'a full look saved again (upsert): still eight');
select pg_temp.refused_with($q$insert into public.store_look_items (look_id, item_id) values ('00000000-0000-0000-0000-000000857a04', '00000000-0000-0000-0000-000000851010')
  on conflict (look_id, item_id) do update set position = excluded.position$q$, 'look_items_limit', 'a ninth product by an upsert');
select pg_temp.refused_with($q$insert into public.store_look_items (look_id, item_id) select '00000000-0000-0000-0000-000000857a03', i from unnest(array[
    '00000000-0000-0000-0000-000000851001', '00000000-0000-0000-0000-000000851002', '00000000-0000-0000-0000-000000851006', '00000000-0000-0000-0000-000000851007',
    '00000000-0000-0000-0000-000000851008', '00000000-0000-0000-0000-000000851009', '00000000-0000-0000-0000-000000851010']::uuid[]) i$q$,
  'look_items_limit', 'seven at once onto two: nine — refused, none kept');
select pg_temp.check((select count(*) from public.store_look_items where look_id = '00000000-0000-0000-0000-000000857a03') = 2, 'the refused statement kept none');
-- an edit: the position and the variant; never the look or the product
select pg_temp.check(pg_temp.affected($q$update public.store_look_items set position = 5 where look_id = '00000000-0000-0000-0000-000000857a04' and item_id = '00000000-0000-0000-0000-000000851009'$q$) = 1,
                     'the position changes');
select pg_temp.refused_with($q$update public.store_look_items set look_id = '00000000-0000-0000-0000-000000857a02' where look_id = '00000000-0000-0000-0000-000000857a01' and item_id = '00000000-0000-0000-0000-000000851006'$q$,
  'removing and adding', 'a product does not move to another look');
select pg_temp.refused_with($q$update public.store_look_items set variant_id = '00000000-0000-0000-0000-000000853001' where look_id = '00000000-0000-0000-0000-000000857a01' and item_id = '00000000-0000-0000-0000-000000851002'$q$,
  'variant is not of this product', 'an edit to a variant of another product');

-- ---- 3. RLS between businesses and roles ---------------------------------------------------------------------------------------
-- the owner of B
select pg_temp.as_user('00000000-0000-0000-0000-0000000850a2');
select pg_temp.check((select count(*) from public.store_looks) = 1 and (select count(*) from public.store_look_items) = 1, 'the owner of B sees B''s look only');
select pg_temp.check(pg_temp.affected($q$update public.store_looks set title = 'x' where id = '00000000-0000-0000-0000-000000857a01'$q$) = 0, 'B does not edit A''s look');
select pg_temp.check(pg_temp.affected($q$delete from public.store_looks where id = '00000000-0000-0000-0000-000000857a01'$q$) = 0, 'B does not remove A''s look');
select pg_temp.check(pg_temp.affected($q$delete from public.store_look_items where look_id = '00000000-0000-0000-0000-000000857a01'$q$) = 0, 'B does not remove A''s look products');
select pg_temp.refused(format($q$insert into public.store_looks (store_id, audience, image) values ('00000000-0000-0000-0000-000000855001', 'women', %L)$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800')), 'B adds no look to A''s store (even with A''s picture)');
-- the cashier of A
select pg_temp.as_user('00000000-0000-0000-0000-0000000850c1');
select pg_temp.check((select count(*) from public.store_looks) = 0 and (select count(*) from public.store_look_items) = 0, 'a cashier sees no look');
select pg_temp.refused(format($q$insert into public.store_looks (store_id, audience, image) values ('00000000-0000-0000-0000-000000855001', 'women', %L)$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800')), 'a cashier adds no look');
-- the calendar member of A
select pg_temp.as_user('00000000-0000-0000-0000-0000000850d1');
select pg_temp.check((select count(*) from public.store_looks) = 0 and (select count(*) from public.store_look_items) = 0, 'a calendar member sees no look');
select pg_temp.refused(format($q$insert into public.store_looks (store_id, audience, image) values ('00000000-0000-0000-0000-000000855001', 'women', %L)$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800')), 'a calendar member adds no look');
-- the viewer of A: reads, never writes
select pg_temp.as_user('00000000-0000-0000-0000-0000000850f1');
select pg_temp.check((select count(*) from public.store_looks) = 4 and (select count(*) from public.store_look_items) = 15, 'the viewer reads A''s looks');
select pg_temp.refused(format($q$insert into public.store_looks (store_id, audience, image) values ('00000000-0000-0000-0000-000000855001', 'women', %L)$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800')), 'the viewer adds no look');
select pg_temp.refused($q$insert into public.store_look_items (look_id, item_id) values ('00000000-0000-0000-0000-000000857a01', '00000000-0000-0000-0000-000000851007')$q$,
  'the viewer adds no product to a look');
select pg_temp.check(pg_temp.affected($q$update public.store_looks set title = 'x' where id = '00000000-0000-0000-0000-000000857a01'$q$) = 0, 'the viewer edits nothing');
select pg_temp.check(pg_temp.affected($q$delete from public.store_look_items where look_id = '00000000-0000-0000-0000-000000857a01'$q$) = 0, 'the viewer removes nothing');
reset role;
-- anon: no access at all
set local role anon;
select pg_temp.refused($q$select count(*) from public.store_looks$q$, 'anon reads no look');
select pg_temp.refused($q$select count(*) from public.store_look_items$q$, 'anon reads no look product');
reset role;
select pg_temp.check((select title from public.store_looks where id = '00000000-0000-0000-0000-000000857a01') = 'לוק קיץ'
                     and (select count(*) from public.store_look_items where look_id = '00000000-0000-0000-0000-000000857a01') = 3,
                     'nothing of A changed by B, the cashier, the calendar member or the viewer');
-- the owner of A removes a product and puts it back
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000850a1');
select pg_temp.check(pg_temp.affected($q$delete from public.store_look_items where look_id = '00000000-0000-0000-0000-000000857a04' and item_id = '00000000-0000-0000-0000-000000851009'$q$) = 1,
                     'the owner removes a product of a look');
insert into public.store_look_items (look_id, item_id, position) values ('00000000-0000-0000-0000-000000857a04', '00000000-0000-0000-0000-000000851009', 8);
reset role;

-- ---- 4. the server (service_role — no RLS): the same rules ----------------------------------------------------------------------
set local role service_role;
select pg_temp.refused_with($q$insert into public.store_look_items (look_id, item_id) values ('00000000-0000-0000-0000-000000857a01', '00000000-0000-0000-0000-000000852001')$q$,
  'not of this business', 'the server: a product of B into A''s look');
select pg_temp.refused_with(format($q$insert into public.store_looks (business_id, store_id, audience, image) values ('00000000-0000-0000-0000-00000085b001', '00000000-0000-0000-0000-000000855002', 'women', %L)$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800')), 'not of this business', 'the server: A named on B''s store');
select pg_temp.refused_with(format($q$insert into public.store_looks (store_id, audience, image) values ('00000000-0000-0000-0000-000000855002', 'women', %L)$q$,
  pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800')), 'look_image', 'the server: A''s picture on B''s look');
select pg_temp.refused_with($q$insert into public.store_look_items (look_id, item_id) values ('00000000-0000-0000-0000-000000857a04', '00000000-0000-0000-0000-000000851010')$q$,
  'look_items_limit', 'the server: a ninth product');
select pg_temp.refused_with($q$insert into public.store_look_items (look_id, item_id) values ('00000000-0000-0000-0000-0000000857ff', '00000000-0000-0000-0000-000000851010')$q$,
  'look not found', 'the server: an unknown look');
reset role;

-- ---- 5. sf_looks ----------------------------------------------------------------------------------------------------------------
set local role service_role;
-- the stores are drafts: null for shoppers; the owner's preview sees every look
select pg_temp.check(public.sf_looks('00000000-0000-0000-0000-000000855001', null, false) is null, 'a draft store: null');
select pg_temp.check(pg_temp.titles(public.sf_looks('00000000-0000-0000-0000-000000855001', null, true)) = 'לוק קיץ,לוק ערב,לוק בלי מוצרים באתר,לוק מלא',
                     'the preview: every look by position, published or not, with or without products');
reset role;
set session_replication_role = replica;
update public.stores set status = 'published', published_at = now() where id in ('00000000-0000-0000-0000-000000855001', '00000000-0000-0000-0000-000000855002');
set session_replication_role = origin;
set local role service_role;
create temp table sf85 as select public.sf_looks('00000000-0000-0000-0000-000000855001', null, false) j;
select pg_temp.check(pg_temp.titles((select j from sf85)) = 'לוק קיץ,לוק מלא',
                     'published looks with a product on the site only: ' || pg_temp.titles((select j from sf85)));
select pg_temp.check(pg_temp.slugs((select j->0->'items' from sf85)) = 'shirt,pants', 'a look''s products: on the site only (not the inactive one), by position');
select pg_temp.check(pg_temp.slugs((select j->1->'items' from sf85)) = 'shirt,pants,belt,hat,scarf',
                     'not the hidden one, the one by a quote, the inactive one: ' || pg_temp.slugs((select j->1->'items' from sf85)));
select pg_temp.check((select j->0 from sf85) = jsonb_build_object(
    'id', '00000000-0000-0000-0000-000000857a01', 'audience', 'women', 'title', 'לוק קיץ', 'caption', 'קליל', 'alt', 'דוגמנית בחולצה',
    'image', pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800'),
    'sizes', jsonb_build_object('400', pg_temp.pic('00000000-0000-0000-0000-00000085b001', '400'), '800', pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800')),
    'translations', '{"en": {"title": "Summer look", "alt": "a"}, "ar": {"title": "إطلالة"}}'::jsonb,
    'items', jsonb_build_array(
      jsonb_build_object('item_id', '00000000-0000-0000-0000-000000851001', 'slug', 'shirt', 'variant_id', '00000000-0000-0000-0000-000000853001', 'position', 1),
      jsonb_build_object('item_id', '00000000-0000-0000-0000-000000851002', 'slug', 'pants', 'variant_id', null, 'position', 2))),
  'a look, exactly (the translations without empty strings): ' || (select (j->0)::text from sf85));
select pg_temp.check((select j->1->'translations' from sf85) = '{}'::jsonb, 'no translations: {}');
select pg_temp.check(public.sf_looks('00000000-0000-0000-0000-000000855001', 'women', false) = (select j from sf85), 'women: both women looks');
select pg_temp.check(public.sf_looks('00000000-0000-0000-0000-000000855001', 'men', false) = '[]'::jsonb, 'men: the men look is not published');
select pg_temp.check(public.sf_looks('00000000-0000-0000-0000-000000855001', 'mixed', false) = '[]'::jsonb, 'mixed: its look has no product on the site');
select pg_temp.check(public.sf_looks('00000000-0000-0000-0000-000000855001', 'kids', false) = '[]'::jsonb
                 and public.sf_looks('00000000-0000-0000-0000-000000855001', 'kids', true) = '[]'::jsonb, 'an unknown audience: []');
select pg_temp.check(pg_temp.titles(public.sf_looks('00000000-0000-0000-0000-000000855001', 'men', true)) = 'לוק ערב'
                 and public.sf_looks('00000000-0000-0000-0000-000000855001', 'men', true)->0->'items'->0->>'variant_id' is null
                 and public.sf_looks('00000000-0000-0000-0000-000000855001', 'men', true)->0->'items'->0->>'slug' = 'shirt',
                     'the preview of men: the unpublished look; a variant no longer active is not named');
select pg_temp.check(public.sf_looks('00000000-0000-0000-0000-000000855001', 'mixed', true)->0->'items' = '[]'::jsonb,
                     'the preview keeps a look without a product on the site (items [])');
-- each store its own looks
select pg_temp.check(pg_temp.titles(public.sf_looks('00000000-0000-0000-0000-000000855002', null, false)) = 'B look'
                 and public.sf_looks('00000000-0000-0000-0000-000000855002', null, false)->0->'items'->0->>'item_id' = '00000000-0000-0000-0000-000000852001',
                     'B''s store: B''s look and product only');
select pg_temp.check(public.sf_looks('00000000-0000-0000-0000-0000000855ff', null, true) is null and public.sf_looks(null, null, true) is null, 'an unknown store: null');
-- a product that leaves the site leaves the look; a look left with none leaves the list
reset role;
update public.catalog_items set publish_online = false where id = '00000000-0000-0000-0000-000000852001';
set local role service_role;
select pg_temp.check(public.sf_looks('00000000-0000-0000-0000-000000855002', null, false) = '[]'::jsonb, 'B''s only product off the site: no look');
reset role;
update public.catalog_items set publish_online = true where id = '00000000-0000-0000-0000-000000852001';
update public.store_looks set published = false where id = '00000000-0000-0000-0000-000000857b01';
set local role service_role;
select pg_temp.check(public.sf_looks('00000000-0000-0000-0000-000000855002', null, false) = '[]'::jsonb, 'unpublished: not shown');
reset role;
-- a paused store: null again, the preview still works
set session_replication_role = replica;
update public.stores set status = 'paused' where id = '00000000-0000-0000-0000-000000855001';
set session_replication_role = origin;
set local role service_role;
select pg_temp.check(public.sf_looks('00000000-0000-0000-0000-000000855001', null, false) is null
                 and jsonb_array_length(public.sf_looks('00000000-0000-0000-0000-000000855001', null, true)) = 4, 'a paused store: null; the preview: 4');
reset role;
set session_replication_role = replica;
update public.stores set status = 'published' where id = '00000000-0000-0000-0000-000000855001';
set session_replication_role = origin;
-- at most 60
insert into public.store_looks (id, store_id, audience, title, image, position, published)
  select ('00000000-0000-0000-0000-0000008580' || lpad(n::text, 2, '0'))::uuid, '00000000-0000-0000-0000-000000855001', 'men', 'L' || n,
         pg_temp.pic('00000000-0000-0000-0000-00000085b001', '800'), 10 + n, true from generate_series(1, 70) n;
insert into public.store_look_items (look_id, item_id)
  select ('00000000-0000-0000-0000-0000008580' || lpad(n::text, 2, '0'))::uuid, '00000000-0000-0000-0000-000000851002' from generate_series(1, 70) n;
set local role service_role;
select pg_temp.check(jsonb_array_length(public.sf_looks('00000000-0000-0000-0000-000000855001', null, false)) = 60
                 and public.sf_looks('00000000-0000-0000-0000-000000855001', null, false)->0->>'title' = 'לוק קיץ'
                 and public.sf_looks('00000000-0000-0000-0000-000000855001', null, false)->59->>'title' = 'L58', 'at most 60 looks, the first by position');
select pg_temp.check(jsonb_array_length(public.sf_looks('00000000-0000-0000-0000-000000855001', 'men', false)) = 60
                 and public.sf_looks('00000000-0000-0000-0000-000000855001', 'men', false)->0->>'title' = 'L1', 'at most 60 of an audience');
reset role;

-- ---- 6. who may call sf_looks ---------------------------------------------------------------------------------------------------
select pg_temp.check(not has_function_privilege('anon', 'public.sf_looks(uuid, text, boolean)', 'execute')
                 and not has_function_privilege('authenticated', 'public.sf_looks(uuid, text, boolean)', 'execute')
                 and has_function_privilege('service_role', 'public.sf_looks(uuid, text, boolean)', 'execute')
                 and not exists (select 1 from pg_proc p, aclexplode(p.proacl) a
                                  where p.oid = 'public.sf_looks(uuid, text, boolean)'::regprocedure and a.grantee = 0),
                     'sf_looks: service_role only (not PUBLIC, anon, authenticated)');
select pg_temp.check(not has_function_privilege('authenticated', 'public.store_looks_guard()', 'execute')
                 and not has_function_privilege('anon', 'public.store_look_items_guard()', 'execute')
                 and not has_function_privilege('anon', 'public.store_look_url_ok(text, uuid)', 'execute'),
                     'the triggers'' functions are not callable from the API');
set local role anon;
select pg_temp.refused($q$select public.sf_looks('00000000-0000-0000-0000-000000855001', null, false)$q$, 'anon calls sf_looks');
reset role;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000850a1');
select pg_temp.refused($q$select public.sf_looks('00000000-0000-0000-0000-000000855001', null, true)$q$, 'the owner calls sf_looks (the preview only through the storefront)');
reset role;

rollback;
