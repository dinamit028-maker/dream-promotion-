-- The order pages in the shopper's language (migration 20261217008000 — sf_order_view + 'lang' / lines[i].'shopper_name') on a
-- real Postgres (tests/sql/run.sh). Fixtures only (fictional: 050-00000NN phones, example.test emails):
--   "Shop80" owner A — orders 1 (two lines, no shopper names; one of them '') and 2 (gets 'en' and a shopper name later)
--   "Other80" owner B — order 9 (no language)
-- 1. With these rows in place: 7700's sf_order_view answers, then 8000 runs twice — every answer is byte-identical.
-- 2. Order 2 in English with a shopper name: both keys there; nothing else changes; the other orders unchanged.
-- 3. md5 of the new text, the grants. Everything is rolled back at the end (the other checks keep the database as it was).
-- Every check raises "CHECK FAILED: …" when the database does not behave.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function pg_temp.check(ok boolean, msg text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'CHECK FAILED: %', msg; end if; end $$;

begin;
-- 7700's sf_order_view (the text the live database has before 8000; other checks may have put another one back)
\ir ../../supabase/migrations/20261214007700_external_invoices_live_store.sql
select pg_temp.check((select md5(replace(prosrc, E'\r', '')) from pg_proc where oid = 'public.sf_order_view(public.orders)'::regprocedure)
                     = '66c9a55fce500f62f5e26f66801bc2a9', 'before: 7700''s sf_order_view');

-- ---- the world --------------------------------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000800a1', 'owner-a@shop80.example.test'), ('00000000-0000-0000-0000-0000000800b1', 'owner-b@other80.example.test');
insert into public.businesses (id, name, slug) values
  ('00000000-0000-0000-0000-00000080b001', 'Shop80', 'shop-80'), ('00000000-0000-0000-0000-00000080b002', 'Other80', 'other-80');
insert into public.business_members (business_id, user_id, role, access) values
  ('00000000-0000-0000-0000-00000080b001', '00000000-0000-0000-0000-0000000800a1', 'owner', 'full'),
  ('00000000-0000-0000-0000-00000080b002', '00000000-0000-0000-0000-0000000800b1', 'owner', 'full');
insert into public.stores (id, business_id, name, phone, email, slug) values
  ('00000000-0000-0000-0000-000000805001', '00000000-0000-0000-0000-00000080b001', 'Shop80', '03-0000081', 'shop@shop80.example.test', 'shop-80'),
  ('00000000-0000-0000-0000-000000805002', '00000000-0000-0000-0000-00000080b002', 'Other80', '03-0000082', '', 'other-80');
insert into public.orders (id, business_id, store_id, number, token_hash, subtotal, total, customer_name, customer_phone, customer_email, delivery_method,
                           terms_accepted_at, provider, expires_at, payment_status) values
  ('00000000-0000-0000-0000-000000809001', '00000000-0000-0000-0000-00000080b001', '00000000-0000-0000-0000-000000805001', 1, rpad('f80a', 64, '0'), 50, 50,
   'קונה בדויה', '0500000081', 'buyer1@example.test', 'pickup', now(), 'mock', now() + interval '15 minutes', 'pending'),
  ('00000000-0000-0000-0000-000000809002', '00000000-0000-0000-0000-00000080b001', '00000000-0000-0000-0000-000000805001', 2, rpad('f80b', 64, '0'), 60, 60,
   'קונה בדוי', '0500000082', 'buyer2@example.test', 'pickup', now(), 'mock', now() + interval '15 minutes', 'pending'),
  ('00000000-0000-0000-0000-000000809009', '00000000-0000-0000-0000-00000080b002', '00000000-0000-0000-0000-000000805002', 1, rpad('f80c', 64, '0'), 20, 20,
   'קונה של אחר', '0500000083', 'buyer3@example.test', 'pickup', now(), 'mock', now() + interval '15 minutes', 'pending');
insert into public.order_lines (order_id, business_id, name, variant_label, image_url, unit_price, qty, line_total, position, shopper_name) values
  ('00000000-0000-0000-0000-000000809001', '00000000-0000-0000-0000-00000080b001', 'שקית בד', 'כחול', 'https://img.example.test/a.webp', 40, 1, 40, 0, null),
  ('00000000-0000-0000-0000-000000809001', '00000000-0000-0000-0000-00000080b001', 'שקית נייר', '', '', 10, 1, 10, 1, ''),
  ('00000000-0000-0000-0000-000000809002', '00000000-0000-0000-0000-00000080b001', 'שקית בד', '', '', 40, 1, 40, 0, null),
  ('00000000-0000-0000-0000-000000809002', '00000000-0000-0000-0000-00000080b001', 'שקית נייר', '', '', 10, 2, 20, 1, null),
  ('00000000-0000-0000-0000-000000809009', '00000000-0000-0000-0000-00000080b002', 'שקית של אחר', '', '', 20, 1, 20, 0, null);
-- an empty order (no lines) too
insert into public.orders (id, business_id, store_id, number, token_hash, subtotal, total, customer_name, customer_phone, customer_email, delivery_method,
                           terms_accepted_at, provider, expires_at, payment_status) values
  ('00000000-0000-0000-0000-000000809003', '00000000-0000-0000-0000-00000080b001', '00000000-0000-0000-0000-000000805001', 3, rpad('f80d', 64, '0'), 5, 5,
   'קונה בדויה', '0500000084', 'buyer4@example.test', 'pickup', now(), 'mock', now() + interval '15 minutes', 'pending');

-- ---- 1. 7700's answers, then 8000 twice: the same bytes ------------------------------------------------------------------------
create temp table before80 on commit drop as
  select o.id, public.sf_order_view(o)::text as v from public.orders o where o.business_id in ('00000000-0000-0000-0000-00000080b001', '00000000-0000-0000-0000-00000080b002');
select pg_temp.check((select count(*) from before80) = 4, 'four orders');

\ir ../../supabase/migrations/20261217008000_order_view_shopper_names.sql
\ir ../../supabase/migrations/20261217008000_order_view_shopper_names.sql

select pg_temp.check(public.sf_order_view(o)::text = b.v, 'no language, no shopper name: the same JSON as 7700 — order ' || o.number || ' of ' || o.business_id)
  from public.orders o join before80 b on b.id = o.id;
select pg_temp.check(not (public.sf_order_view(o) ? 'lang')
                     and not exists (select 1 from jsonb_array_elements(public.sf_order_view(o)->'lines') l where l ? 'shopper_name'),
                     'no "lang" key and no "shopper_name" key (an empty shopper name too) — order ' || o.number)
  from public.orders o join before80 b on b.id = o.id;

-- ---- 2. order 2 in English, with one shopper name ----------------------------------------------------------------------------
update public.orders set lang = 'en' where id = '00000000-0000-0000-0000-000000809002';
update public.order_lines set shopper_name = 'Cloth bag' where order_id = '00000000-0000-0000-0000-000000809002' and position = 0;
select pg_temp.check(public.sf_order_view(o)->>'lang' = 'en', 'the order''s language')
  from public.orders o where o.id = '00000000-0000-0000-0000-000000809002';
select pg_temp.check(public.sf_order_view(o)->'lines'->0->>'shopper_name' = 'Cloth bag'
                     and public.sf_order_view(o)->'lines'->0->>'name' = 'שקית בד'
                     and not (public.sf_order_view(o)->'lines'->1 ? 'shopper_name'), 'the shopper name on its line only; the name unchanged')
  from public.orders o where o.id = '00000000-0000-0000-0000-000000809002';
-- without the two keys: exactly 7700's answer
select pg_temp.check(
         (select (public.sf_order_view(o) - 'lang')
                 || jsonb_build_object('lines', (select jsonb_agg(l - 'shopper_name' order by n) from jsonb_array_elements(public.sf_order_view(o)->'lines') with ordinality e(l, n)))
            from public.orders o where o.id = '00000000-0000-0000-0000-000000809002')
         = (select v::jsonb from before80 where id = '00000000-0000-0000-0000-000000809002'), 'nothing else changes in the order with a language');
select pg_temp.check(public.sf_order_view(o)::text = b.v, 'the other orders unchanged — order ' || o.number || ' of ' || o.business_id)
  from public.orders o join before80 b on b.id = o.id where o.id <> '00000000-0000-0000-0000-000000809002';
-- a language with no shopper names (Arabic set, nothing translated): 'lang' only
update public.orders set lang = 'ar' where id = '00000000-0000-0000-0000-000000809001';
select pg_temp.check(public.sf_order_view(o)->>'lang' = 'ar'
                     and not exists (select 1 from jsonb_array_elements(public.sf_order_view(o)->'lines') l where l ? 'shopper_name')
                     and (public.sf_order_view(o) - 'lang')::text = (select v from before80 where id = o.id), 'a language without shopper names: "lang" only')
  from public.orders o where o.id = '00000000-0000-0000-0000-000000809001';
-- the storefront's two entry points carry it
select pg_temp.check(public.sf_order('00000000-0000-0000-0000-000000805001', rpad('f80b', 64, '0'))->>'lang' = 'en'
                     and public.sf_order_by_id('00000000-0000-0000-0000-000000805001', '00000000-0000-0000-0000-000000809002')->'lines'->0->>'shopper_name' = 'Cloth bag',
                     'sf_order / sf_order_by_id');

-- ---- 3. the text and the grants -----------------------------------------------------------------------------------------------
select pg_temp.check((select md5(replace(prosrc, E'\r', '')) from pg_proc where oid = 'public.sf_order_view(public.orders)'::regprocedure)
                     = '20492f02eadcd9ae90f7392210dc764b', 'after: the md5 in the migration''s header');
select pg_temp.check(not has_function_privilege('anon', 'public.sf_order_view(public.orders)', 'execute')
                     and not has_function_privilege('authenticated', 'public.sf_order_view(public.orders)', 'execute')
                     and (select prosecdef from pg_proc where oid = 'public.sf_order_view(public.orders)'::regprocedure),
                     'the order view: still the servers'' only, security definer');
rollback;
