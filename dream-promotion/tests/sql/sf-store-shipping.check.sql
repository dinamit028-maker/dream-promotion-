-- sf_store_shipping (migration 20261218008400) on a real Postgres (tests/sql/run.sh). Fixtures only (fictional: 03-00000NN
-- phones, example.test emails). Four stores, one per business:
--   "Ship84a" published, delivery on, 29.90, free over 250        "Ship84b" published, delivery off (pickup only)
--   "Ship84c" published, delivery on, 15, never free (null)       "Ship84d" delivery on — draft, then paused, then published
--                                                                  with the owner's password lock: always null
--   "Ship84e" published, delivery on — but cannot sell (checkout off, then on without a terminal): delivery null
-- a, b, c, d sell on the site (checkout on, a test terminal) — sf_can_buy true; e does not.
-- 1. The answers (and the cart's 'base' / 'free_over' for the same store — the same numbers). 2. Unknown id → null.
-- 3. Who may call it: service_role only. 4. The file run twice; the function's text. Everything is rolled back at the end.
-- Every check raises "CHECK FAILED: …" when the database does not behave.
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

begin;
-- ---- the world --------------------------------------------------------------------------------------------------------------
insert into public.businesses (id, name, slug) values
  ('00000000-0000-0000-0000-00000084b001', 'Ship84a', 'ship-84a'), ('00000000-0000-0000-0000-00000084b002', 'Ship84b', 'ship-84b'),
  ('00000000-0000-0000-0000-00000084b003', 'Ship84c', 'ship-84c'), ('00000000-0000-0000-0000-00000084b004', 'Ship84d', 'ship-84d'),
  ('00000000-0000-0000-0000-00000084b005', 'Ship84e', 'ship-84e');
insert into public.stores (id, business_id, name, phone, email, slug, currency, country) values
  ('00000000-0000-0000-0000-000000845001', '00000000-0000-0000-0000-00000084b001', 'Ship84a', '03-0000084', 'a@ship84.example.test', 'ship-84a', 'ILS', 'IL'),
  ('00000000-0000-0000-0000-000000845002', '00000000-0000-0000-0000-00000084b002', 'Ship84b', '03-0000085', '', 'ship-84b', 'ILS', 'IL'),
  ('00000000-0000-0000-0000-000000845003', '00000000-0000-0000-0000-00000084b003', 'Ship84c', '03-0000086', '', 'ship-84c', 'USD', 'US'),
  ('00000000-0000-0000-0000-000000845004', '00000000-0000-0000-0000-00000084b004', 'Ship84d', '03-0000087', '', 'ship-84d', 'ILS', 'IL'),
  ('00000000-0000-0000-0000-000000845005', '00000000-0000-0000-0000-00000084b005', 'Ship84e', '03-0000088', '', 'ship-84e', 'ILS', 'IL');
-- the settings as the owner's screens leave them (guard triggers off: they want a terminal and an owner to open selling)
set session_replication_role = replica;
update public.stores set delivery_enabled = true, delivery_price = 29.90, free_delivery_over = 250, pickup_enabled = true,
       pickup_note = 'pickup note', delivery_note = 'delivery note'
 where id = '00000000-0000-0000-0000-000000845001';
update public.stores set delivery_enabled = false, delivery_price = 40, free_delivery_over = 300, pickup_enabled = true
 where id = '00000000-0000-0000-0000-000000845002';
update public.stores set delivery_enabled = true, delivery_price = 15, free_delivery_over = null
 where id = '00000000-0000-0000-0000-000000845003';
update public.stores set delivery_enabled = true, delivery_price = 20, free_delivery_over = 100
 where id = '00000000-0000-0000-0000-000000845004';
update public.stores set delivery_enabled = true, delivery_price = 25, free_delivery_over = 200, checkout_enabled = false
 where id = '00000000-0000-0000-0000-000000845005';
update public.stores set checkout_enabled = true
 where id in ('00000000-0000-0000-0000-000000845001', '00000000-0000-0000-0000-000000845002', '00000000-0000-0000-0000-000000845003',
              '00000000-0000-0000-0000-000000845004');
insert into public.payment_accounts (business_id, provider, mode, sealed)
  select b, 'mock', 'test', 'v1.fixture-84' from unnest(array['00000000-0000-0000-0000-00000084b001', '00000000-0000-0000-0000-00000084b002',
    '00000000-0000-0000-0000-00000084b003', '00000000-0000-0000-0000-00000084b004']::uuid[]) b;
update public.stores set status = 'published', published_at = now()
 where id in ('00000000-0000-0000-0000-000000845001', '00000000-0000-0000-0000-000000845002', '00000000-0000-0000-0000-000000845003',
              '00000000-0000-0000-0000-000000845005');
set session_replication_role = origin;

-- ---- 4 (first). the file again, twice ----------------------------------------------------------------------------------------
create temp table src84 as select md5(replace(p.prosrc, E'\r', '')) m from pg_proc p where p.oid = 'public.sf_store_shipping(uuid)'::regprocedure;
\i supabase/migrations/20261218008400_sf_store_shipping.sql
\i supabase/migrations/20261218008400_sf_store_shipping.sql
select pg_temp.check((select m from src84) = (select md5(replace(p.prosrc, E'\r', '')) from pg_proc p
                      where p.oid = 'public.sf_store_shipping(uuid)'::regprocedure), 'the same text after running the file twice');
select pg_temp.check((select count(*) from pg_proc where proname = 'sf_store_shipping') = 1, 'one function of that name');
select pg_temp.check((select p.provolatile = 's' and p.prosecdef and l.lanname = 'plpgsql' and p.proconfig = array['search_path=public']
                        and p.prorettype = 'jsonb'::regtype
                        from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = 'public.sf_store_shipping(uuid)'::regprocedure),
                     'plpgsql, stable, security definer, search_path = public, returns jsonb');

-- ---- 1. the answers -----------------------------------------------------------------------------------------------------------
select pg_temp.check(public.sf_store_shipping('00000000-0000-0000-0000-000000845001')
                     = '{"delivery": {"price": 29.9, "free_over": 250}, "country": "IL", "currency": "ILS"}'::jsonb,
                     'delivery on with free over: ' || coalesce(public.sf_store_shipping('00000000-0000-0000-0000-000000845001')::text, 'null'));
select pg_temp.check(public.sf_store_shipping('00000000-0000-0000-0000-000000845002')
                     = '{"delivery": null, "country": "IL", "currency": "ILS"}'::jsonb,
                     'delivery off: delivery null (its price and free-over not shown): '
                     || coalesce(public.sf_store_shipping('00000000-0000-0000-0000-000000845002')::text, 'null'));
select pg_temp.check(public.sf_store_shipping('00000000-0000-0000-0000-000000845003')
                     = '{"delivery": {"price": 15, "free_over": null}, "country": "US", "currency": "USD"}'::jsonb,
                     'never free: free_over null: ' || coalesce(public.sf_store_shipping('00000000-0000-0000-0000-000000845003')::text, 'null'));
select pg_temp.check((select array_agg(k order by k) from jsonb_object_keys(public.sf_store_shipping('00000000-0000-0000-0000-000000845001')) k)
                     = array['country', 'currency', 'delivery']
                     and (select array_agg(k order by k) from jsonb_object_keys(public.sf_store_shipping('00000000-0000-0000-0000-000000845001')->'delivery') k)
                     = array['free_over', 'price'], 'no pickup, no notes, nothing else');
-- the same numbers as the cart (sf_cart_view_at → shipping.delivery: 'base' and 'free_over') of the same store, empty cart
select pg_temp.check((select (v->'shipping'->'delivery'->'base') = (public.sf_store_shipping(s.id)->'delivery'->'price')
                         and (v->'shipping'->'delivery'->'free_over') = (public.sf_store_shipping(s.id)->'delivery'->'free_over')
                        from public.stores s, public.sf_cart_view_at(s, null::public.store_carts, false) v
                       where s.id = '00000000-0000-0000-0000-000000845001'),
                     'the cart shows the same price and free-over');
select pg_temp.check((select (v->'shipping'->'delivery'->'free_over') = 'null'::jsonb
                        from public.stores s, public.sf_cart_view_at(s, null::public.store_carts, false) v
                       where s.id = '00000000-0000-0000-0000-000000845003')
                     and public.sf_store_shipping('00000000-0000-0000-0000-000000845003')->'delivery'->'free_over' = 'null'::jsonb,
                     'never free: null in the cart and here');

select pg_temp.check((select bool_and(public.sf_can_buy(s) = (s.id <> '00000000-0000-0000-0000-000000845005')) from public.stores s
                       where s.business_id::text like '00000000-0000-0000-0000-00000084b00%'), 'the fixtures: a–d can sell, e cannot');

-- delivery on but the store cannot sell: no shipping declared (a catalog store)
select pg_temp.check(public.sf_store_shipping('00000000-0000-0000-0000-000000845005')
                     = '{"delivery": null, "country": "IL", "currency": "ILS"}'::jsonb,
                     'delivery on, checkout off: delivery null: ' || coalesce(public.sf_store_shipping('00000000-0000-0000-0000-000000845005')::text, 'null'));
set session_replication_role = replica;
update public.stores set checkout_enabled = true where id = '00000000-0000-0000-0000-000000845005';
set session_replication_role = origin;
select pg_temp.check(not public.sf_can_buy(s) and public.sf_store_shipping(s.id)->'delivery' = 'null'::jsonb,
                     'delivery on, checkout on, no terminal: delivery null')
  from public.stores s where s.id = '00000000-0000-0000-0000-000000845005';
insert into public.payment_accounts (business_id, provider, mode, sealed) values ('00000000-0000-0000-0000-00000084b005', 'mock', 'test', 'v1.fixture-84');
select pg_temp.check(public.sf_store_shipping('00000000-0000-0000-0000-000000845005')
                     = '{"delivery": {"price": 25, "free_over": 200}, "country": "IL", "currency": "ILS"}'::jsonb,
                     'the same store once it can sell (a test terminal — test mode still gets it): its terms');

-- a store shoppers cannot see: draft, paused, published with the password lock → null
select pg_temp.check(public.sf_store_shipping('00000000-0000-0000-0000-000000845004') is null, 'a draft store: null');
set session_replication_role = replica;
update public.stores set status = 'paused' where id = '00000000-0000-0000-0000-000000845004';
set session_replication_role = origin;
select pg_temp.check(public.sf_store_shipping('00000000-0000-0000-0000-000000845004') is null, 'a paused store: null');
set session_replication_role = replica;
update public.stores set status = 'published', published_at = now(), storefront_password = 'pw-84-fixture', password_lock = true
 where id = '00000000-0000-0000-0000-000000845004';
set session_replication_role = origin;
select pg_temp.check(public.store_access(s) = 'password' and public.sf_store_shipping(s.id) is null, 'published but locked with a password: null')
  from public.stores s where s.id = '00000000-0000-0000-0000-000000845004';
set session_replication_role = replica;
update public.stores set password_lock = false where id = '00000000-0000-0000-0000-000000845004';
set session_replication_role = origin;
select pg_temp.check(public.sf_store_shipping('00000000-0000-0000-0000-000000845004')
                     = '{"delivery": {"price": 20, "free_over": 100}, "country": "IL", "currency": "ILS"}'::jsonb,
                     'the same store once open to the public: its terms');

-- ---- 2. unknown id ------------------------------------------------------------------------------------------------------------
select pg_temp.check(public.sf_store_shipping('00000000-0000-0000-0000-0000008459ff') is null, 'an unknown store: null');
select pg_temp.check(public.sf_store_shipping(null) is null, 'no store: null');

-- ---- 3. who may call it -------------------------------------------------------------------------------------------------------
select pg_temp.check(not has_function_privilege('anon', 'public.sf_store_shipping(uuid)', 'execute')
                 and not has_function_privilege('authenticated', 'public.sf_store_shipping(uuid)', 'execute')
                 and has_function_privilege('service_role', 'public.sf_store_shipping(uuid)', 'execute')
                 and not exists (select 1 from pg_proc p, aclexplode(p.proacl) a
                                  where p.oid = 'public.sf_store_shipping(uuid)'::regprocedure and a.grantee = 0),
                     'execute: service_role only (not PUBLIC, anon, authenticated)');
set local role anon;
select pg_temp.refused($q$select public.sf_store_shipping('00000000-0000-0000-0000-000000845001')$q$, 'anon calls it');
reset role;
set local role authenticated;
select pg_temp.refused($q$select public.sf_store_shipping('00000000-0000-0000-0000-000000845001')$q$, 'authenticated calls it');
reset role;
set local role service_role;
select pg_temp.check(public.sf_store_shipping('00000000-0000-0000-0000-000000845001') is not null, 'service_role calls it');
reset role;

rollback;
