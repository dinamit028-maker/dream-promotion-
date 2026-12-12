-- 2.128.0 QA probes for migration 20261214007700 (written by the tester, independent of external-invoices.check.sql).
-- What this adds: a cashier / another business / anon sees nothing of an external order (the order row, its invoice number and the
-- PayPlus transaction id, the owner's copy, the keys); a store that is not on the allow-list never sells for real and is refused;
-- every kind of document of an external order's sale is refused BEFORE its number (also after the setting is turned off), and no
-- counter moves; the customer's page (sf_order_view) carries no key and no transaction id. Fixtures only (all fictitious).
-- The whole file is one transaction that is rolled back: it leaves nothing for the other checks (they start from empty tables).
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
create or replace function pg_temp.as_user(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, true), set_config('request.jwt.claim.role', 'authenticated', true);
$$;
create or replace function pg_temp.as_server() returns void language sql as $$
  select set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', 'service_role', true);
$$;
create or replace function pg_temp.h(t text) returns text language sql as $$ select encode(sha256(convert_to(t, 'UTF8')), 'hex') $$;
create or replace function pg_temp.issue(r jsonb) returns uuid language plpgsql as $$
declare cols text; id uuid;
begin
  select string_agg(quote_ident(k), ', ') into cols from jsonb_object_keys(r) k;
  execute format('insert into public.documents (%s) select %s from jsonb_populate_record(null::public.documents, $1) returning id', cols, cols) using r into id;
  return id;
end $$;
create or replace function pg_temp.checkout(p_store text, p_cart text, p_item text, p_qty int, p_preview boolean) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  r := public.sf_cart_set(p_store::uuid, pg_temp.h('x78-' || p_cart), p_item::uuid, null, p_qty, 'add', p_preview);
  if r->>'ok' <> 'true' then raise exception 'CHECK FAILED: cart %', r; end if;
  return public.sf_checkout_start(p_store::uuid, pg_temp.h('x78-' || p_cart), pg_temp.h('x78-order-' || p_cart),
    '{"name": "קונה לדוגמה", "phone": "050-0000011", "email": "Buyer@Example.test", "method": "delivery", "city": "עיר", "street": "רחוב",
      "house": "1", "terms": "true"}', '', p_preview);
end $$;
create or replace function pg_temp.ord(p_cart text) returns public.orders language sql as $$
  select * from public.orders where token_hash = pg_temp.h('x78-order-' || p_cart);
$$;
-- a document of the order's sale, of the given type (a credit invoice, a refund receipt …)
create or replace function pg_temp.doc_of(p_type int, p_sale uuid, p_key text) returns uuid language sql as $$
  select pg_temp.issue(jsonb_build_object(
    'user_id', '00000000-0000-0000-0000-0000007800a1', 'business_id', '00000000-0000-0000-0000-00000078b001', 'doc_type', p_type, 'doc_number', 0,
    'doc_date', public.il_today(), 'customer_name', 'קונה לדוגמה',
    'lines', '[{"name": "תיק", "qty": 1, "unitPriceExVat": 33.9, "discountExVat": 0, "totalExVat": 33.9, "vatRate": 18, "kind": 1}]'::jsonb,
    'payments', jsonb_build_array(jsonb_build_object('method', 3, 'cardKind', 1, 'amount', 40, 'date', public.il_today(), 'm', 'card')),
    'before_discount', 33.9, 'discount', 0, 'after_discount', 33.9, 'vat_amount', 6.1, 'total', 40, 'vat_rate', 18,
    'sale_id', p_sale, 'idempotency_key', p_key));
$$;

-- the migration (idempotent; the other checks may have put an older sf_order_view / finance_summary back)
\ir ../../supabase/migrations/20261214007700_external_invoices_live_store.sql

begin;
-- ---- the world: Q1 (company: owner A, editor E, cashier K, viewer V) and Q2 (owner B, not on the allow-list) ------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000007800a1', 'owner@shop78.example.test'), ('00000000-0000-0000-0000-0000007800e1', 'editor@shop78.example.test'),
  ('00000000-0000-0000-0000-0000007800c1', 'cashier@shop78.example.test'), ('00000000-0000-0000-0000-0000007800f1', 'viewer@shop78.example.test'),
  ('00000000-0000-0000-0000-0000007800a2', 'owner@other78.example.test');
insert into public.businesses (id, name, slug) values
  ('00000000-0000-0000-0000-00000078b001', 'Shop78', 'shop-x78'), ('00000000-0000-0000-0000-00000078b002', 'Other78', 'other-x78');
insert into public.business_members (business_id, user_id, role, access) values
  ('00000000-0000-0000-0000-00000078b001', '00000000-0000-0000-0000-0000007800a1', 'owner', 'full'),
  ('00000000-0000-0000-0000-00000078b001', '00000000-0000-0000-0000-0000007800e1', 'editor', 'full'),
  ('00000000-0000-0000-0000-00000078b001', '00000000-0000-0000-0000-0000007800c1', 'editor', 'register'),
  ('00000000-0000-0000-0000-00000078b001', '00000000-0000-0000-0000-0000007800f1', 'viewer', 'full'),
  ('00000000-0000-0000-0000-00000078b002', '00000000-0000-0000-0000-0000007800a2', 'owner', 'full');
update public.profiles set current_business_id = '00000000-0000-0000-0000-00000078b001'
 where id in ('00000000-0000-0000-0000-0000007800a1', '00000000-0000-0000-0000-0000007800e1', '00000000-0000-0000-0000-0000007800c1', '00000000-0000-0000-0000-0000007800f1');
update public.profiles set current_business_id = '00000000-0000-0000-0000-00000078b002' where id = '00000000-0000-0000-0000-0000007800a2';
insert into public.register_settings (user_id, business_id, business_type, vat_rate, dealer_number, legal_name, street, city, entity_type) values
  ('00000000-0000-0000-0000-0000007800a1', '00000000-0000-0000-0000-00000078b001', 'licensed', 18, '000000018', 'חנות לדוגמה בע"מ', 'רחוב', 'עיר', 'company');
insert into public.catalog_items (id, user_id, business_id, name, price, kind, track_stock, stock_qty, slug, publish_online, online_price, sku, active, has_variants) values
  ('00000000-0000-0000-0000-000000781001', '00000000-0000-0000-0000-0000007800a1', '00000000-0000-0000-0000-00000078b001', 'תיק', 50, 'product', true, 10, 'bag-x78', true, 40, 'BAG78', true, false),
  ('00000000-0000-0000-0000-000000781002', '00000000-0000-0000-0000-0000007800a2', '00000000-0000-0000-0000-00000078b002', 'כוס', 30, 'product', true, 10, 'cup-x78', true, 25, 'CUP78', true, false);
insert into public.stores (id, business_id, name, phone, email) values
  ('00000000-0000-0000-0000-000000785001', '00000000-0000-0000-0000-00000078b001', 'Shop78', '03-0000011', 'shop@shop78.example.test'),
  ('00000000-0000-0000-0000-000000785002', '00000000-0000-0000-0000-00000078b002', 'Other78', '03-0000012', '');
insert into public.payment_accounts (business_id, provider, mode, sealed, page_uid, hint) values
  ('00000000-0000-0000-0000-00000078b001', 'payplus', 'test', 'v1.test.shop78', 'page-test-78', 'te78'),
  ('00000000-0000-0000-0000-00000078b002', 'payplus', 'test', 'v1.test.other78', 'page-test-79', 'te79');
update public.stores set checkout_enabled = true, pickup_enabled = true, delivery_enabled = true, delivery_price = 30
 where id in ('00000000-0000-0000-0000-000000785001', '00000000-0000-0000-0000-000000785002');
set local session_replication_role = replica;
update public.stores set status = 'published' where id in ('00000000-0000-0000-0000-000000785001', '00000000-0000-0000-0000-000000785002');
set local session_replication_role = origin;
-- the global switch off for this file (the other checks may have turned it on); the whole file is rolled back
update public.platform_flags set enabled = false where key = 'commerce_live';
-- the platform's owner puts ONLY Q1's store on the allow-list; its production terminal is connected and verified
insert into public.commerce_live_stores (store_id, business_id, note) values ('00000000-0000-0000-0000-000000785001', '00000000-0000-0000-0000-00000078b001', 'Shop78 (fixture)');
insert into public.payment_accounts_live (business_id, sealed, page_uid, hint) values ('00000000-0000-0000-0000-00000078b001', 'v1.live.shop78', 'page-live-78', 'li78');
select public.sf_live_verified('00000000-0000-0000-0000-00000078b001', 'v1.live.shop78');

-- ---- A. the owner opens real selling on Q1 -----------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007800a1');
select public.store_external_invoices_set(true);
select pg_temp.check((public.store_live_confirm(public.store_live_ack_text()))->>'open' = 'true', 'Q1 confirmed');
-- ---- B. Q2 (not on the allow-list): the owner turns the setting on, but real selling is refused and the order stays a test --------
select pg_temp.as_user('00000000-0000-0000-0000-0000007800a2');
select public.store_external_invoices_set(true);
select pg_temp.refused_with($$select public.store_live_confirm(public.store_live_ack_text())$$, 'live_not_granted', 'a store that is not on the list cannot confirm');
select pg_temp.check(not public.store_live_granted('00000000-0000-0000-0000-000000785001'), 'Q2 gets no answer about Q1''s store (false)');
select pg_temp.refused($$insert into public.commerce_live_stores (store_id, business_id) values ('00000000-0000-0000-0000-000000785002', '00000000-0000-0000-0000-00000078b002')$$,
  'an owner cannot add his own store to the allow-list');
select pg_temp.refused($$insert into public.payment_accounts_live (business_id, sealed, page_uid) values ('00000000-0000-0000-0000-00000078b002', 'v1.x', 'p')$$,
  'a browser cannot write a production terminal');
reset role;
set local role service_role;
select pg_temp.as_server();
select pg_temp.check((pg_temp.checkout('00000000-0000-0000-0000-000000785002', 'Q2', '00000000-0000-0000-0000-000000781002', 1, false))
                     @> '{"ok": true, "account": {"mode": "test"}}', 'Q2 checks out on the test terminal');
select pg_temp.check((select is_test and not invoice_external and not live_account from pg_temp.ord('Q2')), 'Q2''s order is a test, not external, not live');

-- ---- C. a real order on Q1 --------------------------------------------------------------------------------------------------------
create temp table docs0 as select (select count(*) from public.documents) as docs, (select coalesce(sum(last_no), 0) from public.document_counters) as counters,
  (select count(*) from public.document_numbering) as numbering;
grant select on docs0 to public;
select pg_temp.check((pg_temp.checkout('00000000-0000-0000-0000-000000785001', 'R1', '00000000-0000-0000-0000-000000781001', 2, false))
                     @> '{"ok": true, "account": {"mode": "live"}}', 'Q1 checks out on the production terminal');
select pg_temp.check((public.sf_order_paid('00000000-0000-0000-0000-000000785001', (pg_temp.ord('R1')).id, 'payplus', 'PP-TXN-7801', 110, 'ILS'))->>'status' = 'paid', 'paid');
select pg_temp.check((public.commerce_record_sale((pg_temp.ord('R1')).id, 18, 16.78))->>'result' = 'ok', 'the sale is recorded');
create temp table r1 as select id, sale_id from public.orders where token_hash = pg_temp.h('x78-order-R1');
grant select on r1 to public;
-- the customer's page (sf_order_view): what it says, and never a key, a token of the terminal or the transaction id
select pg_temp.check((select (public.sf_order_view(o))->>'invoice_external' = 'true' from public.orders o where o.id = (select id from r1)), 'the page says the invoice is separate');
select pg_temp.check((select position('PP-TXN-7801' in (public.sf_order_view(o))::text) = 0 and position('v1.live' in (public.sf_order_view(o))::text) = 0
                             and position('page-live' in (public.sf_order_view(o))::text) = 0 and not ((public.sf_order_view(o)) ? 'provider_txn')
                             and not ((public.sf_order_view(o)) ? 'external_invoice_number') and (public.sf_order_view(o))->'doc_token' = 'null'::jsonb
                      from public.orders o where o.id = (select id from r1)),
  'sf_order_view: no transaction id, no key, no terminal page, no invoice number, no document token');
reset role;

-- ---- D. who can read what ----------------------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007800a1');
select pg_temp.check((select count(*) = 1 from public.orders where id = (select id from r1)) , 'the owner reads the order');
select pg_temp.check((select provider_txn = 'PP-TXN-7801' and invoice_external from public.orders where id = (select id from r1)), 'with its transaction id and the flag');
select pg_temp.as_user('00000000-0000-0000-0000-0000007800c1');
select pg_temp.check((select count(*) = 0 from public.orders), 'a cashier reads no order (so no invoice field, no transaction id)');
select pg_temp.check((select count(*) = 0 from public.order_lines), 'nor its lines');
select pg_temp.check((select count(*) = 0 from public.store_invoicing), 'nor the store''s invoicing setting');
select pg_temp.refused($$select * from public.payment_accounts_live$$, 'nor the production terminal');
select pg_temp.refused($$select public.order_owner_copy((select id from r1))$$, 'nor the owner''s copy (customer + transaction)');
select pg_temp.refused($$select public.store_live_state()$$, 'nor the live state');
select pg_temp.refused($$select public.report_external_invoices(public.il_today() - 1, public.il_today() + 1)$$, 'nor the report');
select pg_temp.refused($$select public.store_live_off()$$, 'nor switch it back');
select pg_temp.as_user('00000000-0000-0000-0000-0000007800a2');
select pg_temp.check((select count(*) = 0 from public.orders where id = (select id from r1)), 'another business reads nothing of the order');
select pg_temp.check((select count(*) = 0 from public.store_invoicing where store_id = '00000000-0000-0000-0000-000000785001'), 'nor Q1''s setting');
select pg_temp.refused_with($$select public.order_external_invoice_set((select id from r1), '99999')$$, 'not allowed', 'cannot type a number on another business''s order');
select pg_temp.check((public.report_external_invoices(public.il_today() - 1, public.il_today() + 1))->>'count' = '0', 'its report is empty (Q2 has no external orders)');
select pg_temp.check((public.store_live_off())->>'changed' = 'false', 'switching "back" in Q2 touches nothing of Q1');
select pg_temp.refused($$select public.order_owner_copy((select id from r1))$$, 'the owner''s copy is for servers, not for another business''s browser');
select pg_temp.as_user('00000000-0000-0000-0000-0000007800a1');
select pg_temp.refused($$select public.order_owner_copy((select id from r1))$$, 'nor for the owner''s browser (the server sends it)');
select pg_temp.refused($$select public.sf_order_account('00000000-0000-0000-0000-000000785001', (select id from r1))$$, 'sf_order_account (the keys) is the storefront''s');
select pg_temp.refused($$select public.sf_live_account('00000000-0000-0000-0000-00000078b001')$$, 'sf_live_account too');
select pg_temp.check((select public.store_live_state()::text not like '%v1.live%' and public.store_live_state()::text not like '%page-live%'), 'the state shows no key');
reset role;
set local role anon;
select pg_temp.refused($$select count(*) from public.orders$$, 'anon reads no order');
select pg_temp.refused($$select public.order_owner_copy((select id from r1))$$, 'anon: no owner copy');
select pg_temp.refused($$select public.sf_order_account('00000000-0000-0000-0000-000000785001', (select id from r1))$$, 'anon: no terminal keys');
select pg_temp.refused($$select public.store_live_granted('00000000-0000-0000-0000-000000785001')$$, 'anon: no allow-list answer');
reset role;

-- ---- E. no document, no number — of any kind, before and after the setting is turned off -----------------------------------------------
set local role service_role;
select pg_temp.as_server();
select pg_temp.refused_with($$select pg_temp.doc_of(320, (select sale_id from r1), 'sale:qa78-1')$$, 'sale_invoiced_externally', 'a tax invoice-receipt of the sale');
select pg_temp.refused_with($$select pg_temp.doc_of(305, (select sale_id from r1), 'sale:qa78-2')$$, 'sale_invoiced_externally', 'a tax invoice of the sale');
select pg_temp.refused_with($$select pg_temp.doc_of(400, (select sale_id from r1), 'sale:qa78-3')$$, 'sale_invoiced_externally', 'a receipt of the sale');
select pg_temp.check((select docs = (select count(*) from public.documents) and counters = (select coalesce(sum(last_no), 0) from public.document_counters)
                             and numbering = (select count(*) from public.document_numbering) from docs0), 'nothing issued, no counter moved');
reset role;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007800a1');
select pg_temp.refused_with($$select pg_temp.doc_of(320, (select sale_id from r1), 'sale:qa78-4')$$, 'sale_invoiced_externally', 'a browser''s document of the sale is refused too');
select public.store_external_invoices_set(false);
select pg_temp.check((select count(*) = 1 from public.orders where id = (select id from r1) and invoice_external), 'the setting off does not change the old order');
select pg_temp.refused_with($$select pg_temp.doc_of(320, (select sale_id from r1), 'sale:qa78-5')$$, 'sale_invoiced_externally', 'after the setting is turned off: still no document for the old order');
reset role;
set local role service_role;
select pg_temp.as_server();
select pg_temp.check((select docs = (select count(*) from public.documents) and counters = (select coalesce(sum(last_no), 0) from public.document_counters)
                             and numbering = (select count(*) from public.document_numbering) from docs0), 'still no counter moved (also after the setting is off)');
-- the order retry route's RPC (order_document_retry) never flips an external order to "pending"
select public.order_document_retry((select id from r1));
select pg_temp.check((select document_status = 'not_required' from public.orders where id = (select id from r1)), 'order_document_retry leaves an external order not_required');
select pg_temp.check(not ((public.commerce_pending(100)) @> to_jsonb(array[(select id from r1)])), 'and the cron never lists it');
reset role;

rollback;
