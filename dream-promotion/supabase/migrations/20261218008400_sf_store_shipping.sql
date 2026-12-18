-- ============================================================================================================================
-- Migration 20261218008400 — sf_store_shipping: the store's real delivery terms, for the product page's JSON-LD
-- (Offer.shippingDetails).
-- Run on the live database 18.12.2026 (owner's approval, after PR #156; md5 checked). Runs after 20261006003500 (stores.delivery_enabled / delivery_price / free_delivery_over) and
-- 20261006003700 (store_access): it stops at the top without them, changing nothing.
-- Additions only and idempotent: one new function (create or replace — nothing of that name existed). No function replaced;
-- no table, column, policy or row touched.
--
--   sf_store_shipping(p_store uuid) → jsonb
--     null  — no such store, or a store shoppers cannot see now (store_access(s) <> 'public': not published, or published
--             with the owner's password lock, or closed) — never the terms of a store the public cannot open.
--     else  {"delivery": null | {"price": <stores.delivery_price>, "free_over": <stores.free_delivery_over | null>},
--            "country": stores.country, "currency": stores.currency}
--     delivery is null when stores.delivery_enabled is false, and also when the store cannot sell on the site now
--     (public.sf_can_buy(s) of 3500 — the cart's own 'can_checkout' rule: selling switched on, pickup or delivery, a payment
--     terminal connected): a catalog store never declares shipping nobody can order. A store in test mode still gets it
--     (no store_live_open here — the owner's decision, later). The numbers are the cart's own (sf_cart_view_at, 7700,
--     'shipping' → 'delivery'): price = the cart's 'base' (trim_scale(delivery_price)); free_over = trim_scale(free_delivery_over),
--     null = never free (sf_delivery_price: free only when free_over is not null and the net reaches it; the stores check
--     keeps it null or 1–100000, so 0 never happens). No pickup, no notes, nothing else.
--   plpgsql (not sql — see 8200: a security definer SQL function is planned again on every call), stable, security definer,
--   search_path = public. Execute: service_role only (revoked from public, anon, authenticated — as every sf_* function).
--
-- Tested on a local Postgres 16: tests/sql/sf-store-shipping.check.sql (the file run twice).
-- md5 of prosrc (new), select md5(replace(p.prosrc, E'\r', '')) from pg_proc p where p.oid = 'public.sf_store_shipping(uuid)'::regprocedure;
--   sf_store_shipping(uuid)   new   e662b024a1e46c035d27f2ecfa7e594a
-- The rollback is at the end.
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. after 3500 and 3700 -------------------------------------------------------------------------------------------------
do $$ begin
  if (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'stores'
         and column_name in ('delivery_enabled', 'delivery_price', 'free_delivery_over', 'country', 'currency', 'status')) <> 6
     or to_regprocedure('public.store_access(public.stores)') is null
     or to_regprocedure('public.sf_can_buy(public.stores)') is null then
    raise exception '8400: run 20261006003500 and 20261006003700 first — nothing changed';
  end if;
end $$;

-- ---- 1. the function --------------------------------------------------------------------------------------------------------
create or replace function public.sf_store_shipping(p_store uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.stores;
begin
  select * into s from public.stores where id = p_store;
  if s.id is null or public.store_access(s) <> 'public' then return null; end if;
  return jsonb_build_object(
    'delivery', case when s.delivery_enabled and public.sf_can_buy(s) then jsonb_build_object(
                  'price', trim_scale(s.delivery_price), 'free_over', trim_scale(s.free_delivery_over)) end,
    'country', s.country,
    'currency', s.currency);
end $$;

-- ---- 2. the servers only ----------------------------------------------------------------------------------------------------
revoke execute on function public.sf_store_shipping(uuid) from public, anon, authenticated;
grant execute on function public.sf_store_shipping(uuid) to service_role;

-- ---- rollback (by hand, only to undo it) -----------------------------------------------------------------------------------
--   Nothing reads it but the storefront's product page. To switch it off without touching anything else:
--     revoke execute on function public.sf_store_shipping(uuid) from service_role;
--   (the storefront must stop calling it first, or its product pages log a refused call and show no shippingDetails).
--   Removing the function itself is a separate statement the owner runs by hand in the SQL Editor.
-- ============================================================================================================================
