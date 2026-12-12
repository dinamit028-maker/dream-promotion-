-- ============================================================================================================================
-- Migration 20261214007700 — 2.128.0: "חשבוניות במערכת חיצונית (יש חשבונית)" + real selling per store on its own production
-- PayPlus terminal (tests/sql/external-invoices.check.sql).
-- Prepared only: NOT applied to the live database (needs the owner's explicit approval; the SQL Editor, as ONE script;
-- lock_timeout 5s). Runs after 20261126006900 (sf_order_view / finance_summary — their latest text), 20261011004700
-- (sf_checkout_start / sf_order_paid — their latest text), 20261010004400 (email_outbox's latest checks) and 20261010004300
-- (payment_accounts.verified_at): it stops at the top without them, changing nothing. Additions only and idempotent: no drop of a
-- table or a column and no delete / update of existing rows (one CHECK of email_outbox is widened — dropped and added again in
-- the same transaction, as 4300 and 4400 did; "drop" otherwise appears only in grants and the rollback notes, and "delete" in one
-- function body — store_live_disconnect_server removes the production terminal's row when the route asks, never here).
-- New columns have a default; no existing row changes (every existing order: invoice_external = false, live_account = false).
--
-- What it does (the plan of 12.12.2026 and the owner's refinements):
--   commerce_live_stores   the platform's allow-list of stores that may sell for real on their own terminal. No grant at all (not
--                          even the servers): a row is added only in the SQL Editor, as commerce_live. store_live_granted(store).
--   store_invoicing        per store: invoice_external (the owner's switch "חשבוניות במערכת חיצונית"), and the owner's confirmation
--                          of real selling (live_confirmed_at / _by / live_ack). Read by the business's money screens; written only by
--                          store_external_invoices_set / store_live_confirm / store_live_off (no write grant, not even service_role).
--   payment_accounts_live  the business's PRODUCTION PayPlus terminal (sealed keys), server only. Changing keys / page → not verified.
--                          payment_accounts stays the test terminal (and payment links keep using it only).
--   orders                 + invoice_external (copied when the order is created: a real order of a store whose setting is on — a
--                          later change of the setting never changes an order), external_invoice_number ('' until typed),
--                          external_invoice_at / _by, live_account (created on payment_accounts_live). invoice_external and
--                          live_account never change after the insert (b_orders_invoice_fixed).
--   documents              b_documents_external_sale: a document of such an order's sale is refused ('sale_invoiced_externally',
--                          23514) before documents_number runs — no document, no number used.
--   email_outbox           + kind 'order_owner_copy' (the business's copy of an external order — to stores.email, else the owner's
--                          login email; a test order only from the store's preview), queued by sf_order_paid through
--                          order_owner_copy_queue; its data: order_owner_copy(order). email_outbox_done: its failure alert says
--                          "העתק ההזמנה לעסק לא נשלח במייל", not "מייל ללקוח".
--   checkout               sf_checkout_start: a confirmed store → its live terminal while store_live_open, else 'live_not_ready'; a
--                          preview → test. sf_order_paid: an external order → document_status 'not_required' (+ the owner's copy).
--                          commerce_record_sale: the sale, stock and customer as before; never 'pending' for an external order.
--   storefront             sf_order_account(store, order) — the terminal the order was created on; sf_live_account /
--                          sf_live_verified ("בדיקת חיבור" of the production keys); sf_order_view + 'invoice_external'. The cart's
--                          "test" (the note "לא יחויב כסף") by sf_checkout_test — the same decision as the checkout: a store selling
--                          for real is never "test" outside its preview (sf_cart_view_at; sf_cart / sf_cart_set / sf_cart_coupon
--                          pass the preview).
--   screens                store_live_state(), store_external_invoices_set(on), store_live_confirm(ack), store_live_off() (all three: the owner only)
--                          (store_live_off_server(business, user) — the same for the dashboard's server;
--                          store_live_disconnect_server(business, user) — back to test and remove the production terminal in one
--                          transaction, only when no real order may still be paid on it),
--                          order_external_invoice_set(order, number), external_invoice_due(orders) (the reminder), and the report
--                          report_external_invoices(from, to) (the accountant's monthly CSV).
--   money                  finance_summary: "posWithoutDocument" leaves out an external order's sale. sale_refunds_ledger: a refund of
--                          an external sale writes no payments "out" row (the owner, G4); the audit log keeps it.
--   Unchanged: commerce_live / platform_flags, payment_links_live, commerce_pending, order_document_done, stores_checkout_guard /
--   store_payment_ready (the test terminal is still what turns "מכירה באתר" on), openformat.
--
-- It replaces eleven functions with the same signatures — md5 of prosrc, old (the text it replaces) → new. BEFORE running, compare
-- the old one with the live database; AFTER, the new one:
--   select p.oid::regprocedure, md5(replace(p.prosrc, E'\r', '')) from pg_proc p where p.oid in (
--     'public.sf_checkout_start(uuid, text, text, jsonb, text, boolean)'::regprocedure,
--     'public.sf_order_paid(uuid, uuid, text, text, numeric, text)'::regprocedure,
--     'public.commerce_record_sale(uuid, numeric, numeric)'::regprocedure, 'public.sf_order_view(public.orders)'::regprocedure,
--     'public.finance_summary(date, date)'::regprocedure, 'public.sale_refunds_ledger()'::regprocedure,
--     'public.sf_cart_view(public.stores, public.store_carts)'::regprocedure, 'public.sf_cart(uuid, text, boolean)'::regprocedure,
--     'public.sf_cart_set(uuid, text, uuid, uuid, integer, text, boolean)'::regprocedure,
--     'public.sf_cart_coupon(uuid, text, text, boolean)'::regprocedure,
--     'public.email_outbox_done(uuid, text, text, boolean)'::regprocedure) order by 1;
--   sf_checkout_start(uuid, text, text, jsonb, text, boolean)   of 4700   d9538c5890ae138e8d43e2f6bd31b7c5 → d195f365534074f63321928c725846f1
--   sf_order_paid(uuid, uuid, text, text, numeric, text)        of 4700   9458589f816de4bbffe373d990b119ed → 601877e5ba8f976ca7ac1e2d54ebe9fa
--   commerce_record_sale(uuid, numeric, numeric)                of 3600   b03b70cc2db78697a272a38b2076a6a0 → cd7667d6c537f827798b435b6c7700ab
--   sf_order_view(public.orders)                                of 6900   663f29db29053f5918d09d2ce0a0e003 → 66c9a55fce500f62f5e26f66801bc2a9
--   finance_summary(date, date)                                 of 6900   bdd9be6daa4bd5fa258416ccc6143cec → 2d90151a9a5cdd2ad7aeec8903d1f16f
--   sale_refunds_ledger()                                       of 3100   49320c52542c8d08c0b65235d9bad759 → 391684ac886f15fcefe3d767498253a9
--   sf_cart_view(stores, store_carts)                           of 4700   e3ac8b42e3ae3a21eabec1e5631e2800 → 9f40c7aa9fe0235534c415a2982042b6
--   sf_cart(uuid, text, boolean)                                of 3500   eda1746ad710ff4956284ecb90a1e835 → 714e7dc73bf213ce7a6f16f82d49ffef
--   sf_cart_set(uuid, text, uuid, uuid, integer, text, boolean) of 4700   5c63fdc6b666ff31366e0d32b362ca32 → 9c72ae46ec6a17a870d326b1662e311b
--   sf_cart_coupon(uuid, text, text, boolean)                   of 3500   c07c556f76a890cf58dd09acc25be65a → cb6a7dc11a185847ee58ba8102d51512
--   email_outbox_done(uuid, text, text, boolean)                of 4400   6edd7115f1e32737c75e76f7e6588446 → 8f892cca63b3ea51514e2dc0d5f480d9
-- New functions (26; md5 of prosrc after it runs):
--   commerce_live_stores_fill() 6b58f072480ce6f8438c0402022edef6, store_live_granted(uuid) cfcd7890c0b5e24e597e964fe114806e,
--   payment_accounts_live_unverify() c5ab02d22579f8a4ec6a4ea6d810fecc, orders_invoice_fixed() fd91fa95a11c85710578c83212753348,
--   external_invoice_due(orders) 8b111048571cbbdd46e1979333875aa1, sale_invoiced_externally(uuid, uuid) a1369857cd83200d49b3d9cdfe4975f3,
--   documents_external_sale_guard() 7b919f18511a48988e52b9a35d83beeb, store_live_ack_text() e5c8f02c33d6978ed5e684892180e4a2,
--   store_owner() 094355416c19a60802c8934689e16d67, store_live_open(uuid) a3bdde2b27e7cd8dd7827aa39a9ede70,
--   store_live_state() d39e466e7355ff27dba2cb159235b260, store_invoicing_lock(uuid) fa7e4f54b8a6436633c82e1e76058a6f,
--   store_external_invoices_set(boolean) 5c2adeed81979309231b6cf494b22e1d, store_live_confirm(text) 60ae58bb3533ce195dfb99375d500058,
--   store_live_off() 4f596439733f7c8ee059fee28391c3de, store_live_off_server(uuid, uuid) 7f9a8779ddda77be360882bbca7b91f3,
--   store_live_disconnect_server(uuid, uuid) 759e84b0851356b2eee1c4aa9d61a41e,
--   order_external_invoice_set(uuid, text) 4fb60b3312c3e04095df22437d2d2e29, order_owner_copy_queue(uuid) 90bf693b3d1112c37460856119f658e7,
--   order_owner_copy(uuid) 80894910fffd14a3eda69ea776e457a2, sf_order_account(uuid, uuid) f509ff9285146383be367d52ece7b1f6,
--   sf_live_account(uuid) 60002c1c62026327d0bf60ed3389ce64, sf_live_verified(uuid, text) 3e6e57b573e2f2c51ee10bbdc4642c14,
--   report_external_invoices(date, date) c449f8dfeb5aba41933ed656ef33c776, sf_checkout_test(stores, boolean) 687aa77b7beb369714015ddb35a14889,
--   sf_cart_view_at(stores, store_carts, boolean) 063dd5e7b68490e6be5da6ef3a9989f3.
-- Running 4700, 4400, 3600, 3500, 6900 or 3100 again after it brings the old functions back — then run this one again.
-- The two CHECKs it adds (orders_external_invoice_check, email_outbox_kind_check) are NOT VALID here — enforced for every new or
-- changed row, no scan under this script's lock; 20261214007710 validates them afterwards, as a separate script.
-- ============================================================================================================================
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.allocation_awaiting(public.documents)') is null      -- 20261126006900
     or to_regprocedure('public.stock_ship_location(uuid)') is null                -- 20261011004700
     or to_regprocedure('public.journal_writer()') is null                         -- 20261011005100 (finance_summary reads journal_entries)
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'payment_accounts' and column_name = 'verified_at')
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'email_outbox' and column_name = 'reminder_id') then
    raise exception 'migration 20261214007700 runs after 20261126006900 (and 4300, 4400, 4700, 5100) — run them first; nothing was changed';
  end if;
end $$;

-- ---- 1. the platform's allow-list ----------------------------------------------------------------------------------------------
-- A store on this list may sell for real on its own production terminal (once its owner confirms). No grant at all — not the app,
-- not the servers: the platform's owner adds a row in the SQL Editor (as commerce_live). business_id is always the store's own.
create table if not exists public.commerce_live_stores (
  store_id    uuid primary key references public.stores on delete restrict,
  business_id uuid not null references public.businesses on delete restrict,
  note        text not null default '' check (length(note) <= 300),
  granted_at  timestamptz not null default now()
);
create or replace function public.commerce_live_stores_fill() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.business_id := (select s.business_id from public.stores s where s.id = new.store_id);
  return new;
end $$;
create or replace trigger a_commerce_live_stores_fill before insert or update on public.commerce_live_stores
  for each row execute function public.commerce_live_stores_fill();
alter table public.commerce_live_stores enable row level security;
revoke all on public.commerce_live_stores from anon, authenticated, service_role;

-- is the store on the list (the screens: only about the business worked in now; the servers: any)
create or replace function public.store_live_granted(p_store uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.commerce_live_stores g join public.stores s on s.id = g.store_id and s.business_id = g.business_id
                  where g.store_id = p_store and (auth.uid() is null or s.business_id = public.current_business_id()))
$$;

-- ---- 2. the store's invoicing setting and the owner's confirmation -----------------------------------------------------------
-- One row per store (one store per business). Written only by the functions of section 6 (no write grant, not even service_role).
-- (A table added after 20261028006000: running 6000 again adds its <table>_calendar_only policy; a calendar member is a 'register'
-- one for _cashier_none already.)
create table if not exists public.store_invoicing (
  store_id          uuid primary key references public.stores on delete restrict,
  business_id       uuid not null references public.businesses on delete restrict,
  invoice_external  boolean not null default false,
  external_set_at   timestamptz,
  external_set_by   uuid,
  live_confirmed_at timestamptz,
  live_confirmed_by uuid,
  live_ack          text not null default '' check (length(live_ack) <= 600),
  updated_at        timestamptz not null default now(),
  constraint store_invoicing_live_check check (live_confirmed_at is null or invoice_external)
);

-- ---- 3. the production terminal (server only) ---------------------------------------------------------------------------------
-- The business's production PayPlus terminal; the test one stays in payment_accounts. Sealed by the dashboard's server
-- (PAYMENT_SEAL_KEY), opened only by the storefront's. No policy, no grant to the browser.
create table if not exists public.payment_accounts_live (
  business_id  uuid primary key references public.businesses on delete restrict,
  provider     text not null default 'payplus' check (provider = 'payplus'),
  sealed       text not null check (sealed ~ '^v1[.]'),
  page_uid     text not null default '' check (length(page_uid) <= 80),
  hint         text not null default '' check (length(hint) <= 8),
  connected_at timestamptz not null default now(),
  verified_at  timestamptz,
  updated_by   uuid
);
-- as payment_accounts_unverify (4300): other keys / page / provider → not verified ("בדיקת חיבור" again); a new row starts unverified
create or replace function public.payment_accounts_live_unverify() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.verified_at := null;
  elsif new.sealed is distinct from old.sealed or new.page_uid is distinct from old.page_uid or new.provider is distinct from old.provider then
    new.verified_at := null;
  end if;
  return new;
end $$;
create or replace trigger b_payment_accounts_live_unverify before insert or update on public.payment_accounts_live
  for each row execute function public.payment_accounts_live_unverify();

-- ---- 4. the order: its invoice outside, the terminal it was created on --------------------------------------------------------
alter table public.orders add column if not exists invoice_external        boolean not null default false;
alter table public.orders add column if not exists external_invoice_number text not null default '';
alter table public.orders add column if not exists external_invoice_at     timestamptz;
alter table public.orders add column if not exists external_invoice_by     uuid;
alter table public.orders add column if not exists live_account            boolean not null default false;
-- NOT VALID: enforced from now on for every new or changed row, without scanning orders under this script's lock (every existing
-- row holds it anyway — the columns are new, with their defaults). 20261214007710 validates it, in its own short transaction.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'orders_external_invoice_check' and conrelid = 'public.orders'::regclass) then
    alter table public.orders add constraint orders_external_invoice_check check (
      (not invoice_external or not is_test) and (not live_account or not is_test)
      and length(external_invoice_number) <= 40 and (external_invoice_number = '' or invoice_external)
      and (not invoice_external or document_id is null)) not valid;
  end if;
end $$;
-- the reminder "נשלחו ועוד אין מספר חשבונית" and the report
create index if not exists orders_external_missing_idx on public.orders (business_id, paid_at)
  where invoice_external and external_invoice_number = '';
create index if not exists orders_external_idx on public.orders (business_id, paid_at) where invoice_external;
create index if not exists orders_external_sale_idx on public.orders (sale_id) where invoice_external;

-- fixed when the order is created: a change of the store's setting (or anything else) never moves an order between the two ways
create or replace function public.orders_invoice_fixed() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.invoice_external is distinct from old.invoice_external or new.live_account is distinct from old.live_account then
    raise exception 'order_invoice_fixed: the order''s way of invoicing is fixed when it is created' using errcode = '23514';
  end if;
  return new;
end $$;
create or replace trigger b_orders_invoice_fixed before update of invoice_external, live_account on public.orders
  for each row execute function public.orders_invoice_fixed();

-- the reminder: an external order, paid (or partly refunded), on its way — shipped / delivered, or ready for pickup — and no number
-- yet. One rule for the list, its count and the report (a computed column for the screens: orders?select=*,external_invoice_due)
create or replace function public.external_invoice_due(o public.orders) returns boolean
language sql immutable set search_path = public as $$
  select o.invoice_external and not o.is_test and o.external_invoice_number = ''
     and o.payment_status in ('paid', 'partially_refunded')
     and (o.fulfillment_status in ('shipped', 'delivered') or (o.delivery_method = 'pickup' and o.fulfillment_status = 'ready'))
$$;

-- is this sale (of this business) a site order whose invoice is issued outside — finance_summary and the refund's ledger.
-- A signed-in caller gets an answer only about the business worked in now (as every _business_gate) — never a probe of another
-- business's sales; the servers and triggers with no signed-in user (auth.uid() null) about any.
create or replace function public.sale_invoiced_externally(p_business uuid, p_sale uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select (auth.uid() is null
          or (p_business = public.current_business_id() and p_business in (select public.accessible_business_ids())))
     and exists (select 1 from public.orders o where o.sale_id = p_sale and o.business_id = p_business and o.invoice_external)
$$;

-- ---- 5. no document for such a sale ------------------------------------------------------------------------------------------
-- BEFORE INSERT, named b_…: after a_fill_business_id / a_gate_caller / a_location_fill, before c_documents_validate and
-- documents_number — the counter is never touched. Only an order of the document's own business counts (no answer about another).
create or replace function public.documents_external_sale_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.sale_id is not null and exists (select 1 from public.orders o where o.sale_id = new.sale_id and o.business_id = new.business_id
                                                                         and o.invoice_external) then
    raise exception 'sale_invoiced_externally: החשבונית של ההזמנה הזו מופקת ב''יש חשבונית'' — לא מפיקים לה מסמך כאן' using errcode = '23514';
  end if;
  return new;
end $$;
create or replace trigger b_documents_external_sale before insert or update of sale_id on public.documents
  for each row execute function public.documents_external_sale_guard();

-- ---- 6. the owner's switch and confirmation; the order's number ---------------------------------------------------------------
-- the exact text the owner confirms (TS LIVE_ACK_HE must be identical — a test compares)
create or replace function public.store_live_ack_text() returns text
language sql immutable set search_path = public as $$
  select 'אני מאשר/ת: החשבוניות להזמנות מהאתר מופקות ידנית ב''יש חשבונית'' — המערכת לא מפיקה להן שום מסמך. כל הזמנה תחייב את הקונה באמת. עליי להפיק חשבונית לכל הזמנה ולרשום את המספר שלה.'::text
$$;

-- the business's owner (role owner, access full) — the person, never a super admin who is not the owner
create or replace function public.store_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.business_members m where m.user_id = auth.uid() and m.business_id = public.current_business_id()
                    and m.role = 'owner' and m.access = 'full')
$$;

-- a store is open for real selling: on the allow-list, the external setting on, confirmed, a verified production terminal
create or replace function public.store_live_open(p_store uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.stores s
      join public.commerce_live_stores g on g.store_id = s.id and g.business_id = s.business_id
      join public.store_invoicing i on i.store_id = s.id and i.business_id = s.business_id and i.invoice_external and i.live_confirmed_at is not null
      join public.payment_accounts_live a on a.business_id = s.business_id and a.verified_at is not null
     where s.id = p_store)
$$;

-- what the screens show (the business worked in now; never a cashier; never a key — the last characters only)
create or replace function public.store_live_state() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare b uuid := public.finance_guard(); s public.stores; i public.store_invoicing; a public.payment_accounts_live;
begin
  select * into s from public.stores where business_id = b order by created_at limit 1;
  if s.id is not null then select * into i from public.store_invoicing where store_id = s.id; end if;
  select * into a from public.payment_accounts_live where business_id = b;
  return jsonb_build_object(
    'storeId', s.id,
    'granted', s.id is not null and exists (select 1 from public.commerce_live_stores g where g.store_id = s.id),
    'external', coalesce(i.invoice_external, false), 'externalSetAt', i.external_set_at,
    'confirmedAt', i.live_confirmed_at, 'confirmedBy', i.live_confirmed_by,
    'open', s.id is not null and public.store_live_open(s.id),
    'isOwner', public.store_owner(), 'canWrite', public.can_write(),
    'terminal', jsonb_build_object('connected', a.business_id is not null, 'hint', coalesce(a.hint, ''), 'connectedAt', a.connected_at,
                                   'verifiedAt', a.verified_at),
    'ackText', public.store_live_ack_text());
end $$;

-- the business's store, its invoicing row created and locked (finance_log's lock first, as everywhere)
create or replace function public.store_invoicing_lock(p_business uuid) returns public.store_invoicing
language plpgsql security definer set search_path = public as $$
declare s public.stores; i public.store_invoicing;
begin
  select * into s from public.stores where business_id = p_business order by created_at limit 1;
  if s.id is null then raise exception 'store_missing: לעסק אין חנות' using errcode = '22023'; end if;
  insert into public.store_invoicing (store_id, business_id) values (s.id, p_business) on conflict (store_id) do nothing;
  perform pg_advisory_xact_lock(hashtextextended('finance_audit:' || p_business::text, 0));
  select * into i from public.store_invoicing where store_id = s.id for update;
  return i;
end $$;

-- "חשבוניות במערכת חיצונית (יש חשבונית)" on / off — the owner only. Off also clears the confirmation of real selling.
-- Returns { external, confirmedAt, changed }.
create or replace function public.store_external_invoices_set(p_on boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b uuid := public.finance_guard(); i public.store_invoicing;
begin
  if not public.can_write() or not public.store_owner() then
    raise exception 'store_owner_only: רק הבעלים משנים את הגדרת החשבוניות' using errcode = '42501'; end if;
  if p_on is null then raise exception 'external_invoices: להפעיל או לכבות' using errcode = '22023'; end if;
  i := public.store_invoicing_lock(b);
  if i.invoice_external = p_on then
    return jsonb_build_object('external', p_on, 'confirmedAt', i.live_confirmed_at, 'changed', false);
  end if;
  update public.store_invoicing
     set invoice_external = p_on, external_set_at = now(), external_set_by = auth.uid(),
         live_confirmed_at = case when p_on then live_confirmed_at end, live_confirmed_by = case when p_on then live_confirmed_by end,
         live_ack = case when p_on then live_ack else '' end, updated_at = now()
   where store_id = i.store_id;
  perform public.finance_log(b, case when p_on then 'store.external_invoices_on' else 'store.external_invoices_off' end, 'store_invoicing',
    i.store_id::text, jsonb_build_object('from', i.invoice_external, 'to', p_on, 'liveCleared', not p_on and i.live_confirmed_at is not null));
  return jsonb_build_object('external', p_on, 'confirmedAt', case when p_on then i.live_confirmed_at end, 'changed', true);
end $$;

-- the owner confirms real selling: the allow-list, the external setting, a verified production terminal, the exact text.
-- Returns { confirmedAt, open, changed }.
create or replace function public.store_live_confirm(p_ack text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b uuid := public.finance_guard(); i public.store_invoicing;
begin
  if not public.can_write() or not public.store_owner() then
    raise exception 'store_owner_only: רק הבעלים מאשרים מכירה אמיתית' using errcode = '42501'; end if;
  i := public.store_invoicing_lock(b);
  if not exists (select 1 from public.commerce_live_stores g where g.store_id = i.store_id and g.business_id = b) then
    raise exception 'live_not_granted: מכירה אמיתית לחנות הזו עוד לא נפתחה' using errcode = '42501'; end if;
  if not i.invoice_external then
    raise exception 'live_needs_external: קודם מפעילים "חשבוניות במערכת חיצונית"' using errcode = '23514'; end if;
  if not exists (select 1 from public.payment_accounts_live a where a.business_id = b and a.verified_at is not null) then
    raise exception 'live_terminal_unverified: מסוף אמיתי מחובר ונבדק ("בדיקת חיבור") — חובה' using errcode = '23514'; end if;
  if btrim(coalesce(p_ack, '')) is distinct from public.store_live_ack_text() then
    raise exception 'live_ack: נוסח האישור לא תואם' using errcode = '22023'; end if;
  if i.live_confirmed_at is not null then
    return jsonb_build_object('confirmedAt', i.live_confirmed_at, 'open', public.store_live_open(i.store_id), 'changed', false);
  end if;
  update public.store_invoicing set live_confirmed_at = now(), live_confirmed_by = auth.uid(), live_ack = btrim(p_ack), updated_at = now()
   where store_id = i.store_id;
  perform public.finance_log(b, 'store.live_confirmed', 'store_invoicing', i.store_id::text, jsonb_build_object('ack', btrim(p_ack)));
  return jsonb_build_object('confirmedAt', now(), 'open', public.store_live_open(i.store_id), 'changed', true);
end $$;

-- back to the test terminal ("חזרה לבדיקה") — the owner only (as store_live_confirm). Returns { changed }.
create or replace function public.store_live_off() returns jsonb
language plpgsql security definer set search_path = public as $$
declare b uuid := public.finance_guard(); i public.store_invoicing;
begin
  if not public.can_write() or not public.store_owner() then
    raise exception 'store_owner_only: רק הבעלים מחזירים לבדיקה' using errcode = '42501'; end if;
  i := public.store_invoicing_lock(b);
  if i.live_confirmed_at is null then return jsonb_build_object('changed', false); end if;
  update public.store_invoicing set live_confirmed_at = null, live_confirmed_by = null, live_ack = '', updated_at = now() where store_id = i.store_id;
  perform public.finance_log(b, 'store.live_off', 'store_invoicing', i.store_id::text, jsonb_build_object('confirmedAt', i.live_confirmed_at));
  return jsonb_build_object('changed', true);
end $$;

-- the same from the dashboard's server (service role — no signed-in user in the database): the route checked the caller
-- (the business's owner only — as store_live_off) and passes the business and who asked — e.g. before it removes the production terminal
create or replace function public.store_live_off_server(p_business uuid, p_user uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare i public.store_invoicing;
begin
  if p_business is null or not exists (select 1 from public.stores s where s.business_id = p_business) then return jsonb_build_object('changed', false); end if;
  i := public.store_invoicing_lock(p_business);
  if i.live_confirmed_at is null then return jsonb_build_object('changed', false); end if;
  update public.store_invoicing set live_confirmed_at = null, live_confirmed_by = null, live_ack = '', updated_at = now() where store_id = i.store_id;
  perform public.finance_log(p_business, 'store.live_off', 'store_invoicing', i.store_id::text,
    jsonb_build_object('confirmedAt', i.live_confirmed_at, 'by', p_user, 'via', 'server'));
  return jsonb_build_object('changed', true);
end $$;

-- "ניתוק המסוף האמיתי" from the dashboard's server (service role; the route checks that the caller is the business's owner): in ONE transaction —
-- back to test (as store_live_off_server), then the production terminal is removed only when no real order of the business on it
-- may still be paid or confirmed: created in the last 24 hours on payment_accounts_live, and either still pending in its time
-- (a page may be on its way) or with a payment page (pending / expired / failed — a late payment is still confirmed on it).
-- Race-free: store_invoicing_lock waits for every checkout that read the setting (sf_checkout_start takes it FOR SHARE), so an
-- order being created now is counted; the terminal's row is locked before the count. Returns
-- { changed (the confirmation cleared now), connected (a terminal was there), removed, waiting (how many orders), orders (their
-- numbers, up to 20) }. Nothing removed → nothing else changes but the switch back to test; try again later.
create or replace function public.store_live_disconnect_server(p_business uuid, p_user uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare i public.store_invoicing; lv public.payment_accounts_live; changed boolean := false; waiting int; nums jsonb;
begin
  if p_business is null then
    return jsonb_build_object('changed', false, 'connected', false, 'removed', false, 'waiting', 0, 'orders', '[]'::jsonb);
  end if;
  if exists (select 1 from public.stores s where s.business_id = p_business) then
    i := public.store_invoicing_lock(p_business);
    if i.live_confirmed_at is not null then
      update public.store_invoicing set live_confirmed_at = null, live_confirmed_by = null, live_ack = '', updated_at = now() where store_id = i.store_id;
      perform public.finance_log(p_business, 'store.live_off', 'store_invoicing', i.store_id::text,
        jsonb_build_object('confirmedAt', i.live_confirmed_at, 'by', p_user, 'via', 'server'));
      changed := true;
    end if;
  else
    perform pg_advisory_xact_lock(hashtextextended('finance_audit:' || p_business::text, 0));
  end if;
  select * into lv from public.payment_accounts_live where business_id = p_business for update;
  if lv.business_id is null then
    return jsonb_build_object('changed', changed, 'connected', false, 'removed', false, 'waiting', 0, 'orders', '[]'::jsonb);
  end if;
  select count(*)::int, coalesce((select jsonb_agg(x.number order by x.number) from (
           select o2.number from public.orders o2
            where o2.business_id = p_business and o2.live_account and o2.created_at > now() - interval '24 hours'
              and ((o2.payment_status = 'pending' and o2.expires_at > now())
                   or (o2.payment_status in ('pending', 'expired', 'failed') and o2.provider_page <> ''))
            order by o2.number limit 20) x), '[]'::jsonb)
    into waiting, nums
    from public.orders o
   where o.business_id = p_business and o.live_account and o.created_at > now() - interval '24 hours'
     and ((o.payment_status = 'pending' and o.expires_at > now())
          or (o.payment_status in ('pending', 'expired', 'failed') and o.provider_page <> ''));
  if waiting > 0 then
    return jsonb_build_object('changed', changed, 'connected', true, 'removed', false, 'waiting', waiting, 'orders', nums);
  end if;
  delete from public.payment_accounts_live where business_id = p_business;
  perform public.finance_log(p_business, 'store.live_terminal_removed', 'payment_accounts_live', p_business::text,
    jsonb_build_object('hint', lv.hint, 'connectedAt', lv.connected_at, 'verifiedAt', lv.verified_at, 'by', p_user, 'via', 'server'));
  return jsonb_build_object('changed', changed, 'connected', true, 'removed', true, 'waiting', 0, 'orders', '[]'::jsonb);
end $$;

-- "מספר חשבונית ב'יש חשבונית'" of an order — anyone who writes the business's money (never a cashier, a viewer, another business).
-- May be typed again (a typo); every change is in the order's history and the audit log. Returns
-- { changed, number, previous, duplicateOf } — duplicateOf: the number of another order of the business with the same invoice
-- number (a warning only), else null.
create or replace function public.order_external_invoice_set(p_order uuid, p_number text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b uuid := public.finance_guard(); o public.orders; n text := btrim(coalesce(p_number, '')); dup int;
begin
  if not public.can_write() then raise exception 'not allowed' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('finance_audit:' || b::text, 0));
  select * into o from public.orders where id = p_order and business_id = b for update;
  if o.id is null then raise exception 'not allowed' using errcode = '42501'; end if;
  if not o.invoice_external then raise exception 'order_not_external: החשבונית של ההזמנה הזו מופקת כאן' using errcode = '23514'; end if;
  if o.payment_status not in ('paid', 'partially_refunded', 'refunded') then
    raise exception 'order_not_paid: ההזמנה לא שולמה' using errcode = '23514'; end if;
  if length(n) not between 1 and 40 or n ~ '[[:cntrl:]]' then
    raise exception 'external_number: מספר החשבונית — 1 עד 40 תווים' using errcode = '22023'; end if;
  select min(x.number) into dup from public.orders x
   where x.business_id = b and x.id <> o.id and x.invoice_external and x.external_invoice_number = n;
  if n = o.external_invoice_number then
    return jsonb_build_object('changed', false, 'number', n, 'previous', o.external_invoice_number, 'duplicateOf', dup);
  end if;
  update public.orders set external_invoice_number = n, external_invoice_at = now(), external_invoice_by = auth.uid(), updated_at = now()
   where id = o.id;
  perform public.order_event(o.id, 'external_invoice', jsonb_build_object('number', n, 'previous', o.external_invoice_number));
  perform public.finance_log(b, 'order.external_invoice', 'orders', o.id::text,
    jsonb_build_object('order', o.number, 'number', n, 'previous', o.external_invoice_number));
  return jsonb_build_object('changed', true, 'number', n, 'previous', o.external_invoice_number, 'duplicateOf', dup);
end $$;

-- ---- 7. the owner's copy of an external order (email) --------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_constraint where conname = 'email_outbox_kind_check' and conrelid = 'public.email_outbox'::regclass
              and pg_get_constraintdef(oid) not like '%order_owner_copy%') then
    alter table public.email_outbox drop constraint email_outbox_kind_check;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'email_outbox_kind_check' and conrelid = 'public.email_outbox'::regclass) then
    alter table public.email_outbox add constraint email_outbox_kind_check
      check (kind in ('order_confirmation', 'order_ready', 'order_shipped', 'order_refunded', 'payment_link', 'debt_reminder', 'order_owner_copy'))
      not valid;   -- no scan under this script's lock (every row held the narrower check); 20261214007710 validates it
  end if;
end $$;
-- (email_outbox_about_check of 4400 already holds it: an order's kind — order_id and store_id, no request / reminder)

-- queued once per order (sf_order_paid): an external order — or a test order of a store whose setting is on, made in the store's
-- PREVIEW (the staff trying the email; sf_checkout_start marks it in the order's 'created' event) — never a test order of any
-- visitor of a store not yet selling for real (no spam to the business's inbox). To the store's email, else the business owner's
-- login email; no address → nothing queued (the push alert still goes)
create or replace function public.order_owner_copy_queue(p_order uuid) returns void
language sql security definer set search_path = public as $$
  insert into public.email_outbox (business_id, store_id, order_id, kind, ref, to_email)
  select o.business_id, o.store_id, o.id, 'order_owner_copy', '', t.addr
    from public.orders o
    join public.stores s on s.id = o.store_id
    cross join lateral (select coalesce(nullif(btrim(s.email), ''),
                                        (select u.email from public.business_members m join auth.users u on u.id = m.user_id
                                          where m.business_id = o.business_id and m.role = 'owner' and m.access = 'full'
                                          order by m.created_at, m.user_id limit 1)) as addr) t
   where o.id = p_order and length(coalesce(t.addr, '')) between 3 and 120
     and (o.invoice_external
          or (o.is_test and exists (select 1 from public.store_invoicing i where i.store_id = o.store_id and i.invoice_external)
              and exists (select 1 from public.order_events e where e.order_id = o.id and e.kind = 'created' and e.data @> '{"preview": true}')))
  on conflict (order_id, kind, ref) do nothing
$$;

-- everything the business needs to issue the invoice in יש חשבונית (the email of kind 'order_owner_copy'; the server only).
-- Never a card number or a key: the payment is the provider, the method and the provider's transaction id (orders.provider_txn).
create or replace function public.order_owner_copy(p_order uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', o.id, 'number', o.number, 'test', o.is_test, 'invoiceExternal', o.invoice_external, 'currency', o.currency,
    'createdAt', o.created_at, 'paidAt', o.paid_at, 'status', o.payment_status,
    'customer', jsonb_build_object('name', o.customer_name, 'email', o.customer_email, 'phone', o.customer_phone),
    'deliveryMethod', o.delivery_method,
    'address', jsonb_build_object('city', coalesce(o.address->>'city', ''), 'street', coalesce(o.address->>'street', ''),
                                  'house', coalesce(o.address->>'house', ''), 'apartment', coalesce(o.address->>'apartment', '')),
    'notes', o.notes,
    'lines', coalesce((select jsonb_agg(jsonb_build_object('name', x.name, 'variant', x.variant_label, 'sku', x.sku, 'qty', x.qty,
                                                           'unitPrice', trim_scale(x.unit_price), 'lineTotal', trim_scale(x.line_total))
                                        order by x.position) from public.order_lines x where x.order_id = o.id), '[]'::jsonb),
    'subtotal', trim_scale(o.subtotal), 'discount', trim_scale(o.discount), 'coupon', o.coupon_code,
    'shipping', trim_scale(o.shipping), 'total', trim_scale(o.total),
    'payment', jsonb_build_object('provider', o.provider, 'method', 'card',
                                  'methodLabel', case o.provider when 'payplus' then 'כרטיס אשראי (PayPlus)' else 'תשלום בדיקה' end,
                                  'transactionId', o.provider_txn),
    'externalInvoiceNumber', o.external_invoice_number,
    'store', jsonb_build_object('id', s.id, 'name', s.name, 'email', s.email, 'phone', s.phone))
    from public.orders o join public.stores s on s.id = o.store_id
   where o.id = p_order
$$;

-- ---- 8. the storefront's server: which terminal --------------------------------------------------------------------------------
-- the terminal of an order (sealed: only the storefront's server opens it): a test order → the test terminal (while it is a test
-- one); a real order created on the production terminal → payment_accounts_live; an older real order → payment_accounts while it
-- is 'live'; an unknown order (a notice before the lookup) → payment_accounts as sf_payment_account. Null: no matching terminal.
create or replace function public.sf_order_account(p_store uuid, p_order uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.stores; o public.orders; a public.payment_accounts; lv public.payment_accounts_live;
begin
  select * into s from public.stores where id = p_store;
  if s.id is null then return null; end if;
  select * into o from public.orders where id = p_order and store_id = s.id;
  select * into a from public.payment_accounts where business_id = s.business_id;
  if o.id is not null and not o.is_test and o.live_account then
    select * into lv from public.payment_accounts_live where business_id = s.business_id;
    if lv.business_id is null then return null; end if;
    return jsonb_build_object('provider', lv.provider, 'mode', 'live', 'sealed', lv.sealed, 'page_uid', lv.page_uid);
  end if;
  if a.business_id is null then return null; end if;
  if o.id is not null and (o.is_test and a.mode <> 'test' or not o.is_test and a.mode <> 'live') then return null; end if;
  return jsonb_build_object('provider', a.provider, 'mode', a.mode, 'sealed', a.sealed, 'page_uid', a.page_uid);
end $$;

-- the production terminal of a business, for "בדיקת חיבור" (as sf_paylink_account, from payment_accounts_live)
create or replace function public.sf_live_account(p_business uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('provider', a.provider, 'mode', 'live', 'sealed', a.sealed, 'page_uid', a.page_uid,
           'business_name', coalesce(nullif(btrim(fp.trading_name), ''), nullif(btrim(br.name), ''), b.name))
    from public.payment_accounts_live a join public.businesses b on b.id = a.business_id
    left join public.business_finance_profile fp on fp.business_id = a.business_id
    left join public.brands br on br.business_id = a.business_id
   where a.business_id = p_business limit 1
$$;
-- the provider accepted these very keys: verified — not when the keys changed meanwhile
create or replace function public.sf_live_verified(p_business uuid, p_sealed text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update public.payment_accounts_live set verified_at = now() where business_id = p_business and sealed = p_sealed;
  return found;
end $$;

-- ---- 9. the accountant's report: the orders whose invoice is issued outside ----------------------------------------------------
-- One row per real external order paid in the period (Israel's date of paid_at), by the business's own policies (security invoker,
-- as every report_*). VAT: the sale's (sales.vat_amount, null until the sale is recorded). Not revenue in Dream: the revenue is in
-- יש חשבונית's documents.
create or replace function public.report_external_invoices(p_from date, p_to date) returns jsonb
language plpgsql stable set search_path = public as $$
declare b uuid := public.report_business(p_from, p_to); res jsonb;
begin
  with r as (
    select o.id, o.number, o.paid_at, (o.paid_at at time zone 'Asia/Jerusalem')::date as paid_on, o.customer_name, o.customer_phone,
           o.customer_email, o.currency, o.total, o.shipping, o.refunded_total, o.payment_status, o.fulfillment_status, o.shipped_at,
           o.delivery_method, o.external_invoice_number, o.external_invoice_at, o.provider_txn, sa.vat_amount, public.external_invoice_due(o) as due
      from public.orders o left join public.sales sa on sa.id = o.sale_id and sa.business_id = o.business_id
     where o.business_id = b and o.invoice_external and not o.is_test and o.payment_status in ('paid', 'partially_refunded', 'refunded')
       and (o.paid_at at time zone 'Asia/Jerusalem')::date between p_from and p_to
  )
  select jsonb_build_object('from', p_from, 'to', p_to, 'docLabel', 'מופק ב''יש חשבונית''',
           'count', count(*), 'total', coalesce(sum(total), 0), 'vat', coalesce(sum(vat_amount), 0), 'refunded', coalesce(sum(refunded_total), 0),
           'missing', count(*) filter (where external_invoice_number = ''), 'due', count(*) filter (where due),
           'rows', coalesce(jsonb_agg(jsonb_build_object(
             'orderId', id, 'number', number, 'paidAt', paid_at, 'paidOn', paid_on, 'customerName', customer_name,
             'customerPhone', customer_phone, 'customerEmail', customer_email, 'currency', currency, 'total', total, 'shipping', shipping,
             'vat', vat_amount, 'refunded', refunded_total, 'status', payment_status, 'fulfillment', fulfillment_status,
             'shippedAt', shipped_at, 'deliveryMethod', delivery_method, 'externalNumber', external_invoice_number,
             'externalAt', external_invoice_at, 'transactionId', provider_txn, 'due', due,
             'docLabel', 'מופק ב''יש חשבונית''') order by paid_at, number), '[]'::jsonb))
    into res from r;
  return res;
end $$;

-- ---- 10. replaced functions (same signatures) -----------------------------------------------------------------------------------
-- as 20261011004700_stock_locations (its 'account' answer and is_test) — 2.128: a confirmed store's own production terminal
-- (store_live_open, else 'live_not_ready'; its preview → test), invoice_external / live_account on the order; the store's setting
-- read FOR SHARE (store_live_disconnect_server / store_live_off wait for this checkout, and it sees their change); a preview's
-- order is marked in its 'created' event (order_owner_copy_queue). Nothing else changes.
create or replace function public.sf_checkout_start(p_store uuid, p_cart text, p_order_token text, p_customer jsonb,
                                                    p_ip_hash text default '', p_preview boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s public.stores; c public.store_carts; a public.payment_accounts; o public.orders; l record; cp jsonb;
  bad jsonb := '[]'; fields text[] := '{}'; free int; pr numeric; sub numeric := 0; disc numeric := 0; ship numeric := 0;
  name text := btrim(coalesce(p_customer->>'name', ''));
  phone text := regexp_replace(coalesce(p_customer->>'phone', ''), '[^0-9+]', '', 'g');
  email text := lower(btrim(coalesce(p_customer->>'email', '')));
  method text := coalesce(p_customer->>'method', '');
  addr jsonb := '{}'; num int; pos int := 0;
  inv public.store_invoicing; lv public.payment_accounts_live; live boolean := false; test_order boolean; acc jsonb;
begin
  s := public.sf_selling_store(p_store, p_preview);
  if s.id is null then return jsonb_build_object('ok', false, 'error', 'store'); end if;
  if not s.checkout_enabled then return jsonb_build_object('ok', false, 'error', 'checkout_off'); end if;
  -- 2.128: a store its owner confirmed for real selling (store_live_confirm) sells on its own production terminal
  -- (payment_accounts_live) — only while store_live_open (the platform's allow-list, the external invoices setting, a verified
  -- terminal); otherwise 'live_not_ready', never a quiet test. Its preview is always a test (the test terminal). Every other
  -- store: exactly as before (the test terminal, or a live one with the platform's commerce_live).
  select * into inv from public.store_invoicing where store_id = s.id for share;
  if inv.live_confirmed_at is not null and not p_preview then
    if not public.store_live_open(s.id) then return jsonb_build_object('ok', false, 'error', 'live_not_ready'); end if;
    select * into lv from public.payment_accounts_live where business_id = s.business_id;
    if lv.business_id is null or lv.verified_at is null then return jsonb_build_object('ok', false, 'error', 'live_not_ready'); end if;
    live := true;
    test_order := false;
    acc := jsonb_build_object('provider', lv.provider, 'mode', 'live', 'sealed', lv.sealed, 'page_uid', lv.page_uid);
  else
    select * into a from public.payment_accounts where business_id = s.business_id;
    if a.business_id is null then return jsonb_build_object('ok', false, 'error', 'payment'); end if;
    if inv.live_confirmed_at is not null and a.mode <> 'test' then return jsonb_build_object('ok', false, 'error', 'payment'); end if;
    if a.mode <> 'test' and not public.commerce_live() then return jsonb_build_object('ok', false, 'error', 'live_not_yet'); end if;
    test_order := a.mode = 'test';
    acc := jsonb_build_object('provider', a.provider, 'mode', a.mode, 'sealed', a.sealed, 'page_uid', a.page_uid);
  end if;
  if coalesce(p_order_token, '') !~ '^[0-9a-f]{64}$' then return jsonb_build_object('ok', false, 'error', 'bad_request'); end if;
  select * into c from public.store_carts where token_hash = p_cart and store_id = s.id;
  if c.id is null or not exists (select 1 from public.store_cart_lines where cart_id = c.id and qty > 0) then
    return jsonb_build_object('ok', false, 'error', 'empty');
  end if;

  -- the customer's details
  if length(name) not between 2 and 80 then fields := array_append(fields, 'name'); end if;
  if phone ~ '^\+?972[0-9]{8,9}$' then phone := regexp_replace(phone, '^\+?972', '0'); end if;   -- +972 50… → 050…
  if phone !~ '^0[0-9]{8,9}$' and phone !~ '^\+[0-9]{9,15}$' then fields := array_append(fields, 'phone'); end if;
  if length(email) > 120 or email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then fields := array_append(fields, 'email'); end if;
  if method = 'pickup' and not s.pickup_enabled or method = 'delivery' and not s.delivery_enabled or method not in ('pickup', 'delivery') then
    fields := array_append(fields, 'method');
  end if;
  if method = 'delivery' then
    addr := jsonb_build_object('city', btrim(coalesce(p_customer->>'city', '')), 'street', btrim(coalesce(p_customer->>'street', '')),
                               'house', btrim(coalesce(p_customer->>'house', '')), 'apartment', btrim(coalesce(p_customer->>'apartment', '')));
    if length(addr->>'city') not between 2 and 60 then fields := array_append(fields, 'city'); end if;
    if length(addr->>'street') not between 2 and 80 then fields := array_append(fields, 'street'); end if;
    if length(addr->>'house') not between 1 and 10 then fields := array_append(fields, 'house'); end if;
    if length(addr->>'apartment') > 10 then fields := array_append(fields, 'apartment'); end if;
  end if;
  if length(coalesce(p_customer->>'notes', '')) > 500 then fields := array_append(fields, 'notes'); end if;
  if coalesce(p_customer->>'terms', '') <> 'true' then fields := array_append(fields, 'terms'); end if;
  if cardinality(fields) > 0 then return jsonb_build_object('ok', false, 'error', 'details', 'fields', to_jsonb(fields)); end if;

  -- a few open orders per shopper at a time: holding a store's stock is not a game
  if coalesce(p_ip_hash, '') <> '' and (select count(*) from public.orders x where x.store_id = s.id and x.ip_hash = p_ip_hash
                                          and x.payment_status = 'pending' and x.expires_at > now()) >= 3 then
    return jsonb_build_object('ok', false, 'error', 'too_many_open');
  end if;

  -- lock the products, then check what is left of each after what is held
  perform 1 from public.catalog_items i
    where i.id in (select cl.item_id from public.store_cart_lines cl where cl.cart_id = c.id and cl.qty > 0)
    order by i.id for update;
  for l in
    select cl.qty, cl.item_id, cl.variant_id, i as itm, v as var
      from public.store_cart_lines cl
      join public.catalog_items i on i.id = cl.item_id
      left join public.catalog_variants v on v.id = cl.variant_id
     where cl.cart_id = c.id and cl.qty > 0
     order by cl.added_at, cl.item_id, cl.variant_id
  loop
    pr := public.sf_line_price(l.itm, l.var);
    if (l.itm).business_id <> s.business_id or not (l.itm).publish_online or not (l.itm).active or (l.itm).slug is null or pr is null
       or ((l.itm).has_variants and ((l.var).id is null or not (l.var).active or (l.var).item_id <> (l.itm).id))
       or (not (l.itm).has_variants and l.variant_id is not null) then
      bad := bad || jsonb_build_object('item', l.item_id, 'variant', l.variant_id, 'name', (l.itm).name, 'available', 0);
      continue;
    end if;
    if (l.itm).track_stock then
      free := public.sf_stock((l.itm).id, (l.var).id) - public.sf_reserved((l.itm).id, (l.var).id);
      if l.qty > free then
        bad := bad || jsonb_build_object('item', l.item_id, 'variant', l.variant_id, 'name', (l.itm).name, 'available', greatest(free, 0));
        continue;
      end if;
    end if;
    sub := sub + pr * l.qty;
  end loop;
  if jsonb_array_length(bad) > 0 then return jsonb_build_object('ok', false, 'error', 'stock', 'lines', bad); end if;

  cp := public.sf_coupon_eval(s, c.coupon_code, sub);
  if cp ? 'error' then return jsonb_build_object('ok', false, 'error', 'coupon', 'reason', cp->>'error', 'min', cp->'min'); end if;
  disc := coalesce((cp->>'discount')::numeric, 0);
  ship := case when method = 'delivery' then public.sf_delivery_price(s, sub - disc) else 0 end;
  if sub - disc + ship <= 0 then return jsonb_build_object('ok', false, 'error', 'zero_total'); end if;

  insert into public.store_order_counters (business_id, last) values (s.business_id, 1001)
  on conflict (business_id) do update set last = store_order_counters.last + 1 returning last into num;
  insert into public.orders (business_id, store_id, number, token_hash, cart_id, is_test, currency, subtotal, discount, shipping, total,
                             coupon_code, customer_name, customer_phone, customer_email, delivery_method, address, notes,
                             terms_accepted_at, provider, expires_at, ip_hash, invoice_external, live_account)
  values (s.business_id, s.id, num, p_order_token, c.id, test_order, s.currency, sub, disc, ship, sub - disc + ship,
          coalesce(cp->>'code', ''), name, phone, email, method, addr, btrim(coalesce(p_customer->>'notes', '')),
          now(), acc->>'provider', now() + make_interval(mins => s.reserve_minutes), left(coalesce(p_ip_hash, ''), 64),
          not test_order and coalesce(inv.invoice_external, false), live)
  returning * into o;

  for l in
    select cl.qty, cl.item_id, cl.variant_id, i as itm, v as var
      from public.store_cart_lines cl
      join public.catalog_items i on i.id = cl.item_id
      left join public.catalog_variants v on v.id = cl.variant_id
     where cl.cart_id = c.id and cl.qty > 0
     order by cl.added_at, cl.item_id, cl.variant_id
  loop
    pos := pos + 1;
    pr := public.sf_line_price(l.itm, l.var);
    insert into public.order_lines (order_id, business_id, item_id, variant_id, name, variant_label, sku, image_url, unit_price, qty, line_total, position)
    values (o.id, s.business_id, l.item_id, l.variant_id, (l.itm).name,
            case when (l.var).id is not null then concat_ws(' / ', nullif((l.var).option1, ''), nullif((l.var).option2, ''), nullif((l.var).option3, '')) else '' end,
            coalesce(nullif((l.var).sku, ''), (l.itm).sku, ''),
            coalesce(public.sf_image((l.itm).id, (l.itm).image_url)->>'url', ''),
            pr, l.qty, pr * l.qty, pos);
    if (l.itm).track_stock then
      insert into public.stock_reservations (business_id, order_id, item_id, variant_id, qty, expires_at)
      values (s.business_id, o.id, l.item_id, l.variant_id, l.qty, o.expires_at);
    end if;
  end loop;
  perform public.order_event(o.id, 'created', jsonb_build_object('total', o.total, 'test', o.is_test, 'expires_at', o.expires_at)
                                             || case when p_preview then '{"preview": true}'::jsonb else '{}'::jsonb end);

  return jsonb_build_object('ok', true,
    'order', jsonb_build_object('id', o.id, 'number', o.number, 'total', trim_scale(o.total), 'currency', o.currency,
               'name', o.customer_name, 'email', o.customer_email, 'phone', o.customer_phone, 'expires_at', o.expires_at,
               'lines', (select jsonb_agg(jsonb_build_object('name', x.name || case when x.variant_label <> '' then ' — ' || x.variant_label else '' end,
                                                            'qty', x.qty, 'price', trim_scale(x.unit_price)) order by x.position)
                           from public.order_lines x where x.order_id = o.id),
               'shipping', trim_scale(o.shipping), 'discount', trim_scale(o.discount)),
    'account', acc);
end $$;

-- as 20261011004700_stock_locations — 2.128: an external order needs no document here ('not_required'); the owner's alert says
-- so and the owner's copy is queued. Nothing else changes.
create or replace function public.sf_order_paid(p_store uuid, p_order uuid, p_provider text, p_txn text, p_amount numeric, p_currency text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o public.orders; was text; late boolean; short jsonb;
begin
  select * into o from public.orders where id = p_order and store_id = p_store for update;
  if o.id is null then return jsonb_build_object('result', 'not_found'); end if;
  if o.provider <> p_provider or coalesce(p_txn, '') = '' then
    perform public.order_event(o.id, 'payment_rejected', jsonb_build_object('reason', 'provider', 'provider', p_provider));
    return jsonb_build_object('result', 'rejected');
  end if;
  if o.payment_status in ('paid', 'test_paid', 'refunded', 'partially_refunded') then
    if o.provider_txn = p_txn then return jsonb_build_object('result', 'already', 'status', o.payment_status); end if;
    perform public.order_event(o.id, 'double_payment', jsonb_build_object('txn', p_txn, 'amount', p_amount));
    return jsonb_build_object('result', 'double', 'status', o.payment_status);
  end if;
  if p_amount is distinct from o.total or upper(coalesce(p_currency, '')) <> o.currency then
    perform public.order_event(o.id, 'amount_mismatch', jsonb_build_object('txn', p_txn, 'amount', p_amount, 'currency', p_currency));
    return jsonb_build_object('result', 'mismatch', 'status', o.payment_status);
  end if;
  was := o.payment_status;
  -- late: the order expired, or one of its holds was released — or ran out and the cron has not come yet
  late := was <> 'pending' or exists (select 1 from public.stock_reservations r where r.order_id = o.id
            and (r.status = 'released' or (r.status = 'held' and r.expires_at <= now())));
  if o.is_test then
    update public.orders set payment_status = 'test_paid', provider_txn = p_txn, paid_at = now(), updated_at = now() where id = o.id;
    update public.stock_reservations set status = 'released', updated_at = now() where order_id = o.id and status in ('held', 'paid');
  else
    if late then
      -- what is free for this order now: the stock, less what is held for other orders (paid, or held and still in time)
      select jsonb_agg(jsonb_build_object('name', x.name, 'variant', x.variant_label, 'qty', x.qty, 'available', greatest(x.free, 0))
                       order by x.name, x.variant_label)
        into short
        from (select l.name, l.variant_label, sum(l.qty)::int as qty,
                     public.sf_stock(i.id, v.id) - coalesce((select sum(r.qty) from public.stock_reservations r
                        where r.order_id <> o.id and r.item_id = l.item_id
                          and (l.variant_id is null or r.variant_id = l.variant_id)
                          and (r.status = 'paid' or (r.status = 'held' and r.expires_at > now()))), 0)::int as free
                from public.order_lines l
                join public.catalog_items i on i.id = l.item_id and i.track_stock
                left join public.catalog_variants v on v.id = l.variant_id
               where l.order_id = o.id
               group by l.item_id, l.variant_id, l.name, l.variant_label, i.id, v.id) x
       where x.qty > x.free;
    end if;
    update public.orders set payment_status = 'paid', provider_txn = p_txn, paid_at = now(),
           document_status = case when o.invoice_external then 'not_required' else 'pending' end,
           stock_short = short, updated_at = now()
     where id = o.id;
    -- every hold of the order is the order's now (a hold that ran out too), until the sale takes the units
    update public.stock_reservations set status = 'paid', updated_at = now() where order_id = o.id and status in ('held', 'released');
    perform public.store_alert(o.id, 'new_order', case when o.invoice_external then 'להפיק חשבונית ב''יש חשבונית''' else '' end);
    if late then
      perform public.store_alert(o.id, 'late_payment', case when short is null
        then 'התשלום הגיע אחרי שהשמירה על המלאי פגה — המלאי הספיק לכל הפריטים.'
        else 'התשלום הגיע אחרי שהשמירה על המלאי פגה. חסר במלאי: ' || (
          select string_agg(e->>'name' || case when e->>'variant' <> '' then ' (' || (e->>'variant') || ')' else '' end
                            || ' — הוזמנו ' || (e->>'qty') || ', יש ' || (e->>'available'), '; ')
            from jsonb_array_elements(short) e) || '. להשלים מלאי או להחזיר כסף על החסר.'
        end);
    end if;
  end if;
  if o.coupon_code <> '' then
    update public.store_coupons set used_count = used_count + 1 where store_id = o.store_id and code = o.coupon_code;
  end if;
  if o.cart_id is not null then update public.store_cart_lines set qty = 0, updated_at = now() where cart_id = o.cart_id and qty > 0; end if;
  perform public.order_email(o.id, 'order_confirmation', '');
  perform public.order_owner_copy_queue(o.id);   -- 2.128: the owner's copy (an external-invoices order only)
  perform public.order_event(o.id, case when o.is_test then 'test_paid' else 'paid' end,
                             jsonb_build_object('txn', p_txn, 'amount', p_amount, 'late', late, 'short', short is not null));
  return jsonb_build_object('result', 'ok', 'status', case when o.is_test then 'test_paid' else 'paid' end);
end $$;

-- as 20261006003600_commerce_finance — 2.128: the sale, the stock and the customer as before; an external order is never
-- moved to document_status 'pending'. Nothing else changes.
create or replace function public.commerce_record_sale(p_order uuid, p_vat_rate numeric, p_vat_amount numeric)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o public.orders; owner_id uuid; lead uuid; items jsonb; units int; expect numeric;
begin
  select * into o from public.orders where id = p_order for update;
  if o.id is null then return jsonb_build_object('result', 'not_found'); end if;
  if o.sale_id is not null then return jsonb_build_object('result', 'already', 'sale', o.sale_id, 'lead', o.lead_id); end if;
  if o.is_test or o.payment_status <> 'paid' then return jsonb_build_object('result', 'not_paid', 'status', o.payment_status); end if;
  if p_vat_rate is null or p_vat_rate < 0 or p_vat_rate > 50 or p_vat_amount is null or p_vat_amount < 0 then
    raise exception 'vat_invalid' using errcode = '22023';
  end if;
  expect := round(o.total * p_vat_rate / (100 + p_vat_rate), 2);
  if abs(p_vat_amount - expect) > 0.01 then raise exception 'vat_mismatch: % expected', expect using errcode = '22023'; end if;
  owner_id := public.commerce_owner(o.business_id);
  if owner_id is null then raise exception 'business_owner_missing' using errcode = '23502'; end if;
  lead := public.commerce_upsert_customer(o.business_id, owner_id, o.customer_name, o.customer_phone, o.customer_email);

  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
           'name', x.name || case when x.variant_label <> '' then ' — ' || x.variant_label else '' end,
           'price', trim_scale(x.unit_price), 'qty', x.qty, 'itemId', x.item_id, 'variantId', x.variant_id, 'kind', 'product'))
           order by x.position), '[]'::jsonb), coalesce(sum(x.qty), 0)
    into items, units from public.order_lines x where x.order_id = o.id;
  if o.shipping > 0 then
    items := items || jsonb_build_array(jsonb_build_object('name', 'משלוח', 'price', trim_scale(o.shipping), 'qty', 1, 'kind', 'service'));
  end if;
  insert into public.sales (id, user_id, business_id, lead_id, customer_name, customer_phone, items, subtotal, discount, total,
                            vat_rate, vat_amount, method, status, note, paid_at, channel)
  values (o.id, owner_id, o.business_id, lead, o.customer_name, o.customer_phone, items, o.subtotal + o.shipping, o.discount, o.total,
          p_vat_rate, p_vat_amount, 'card', 'paid', 'הזמנה באתר #' || o.number, coalesce(o.paid_at, now()), 'online')
  on conflict (id) do nothing;
  update public.stock_reservations set status = 'used', updated_at = now() where order_id = o.id and status in ('held', 'paid');
  update public.orders set sale_id = o.id, lead_id = lead, updated_at = now(),
         document_status = case when document_status = 'not_required' and not o.invoice_external then 'pending' else document_status end
   where id = o.id;
  insert into public.lead_activities (user_id, business_id, lead_id, kind, body)
  values (owner_id, o.business_id, lead, 'purchase',
          format('הזמנה באתר #%s · %s%s · %s', o.number, case o.currency when 'ILS' then '₪' else o.currency || ' ' end, trim_scale(o.total),
                 case when units = 1 then 'פריט אחד' else units || ' פריטים' end));
  update public.leads set value = value + o.total where id = lead;
  perform public.order_event(o.id, 'sale_recorded', jsonb_build_object('lead', lead, 'vat_rate', p_vat_rate, 'vat', p_vat_amount));
  return jsonb_build_object('result', 'ok', 'sale', o.id, 'lead', lead);
end $$;

-- as 20261126006900_cpa_rules_stage2 — 2.128: + 'invoice_external'. Nothing else changes.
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
                                        order by x.position) from public.order_lines x where x.order_id = o.id), '[]'::jsonb))
$$;

-- as 20261126006900_cpa_rules_stage2 — 2.128: "posWithoutDocument" (nodoc) leaves out the sale of an external order. Nothing
-- else changes.
create or replace function public.finance_summary(p_from date, p_to date) returns jsonb
language plpgsql stable set search_path = public as $$
declare
  b uuid := public.current_business_id(); ent text; vat_on boolean; res jsonb; today date := public.il_today();
begin
  if b is null or (select public.my_access()) = 'register' or b not in (select public.finance_business_ids()) then
    raise exception 'not allowed' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_from > p_to or p_to - p_from > 3700 then raise exception 'bad range' using errcode = '22023'; end if;
  select public.entity_of(s.entity_type, s.business_type) into ent from public.register_settings s where s.business_id = b;
  ent := coalesce(ent, 'licensed_dealer');
  vat_on := public.entity_charges_vat(ent);
  with d as (
    select doc.id, doc.doc_type, doc.doc_date, doc.after_discount, doc.vat_amount, doc.total, doc.customer_dealer,
           public.entity_charges_vat(coalesce(doc.issuer->>'entityType', ent)) as vat_doc,
           exists (select 1 from public.document_cancellations c where c.document_id = doc.id) as cancelled
      from public.documents doc where doc.business_id = b and doc.doc_date between p_from and p_to
  ), rev as (
    -- income: a VAT business by its tax invoices (305 / 320) less credit invoices (330); an exempt one by its receipts
    select coalesce(sum(case when vat_doc and doc_type in (305, 320) then after_discount when vat_doc and doc_type = 330 then -after_discount
                             when not vat_doc and doc_type = 400 and not cancelled then total else 0 end), 0) as net,
           coalesce(sum(case when vat_doc and doc_type in (305, 320) then vat_amount when vat_doc and doc_type = 330 then -vat_amount else 0 end), 0) as vat
      from d
  ), types as (
    select coalesce(jsonb_object_agg(doc_type::text, jsonb_build_object('count', n, 'total', t, 'cancelled', c)), '{}'::jsonb) as j
      from (select doc_type, count(*) n, sum(total) t, count(*) filter (where cancelled) c from d group by doc_type) x
  ), e as (
    -- 2.96 (T13א): a manual expense entry is in its kind of expense (its VAT on inputs, deductible as recorded) — not in the count
    select category, sum(net) as net, sum(vat) as vat, sum(deductible) as deductible, sum(total) as total, sum(n) as n from (
      select category,
             sum(case when supplier_doc_type = 'credit' then -amount_before_vat else amount_before_vat end) as net,
             sum(case when supplier_doc_type = 'credit' then -vat_amount else vat_amount end) as vat,
             sum((case when supplier_doc_type = 'credit' then -1 else 1 end) * (case when vat_on then round(vat_amount * vat_deductible_pct / 100, 2) else 0 end)) as deductible,
             sum(case when supplier_doc_type = 'credit' then -total else total end) as total, count(*) as n
        from public.expenses where business_id = b and status = 'confirmed' and doc_date between p_from and p_to group by category
      union all
      select je.category, sum(je.amount), sum(je.vat), sum(je.vat), sum(je.amount + je.vat), 0
        from public.journal_entries je where je.business_id = b and je.kind = 'expense' and je.entry_date between p_from and p_to group by je.category
    ) u group by category
  ), et as (
    select coalesce(sum(net), 0) net, coalesce(sum(vat), 0) vat, coalesce(sum(deductible), 0) deductible, coalesce(sum(total), 0) total, coalesce(sum(n), 0) n,
           coalesce(jsonb_agg(jsonb_build_object('category', category, 'net', net, 'vat', vat, 'total', total, 'count', n) order by total desc), '[]'::jsonb) as by_cat
      from e
  ), jr as (
    -- 2.96 (T13א): the manual entries of the period — income before VAT and its VAT on sales; VAT entries on sales or on inputs
    -- (the expenses are in "e" above); apart as "manual", so a screen can say how much of a number they are
    select coalesce(sum(amount) filter (where kind = 'income'), 0) as inc_net, coalesce(sum(vat) filter (where kind = 'income'), 0) as inc_vat,
           coalesce(sum(amount) filter (where kind = 'expense'), 0) as exp_net, coalesce(sum(vat) filter (where kind = 'expense'), 0) as exp_vat,
           coalesce(sum(vat) filter (where kind = 'vat' and vat_side = 'output'), 0) as vat_out,
           coalesce(sum(vat) filter (where kind = 'vat' and vat_side = 'input'), 0) as vat_in, count(*) as n
      from public.journal_entries where business_id = b and entry_date between p_from and p_to
  ), cash as (
    -- 2.94: tax withheld at source (a receipt's "ניכוי במקור") pays the invoice but is not money — out of in / out, on its own
    select coalesce(sum(amount) filter (where direction = 'in' and method <> 'withholding'), 0) as cin,
           coalesce(sum(amount) filter (where direction = 'out' and method <> 'withholding'), 0) as cout,
           coalesce(sum(case direction when 'in' then amount else -amount end) filter (where method = 'withholding'), 0) as withheld,
           coalesce((select jsonb_agg(jsonb_build_object('method', method, 'in', i, 'out', o) order by i desc)
                       from (select method, sum(amount) filter (where direction = 'in') i, sum(amount) filter (where direction = 'out') o
                               from public.payments where business_id = b and paid_on between p_from and p_to and method <> 'withholding'
                              group by method) m), '[]'::jsonb) as by_method
      from public.payments where business_id = b and paid_on between p_from and p_to
  ), recv as (
    -- open: every invoice's balance; overdue: the lines past their date (an invoice without a plan: its balance, as before)
    select coalesce(sum(balance) filter (where balance > 0), 0) as open, count(*) filter (where balance > 0) as n,
           coalesce((select sum(l.open_amount) from public.receivable_lines l where l.business_id = b and l.open_amount > 0 and l.due_date < today), 0) as overdue,
           (select count(distinct l.document_id) from public.receivable_lines l where l.business_id = b and l.open_amount > 0 and l.due_date < today) as overdue_n
      from public.receivables where business_id = b and not cancelled
  ), pend as (
    select count(*) n, coalesce(sum(total), 0) t from public.sales where business_id = b and status = 'pending'
  ), nodoc as (
    select count(*) n, coalesce(sum(s.total), 0) t from public.sales s
     where s.business_id = b and s.status = 'paid' and (coalesce(s.paid_at, s.created_at) at time zone 'Asia/Jerusalem')::date between p_from and p_to
       and not exists (select 1 from public.documents x where x.sale_id = s.id and x.doc_type in (305, 320, 400))
       -- 2.128: a site order whose invoice is issued outside (יש חשבונית) is not "a sale without a document"
       and not public.sale_invoiced_externally(b, s.id)
  ), alloc as (
    -- 2.119 (the accountant, answers 1, 2, 3א): one rule, in the database only — allocation_awaiting() (305 / 320 / 330 to a
    -- customer with a dealer number, from the threshold up, by the document's date, and no real number yet)
    select count(*) n from public.documents doc
     where doc.business_id = b and doc.doc_date between p_from and p_to and public.allocation_awaiting(doc)
  ), months as (
    select jsonb_agg(jsonb_build_object('month', to_char(m, 'YYYY-MM'),
             'revenue', (select coalesce(sum(case when vat_doc and doc_type in (305, 320) then after_discount when vat_doc and doc_type = 330 then -after_discount
                                                  when not vat_doc and doc_type = 400 and not cancelled then total else 0 end), 0)
                           from d where to_char(d.doc_date, 'YYYY-MM') = to_char(m, 'YYYY-MM'))
                        + (select coalesce(sum(je.amount), 0) from public.journal_entries je where je.business_id = b and je.kind = 'income'
                             and je.entry_date between p_from and p_to and to_char(je.entry_date, 'YYYY-MM') = to_char(m, 'YYYY-MM')),
             'expenses', (select coalesce(sum((case when supplier_doc_type = 'credit' then -1 else 1 end)
                                              * (amount_before_vat + vat_amount - case when vat_on then round(vat_amount * vat_deductible_pct / 100, 2) else 0 end)), 0)
                            from public.expenses x where x.business_id = b and x.status = 'confirmed' and x.doc_date between p_from and p_to
                              and to_char(x.doc_date, 'YYYY-MM') = to_char(m, 'YYYY-MM'))
                       + (select coalesce(sum(je.amount), 0) from public.journal_entries je where je.business_id = b and je.kind = 'expense'
                            and je.entry_date between p_from and p_to and to_char(je.entry_date, 'YYYY-MM') = to_char(m, 'YYYY-MM'))) order by m) as j
      from generate_series(date_trunc('month', p_from::timestamp), date_trunc('month', p_to::timestamp), interval '1 month') m
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to, 'entity', ent, 'vat', vat_on,
    'revenue', jsonb_build_object('net', rev.net + jr.inc_net, 'vat', rev.vat + jr.inc_vat + jr.vat_out,
                                  'gross', rev.net + jr.inc_net + rev.vat + jr.inc_vat + jr.vat_out),
    'documents', types.j,
    'expenses', jsonb_build_object('net', et.net, 'vat', et.vat + jr.vat_in, 'vatDeductible', et.deductible + jr.vat_in, 'total', et.total,
                                   'count', et.n, 'byCategory', et.by_cat),
    'vatPayable', case when vat_on then (rev.vat + jr.inc_vat + jr.vat_out) - (et.deductible + jr.vat_in) else 0 end,
    'profit', (rev.net + jr.inc_net) - (et.net + et.vat - et.deductible),
    'manual', jsonb_build_object('count', jr.n, 'income', jsonb_build_object('net', jr.inc_net, 'vat', jr.inc_vat),
                                 'expense', jsonb_build_object('net', jr.exp_net, 'vat', jr.exp_vat),
                                 'vat', jsonb_build_object('output', jr.vat_out, 'input', jr.vat_in)),
    'cash', jsonb_build_object('in', cash.cin, 'out', cash.cout, 'net', cash.cin - cash.cout, 'byMethod', cash.by_method),
    'withheld', cash.withheld,
    'receivables', jsonb_build_object('open', recv.open, 'count', recv.n, 'overdue', recv.overdue, 'overdueCount', recv.overdue_n),
    'pending', jsonb_build_object('count', pend.n, 'total', pend.t),
    'posWithoutDocument', jsonb_build_object('count', nodoc.n, 'total', nodoc.t),
    'allocationMissing', alloc.n,
    'months', coalesce(months.j, '[]'::jsonb),
    'lockedUntil', public.finance_locked_until(b))
  into res from rev, types, et, jr, cash, recv, pend, nodoc, alloc, months;
  return res;
end $$;

-- as 20261004003100_dream_finance — 2.128 (the owner, G4): no payments "out" row for a refund of an external sale. Nothing else
-- changes for any other refund.
create or replace function public.sale_refunds_ledger() returns trigger
language plpgsql security definer set search_path = public as $$
declare lead uuid; ext boolean := public.sale_invoiced_externally(new.business_id, new.sale_id);
begin
  select s.lead_id into lead from public.sales s where s.id = new.sale_id;
  -- 2.128 (the owner, G4): a refund of a site order whose invoice is issued outside (יש חשבונית) writes no "out" row — the sale
  -- never wrote an "in" one; the credit invoice is issued there too. The audit log below records it either way.
  if not ext then
    insert into public.payments (business_id, user_id, direction, amount, method, paid_on, source, refund_id, sale_id, lead_id, note)
    values (new.business_id, new.user_id, 'out', new.amount, new.method, (new.created_at at time zone 'Asia/Jerusalem')::date, 'refund',
            new.id, new.sale_id, lead, left(new.reason, 300));
  end if;
  perform public.finance_log(new.business_id, 'refund.recorded', 'sale_refunds', new.id::text,
    jsonb_build_object('amount', new.amount, 'method', new.method, 'sale', new.sale_id)
    || case when ext then jsonb_build_object('external', true, 'ledger', 'skipped') else '{}'::jsonb end);
  return null;
end $$;

-- 2.128: is the shopper's checkout a test — the same decision as sf_checkout_start: a store its owner confirmed for real selling
-- (store_invoicing.live_confirmed_at) is never a test outside its preview (open → its production terminal; not open → the
-- checkout refuses 'live_not_ready', still never "no money is charged"); a preview, or any other store, by the test terminal's
-- mode, as before (no terminal → a test). For the cart's "test" note ("לא יחויב כסף").
create or replace function public.sf_checkout_test(s public.stores, p_preview boolean) returns boolean
language sql stable security definer set search_path = public as $$
  select case when not coalesce(p_preview, false)
                   and exists (select 1 from public.store_invoicing i where i.store_id = s.id and i.live_confirmed_at is not null) then false
              else coalesce((select a.mode = 'test' from public.payment_accounts a where a.business_id = s.business_id), true) end
$$;

-- as sf_cart_view of 20261011004700_stock_locations, with the preview (a new name: a new signature) — 2.128: "test" by
-- sf_checkout_test (a store selling for real on its own terminal is never "test" to its shoppers). Nothing else changes.
create or replace function public.sf_cart_view_at(s public.stores, c public.store_carts, p_preview boolean) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare lines jsonb := '[]'; sub numeric := 0; n int := 0; bad int := 0; cp jsonb; disc numeric := 0; l record; pr numeric; free int; problem text;
begin
  if c.id is not null then
    for l in
      select cl.qty, cl.item_id, cl.variant_id, i as itm, v as var
        from public.store_cart_lines cl
        join public.catalog_items i on i.id = cl.item_id
        left join public.catalog_variants v on v.id = cl.variant_id
       where cl.cart_id = c.id and cl.qty > 0
       order by cl.added_at, cl.item_id, cl.variant_id
    loop
      problem := null; free := null;
      if (l.itm).business_id <> s.business_id or not (l.itm).publish_online or not (l.itm).active or (l.itm).slug is null
         or ((l.itm).has_variants and ((l.var).id is null or not (l.var).active or (l.var).item_id <> (l.itm).id))
         or (not (l.itm).has_variants and l.variant_id is not null) then
        problem := 'gone';
      end if;
      pr := public.sf_line_price(l.itm, l.var);
      if pr is null then problem := 'gone'; end if;
      if problem is null and (l.itm).track_stock then
        free := public.sf_stock((l.itm).id, (l.var).id)
                - public.sf_reserved((l.itm).id, (l.var).id);
        if free <= 0 then problem := 'out'; elsif free < l.qty then problem := 'short'; end if;
      end if;
      if problem is null then sub := sub + pr * l.qty; n := n + l.qty; else bad := bad + 1; end if;
      lines := lines || jsonb_build_object(
        'item', l.item_id, 'variant', l.variant_id, 'qty', l.qty, 'slug', (l.itm).slug, 'name', (l.itm).name,
        'variant_label', case when (l.var).id is not null then concat_ws(' / ', nullif((l.var).option1, ''), nullif((l.var).option2, ''), nullif((l.var).option3, '')) else '' end,
        'price', trim_scale(pr), 'line_total', case when problem is null then trim_scale(pr * l.qty) end,
        'image', public.sf_image((l.itm).id, (l.itm).image_url),
        'available', case when free is not null and s.show_stock_count then greatest(free, 0) end,
        'max', case when free is not null then least(greatest(free, 0), 20) else 20 end,
        'problem', problem);
    end loop;
    cp := public.sf_coupon_eval(s, c.coupon_code, sub);
    disc := coalesce((cp->>'discount')::numeric, 0);
  end if;
  return jsonb_build_object(
    'lines', lines, 'count', n, 'subtotal', trim_scale(sub), 'coupon', cp, 'discount', trim_scale(disc), 'currency', s.currency,
    'problems', bad,
    'shipping', jsonb_build_object(
      'pickup', case when s.pickup_enabled then jsonb_build_object('price', 0, 'note', s.pickup_note) end,
      'delivery', case when s.delivery_enabled then jsonb_build_object(
                    'price', trim_scale(public.sf_delivery_price(s, sub - disc)), 'base', trim_scale(s.delivery_price),
                    'free_over', trim_scale(s.free_delivery_over), 'note', s.delivery_note) end),
    'can_checkout', public.sf_can_buy(s) and n > 0 and bad = 0,
    'test', public.sf_checkout_test(s, p_preview));
end $$;

-- sf_cart_view of 20261011004700 (no preview parameter; nothing calls it after this file) — 2.128: the same answer as
-- sf_cart_view_at, a store not published being reachable only in its preview.
create or replace function public.sf_cart_view(s public.stores, c public.store_carts) returns jsonb
language sql stable security definer set search_path = public as $$
  select public.sf_cart_view_at(s, c, s.status <> 'published')
$$;

-- as 20261006003500_commerce_checkout — 2.128: sf_cart_view_at with the preview. Nothing else changes.
create or replace function public.sf_cart(p_store uuid, p_cart text, p_preview boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.stores; c public.store_carts;
begin
  s := public.sf_selling_store(p_store, p_preview);
  if s.id is null then return null; end if;
  select * into c from public.store_carts where token_hash = p_cart and store_id = s.id;
  return public.sf_cart_view_at(s, c, p_preview);
end $$;

-- as 20261011004700_stock_locations — 2.128: sf_cart_view_at with the preview. Nothing else changes.
create or replace function public.sf_cart_set(p_store uuid, p_cart text, p_item uuid, p_variant uuid, p_qty int,
                                              p_mode text default 'set', p_preview boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.stores; c public.store_carts; i public.catalog_items; v public.catalog_variants; cur int; want int; free int;
begin
  s := public.sf_selling_store(p_store, p_preview);
  if s.id is null then return jsonb_build_object('ok', false, 'error', 'store'); end if;
  if coalesce(p_cart, '') !~ '^[0-9a-f]{64}$' or p_qty is null or p_qty < 0 or p_mode not in ('set', 'add') then
    return jsonb_build_object('ok', false, 'error', 'bad_request');
  end if;
  select * into i from public.catalog_items where id = p_item and business_id = s.business_id and publish_online and active and slug is not null;
  if i.id is null then return jsonb_build_object('ok', false, 'error', 'gone'); end if;
  if i.has_variants then
    select * into v from public.catalog_variants where id = p_variant and item_id = i.id and active;
    if v.id is null then return jsonb_build_object('ok', false, 'error', 'variant'); end if;
  elsif p_variant is not null then
    return jsonb_build_object('ok', false, 'error', 'variant');
  end if;
  if public.sf_line_price(i, v) is null then return jsonb_build_object('ok', false, 'error', 'gone'); end if;

  insert into public.store_carts (business_id, store_id, token_hash) values (s.business_id, s.id, p_cart)
  on conflict (token_hash) do nothing;
  select * into c from public.store_carts where token_hash = p_cart for update;
  if c.store_id <> s.id then return jsonb_build_object('ok', false, 'error', 'cart'); end if;

  select qty into cur from public.store_cart_lines where cart_id = c.id and item_id = i.id and variant_id is not distinct from v.id;
  want := case p_mode when 'add' then coalesce(cur, 0) + p_qty else p_qty end;
  if want > 20 then return jsonb_build_object('ok', false, 'error', 'max_qty', 'max', 20); end if;
  if want > 0 and coalesce(cur, 0) = 0
     and (select count(*) from public.store_cart_lines where cart_id = c.id and qty > 0) >= 30 then
    return jsonb_build_object('ok', false, 'error', 'max_lines');
  end if;
  if want > coalesce(cur, 0) and i.track_stock then
    free := public.sf_stock(i.id, v.id) - public.sf_reserved(i.id, v.id);
    if want > free then
      return jsonb_build_object('ok', false, 'error', 'not_enough', 'available', greatest(free, 0));
    end if;
  end if;
  insert into public.store_cart_lines (cart_id, item_id, variant_id, qty) values (c.id, i.id, v.id, want)
  on conflict (cart_id, item_id, variant_id) do update
    set qty = excluded.qty, updated_at = now(),
        added_at = case when store_cart_lines.qty = 0 then now() else store_cart_lines.added_at end;
  update public.store_carts set updated_at = now() where id = c.id returning * into c;
  return jsonb_build_object('ok', true, 'cart', public.sf_cart_view_at(s, c, p_preview));
end $$;

-- as 20261006003500_commerce_checkout — 2.128: sf_cart_view_at with the preview. Nothing else changes.
create or replace function public.sf_cart_coupon(p_store uuid, p_cart text, p_code text, p_preview boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.stores; c public.store_carts; code text := upper(btrim(coalesce(p_code, ''))); v jsonb; cp jsonb;
begin
  s := public.sf_selling_store(p_store, p_preview);
  if s.id is null then return jsonb_build_object('ok', false, 'error', 'store'); end if;
  select * into c from public.store_carts where token_hash = p_cart and store_id = s.id for update;
  if c.id is null then return jsonb_build_object('ok', false, 'error', 'empty'); end if;
  if code <> '' and code !~ '^[A-Z0-9_-]{3,30}$' then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'cart', public.sf_cart_view_at(s, c, p_preview));
  end if;
  if code <> '' then
    v := public.sf_cart_view_at(s, c, p_preview);
    cp := public.sf_coupon_eval(s, code, (v->>'subtotal')::numeric);
    if cp ? 'error' then return jsonb_build_object('ok', false, 'error', cp->>'error', 'min', cp->'min', 'cart', v); end if;
  end if;
  update public.store_carts set coupon_code = code, updated_at = now() where id = c.id returning * into c;
  return jsonb_build_object('ok', true, 'cart', public.sf_cart_view_at(s, c, p_preview));
end $$;

-- as 20261010004400_plans_reminders — 2.128: the alert of a failed business's copy (kind 'order_owner_copy') says so, not "מייל
-- ללקוח". Nothing else changes.
create or replace function public.email_outbox_done(p_id uuid, p_provider_id text, p_error text default '', p_final boolean default false)
returns text language plpgsql security definer set search_path = public as $$
declare e public.email_outbox;
begin
  select * into e from public.email_outbox where id = p_id for update;
  if e.id is null then return 'not_found'; end if;
  if e.status = 'sent' then return 'sent'; end if;
  if btrim(coalesce(p_provider_id, '')) <> '' then
    update public.email_outbox set status = 'sent', provider_id = left(btrim(p_provider_id), 120), sent_at = now(), last_error = '', updated_at = now()
     where id = e.id;
    if e.order_id is not null then perform public.order_event(e.order_id, 'email_sent', jsonb_build_object('kind', e.kind)); end if;
    if e.reminder_id is not null then perform public.debt_reminder_emailed(e.reminder_id, true); end if;
    return 'sent';
  end if;
  if p_final or e.attempts >= 5 then
    update public.email_outbox set status = 'failed', last_error = left(coalesce(p_error, ''), 300), updated_at = now() where id = e.id;
    if e.order_id is not null then
      perform public.order_event(e.order_id, 'email_failed', jsonb_build_object('kind', e.kind, 'error', left(coalesce(p_error, ''), 120)));
      -- 2.128: the business's copy of an order is not the customer's email
      perform public.store_alert(e.order_id, 'email_failed',
        case when e.kind = 'order_owner_copy' then 'העתק ההזמנה לעסק לא נשלח במייל — הפרטים בהזמנה בדשבורד: ' else 'מייל ללקוח לא נשלח: ' end
        || left(coalesce(p_error, ''), 200));
    end if;
    if e.reminder_id is not null then perform public.debt_reminder_emailed(e.reminder_id, false, p_error); end if;
    return 'failed';
  end if;
  update public.email_outbox set status = 'queued', last_error = left(coalesce(p_error, ''), 300), updated_at = now() where id = e.id;
  return 'queued';
end $$;

-- ---- 11. who may call what ---------------------------------------------------------------------------------------------------
do $$
declare
  t text; op text; f text;
  gate        constant text := 'business_id = (select public.current_business_id()) and business_id in (select public.accessible_business_ids())';
  fin         constant text := 'business_id in (select public.finance_business_ids())';
  full_access constant text := '(select public.my_access()) <> ''register''';
  writer      constant text := '(select public.can_write())';
begin
  -- store_invoicing: read by the business's money screens; written by the functions above only
  t := 'store_invoicing';
  execute format('alter table public.%I enable row level security', t);
  execute format('revoke all on public.%I from anon', t);
  execute format('revoke insert, update, delete, truncate on public.%I from authenticated, service_role', t);
  execute format('grant select on public.%I to authenticated, service_role', t);
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_business_gate') then
    execute format('create policy %I on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t || '_business_gate', t, gate, gate);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_cashier_none') then
    execute format('create policy %I on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t || '_cashier_none', t, full_access, full_access);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_finance_privacy') then
    execute format('create policy %I on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t || '_finance_privacy', t, fin, fin);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_business_read') then
    execute format('create policy %I on public.%I for select to authenticated using (%s)', t || '_business_read', t, gate);
  end if;
  foreach op in array array['insert', 'update', 'delete'] loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_viewer_' || op) then
      execute format('create policy %I on public.%I as restrictive for %s to authenticated %s', t || '_viewer_' || op, t, op,
        case op when 'insert' then format('with check (%s)', writer) when 'update' then format('using (%s) with check (%s)', writer, writer) else format('using (%s)', writer) end);
    end if;
  end loop;

  -- payment_accounts_live: server only (the dashboard's server writes it, the storefront's reads it through sf_*)
  alter table public.payment_accounts_live enable row level security;
  revoke all on public.payment_accounts_live from anon, authenticated;
  grant select, insert, update, delete on public.payment_accounts_live to service_role;

  -- internal: triggers and helpers
  foreach f in array array['public.commerce_live_stores_fill()', 'public.payment_accounts_live_unverify()', 'public.orders_invoice_fixed()',
                           'public.documents_external_sale_guard()', 'public.store_invoicing_lock(uuid)', 'public.order_owner_copy_queue(uuid)',
                           'public.sf_checkout_test(public.stores, boolean)', 'public.sf_cart_view_at(public.stores, public.store_carts, boolean)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
  -- the servers only
  foreach f in array array['public.store_live_open(uuid)', 'public.order_owner_copy(uuid)', 'public.sf_order_account(uuid, uuid)',
                           'public.sf_live_account(uuid)', 'public.sf_live_verified(uuid, text)',
                           'public.store_live_off_server(uuid, uuid)', 'public.store_live_disconnect_server(uuid, uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  -- the screens (each checks the business worked in now; the servers may ask too)
  foreach f in array array['public.store_live_granted(uuid)', 'public.store_live_ack_text()', 'public.store_owner()', 'public.store_live_state()',
                           'public.store_external_invoices_set(boolean)', 'public.store_live_confirm(text)', 'public.store_live_off()',
                           'public.order_external_invoice_set(uuid, text)', 'public.external_invoice_due(public.orders)',
                           'public.sale_invoiced_externally(uuid, uuid)', 'public.report_external_invoices(date, date)'] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end $$;
-- (create or replace keeps the grants of the eleven replaced functions: sf_* to service_role, finance_summary to authenticated;
-- sf_cart_view stays internal)

-- ============================================================================================================================
-- After it runs (the platform's owner, SQL Editor — a separate approval): the store on the allow-list, e.g.
--   insert into public.commerce_live_stores (store_id, business_id, note)
--   select id, business_id, 'SaGabot — invoices in יש חשבונית until registration' from public.stores where business_id = '<business id>';
--
-- Rollback (by hand, in the SQL Editor, only if ever needed — first: no store confirmed and no external order waiting):
--   run again the eleven functions from their migrations: sf_checkout_start, sf_order_paid, sf_cart_view and sf_cart_set of
--     20261011004700, sf_cart and sf_cart_coupon of 20261006003500, email_outbox_done of 20261010004400, commerce_record_sale
--     of 20261006003600, sf_order_view and finance_summary of 20261126006900, sale_refunds_ledger of 20261004003100;
--   drop trigger b_documents_external_sale on public.documents; drop trigger b_orders_invoice_fixed on public.orders;
--   drop function public.documents_external_sale_guard(), public.orders_invoice_fixed(), public.report_external_invoices(date, date),
--     public.sf_live_verified(uuid, text), public.sf_live_account(uuid), public.sf_order_account(uuid, uuid), public.order_owner_copy(uuid),
--     public.order_owner_copy_queue(uuid), public.order_external_invoice_set(uuid, text), public.store_live_off(), public.store_live_off_server(uuid, uuid),
--     public.store_live_disconnect_server(uuid, uuid), public.sf_cart_view_at(public.stores, public.store_carts, boolean),
--     public.sf_checkout_test(public.stores, boolean),
--     public.store_live_confirm(text),
--     public.store_external_invoices_set(boolean), public.store_invoicing_lock(uuid), public.store_live_state(), public.store_live_open(uuid),
--     public.store_owner(), public.store_live_ack_text(), public.sale_invoiced_externally(uuid, uuid), public.external_invoice_due(public.orders),
--     public.store_live_granted(uuid);
--   email_outbox: (export, then) delete the 'order_owner_copy' rows; the kind check back to the six kinds of 20261010004400;
--   the orders' columns stay (harmless with the old functions) — or, with no external order kept: drop index orders_external_missing_idx,
--     orders_external_idx, orders_external_sale_idx; alter table orders drop constraint orders_external_invoice_check, drop column
--     invoice_external, external_invoice_number, external_invoice_at, external_invoice_by, live_account;
--   drop table public.payment_accounts_live, public.store_invoicing, public.commerce_live_stores (and their functions
--     payment_accounts_live_unverify(), commerce_live_stores_fill()).
-- An external order's sale never gets a Dream document afterwards either way: it was paid when its invoice was issued outside.
-- ============================================================================================================================
