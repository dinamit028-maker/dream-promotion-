-- 2.128.0 (migration 20261214007700) on a real Postgres (tests/sql/run.sh): "חשבוניות במערכת חיצונית (יש חשבונית)" and real selling
-- per store on its own production terminal. The allow-list, the owner's switch and confirmation (and who is refused), the full live
-- path (order → paid → sale: stock, customer, no document, nothing pending), a document of that sale refused before its number, the
-- test environment, "live_not_ready", the preview, the terminal of each order, the money summary, the report, the order's invoice
-- number, the refund's ledger (G4), the owner's copy, and the platform's switch untouched. Fixtures only (all fictitious):
--   Shop (company, 18%)  owner O, editor E, cashier K, viewer V; super admin Z (not a member)      Other  owner P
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
create or replace function pg_temp.h(t text) returns text language sql as $$ select encode(sha256(convert_to(t, 'UTF8')), 'hex') $$;
create or replace function pg_temp.issue(r jsonb) returns uuid language plpgsql as $$
declare cols text; id uuid;
begin
  select string_agg(quote_ident(k), ', ') into cols from jsonb_object_keys(r) k;
  execute format('insert into public.documents (%s) select %s from jsonb_populate_record(null::public.documents, $1) returning id', cols, cols) using r into id;
  return id;
end $$;
-- a cart of a store with one line, then "לתשלום" (the whole answer)
create or replace function pg_temp.checkout(p_store text, p_cart text, p_item text, p_qty int, p_preview boolean) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  r := public.sf_cart_set(p_store::uuid, pg_temp.h('x77-' || p_cart), p_item::uuid, null, p_qty, 'add', p_preview);
  if r->>'ok' <> 'true' then raise exception 'CHECK FAILED: cart %', r; end if;
  return public.sf_checkout_start(p_store::uuid, pg_temp.h('x77-' || p_cart), pg_temp.h('x77-order-' || p_cart),
    '{"name": "קונה לדוגמה", "phone": "050-0000011", "email": "Buyer@Example.test", "method": "delivery", "city": "עיר", "street": "רחוב",
      "house": "1", "terms": "true"}', '', p_preview);
end $$;
-- the cart's "test" (the note "לא יחויב כסף") of a cart token, through sf_cart (the shopper's cart page)
create or replace function pg_temp.cart_test(p_store text, p_cart text, p_preview boolean) returns text language sql as $$
  select (public.sf_cart(p_store::uuid, pg_temp.h('x77-' || p_cart), p_preview))->>'test'
$$;
create or replace function pg_temp.ord(p_cart text) returns public.orders language sql as $$
  select * from public.orders where token_hash = pg_temp.h('x77-order-' || p_cart);
$$;
create or replace function pg_temp.audit(p_action text) returns int language sql as $$
  select count(*)::int from public.finance_audit_log where business_id = '00000000-0000-0000-0000-00000077b001' and action = p_action;
$$;

-- ---- the migration itself, twice (idempotent). An earlier check (cpa-rules-stage2) ran 6900 again, which brings back its
-- sf_order_view / finance_summary — exactly what the file says happens; running it again puts this file's back.
\ir ../../supabase/migrations/20261214007700_external_invoices_live_store.sql
\ir ../../supabase/migrations/20261214007700_external_invoices_live_store.sql
\ir ../../supabase/migrations/20261214007710_external_invoices_validate.sql
\ir ../../supabase/migrations/20261214007710_external_invoices_validate.sql
-- the two CHECKs: added NOT VALID by 7700 (no scan under its lock), validated by 7710 (run.sh ran both, in order, each alone)
select pg_temp.check((select bool_and(convalidated) and count(*) = 2 from pg_constraint
                       where (conname, conrelid) in (('orders_external_invoice_check', 'public.orders'::regclass),
                                                     ('email_outbox_kind_check', 'public.email_outbox'::regclass))),
  'both CHECKs validated by 7710');
-- the md5 of prosrc the owner verifies against (the file's header and README): the six replaced, and the new ones
create temp table md5_expect (f text, md5 text);
insert into md5_expect values
  ('public.sf_checkout_start(uuid, text, text, jsonb, text, boolean)', 'd195f365534074f63321928c725846f1'),
  ('public.sf_cart_view(public.stores, public.store_carts)', '9f40c7aa9fe0235534c415a2982042b6'),
  ('public.sf_cart(uuid, text, boolean)', '714e7dc73bf213ce7a6f16f82d49ffef'),
  ('public.sf_cart_set(uuid, text, uuid, uuid, integer, text, boolean)', '9c72ae46ec6a17a870d326b1662e311b'),
  ('public.sf_cart_coupon(uuid, text, text, boolean)', 'cb6a7dc11a185847ee58ba8102d51512'),
  ('public.email_outbox_done(uuid, text, text, boolean)', '8f892cca63b3ea51514e2dc0d5f480d9'),
  ('public.sale_invoiced_externally(uuid, uuid)', 'a1369857cd83200d49b3d9cdfe4975f3'),
  ('public.order_owner_copy_queue(uuid)', '90bf693b3d1112c37460856119f658e7'),
  ('public.store_live_disconnect_server(uuid, uuid)', '759e84b0851356b2eee1c4aa9d61a41e'),
  ('public.sf_checkout_test(public.stores, boolean)', '687aa77b7beb369714015ddb35a14889'),
  ('public.sf_cart_view_at(public.stores, public.store_carts, boolean)', '063dd5e7b68490e6be5da6ef3a9989f3'),
  ('public.sf_order_paid(uuid, uuid, text, text, numeric, text)', '601877e5ba8f976ca7ac1e2d54ebe9fa'),
  ('public.commerce_record_sale(uuid, numeric, numeric)', 'cd7667d6c537f827798b435b6c7700ab'),
  ('public.sf_order_view(public.orders)', '66c9a55fce500f62f5e26f66801bc2a9'),
  ('public.finance_summary(date, date)', '2d90151a9a5cdd2ad7aeec8903d1f16f'),
  ('public.sale_refunds_ledger()', '391684ac886f15fcefe3d767498253a9'),
  ('public.store_live_confirm(text)', '60ae58bb3533ce195dfb99375d500058'),
  ('public.store_external_invoices_set(boolean)', '5c2adeed81979309231b6cf494b22e1d'),
  ('public.order_external_invoice_set(uuid, text)', '4fb60b3312c3e04095df22437d2d2e29'),
  ('public.sf_order_account(uuid, uuid)', 'f509ff9285146383be367d52ece7b1f6'),
  ('public.documents_external_sale_guard()', '7b919f18511a48988e52b9a35d83beeb'),
  ('public.report_external_invoices(date, date)', 'c449f8dfeb5aba41933ed656ef33c776');
select pg_temp.check(not exists (select 1 from md5_expect e join pg_proc p on p.oid = e.f::regprocedure
                                  where md5(replace(p.prosrc, E'\r', '')) <> e.md5),
  'the md5 of prosrc = the file''s header: ' || coalesce((select string_agg(e.f || ' ' || md5(replace(p.prosrc, E'\r', '')), ', ') from md5_expect e
     join pg_proc p on p.oid = e.f::regprocedure where md5(replace(p.prosrc, E'\r', '')) <> e.md5), ''));
select pg_temp.check(public.store_live_ack_text() = 'אני מאשר/ת: החשבוניות להזמנות מהאתר מופקות ידנית ב''יש חשבונית'' — המערכת לא מפיקה להן שום מסמך. כל הזמנה תחייב את הקונה באמת. עליי להפיק חשבונית לכל הזמנה ולרשום את המספר שלה.',
  'the confirmation text (TS LIVE_ACK_HE is the same string)');

-- ---- 0. what was there before: the orders of the other checks are untouched ---------------------------------------------------
select pg_temp.check(not exists (select 1 from public.orders where invoice_external or live_account or external_invoice_number <> ''
                                    or external_invoice_at is not null or external_invoice_by is not null),
  'every existing order (the other checks'' businesses): not external, not on a production terminal, no number');
select pg_temp.check(not exists (select 1 from public.store_invoicing) and not exists (select 1 from public.payment_accounts_live)
                     and not exists (select 1 from public.commerce_live_stores), 'the new tables start empty');
create temp table flag0 as select enabled from public.platform_flags where key = 'commerce_live';
grant select on flag0 to public;
-- the global path is checked with the switch off first (the other checks may have turned it on); put back at the end
update public.platform_flags set enabled = false where key = 'commerce_live';

-- ---- the world --------------------------------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000007700a1', 'owner@shop77.example.test'), ('00000000-0000-0000-0000-0000007700e1', 'editor@shop77.example.test'),
  ('00000000-0000-0000-0000-0000007700c1', 'cashier@shop77.example.test'), ('00000000-0000-0000-0000-0000007700f1', 'viewer@shop77.example.test'),
  ('00000000-0000-0000-0000-0000007700d1', 'admin@platform77.example.test'), ('00000000-0000-0000-0000-0000007700a2', 'owner@other77.example.test');
update public.profiles set is_super_admin = true where id = '00000000-0000-0000-0000-0000007700d1';
insert into public.businesses (id, name, slug) values
  ('00000000-0000-0000-0000-00000077b001', 'Shop77', 'shop-x77'), ('00000000-0000-0000-0000-00000077b002', 'Other77', 'other-x77');
insert into public.business_members (business_id, user_id, role, access) values
  ('00000000-0000-0000-0000-00000077b001', '00000000-0000-0000-0000-0000007700a1', 'owner', 'full'),
  ('00000000-0000-0000-0000-00000077b001', '00000000-0000-0000-0000-0000007700e1', 'editor', 'full'),
  ('00000000-0000-0000-0000-00000077b001', '00000000-0000-0000-0000-0000007700c1', 'editor', 'register'),
  ('00000000-0000-0000-0000-00000077b001', '00000000-0000-0000-0000-0000007700f1', 'viewer', 'full'),
  ('00000000-0000-0000-0000-00000077b002', '00000000-0000-0000-0000-0000007700a2', 'owner', 'full');
update public.profiles set current_business_id = '00000000-0000-0000-0000-00000077b001'
 where id in ('00000000-0000-0000-0000-0000007700a1', '00000000-0000-0000-0000-0000007700e1', '00000000-0000-0000-0000-0000007700c1',
              '00000000-0000-0000-0000-0000007700f1', '00000000-0000-0000-0000-0000007700d1');
update public.profiles set current_business_id = '00000000-0000-0000-0000-00000077b002' where id = '00000000-0000-0000-0000-0000007700a2';
insert into public.register_settings (user_id, business_id, business_type, vat_rate, dealer_number, legal_name, street, city, entity_type) values
  ('00000000-0000-0000-0000-0000007700a1', '00000000-0000-0000-0000-00000077b001', 'licensed', 18, '000000018', 'חנות לדוגמה בע"מ', 'רחוב', 'עיר', 'company');
-- a bag: 10 in stock, 40 online (Shop); a cup: 10, 25 online (Other)
insert into public.catalog_items (id, user_id, business_id, name, price, kind, track_stock, stock_qty, slug, publish_online, online_price, sku, active, has_variants) values
  ('00000000-0000-0000-0000-000000771001', '00000000-0000-0000-0000-0000007700a1', '00000000-0000-0000-0000-00000077b001', 'תיק', 50, 'product', true, 10, 'bag-x77', true, 40, 'BAG77', true, false),
  ('00000000-0000-0000-0000-000000771002', '00000000-0000-0000-0000-0000007700a2', '00000000-0000-0000-0000-00000077b002', 'כוס', 30, 'product', true, 10, 'cup-x77', true, 25, 'CUP77', true, false);
insert into public.stores (id, business_id, name, phone, email) values
  ('00000000-0000-0000-0000-000000775001', '00000000-0000-0000-0000-00000077b001', 'Shop77', '03-0000011', 'shop@shop77.example.test'),
  ('00000000-0000-0000-0000-000000775002', '00000000-0000-0000-0000-00000077b002', 'Other77', '03-0000012', '');
-- the test (staging) terminals — what turns "מכירה באתר" on (unchanged)
insert into public.payment_accounts (business_id, provider, mode, sealed, page_uid, hint) values
  ('00000000-0000-0000-0000-00000077b001', 'payplus', 'test', 'v1.test.shop77', 'page-test-77', 'te77'),
  ('00000000-0000-0000-0000-00000077b002', 'payplus', 'test', 'v1.test.other77', 'page-test-78', 'te78');
update public.stores set checkout_enabled = true, pickup_enabled = true, delivery_enabled = true, delivery_price = 30, free_delivery_over = 500
 where id in ('00000000-0000-0000-0000-000000775001', '00000000-0000-0000-0000-000000775002');
-- on the air (a fixture: the publishing checklist — policies, domain — is not what this file checks)
set session_replication_role = replica;
update public.stores set status = 'published' where id in ('00000000-0000-0000-0000-000000775001', '00000000-0000-0000-0000-000000775002');
set session_replication_role = origin;

-- ---- 1. the owner's switch: the owner only -------------------------------------------------------------------------------------
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007700e1');
select pg_temp.refused_with($$select public.store_external_invoices_set(true)$$, 'store_owner_only', 'an editor does not turn it on');
select pg_temp.as_user('00000000-0000-0000-0000-0000007700c1');
select pg_temp.refused($$select public.store_external_invoices_set(true)$$, 'nor a cashier');
select pg_temp.refused($$select public.store_live_state()$$, 'a cashier sees nothing of it');
select pg_temp.as_user('00000000-0000-0000-0000-0000007700f1');
select pg_temp.refused($$select public.store_external_invoices_set(true)$$, 'nor a viewer');
select pg_temp.check((public.store_live_state())->>'external' = 'false' and (public.store_live_state())->>'granted' = 'false'
                     and (public.store_live_state())->>'isOwner' = 'false', 'a viewer reads the state: off, not on the list, not the owner');
select pg_temp.as_user('00000000-0000-0000-0000-0000007700d1');
select pg_temp.refused($$select public.store_external_invoices_set(true)$$, 'nor a super admin who is not the owner');
select pg_temp.refused($$select public.store_live_confirm(public.store_live_ack_text())$$, 'nor does a super admin confirm');
select pg_temp.as_user('00000000-0000-0000-0000-0000007700a2');
select pg_temp.check(((public.store_external_invoices_set(true))->>'changed')::boolean, 'Other''s owner turns on Other''s setting (for the global path below)');
select pg_temp.as_user('00000000-0000-0000-0000-0000007700a1');
select pg_temp.check((public.store_external_invoices_set(true)) @> '{"external": true, "changed": true}', 'the owner turns it on');
select pg_temp.check((public.store_external_invoices_set(true)) @> '{"external": true, "changed": false}', 'again: nothing changes');
select pg_temp.check(pg_temp.audit('store.external_invoices_on') = 1, 'in the audit log once');
select pg_temp.check((select count(*) = 1 from public.store_invoicing), 'the owner sees only the row of the business worked in');
select pg_temp.refused($$update public.store_invoicing set live_confirmed_at = now()$$, 'no direct write to the setting (update)');
select pg_temp.refused($$insert into public.store_invoicing (store_id, business_id, invoice_external)
  values ('00000000-0000-0000-0000-000000775002', '00000000-0000-0000-0000-00000077b001', true)$$, 'nor insert');
select pg_temp.refused($$select * from public.commerce_live_stores$$, 'the allow-list is not a table of the app');
select pg_temp.refused($$select * from public.payment_accounts_live$$, 'nor the production terminal');
select pg_temp.refused($$select public.sf_live_account('00000000-0000-0000-0000-00000077b001')$$, 'nor its keys through a function');
select pg_temp.refused($$select public.store_live_open('00000000-0000-0000-0000-000000775001')$$, 'store_live_open is the servers''');
-- 2. confirm: not on the list → refused
select pg_temp.refused_with($$select public.store_live_confirm(public.store_live_ack_text())$$, 'live_not_granted', 'not on the allow-list: refused');
commit;
begin;
set local role anon;
select pg_temp.refused($$select public.store_live_confirm('x')$$, 'anon cannot confirm');
select pg_temp.refused($$select public.order_external_invoice_set(gen_random_uuid(), '1')$$, 'nor type a number');
select pg_temp.refused($$select public.report_external_invoices(current_date, current_date)$$, 'nor read the report');
commit;
begin;
set local role service_role;
select pg_temp.refused($$select * from public.commerce_live_stores$$, 'not even a server reads the allow-list');
select pg_temp.refused($$insert into public.commerce_live_stores (store_id, business_id) values ('00000000-0000-0000-0000-000000775001', '00000000-0000-0000-0000-00000077b001')$$,
  'nor adds a store to it');
select pg_temp.refused($$update public.store_invoicing set invoice_external = false$$, 'nor writes the setting');
commit;
-- the platform's owner, in the SQL Editor — a wrong business is replaced by the store's own
insert into public.commerce_live_stores (store_id, business_id, note)
values ('00000000-0000-0000-0000-000000775001', '00000000-0000-0000-0000-00000077b002', 'Shop77 — invoices outside (fixture)');
select pg_temp.check((select business_id = '00000000-0000-0000-0000-00000077b001' from public.commerce_live_stores where store_id = '00000000-0000-0000-0000-000000775001'),
  'the allow-list row carries the store''s own business');

-- ---- 2. confirm: the setting, the verified production terminal, the exact text -----------------------------------------------------
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007700a1');
select pg_temp.check(public.store_live_granted('00000000-0000-0000-0000-000000775001'), 'the owner sees the store is on the list');
select pg_temp.check(not public.store_live_granted('00000000-0000-0000-0000-000000775002'), 'never an answer about another business''s store');
select pg_temp.refused_with($$select public.store_live_confirm(public.store_live_ack_text())$$, 'live_terminal_unverified', 'no production terminal: refused');
select public.store_external_invoices_set(false);
select pg_temp.refused_with($$select public.store_live_confirm(public.store_live_ack_text())$$, 'live_needs_external', 'the setting off: refused');
select public.store_external_invoices_set(true);
commit;
begin;
set local role service_role;
-- the dashboard's server connects the production keys: a new row is never verified on its own
insert into public.payment_accounts_live (business_id, sealed, page_uid, hint, verified_at)
values ('00000000-0000-0000-0000-00000077b001', 'v1.live.shop77', 'page-live-77', 'li77', now());
select pg_temp.check((select verified_at is null from public.payment_accounts_live where business_id = '00000000-0000-0000-0000-00000077b001'), 'connected, not verified');
select pg_temp.refused($$insert into public.payment_accounts_live (business_id, provider, sealed) values ('00000000-0000-0000-0000-00000077b002', 'mock', 'v1.x')$$,
  'production is PayPlus only');
select pg_temp.check((public.sf_live_account('00000000-0000-0000-0000-00000077b001')) @> '{"provider": "payplus", "mode": "live", "sealed": "v1.live.shop77", "page_uid": "page-live-77"}',
  'the storefront reads the production terminal for "בדיקת חיבור"');
select pg_temp.check(not public.sf_live_verified('00000000-0000-0000-0000-00000077b001', 'v1.other'), 'other keys are not verified');
commit;
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007700a1');
select pg_temp.refused_with($$select public.store_live_confirm(public.store_live_ack_text())$$, 'live_terminal_unverified', 'connected but not verified: refused');
commit;
begin;
set local role service_role;
select pg_temp.check(public.sf_live_verified('00000000-0000-0000-0000-00000077b001', 'v1.live.shop77'), 'the provider accepted these keys: verified');
commit;
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007700a1');
select pg_temp.refused_with($$select public.store_live_confirm('מאשר')$$, 'live_ack', 'another text: refused');
select pg_temp.as_user('00000000-0000-0000-0000-0000007700e1');
select pg_temp.refused_with($$select public.store_live_confirm(public.store_live_ack_text())$$, 'store_owner_only', 'an editor does not confirm');
select pg_temp.as_user('00000000-0000-0000-0000-0000007700a1');
select pg_temp.check((public.store_live_confirm(public.store_live_ack_text())) @> '{"open": true, "changed": true}', 'the owner confirms: open');
select pg_temp.check((public.store_live_confirm(public.store_live_ack_text())) @> '{"changed": false}', 'again: nothing changes');
select pg_temp.check((select live_confirmed_by = '00000000-0000-0000-0000-0000007700a1' and live_ack = public.store_live_ack_text() from public.store_invoicing),
  'who and what was confirmed');
select pg_temp.check(pg_temp.audit('store.live_confirmed') = 1, 'in the audit log');
select pg_temp.check((public.store_live_state()) @> '{"granted": true, "external": true, "open": true, "isOwner": true, "terminal": {"connected": true, "hint": "li77"}}'
                     and not ((public.store_live_state())::text like '%v1.live%'), 'the state: open, the hint only — never the keys');
commit;

-- ---- 2b. the cart's "test": never "no money is charged" for a store selling for real ---------------------------------------------
begin;
set local role service_role;
select pg_temp.check((public.sf_cart_set('00000000-0000-0000-0000-000000775001', pg_temp.h('x77-C1'), '00000000-0000-0000-0000-000000771001', null, 1, 'add', false))
                     @> '{"ok": true, "cart": {"test": false}}', 'an approved open store: the cart is not a test (sf_cart_set)');
select pg_temp.check(pg_temp.cart_test('00000000-0000-0000-0000-000000775001', 'C1', false) = 'false', 'nor its cart page (sf_cart)');
select pg_temp.check((public.sf_cart_coupon('00000000-0000-0000-0000-000000775001', pg_temp.h('x77-C1'), '', false)) @> '{"ok": true, "cart": {"test": false}}',
  'nor after a coupon (sf_cart_coupon)');
select pg_temp.check((public.sf_cart_coupon('00000000-0000-0000-0000-000000775001', pg_temp.h('x77-C1'), 'NOPE77', false)) @> '{"ok": false, "cart": {"test": false}}',
  'nor with a coupon refused');
select pg_temp.check(pg_temp.cart_test('00000000-0000-0000-0000-000000775001', 'C1', true) = 'true', 'its preview: a test (as its checkout)');
select pg_temp.check((public.sf_cart_set('00000000-0000-0000-0000-000000775001', pg_temp.h('x77-C1'), '00000000-0000-0000-0000-000000771001', null, 1, 'set', true))
                     @> '{"ok": true, "cart": {"test": true}}', 'sf_cart_set in the preview: a test');
select pg_temp.check((public.sf_cart_coupon('00000000-0000-0000-0000-000000775001', pg_temp.h('x77-C1'), '', true)) @> '{"ok": true, "cart": {"test": true}}',
  'sf_cart_coupon in the preview: a test');
select pg_temp.check((public.sf_cart_set('00000000-0000-0000-0000-000000775002', pg_temp.h('x77-C2'), '00000000-0000-0000-0000-000000771002', null, 1, 'add', false))
                     @> '{"ok": true, "cart": {"test": true}}', 'a store not approved (its test terminal): a test, as before');
select pg_temp.check(pg_temp.cart_test('00000000-0000-0000-0000-000000775002', 'C2', false) = 'true' and pg_temp.cart_test('00000000-0000-0000-0000-000000775002', 'C2', true) = 'true',
  'and in its preview');
select pg_temp.check((select (public.sf_cart_view(s, c))->>'test' = 'false' from public.stores s, public.store_carts c
                       where s.id = '00000000-0000-0000-0000-000000775001' and c.token_hash = pg_temp.h('x77-C1')),
  'the old sf_cart_view (no caller left): a published store selling for real — not a test');
select pg_temp.check((select public.sf_checkout_test(s, false) = false and public.sf_checkout_test(s, true) from public.stores s where s.id = '00000000-0000-0000-0000-000000775001'),
  'sf_checkout_test: the same rule');
commit;
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007700a1');
select pg_temp.refused($$select public.sf_checkout_test(s, false) from public.stores s limit 1$$, 'sf_checkout_test is internal');
commit;

-- ---- 3. the full live path ------------------------------------------------------------------------------------------------------
begin;
set local role service_role;
create temp table docs0 as select (select count(*) from public.documents) as docs, (select coalesce(sum(last_no), 0) from public.document_counters) as counters,
  (select count(*) from public.document_numbering) as numbering;
grant select on docs0 to public;
create temp table live1 as select pg_temp.checkout('00000000-0000-0000-0000-000000775001', 'L1', '00000000-0000-0000-0000-000000771001', 2, false) as r;
grant select on live1 to public;
select pg_temp.check((select r @> '{"ok": true, "account": {"provider": "payplus", "mode": "live", "sealed": "v1.live.shop77", "page_uid": "page-live-77"}}' from live1),
  'checkout answers with the production terminal');
select pg_temp.check((select not is_test and invoice_external and live_account and total = 110 and provider = 'payplus' and document_status = 'not_required'
                      from pg_temp.ord('L1')), 'a real order: external, on the production terminal, 2 × 40 + 30');
select pg_temp.check((public.sf_order_account('00000000-0000-0000-0000-000000775001', (pg_temp.ord('L1')).id))->>'sealed' = 'v1.live.shop77',
  'its terminal: the production one');
select pg_temp.check((public.sf_order_paid('00000000-0000-0000-0000-000000775001', (pg_temp.ord('L1')).id, 'payplus', 'PP-TXN-0001', 110, 'ILS'))->>'status' = 'paid', 'paid');
select pg_temp.check((select payment_status = 'paid' and document_status = 'not_required' and provider_txn = 'PP-TXN-0001' from pg_temp.ord('L1')),
  'paid, no document to issue, the PayPlus transaction kept');
select pg_temp.check((select count(*) = 1 from public.store_alerts where order_id = (pg_temp.ord('L1')).id and kind = 'new_order' and body = 'להפיק חשבונית ב''יש חשבונית'''),
  'the owner is told, with the reminder');
select pg_temp.check((select count(*) = 1 from public.email_outbox where order_id = (pg_temp.ord('L1')).id and kind = 'order_confirmation' and to_email = 'buyer@example.test'),
  'the customer''s email waits');
select pg_temp.check((select count(*) = 1 from public.email_outbox where order_id = (pg_temp.ord('L1')).id and kind = 'order_owner_copy' and to_email = 'shop@shop77.example.test'),
  'the business''s copy waits, to the store''s email');
select pg_temp.check((public.order_owner_copy((pg_temp.ord('L1')).id)) @> '{"number": 1001, "invoiceExternal": true, "test": false, "total": 110, "shipping": 30,
    "customer": {"name": "קונה לדוגמה", "email": "buyer@example.test", "phone": "0500000011"}, "deliveryMethod": "delivery",
    "address": {"city": "עיר", "street": "רחוב", "house": "1"},
    "lines": [{"name": "תיק", "qty": 2, "unitPrice": 40, "lineTotal": 80}],
    "payment": {"provider": "payplus", "method": "card", "methodLabel": "כרטיס אשראי (PayPlus)", "transactionId": "PP-TXN-0001"}}',
  'the copy has everything for the invoice: customer, address, lines, shipping, total, payment and the transaction id');
select pg_temp.check((public.sf_order_view(pg_temp.ord('L1')))->>'invoice_external' = 'true', 'the customer''s page knows the invoice comes separately');
select pg_temp.check((public.commerce_pending(100)) @> to_jsonb(array[(pg_temp.ord('L1')).id]), 'the sale is still to record');
select pg_temp.check((select public.stock_at(public.stock_ship_location('00000000-0000-0000-0000-00000077b001'), '00000000-0000-0000-0000-000000771001', null)) = 10,
  'no stock moved yet');
select pg_temp.check((public.commerce_record_sale((pg_temp.ord('L1')).id, 18, 16.78))->>'result' = 'ok', 'the sale is recorded');
select pg_temp.check((select channel = 'online' and status = 'paid' and total = 110 and vat_amount = 16.78 from public.sales where id = (pg_temp.ord('L1')).id),
  'a sale of the site');
select pg_temp.check((select stock_qty = 8 from public.catalog_items where id = '00000000-0000-0000-0000-000000771001')
                     and public.stock_at(public.stock_ship_location('00000000-0000-0000-0000-00000077b001'), '00000000-0000-0000-0000-000000771001', null) = 8,
  'the stock went down by 2 (also at the store''s location)');
select pg_temp.check((select l.phone = '0500000011' and l.email = 'buyer@example.test' from public.leads l where l.id = (pg_temp.ord('L1')).lead_id),
  'the customer is in the CRM');
select pg_temp.check((select document_id is null and document_status = 'not_required' and sale_id = id from pg_temp.ord('L1')), 'no document, none to issue');
select pg_temp.check(not ((public.commerce_pending(100)) @> to_jsonb(array[(pg_temp.ord('L1')).id])), 'nothing left for the cron');
-- 5. a document of that sale: refused before its number
select pg_temp.refused_with($$select pg_temp.issue(jsonb_build_object(
  'user_id', '00000000-0000-0000-0000-0000007700a1', 'business_id', '00000000-0000-0000-0000-00000077b001', 'doc_type', 320, 'doc_number', 0,
  'doc_date', public.il_today(), 'customer_name', 'קונה לדוגמה',
  'lines', '[{"name": "תיק", "qty": 2, "unitPriceExVat": 33.9, "discountExVat": 0, "totalExVat": 67.8, "vatRate": 18, "kind": 1},
             {"name": "משלוח", "qty": 1, "unitPriceExVat": 25.42, "discountExVat": 0, "totalExVat": 25.42, "vatRate": 18, "kind": 1}]'::jsonb,
  'payments', jsonb_build_array(jsonb_build_object('method', 3, 'cardKind', 1, 'amount', 110, 'date', public.il_today(), 'm', 'card')),
  'before_discount', 93.22, 'discount', 0, 'after_discount', 93.22, 'vat_amount', 16.78, 'total', 110, 'vat_rate', 18,
  'sale_id', (pg_temp.ord('L1')).id, 'idempotency_key', 'sale:' || (pg_temp.ord('L1')).id))$$, 'sale_invoiced_externally',
  'a document of an external order''s sale is refused');
select pg_temp.check((select docs = (select count(*) from public.documents) and counters = (select coalesce(sum(last_no), 0) from public.document_counters)
                             and numbering = (select count(*) from public.document_numbering) from docs0),
  'no document, no counter moved, no number used');
select pg_temp.refused_with($$update public.orders set invoice_external = false where id = (pg_temp.ord('L1')).id$$, 'order_invoice_fixed',
  'an order never stops being external');
select pg_temp.refused($$update public.orders set document_id = gen_random_uuid() where id = (pg_temp.ord('L1')).id$$, 'nor gets a document');
commit;

-- ---- 10 / 11. the money summary and the report ----------------------------------------------------------------------------------
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007700a1');
-- a register sale without a document still counts — the rule is unchanged for it
insert into public.sales (id, user_id, business_id, items, subtotal, total, method, status) values
  ('00000000-0000-0000-0000-000000777001', '00000000-0000-0000-0000-0000007700a1', '00000000-0000-0000-0000-00000077b001',
   '[{"name": "תיק", "price": 50, "qty": 1, "itemId": "00000000-0000-0000-0000-000000771001"}]', 50, 50, 'cash', 'paid');
select pg_temp.check((public.finance_summary(public.il_today() - 1, public.il_today() + 1))->'posWithoutDocument' = '{"count": 1, "total": 50}'::jsonb,
  'posWithoutDocument: the register sale only, never the external order''s');
select pg_temp.check((public.report_external_invoices(public.il_today() - 1, public.il_today() + 1)) @> '{"count": 1, "total": 110, "vat": 16.78, "missing": 1, "due": 0,
    "docLabel": "מופק ב''יש חשבונית''", "rows": [{"number": 1001, "total": 110, "vat": 16.78, "externalNumber": "", "fulfillment": "unfulfilled",
    "transactionId": "PP-TXN-0001", "customerName": "קונה לדוגמה"}]}',
  'the report lists it, no number yet, not on its way');
select pg_temp.check((public.report_external_invoices(public.il_today() + 1, public.il_today() + 2))->>'count' = '0', 'another period: nothing');
-- shipped → the reminder
select pg_temp.check((public.order_set_fulfillment((pg_temp.ord('L1')).id, 'shipped', 'TRK77', ''))->>'ok' = 'true', 'shipped');
select pg_temp.check((select public.external_invoice_due(o) from public.orders o where o.id = (pg_temp.ord('L1')).id), 'shipped and no number: on the reminder');
select pg_temp.check((public.report_external_invoices(public.il_today() - 1, public.il_today() + 1)) @> '{"due": 1, "rows": [{"fulfillment": "shipped", "due": true}]}'
                     and (public.report_external_invoices(public.il_today() - 1, public.il_today() + 1))#>>'{rows,0,shippedAt}' is not null,
  'the report: shipped, with its date');
commit;
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007700c1');
select pg_temp.refused($$select public.report_external_invoices(public.il_today() - 1, public.il_today() + 1)$$, 'a cashier has no report');
commit;

-- ---- 12. the order's number in יש חשבונית ---------------------------------------------------------------------------------------
create temp table l1 as select id from public.orders where token_hash = pg_temp.h('x77-order-L1');
grant select on l1 to public;
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007700c1');
select pg_temp.refused($$select public.order_external_invoice_set((select id from l1), '50001')$$, 'a cashier does not type it');
select pg_temp.as_user('00000000-0000-0000-0000-0000007700f1');
select pg_temp.refused($$select public.order_external_invoice_set((select id from l1), '50001')$$, 'nor a viewer');
select pg_temp.as_user('00000000-0000-0000-0000-0000007700a2');
select pg_temp.refused_with($$select public.order_external_invoice_set((select id from l1), '50001')$$, 'not allowed', 'nor another business');
select pg_temp.as_user('00000000-0000-0000-0000-0000007700e1');
select pg_temp.refused_with($$select public.order_external_invoice_set((select id from l1), '   ')$$, 'external_number', 'an empty number');
select pg_temp.refused_with($$select public.order_external_invoice_set((select id from l1), repeat('1', 41))$$, 'external_number', 'too long');
select pg_temp.check((public.order_external_invoice_set((select id from l1), ' 50001 ')) @> '{"changed": true, "number": "50001", "previous": ""}',
  'a finance writer types it (trimmed)');
select pg_temp.check((public.order_external_invoice_set((select id from l1), '50001')) @> '{"changed": false}', 'the same again: nothing');
select pg_temp.check((public.order_external_invoice_set((select id from l1), '50010')) @> '{"changed": true, "number": "50010", "previous": "50001"}', 'a typo fixed');
select pg_temp.check((select external_invoice_number = '50010' and external_invoice_by = '00000000-0000-0000-0000-0000007700e1' and external_invoice_at is not null
                      from public.orders where id = (select id from l1)), 'who and when');
select pg_temp.check((select count(*) = 2 from public.order_events where order_id = (select id from l1) and kind = 'external_invoice'), 'every change in the order''s history');
select pg_temp.check(pg_temp.audit('order.external_invoice') = 2, 'and in the audit log');
select pg_temp.check((select not public.external_invoice_due(o) from public.orders o where o.id = (select id from l1)), 'off the reminder');
commit;

-- ---- refund of the external sale: no payments "out" row (G4), the audit log keeps it ------------------------------------------------
begin;
set local role service_role;
insert into public.sale_refunds (id, user_id, business_id, sale_id, amount, method, reason)
values ('00000000-0000-0000-0000-000000778001', '00000000-0000-0000-0000-0000007700a1', '00000000-0000-0000-0000-00000077b001', (select id from l1), 40, 'card', 'החזר לדוגמה');
select pg_temp.check(not exists (select 1 from public.payments where refund_id = '00000000-0000-0000-0000-000000778001'), 'no "out" row in the ledger');
select pg_temp.check((select count(*) = 1 from public.finance_audit_log where entity_id = '00000000-0000-0000-0000-000000778001' and action = 'refund.recorded'
                       and details @> '{"external": true, "ledger": "skipped", "amount": 40}'), 'the audit log records it');
select pg_temp.check((select payment_status = 'partially_refunded' and refunded_total = 40 from public.orders where id = (select id from l1)), 'the order: partly refunded');
-- a refund of the register sale: as before
insert into public.sale_refunds (id, user_id, business_id, sale_id, amount, method, reason)
values ('00000000-0000-0000-0000-000000778002', '00000000-0000-0000-0000-0000007700a1', '00000000-0000-0000-0000-00000077b001', '00000000-0000-0000-0000-000000777001', 10, 'cash', 'החזר בקופה');
select pg_temp.check((select count(*) = 1 from public.payments where refund_id = '00000000-0000-0000-0000-000000778002' and direction = 'out' and amount = 10),
  'any other refund: the "out" row as before');
select pg_temp.check((select not (details ? 'external') from public.finance_audit_log where entity_id = '00000000-0000-0000-0000-000000778002' and action = 'refund.recorded'),
  'and its audit row as before');
commit;

-- ---- sale_invoiced_externally: no probe of another business's sales -----------------------------------------------------------------
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007700a1');
select pg_temp.check(public.sale_invoiced_externally('00000000-0000-0000-0000-00000077b001', (select id from l1)), 'the owner: about the business worked in');
select pg_temp.as_user('00000000-0000-0000-0000-0000007700a2');
select pg_temp.check(not public.sale_invoiced_externally('00000000-0000-0000-0000-00000077b001', (select id from l1)),
  'another business''s owner, naming Shop: no answer (false)');
select pg_temp.as_user('00000000-0000-0000-0000-0000007700d1');
select pg_temp.check(public.sale_invoiced_externally('00000000-0000-0000-0000-00000077b001', (select id from l1)),
  'a super admin working in Shop now: as the gate');
commit;
begin;
set local role service_role;
select pg_temp.check(public.sale_invoiced_externally('00000000-0000-0000-0000-00000077b001', (select id from l1)), 'a server (no signed-in user): any business');
commit;

-- ---- 6. the setting on, the test environment ("חזרה לבדיקה") ------------------------------------------------------------------
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007700f1');
select pg_temp.refused($$select public.store_live_off()$$, 'a viewer does not switch back');
select pg_temp.as_user('00000000-0000-0000-0000-0000007700e1');
select pg_temp.refused_with($$select public.store_live_off()$$, 'store_owner_only', 'a finance writer who is not the owner does not switch back');
select pg_temp.check((select live_confirmed_at is not null from public.store_invoicing), 'refused: still confirmed');
select pg_temp.as_user('00000000-0000-0000-0000-0000007700c1');
select pg_temp.refused($$select public.store_live_off()$$, 'a cashier does not switch back');
select pg_temp.as_user('00000000-0000-0000-0000-0000007700d1');
select pg_temp.refused_with($$select public.store_live_off()$$, 'store_owner_only', 'a super admin (not the owner) does not switch back');
select pg_temp.check(pg_temp.audit('store.live_off') = 0, 'nothing in the audit log yet');
select pg_temp.as_user('00000000-0000-0000-0000-0000007700a1');
select pg_temp.check((public.store_live_off()) @> '{"changed": true}', 'the owner switches back to test');
select pg_temp.check((select live_confirmed_at is null and invoice_external from public.store_invoicing), 'the confirmation cleared, the setting kept');
select pg_temp.check(pg_temp.audit('store.live_off') = 1, 'in the audit log');
commit;
begin;
set local role service_role;
select pg_temp.check(pg_temp.cart_test('00000000-0000-0000-0000-000000775001', 'C1', false) = 'true', 'back to test: the cart is a test again');
commit;
begin;
set local role service_role;
select pg_temp.check((pg_temp.checkout('00000000-0000-0000-0000-000000775001', 'T1', '00000000-0000-0000-0000-000000771001', 1, false))
                     @> '{"ok": true, "account": {"mode": "test", "sealed": "v1.test.shop77"}}', 'the test terminal');
select pg_temp.check((select is_test and not invoice_external and not live_account from pg_temp.ord('T1')), 'a test order, not external');
select pg_temp.check((public.sf_order_account('00000000-0000-0000-0000-000000775001', (pg_temp.ord('T1')).id))->>'sealed' = 'v1.test.shop77', 'its terminal: the test one');
select pg_temp.check((public.sf_order_paid('00000000-0000-0000-0000-000000775001', (pg_temp.ord('T1')).id, 'payplus', 'PP-TEST-1', 70, 'ILS'))->>'status' = 'test_paid',
  '"שולם (בדיקה)"');
select pg_temp.check((select sale_id is null and document_status = 'not_required' from pg_temp.ord('T1')) and not exists (select 1 from public.sales where id = (pg_temp.ord('T1')).id),
  'no sale');
select pg_temp.check((select stock_qty = 7 from public.catalog_items where id = '00000000-0000-0000-0000-000000771001'), 'the stock did not move (7 = 10 − 2 sold on the site − 1 at the register)');
select pg_temp.check(not exists (select 1 from public.email_outbox where order_id = (pg_temp.ord('T1')).id and kind = 'order_owner_copy'),
  'a test order of any visitor (not the preview): no business''s copy — never mail to the business''s inbox from the public');
select pg_temp.check((public.order_owner_copy((pg_temp.ord('T1')).id)) @> '{"test": true, "invoiceExternal": false}', 'its data: marked a test');
select pg_temp.check((public.sf_order_account('00000000-0000-0000-0000-000000775001', (select id from l1)))->>'sealed' = 'v1.live.shop77',
  'a real order still waiting after "חזרה לבדיקה" is checked on its own production terminal');
select pg_temp.check((public.sf_order_account('00000000-0000-0000-0000-000000775001', gen_random_uuid()))->>'sealed' = 'v1.test.shop77',
  'an unknown order: the test terminal (as sf_payment_account)');
commit;
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007700a1');
select pg_temp.refused_with($$select public.order_external_invoice_set((pg_temp.ord('T1')).id, '1')$$, 'order_not_external', 'a test order has no outside invoice');
commit;

-- ---- 7. confirmed, keys not verified → live_not_ready; a preview → test ------------------------------------------------------------
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007700a1');
select pg_temp.check((public.store_live_confirm(public.store_live_ack_text())) @> '{"open": true}', 'confirmed again');
commit;
begin;
set local role service_role;
update public.payment_accounts_live set sealed = 'v1.live.shop77.new' where business_id = '00000000-0000-0000-0000-00000077b001';
select pg_temp.check((select verified_at is null from public.payment_accounts_live where business_id = '00000000-0000-0000-0000-00000077b001'), 'new keys: not verified');
select pg_temp.check(not public.store_live_open('00000000-0000-0000-0000-000000775001'), 'not open');
select pg_temp.check((pg_temp.checkout('00000000-0000-0000-0000-000000775001', 'N1', '00000000-0000-0000-0000-000000771001', 1, false))
                     = '{"ok": false, "error": "live_not_ready"}'::jsonb, 'confirmed but not ready: refused — never a quiet test');
select pg_temp.check(pg_temp.ord('N1') is null or (pg_temp.ord('N1')).id is null, 'no order');
select pg_temp.check(pg_temp.cart_test('00000000-0000-0000-0000-000000775001', 'N1', false) = 'false',
  'confirmed but not ready: the cart is not "a test" either (its checkout refuses)');
select pg_temp.check((pg_temp.checkout('00000000-0000-0000-0000-000000775001', 'P1', '00000000-0000-0000-0000-000000771001', 1, true))
                     @> '{"ok": true, "account": {"mode": "test"}}', 'a preview: the test terminal');
select pg_temp.check((select is_test and not invoice_external from pg_temp.ord('P1')), 'a test order');
select pg_temp.check((select data @> '{"preview": true}' from public.order_events where order_id = (pg_temp.ord('P1')).id and kind = 'created'),
  'marked a preview in its "created" event');
select pg_temp.check((select not (data ? 'preview') from public.order_events where order_id = (pg_temp.ord('T1')).id and kind = 'created'),
  'an order not of the preview: its event as before');
select pg_temp.check((public.sf_order_paid('00000000-0000-0000-0000-000000775001', (pg_temp.ord('P1')).id, 'payplus', 'PP-TEST-P1', 70, 'ILS'))->>'status' = 'test_paid',
  'the preview''s order paid (test)');
select pg_temp.check((select count(*) = 1 from public.email_outbox where order_id = (pg_temp.ord('P1')).id and kind = 'order_owner_copy'
                       and to_email = 'shop@shop77.example.test'), 'the staff''s preview order: the business''s copy (to try it)');
-- a final failure of each email: the alert says which (one email_failed alert per order — the latest one's text)
select pg_temp.check(public.email_outbox_done((select id from public.email_outbox where order_id = (pg_temp.ord('P1')).id and kind = 'order_owner_copy'), '', 'bounce77', true)
                     = 'failed', 'the business''s copy failed');
select pg_temp.check((select count(*) = 1 from public.store_alerts where order_id = (pg_temp.ord('P1')).id and kind = 'email_failed'
                       and body = 'העתק ההזמנה לעסק לא נשלח במייל — הפרטים בהזמנה בדשבורד: bounce77'),
  'the business''s copy: "העתק ההזמנה לעסק לא נשלח במייל"');
select pg_temp.check(public.email_outbox_done((select id from public.email_outbox where order_id = (pg_temp.ord('P1')).id and kind = 'order_confirmation'), '', 'bounce78', true)
                     = 'failed', 'the customer''s email failed');
select pg_temp.check((select count(*) = 1 from public.store_alerts where order_id = (pg_temp.ord('P1')).id and kind = 'email_failed'
                       and body = 'מייל ללקוח לא נשלח: bounce78'), 'the customer''s email: as before');
select public.sf_live_verified('00000000-0000-0000-0000-00000077b001', 'v1.live.shop77.new');
select pg_temp.check((pg_temp.checkout('00000000-0000-0000-0000-000000775001', 'P2', '00000000-0000-0000-0000-000000771001', 1, true))
                     @> '{"ok": true, "account": {"mode": "test"}}', 'verified again — still a preview is a test');
commit;

-- the dashboard's server switches back to test (e.g. before it removes the production terminal) — the servers only
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007700a1');
select pg_temp.refused($$select public.store_live_off_server('00000000-0000-0000-0000-00000077b001', '00000000-0000-0000-0000-0000007700a1')$$,
  'not from the browser');
commit;
begin;
set local role service_role;
select pg_temp.check((public.store_live_off_server('00000000-0000-0000-0000-00000077b001', '00000000-0000-0000-0000-0000007700e1')) @> '{"changed": true}',
  'the server switches back to test');
select pg_temp.check((select live_confirmed_at is null and invoice_external from public.store_invoicing where business_id = '00000000-0000-0000-0000-00000077b001'),
  'cleared, the setting kept');
select pg_temp.check((select count(*) = 1 from public.finance_audit_log where business_id = '00000000-0000-0000-0000-00000077b001' and action = 'store.live_off'
                       and details @> '{"by": "00000000-0000-0000-0000-0000007700e1", "via": "server"}'), 'logged with who asked');
select pg_temp.check((public.store_live_off_server('00000000-0000-0000-0000-00000077b001', null)) @> '{"changed": false}', 'again: nothing');
commit;
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007700a1');
select pg_temp.check((public.store_live_confirm(public.store_live_ack_text())) @> '{"open": true, "changed": true}', 'confirmed once more');
commit;

-- ---- "ניתוק המסוף האמיתי": back to test and the terminal removed in one transaction — only when no real order may still be paid on it
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007700a1');
select pg_temp.refused($$select public.store_live_disconnect_server('00000000-0000-0000-0000-00000077b001', null)$$, 'not from the browser');
commit;
begin;
set local role anon;
select pg_temp.refused($$select public.store_live_disconnect_server('00000000-0000-0000-0000-00000077b001', null)$$, 'nor anon');
commit;
begin;
set local role service_role;
select pg_temp.check((pg_temp.checkout('00000000-0000-0000-0000-000000775001', 'D1', '00000000-0000-0000-0000-000000771001', 1, false))
                     @> '{"ok": true, "account": {"mode": "live"}}', 'a real order in flight on the production terminal');
select pg_temp.check((public.store_live_disconnect_server('00000000-0000-0000-0000-00000077b001', '00000000-0000-0000-0000-0000007700e1'))
                     = jsonb_build_object('changed', true, 'connected', true, 'removed', false, 'waiting', 1, 'orders', jsonb_build_array((pg_temp.ord('D1')).number)),
  'pending in its time: back to test, the terminal kept, the order named');
select pg_temp.check((select live_confirmed_at is null from public.store_invoicing where business_id = '00000000-0000-0000-0000-00000077b001')
                     and exists (select 1 from public.payment_accounts_live where business_id = '00000000-0000-0000-0000-00000077b001'),
  'the confirmation cleared, the terminal still there');
select pg_temp.check((public.sf_order_account('00000000-0000-0000-0000-000000775001', (pg_temp.ord('D1')).id))->>'mode' = 'live', 'the order can still be confirmed');
select pg_temp.check((pg_temp.checkout('00000000-0000-0000-0000-000000775001', 'D2', '00000000-0000-0000-0000-000000771001', 1, false))
                     @> '{"ok": true, "account": {"mode": "test"}}', 'a new checkout: the test terminal');
-- the time ran out with no payment page: nothing can be paid on it any more
update public.orders set expires_at = now() - interval '1 minute' where id = (pg_temp.ord('D1')).id;
-- … but a payment page was opened and the payment failed: a late payment may still come
update public.orders set payment_status = 'failed', provider_page = 'page-x77' where id = (pg_temp.ord('D1')).id;
select pg_temp.check((public.store_live_disconnect_server('00000000-0000-0000-0000-00000077b001', null)) @> '{"changed": false, "removed": false, "waiting": 1}',
  'a page opened in the last 24 hours: still kept');
update public.orders set created_at = now() - interval '25 hours' where id = (pg_temp.ord('D1')).id;
select pg_temp.check((public.store_live_disconnect_server('00000000-0000-0000-0000-00000077b001', '00000000-0000-0000-0000-0000007700e1'))
                     = '{"changed": false, "connected": true, "removed": true, "waiting": 0, "orders": []}'::jsonb, 'older than 24 hours: removed');
select pg_temp.check(not exists (select 1 from public.payment_accounts_live where business_id = '00000000-0000-0000-0000-00000077b001'), 'the terminal is gone');
select pg_temp.check((select count(*) = 1 from public.finance_audit_log where business_id = '00000000-0000-0000-0000-00000077b001' and action = 'store.live_terminal_removed'
                       and details @> '{"hint": "li77", "by": "00000000-0000-0000-0000-0000007700e1", "via": "server"}'), 'logged, with who asked');
select pg_temp.check((public.store_live_disconnect_server('00000000-0000-0000-0000-00000077b001', null))
                     = '{"changed": false, "connected": false, "removed": false, "waiting": 0, "orders": []}'::jsonb, 'again: nothing there');
select pg_temp.check((public.store_live_disconnect_server(null, null)) @> '{"removed": false}', 'no business: nothing');
select pg_temp.check((public.sf_order_account('00000000-0000-0000-0000-000000775001', (select id from l1))) is null,
  'an old live order: no terminal to confirm on any more (why the helper waits)');
-- connected again and verified, for what follows
insert into public.payment_accounts_live (business_id, sealed, page_uid, hint) values ('00000000-0000-0000-0000-00000077b001', 'v1.live.shop77.b', 'page-live-77', 'li77');
select public.sf_live_verified('00000000-0000-0000-0000-00000077b001', 'v1.live.shop77.b');
commit;
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007700a1');
select pg_temp.check((public.store_live_confirm(public.store_live_ack_text())) @> '{"open": true, "changed": true}', 'confirmed again after reconnecting');
commit;

-- ---- 8. the setting off clears the confirmation ---------------------------------------------------------------------------------
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007700a1');
select pg_temp.check((public.store_external_invoices_set(false)) @> '{"external": false, "confirmedAt": null, "changed": true}', 'off');
select pg_temp.check((select not invoice_external and live_confirmed_at is null and live_ack = '' from public.store_invoicing), 'the confirmation cleared');
select pg_temp.check((select details @> '{"liveCleared": true}' from public.finance_audit_log
                       where business_id = '00000000-0000-0000-0000-00000077b001' and action = 'store.external_invoices_off' order by id desc limit 1),
  'logged, with the cleared confirmation');
commit;
begin;
set local role service_role;
select pg_temp.check((pg_temp.checkout('00000000-0000-0000-0000-000000775001', 'T2', '00000000-0000-0000-0000-000000771001', 1, false))
                     @> '{"ok": true, "account": {"mode": "test"}}', 'back to test, as before');
select pg_temp.check((select invoice_external and live_account and external_invoice_number = '50010' from public.orders where id = (select id from l1)),
  'the external order stays as it was');
commit;

-- ---- the global path (commerce_live) and a store with no setting --------------------------------------------------------------
-- Other: a live terminal in payment_accounts. With the platform's switch off — 'live_not_yet', as before
update public.payment_accounts set mode = 'live' where business_id = '00000000-0000-0000-0000-00000077b002';
begin;
set local role service_role;
select pg_temp.check((pg_temp.checkout('00000000-0000-0000-0000-000000775002', 'G0', '00000000-0000-0000-0000-000000771002', 1, false))
                     = '{"ok": false, "error": "live_not_yet"}'::jsonb, 'a live terminal with the switch off: as before');
commit;
update public.platform_flags set enabled = true where key = 'commerce_live';
begin;
set local role service_role;
select pg_temp.check((pg_temp.checkout('00000000-0000-0000-0000-000000775002', 'G1', '00000000-0000-0000-0000-000000771002', 1, false))
                     @> '{"ok": true, "account": {"mode": "live", "sealed": "v1.test.other77"}}', 'the global path: its terminal');
select pg_temp.check((select not is_test and invoice_external and not live_account from pg_temp.ord('G1')), 'the setting on: external, on the old terminal');
select pg_temp.check((public.sf_order_account('00000000-0000-0000-0000-000000775002', (pg_temp.ord('G1')).id))->>'mode' = 'live', 'verified on that terminal');
select public.sf_order_paid('00000000-0000-0000-0000-000000775002', (pg_temp.ord('G1')).id, 'payplus', 'PP-TXN-0002', 55, 'ILS');
select pg_temp.check((select document_status = 'not_required' from pg_temp.ord('G1')), 'no document to issue');
select pg_temp.check((select count(*) = 1 from public.email_outbox where order_id = (pg_temp.ord('G1')).id and kind = 'order_owner_copy'
                       and to_email = 'owner@other77.example.test'), 'no store email: the copy goes to the owner''s login email');
commit;
-- Other's setting off → a real order as before (a document to issue)
begin;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000007700a2');
select public.store_external_invoices_set(false);
commit;
begin;
set local role service_role;
select pg_temp.checkout('00000000-0000-0000-0000-000000775002', 'G2', '00000000-0000-0000-0000-000000771002', 1, false);
select pg_temp.check((select not is_test and not invoice_external and not live_account from pg_temp.ord('G2')), 'a real order of a store with the setting off');
select public.sf_order_paid('00000000-0000-0000-0000-000000775002', (pg_temp.ord('G2')).id, 'payplus', 'PP-TXN-0003', 55, 'ILS');
select pg_temp.check((select document_status = 'pending' from pg_temp.ord('G2')), 'a document to issue, as before');
select pg_temp.check(not exists (select 1 from public.email_outbox where order_id = (pg_temp.ord('G2')).id and kind = 'order_owner_copy')
                     and (select body = '' from public.store_alerts where order_id = (pg_temp.ord('G2')).id and kind = 'new_order'), 'no copy, the alert as before');
select pg_temp.check((public.commerce_record_sale((pg_temp.ord('G2')).id, 18, 8.39))->>'result' = 'ok'
                     and (select document_status = 'pending' from pg_temp.ord('G2')), 'its sale: the document still to issue');
commit;
update public.payment_accounts set mode = 'test' where business_id = '00000000-0000-0000-0000-00000077b002';

-- ---- 13. the platform's switch is the platform owner's: put back as it was ---------------------------------------------------------
update public.platform_flags set enabled = (select enabled from flag0) where key = 'commerce_live';
select pg_temp.check((select f.enabled is not distinct from (select enabled from flag0) from public.platform_flags f where f.key = 'commerce_live'),
  'commerce_live as it was');
select pg_temp.check(not exists (select 1 from public.orders o join public.businesses b on b.id = o.business_id
                                  where b.slug not in ('shop-x77', 'other-x77') and (o.invoice_external or o.live_account or o.external_invoice_number <> '')),
  'the other businesses'' orders untouched');
