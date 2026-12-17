-- ============================================================================================================================
-- Migration 20261217008000 — 2.139.0: the storefront's order pages ("order received", "my order") in the shopper's language.
-- Prepared only: NOT applied to the live database (the owner runs it in the SQL Editor, as ONE script; lock_timeout 5s).
-- Runs after 20261216007900 (orders.lang, order_lines.shopper_name) and 20261214007700 (sf_order_view's latest text): it stops
-- at the top without them, changing nothing. No table, column, row, check or grant changes — one function is replaced, with the
-- same signature (create or replace). Idempotent.
--
--   sf_order_view(public.orders)  the same object as 7700's, plus — only when there is something to put in them:
--     'lang'                       the order's language (orders.lang), only when it is not null;
--     lines[i].'shopper_name'      the product's name in the shopper's language (order_lines.shopper_name), only when it is
--                                  not null and not ''. 'name' (the invoice's) is unchanged.
--   An order with no lang and no shopper names gets exactly the JSON it got before (tests/sql/order-view-shopper-names.check.sql
--   compares it with 7700's answer on the same rows).
--
-- md5 of prosrc, old (7700's text — compare with the live database BEFORE running) → new (AFTER):
--   select md5(replace(p.prosrc, E'\r', '')) from pg_proc p where p.oid = 'public.sf_order_view(public.orders)'::regprocedure;
--   sf_order_view(public.orders)   of 7700   66c9a55fce500f62f5e26f66801bc2a9 → 20492f02eadcd9ae90f7392210dc764b
-- Running 20261214007700 (or 6900 / 3600 / 3500) again after it brings back the view without the two keys — then run this one
-- again. Tested on a local Postgres 16: tests/sql/order-view-shopper-names.check.sql. The rollback is at the end.
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. after 20261216007900 and 20261214007700 ----------------------------------------------------------------------------
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'orders' and column_name = 'lang')
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'order_lines' and column_name = 'shopper_name')
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'orders' and column_name = 'invoice_external')
     or to_regprocedure('public.sf_order_view(public.orders)') is null
     or to_regprocedure('public.allocation_awaiting(public.documents)') is null then
    raise exception 'migration 20261217008000 runs after 20261216007900 (the store''s languages) and 20261214007700 (external invoices) — run them first; nothing was changed';
  end if;
end $$;

-- ---- 1. sf_order_view ----------------------------------------------------------------------------------------------------
-- as 20261214007700_external_invoices_live_store — 2.139: + 'lang' (when set) and lines[i] + 'shopper_name' (when not empty).
-- Nothing else changes.
create or replace function public.sf_order_view(o public.orders) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', o.id, 'number', o.number, 'status', o.payment_status, 'test', o.is_test, 'currency', o.currency,
    'subtotal', trim_scale(o.subtotal), 'discount', trim_scale(o.discount), 'shipping', trim_scale(o.shipping), 'total', trim_scale(o.total),
    'coupon', o.coupon_code, 'method', o.delivery_method, 'name', o.customer_name, 'provider', o.provider, 'page', o.provider_page,
    'created_at', o.created_at, 'expires_at', o.expires_at, 'paid_at', o.paid_at,
    'fulfillment', o.fulfillment_status, 'tracking', o.tracking_number, 'tracking_url', o.tracking_url,
    'document', o.document_status, 'request', o.request_kind, 'refunded', trim_scale(o.refunded_total), 'state', o.state,
    -- 2.128: the invoice is issued outside (יש חשבונית) — the store shows "the invoice will be emailed", never a document link
    'invoice_external', o.invoice_external,
    'doc_token', (select d.share_token from public.documents d where d.id = o.document_id and d.business_id = o.business_id),
    -- 2.119: the document waits for its allocation number — the store shows "ממתין למספר הקצאה" instead of the link
    'doc_awaiting', coalesce((select public.allocation_awaiting(d) from public.documents d where d.id = o.document_id and d.business_id = o.business_id), false),
    'lines', coalesce((select jsonb_agg(jsonb_build_object('name', x.name, 'variant', x.variant_label, 'qty', x.qty,
                                                           'price', trim_scale(x.unit_price), 'total', trim_scale(x.line_total), 'image', x.image_url)
                                        -- 2.139: the product's name in the shopper's language — only when there is one
                                        || case when coalesce(x.shopper_name, '') <> '' then jsonb_build_object('shopper_name', x.shopper_name)
                                                else '{}'::jsonb end
                                        order by x.position) from public.order_lines x where x.order_id = o.id), '[]'::jsonb))
  -- 2.139: the shopper's language (sf_order_lang) — only when set
  || case when o.lang is not null then jsonb_build_object('lang', o.lang) else '{}'::jsonb end
$$;
-- the servers only, as before (create or replace keeps the grants; said again so a fresh database ends the same)
revoke execute on function public.sf_order_view(public.orders) from public, anon, authenticated;

-- ---- rollback (by hand, only to undo it) -----------------------------------------------------------------------------------
--   run the "create or replace function public.sf_order_view" of 20261214007700_external_invoices_live_store.sql again (that
--   statement only — NOT the whole file): the order pages get the object without 'lang' and 'shopper_name'. Nothing else to undo.
