import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fakeDb } from './fakedb';
import { resetRateLimits } from '../src/lib/server/rate-limit';
import {
  EXTERNAL_DOC_LABEL, LIVE_ACK_HE, LIVE_REFUSAL_HE, externalInvoiceDue, externalNumberError, liveConditions, liveConfirmable, liveError, liveErrorCode,
  missingRpc, needsExternalNumber, orderDocLabel, toLiveState,
} from '../src/features/store/live';
import { EXTERNAL_INVOICE_SENTENCE, orderEmail, ownerCopyEmail, toOwnerCopy, type EmailOrder, type EmailStore } from '../src/features/store/commerce';
import { orderLabel, toOrder } from '../src/features/store/checkout';
import { externalInvoicesTable, tableCsv, toExternalInvoices } from '../src/features/finance/statements';
import { salesWithoutDocument } from '../src/features/finance/overview-lists';
import { financeError } from '../src/features/finance/rows';

/**
 * 2.128 (migration 20261214007700): the store sells for real on its own PayPlus terminal while its invoices are issued by hand in
 * יש חשבונית. Dream never issues them a document — here: the confirmation's exact text, the emails (the owner's sentence, no
 * document, every value escaped), the report's CSV, the fallback before the migration, finalize / refund / the owner's copy on the
 * server, the Income list, and the production terminal's route (the owner only, keys never back).
 */
const MIGRATION = readFileSync(new URL('../supabase/migrations/20261214007700_external_invoices_live_store.sql', import.meta.url), 'utf8');

// ---- the confirmation's text -------------------------------------------------------------------------------------------------
test('LIVE_ACK_HE is the database\'s store_live_ack_text(), word for word (U+0027 apostrophes, the contract\'s text)', () => {
  const m = /function public\.store_live_ack_text\(\)[\s\S]*?\$\$\s*select\s+'((?:[^']|'')*)'/.exec(MIGRATION);
  assert.ok(m, 'store_live_ack_text() is in the migration');
  assert.equal(LIVE_ACK_HE, m![1].replace(/''/g, "'"));
  assert.equal(LIVE_ACK_HE, "אני מאשר/ת: החשבוניות להזמנות מהאתר מופקות ידנית ב'יש חשבונית' — המערכת לא מפיקה להן שום מסמך. כל הזמנה תחייב את הקונה באמת. עליי להפיק חשבונית לכל הזמנה ולרשום את המספר שלה.");
  assert.ok(!/[‘’׳]/.test(LIVE_ACK_HE), 'no typographic apostrophe or geresh — the database compares the exact text');
  assert.equal(EXTERNAL_DOC_LABEL, "מופק ב'יש חשבונית'");
  assert.ok(MIGRATION.includes("'מופק ב''יש חשבונית'''"), 'the report\'s docLabel is the same words');
});

// ---- the state and the refusals ------------------------------------------------------------------------------------------------
const state = (over: Record<string, unknown> = {}) => toLiveState({
  storeId: 's1', granted: true, external: true, externalSetAt: '2026-12-12T08:00:00Z', confirmedAt: null, confirmedBy: null, open: false, isOwner: true, canWrite: true,
  terminal: { connected: true, hint: 'ab12', connectedAt: '2026-12-12T08:00:00Z', verifiedAt: '2026-12-12T08:05:00Z' }, ackText: LIVE_ACK_HE, ...over,
});
test('the conditions of real selling, and who may confirm (the owner, every condition, not confirmed yet)', () => {
  assert.equal(liveConfirmable(state()), true);
  assert.deepEqual(liveConditions(state({ granted: false })).map((c) => c.ok), [false, true, true, true]);
  assert.equal(liveConfirmable(state({ external: false })), false);
  assert.equal(liveConfirmable(state({ terminal: { connected: true, hint: 'ab12', connectedAt: 'x', verifiedAt: null } })), false, 'connected but not checked');
  assert.equal(liveConfirmable(state({ isOwner: false })), false);
  assert.equal(liveConfirmable(state({ confirmedAt: '2026-12-12T09:00:00Z' })), false, 'once');
});
test('every refusal of the database reads in Hebrew — never the raw code', () => {
  const codes = ['store_owner_only', 'live_not_granted', 'live_needs_external', 'live_terminal_unverified', 'live_ack', 'store_missing', 'external_invoices',
    'order_not_external', 'order_not_paid', 'external_number', 'sale_invoiced_externally', 'live_pending_orders'];
  for (const c of codes) {
    const msg = liveError({ code: '23514', message: `${c}: something in the database` });
    assert.equal(liveErrorCode({ message: `${c}: x` }), c, c);
    assert.ok(/[֐-׿]/.test(msg) && !msg.includes(c), `${c} → ${msg}`);
    assert.equal(msg, LIVE_REFUSAL_HE[c]);
  }
  assert.equal(liveErrorCode({ code: '42501', message: 'not allowed' }), 'not_allowed');
  assert.match(liveError({ code: '42501', message: 'not allowed' }), /[֐-׿]/);
  assert.equal(liveError({ message: 'boom' }, 'כללי'), 'כללי', 'an unknown failure: the general message, not the raw text');
});
test('before migration 7700: a missing function / column is told apart from a refusal (the new screens hide, nothing crashes)', () => {
  for (const e of [{ code: 'PGRST202', message: 'Could not find the function public.store_live_state without parameters in the schema cache' },
    { code: '42883', message: 'function public.store_live_state() does not exist' }, { code: '42703', message: 'column orders.invoice_external does not exist' },
    { code: 'PGRST204', message: "Could not find the 'invoice_external' column of 'orders' in the schema cache" }, { code: 'PGRST205', message: 'x' }]) assert.equal(missingRpc(e), true, e.code);
  for (const e of [{ code: '42501', message: 'permission denied for function store_live_state' }, { code: '23514', message: 'live_ack: x' }, null, undefined, 'x'])
    assert.equal(missingRpc(e), false, JSON.stringify(e));
});

// ---- an order: due, its document line, the number typed in ---------------------------------------------------------------------
const facts = (over: Record<string, unknown> = {}) => ({ invoiceExternal: true, isTest: false, externalInvoiceNumber: '', paymentStatus: 'paid', fulfillmentStatus: 'shipped',
  deliveryMethod: 'delivery', ...over }) as Parameters<typeof externalInvoiceDue>[0];
test('external_invoice_due — the database\'s rule: external, not a test, no number, paid, and sent (or ready for pickup)', () => {
  assert.equal(externalInvoiceDue(facts()), true);
  assert.equal(externalInvoiceDue(facts({ fulfillmentStatus: 'delivered' })), true);
  assert.equal(externalInvoiceDue(facts({ deliveryMethod: 'pickup', fulfillmentStatus: 'ready' })), true);
  assert.equal(externalInvoiceDue(facts({ deliveryMethod: 'delivery', fulfillmentStatus: 'ready' })), false);
  assert.equal(externalInvoiceDue(facts({ fulfillmentStatus: 'processing' })), false, 'not sent yet');
  assert.equal(externalInvoiceDue(facts({ externalInvoiceNumber: '1001' })), false);
  assert.equal(externalInvoiceDue(facts({ isTest: true })), false);
  assert.equal(externalInvoiceDue(facts({ invoiceExternal: false })), false);
  assert.equal(externalInvoiceDue(facts({ paymentStatus: 'partially_refunded' })), true);
  assert.equal(externalInvoiceDue(facts({ paymentStatus: 'refunded' })), false);
  assert.equal(needsExternalNumber(facts({ fulfillmentStatus: 'processing' })), true, 'paid and no number — the list pill, before it is sent too');
  assert.equal(orderDocLabel(facts()), "מסמך: מופק ב'יש חשבונית' — חסר מספר");
  assert.equal(orderDocLabel(facts({ externalInvoiceNumber: '1001' })), "מסמך: מופק ב'יש חשבונית' · 1001");
  assert.equal(orderDocLabel(facts({ invoiceExternal: false })), null);
  assert.equal(externalNumberError(' 1001 '), null);
  assert.ok(externalNumberError(''));
  assert.ok(externalNumberError('x'.repeat(41)));
  assert.ok(externalNumberError('10\n01'));
});
test('an order row: the new columns read; before 7700 (no columns) it is an ordinary order; a test order is "שולם (בדיקה)"', () => {
  const base = { id: 'o1', number: 7, store_id: 's1', payment_status: 'paid', fulfillment_status: 'unfulfilled', document_status: 'not_required', is_test: false, total: 100,
    currency: 'ILS', customer_name: 'נועה', customer_email: 'n@example.test', customer_phone: '050', delivery_method: 'delivery', created_at: '2026-12-12T08:00:00Z' };
  const ext = toOrder({ ...base, invoice_external: true, external_invoice_number: '1001', external_invoice_at: '2026-12-12T09:00:00Z', provider_txn: 'txn-9', live_account: true });
  assert.deepEqual([ext.invoiceExternal, ext.externalInvoiceNumber, ext.providerTxn, ext.liveAccount], [true, '1001', 'txn-9', true]);
  const old = toOrder(base);
  assert.deepEqual([old.invoiceExternal, old.externalInvoiceNumber, old.liveAccount], [false, '', false]);
  assert.equal(orderLabel({ paymentStatus: 'test_paid', isTest: true }).text, 'שולם (בדיקה)');
});

// ---- the emails ------------------------------------------------------------------------------------------------------------------
const store: EmailStore = { name: 'הסטודיו <של> נועה', phone: '03-0000001', email: 'shop@example.test', address: 'הרצל 1', pickupNote: '', baseUrl: 'https://shop.test' };
const order = (over: Partial<EmailOrder> = {}): EmailOrder => ({
  number: 42, isTest: false, currency: 'ILS', subtotal: 300, discount: 0, shipping: 0, total: 300, customerName: 'דנה "הקונה" <b>', deliveryMethod: 'delivery',
  address: { street: 'הגפן', house: '3', apartment: '4', city: 'חיפה' }, lines: [{ name: 'ספל <קרמיקה>', variantLabel: 'כחול', qty: 2, unitPrice: 150, lineTotal: 300 }],
  trackingNumber: '', trackingUrl: '', invoiceExternal: true, ...over,
});
test('"תודה שקנית" of an external order: products, quantities, prices, delivery, total, the owner\'s exact sentence — and no document', () => {
  const m = orderEmail('order_confirmation', store, order(), { orderUrl: 'https://shop.test/orders/ref1' });
  assert.match(m.subject, /^תודה שקנית — הזמנה #42/);
  assert.ok(m.text.includes(EXTERNAL_INVOICE_SENTENCE));
  assert.equal(EXTERNAL_INVOICE_SENTENCE, 'החשבונית תישלח אלייך במייל לאחר שליחת ההזמנה');
  assert.ok(m.text.includes('ספל <קרמיקה> — כחול × 2 · ₪150 ליחידה · ₪300'), m.text);
  assert.ok(m.text.includes('סה״כ ששולם: ₪300'));
  assert.ok(m.text.includes('משלוח: חינם'));
  assert.ok(m.text.includes('כתובת למשלוח: הגפן 3 דירה 4 חיפה'));
  assert.ok(!/מסמך|קבלה|חשבונית מס/.test(m.text), 'no document, no link to one');
  assert.ok(m.text.includes('לצפייה בהזמנה: https://shop.test/orders/ref1'));
  assert.ok(!m.html.includes('<קרמיקה>') && m.html.includes('&lt;קרמיקה&gt;'), 'escaped');
  assert.ok(!m.html.includes('<b>') && m.html.includes('&quot;הקונה&quot;'));
  const pickup = orderEmail('order_confirmation', store, order({ deliveryMethod: 'pickup' }), { orderUrl: null });
  assert.ok(pickup.text.includes('איסוף עצמי') && pickup.text.includes('איסוף: הרצל 1'));
});
test('the other emails stay as they were: an ordinary order keeps "ובמסמך"; a test order of an external store is the test email', () => {
  const plain = orderEmail('order_confirmation', store, order({ invoiceExternal: false }), { orderUrl: 'https://shop.test/orders/r' });
  assert.ok(plain.text.includes('לצפייה בהזמנה ובמסמך: https://shop.test/orders/r'));
  assert.ok(!plain.text.includes(EXTERNAL_INVOICE_SENTENCE));
  assert.match(plain.subject, /^אישור הזמנה #42/);
  const testOrder = orderEmail('order_confirmation', store, order({ isTest: true }), { orderUrl: null });
  assert.match(testOrder.subject, /\(הזמנת בדיקה\)$/);
  const shipped = orderEmail('order_shipped', store, order({ trackingNumber: 'RR1' }), { orderUrl: 'https://shop.test/orders/r' });
  assert.ok(shipped.text.includes('מספר מעקב: RR1') && shipped.text.includes('לצפייה בהזמנה: https://shop.test/orders/r') && !shipped.text.includes('ובמסמך'));
  const shippedPlain = orderEmail('order_shipped', store, order({ invoiceExternal: false, trackingNumber: 'RR1' }), { orderUrl: 'https://shop.test/orders/r' });
  assert.ok(shippedPlain.text.includes('לצפייה בהזמנה ובמסמך'), 'unchanged for every other store');
});

const copyJson = (over: Record<string, unknown> = {}) => ({
  id: 'o1', number: 42, test: false, invoiceExternal: true, currency: 'ILS', createdAt: '2026-12-12T08:00:00Z', paidAt: '2026-12-12T08:01:00Z', status: 'paid',
  customer: { name: 'דנה <script>', email: 'dana@example.test', phone: '050-0000001' }, deliveryMethod: 'delivery', address: { city: 'חיפה', street: 'הגפן', house: '3', apartment: '' },
  notes: 'בבקשה "לעטוף"', lines: [{ name: 'ספל', variant: 'כחול', sku: 'MUG-1', qty: 2, unitPrice: 150, lineTotal: 300 }],
  subtotal: 300, discount: 0, coupon: '', shipping: 0, total: 300,
  payment: { provider: 'payplus', method: 'card', methodLabel: 'כרטיס אשראי (PayPlus)', transactionId: 'TX-<77>' }, externalInvoiceNumber: '',
  store: { id: 's1', name: 'הסטודיו', email: 'shop@example.test', phone: '03' }, ...over,
});
test('the business\'s copy: the customer, the lines and prices, ₪0 shipping, the total, the way paid and PayPlus\'s transaction — escaped', () => {
  const c = toOwnerCopy(copyJson())!;
  const m = ownerCopyEmail(c, { orderUrl: 'https://app.test/store/orders/o1' });
  assert.match(m.subject, /^העתק הזמנה #42 — להפקת חשבונית ב'יש חשבונית'/);
  for (const s of ['שם: דנה <script>', 'אימייל: dana@example.test', 'טלפון: 050-0000001', 'כתובת למשלוח: הגפן 3 חיפה', 'ספל — כחול (מק״ט MUG-1) × 2 · ₪150 ליחידה · ₪300',
    'דמי משלוח: ₪0', 'סה״כ ששולם: ₪300', 'אמצעי תשלום: כרטיס אשראי (PayPlus)', 'מספר עסקה ב-PayPlus: TX-<77>', 'הערה של הלקוח: בבקשה "לעטוף"',
    "בשדה \"מספר חשבונית ב'יש חשבונית'\"", 'ההזמנה במערכת: https://app.test/store/orders/o1']) assert.ok(m.text.includes(s), s);
  assert.ok(!m.html.includes('<script>') && m.html.includes('דנה &lt;script&gt;'));
  assert.ok(m.html.includes('TX-&lt;77&gt;') && m.html.includes('&quot;לעטוף&quot;'));
  assert.ok(!/\b\d{13,19}\b/.test(m.text), 'never a card number');
  const t = ownerCopyEmail(toOwnerCopy(copyJson({ test: true }))!);
  assert.match(t.subject, /בדיקה — לא להפיק חשבונית/);
  assert.match(t.text, /^הזמנת בדיקה: לא חויב כסף/);
  assert.equal(toOwnerCopy(null), null);
  assert.equal(toOwnerCopy({}), null);
  const p = ownerCopyEmail(toOwnerCopy(copyJson({ deliveryMethod: 'pickup' }))!);
  assert.ok(p.text.includes('איסוף עצמי'));
});

// ---- the report ------------------------------------------------------------------------------------------------------------------
test('the monthly report: Hebrew headers, BOM, the document label and the number (or "חסר"), the total row', () => {
  const r = toExternalInvoices({ from: '2026-12-01', to: '2026-12-31', docLabel: "מופק ב'יש חשבונית'", count: 2, total: 450.5, vat: 68.72, refunded: 0, missing: 1, due: 1,
    rows: [
      { orderId: 'o1', number: 41, paidAt: '2026-12-01T22:30:00Z', paidOn: '2026-12-02', customerName: 'דנה, "כהן"', customerPhone: '050', customerEmail: 'd@example.test', currency: 'ILS',
        total: 300, shipping: 0, vat: 45.76, refunded: 0, status: 'paid', fulfillment: 'shipped', shippedAt: '2026-12-03T08:00:00Z', deliveryMethod: 'delivery',
        externalNumber: '', externalAt: null, transactionId: 'TX1', due: true, docLabel: "מופק ב'יש חשבונית'" },
      { orderId: 'o2', number: 42, paidAt: '2026-12-05T10:00:00Z', paidOn: '2026-12-05', customerName: 'רון', customerPhone: '052', customerEmail: '', currency: 'ILS',
        total: 150.5, shipping: 20, vat: 22.96, refunded: 0, status: 'paid', fulfillment: 'unfulfilled', shippedAt: null, deliveryMethod: 'delivery',
        externalNumber: '1002', externalAt: '2026-12-05T11:00:00Z', transactionId: 'TX2', due: false, docLabel: "מופק ב'יש חשבונית'" }] });
  const t = externalInvoicesTable(r);
  const file = tableCsv(t);
  assert.ok(file.startsWith('﻿'), 'BOM — Excel reads the Hebrew');
  // the module's CSV convention (reports.ts csv): every field quoted, "" inside, CRLF between rows
  const cells = (line: string) => [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1].replace(/""/g, '"'));
  const [head, first, second, total] = file.slice(1).split('\r\n').map(cells);
  assert.deepEqual(head, ['תאריך תשלום', 'הזמנה', 'לקוח', 'טלפון', 'אימייל', 'סה״כ', 'מתוכו משלוח', 'מע״מ (לפי המכירה)', 'הוחזר', 'מצב תשלום', 'מצב משלוח', 'מסמך',
    "מספר חשבונית ב'יש חשבונית'", 'מספר עסקה ב-PayPlus']);
  assert.deepEqual(first, ['02/12/2026', '#41', 'דנה, "כהן"', '050', 'd@example.test', '300.00', '0.00', '45.76', '', 'שולם', 'נשלח', "מופק ב'יש חשבונית'", 'חסר — ההזמנה נשלחה', 'TX1']);
  assert.deepEqual(second.slice(5, 14), ['150.50', '20.00', '22.96', '', 'שולם', 'טרם טופל', "מופק ב'יש חשבונית'", '1002', 'TX2']);
  assert.deepEqual(total.slice(0, 8), ['סה״כ', '2', '', '', '', '450.50', '', '68.72']);
  assert.equal(total[12], '1 בלי מספר');
  assert.match(t.note!, /לא בהכנסות/);
});

// ---- the Income list ---------------------------------------------------------------------------------------------------------------
test('Income: a sale of an external order is never "without a document" (the bulk button never issues it one); before 7700: as before', () => {
  const sales = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.deepEqual(salesWithoutDocument(sales, ['a'], ['b']).map((s) => s.id), ['c']);
  assert.deepEqual(salesWithoutDocument(sales, ['a'], []).map((s) => s.id), ['b', 'c']);
  assert.match(financeError({ code: '23514', message: "sale_invoiced_externally: החשבונית של ההזמנה הזו מופקת ב''יש חשבונית''" }), /יש חשבונית/);
});

// ---- the server: finalize, refund, the owner's copy ---------------------------------------------------------------------------------
const BIZ = '00000000-0000-4000-8000-0000000000e1';
function commerceTables(over: Record<string, any> = {}) {
  return {
    orders: [{ id: 'ord-1', business_id: BIZ, store_id: 's1', number: 42, is_test: false, payment_status: 'paid', sale_id: null, document_status: 'not_required', total: 300,
      customer_email: 'd@example.test', invoice_external: true, ...over }],
    sales: [], documents: [], register_settings: [{ business_id: BIZ, business_type: 'licensed', vat_rate: 18 }], business_finance_profile: [],
    businesses: [{ id: BIZ, status: 'active', paid_until: null, grace_days: 0 }],
  } as Record<string, any[]>;
}
test('finalizeOrder of an external order: the sale is recorded (stock, customer) — and no document is ever written', async () => {
  const { finalizeOrder } = await import('../src/lib/server/commerce');
  const t = commerceTables();
  const calls: string[] = [];
  (globalThis as any).__DP_TEST_ADMIN_DB__ = fakeDb(t, { rpc: {
    commerce_record_sale: (a: any) => { calls.push('commerce_record_sale'); t.orders[0].sale_id = a.p_order; t.sales.push({ id: a.p_order, business_id: BIZ }); return { result: 'ok' }; },
    order_document_done: () => { calls.push('order_document_done'); return null; },
  } });
  const r = await finalizeOrder('ord-1');
  assert.deepEqual(r, { order: 'ord-1', sale: 'recorded', document: 'external' });
  assert.deepEqual(calls, ['commerce_record_sale']);
  assert.equal(t.documents.length, 0, 'no document');
  assert.deepEqual(await finalizeOrder('ord-1'), { order: 'ord-1', sale: 'already', document: 'external' }, 'again: nothing more');
  assert.equal(t.documents.length, 0);
});
test('a document the database refuses (sale_invoiced_externally — the trigger) is "external", never "blocked", never retried', async () => {
  const { finalizeOrder } = await import('../src/lib/server/commerce');
  // an order read before the column existed (no invoice_external on the row) — the database's trigger is the last lock
  const t = commerceTables({ invoice_external: undefined, document_status: 'pending', sale_id: 'sale-1' });
  t.sales.push({ id: 'sale-1', business_id: BIZ, user_id: 'u1', items: [{ name: 'ספל', qty: 1, price: 300 }], discount: 0, total: 300, vat_amount: 45.76, vat_rate: 18,
    method: 'card', customer_name: 'דנה', customer_phone: '050', payments: [{ method: 'card', amount: 300 }], status: 'paid' });
  t.register_settings[0] = { ...t.register_settings[0], business_name: 'הסטודיו', dealer_number: '123456782' };
  const done: any[] = [];
  (globalThis as any).__DP_TEST_ADMIN_DB__ = fakeDb(t, {
    rpc: { order_document_done: (a: any) => { done.push(a); return null; }, business_is_open: () => true },
    onInsert: (table) => (table === 'documents' ? { code: '23514', message: "sale_invoiced_externally: החשבונית של ההזמנה הזו מופקת ב''יש חשבונית''" } : null),
  });
  const r = await finalizeOrder('ord-1');
  assert.equal(r.document, 'external', JSON.stringify(r));
  assert.equal(done.length, 0, 'not marked blocked (order_document_done is never called)');
  assert.equal(t.documents.length, 0);
});
test('a refund of an external order: recorded, and the credit invoice is issued in יש חשבונית (nothing here)', async () => {
  const { recordOrderRefund } = await import('../src/lib/server/commerce');
  const t = commerceTables({ sale_id: 'sale-1' });
  t.sale_refunds = [];
  (globalThis as any).__DP_TEST_ADMIN_DB__ = fakeDb(t);
  const r = await recordOrderRefund(BIZ, 'u1', 'sale-1', { amount: 100, vatAmount: 15.25, method: 'card', items: [], restock: false, reason: 'החזרה', employeeName: '' } as any);
  assert.deepEqual({ ...r, refundId: undefined }, { ok: true, refundId: undefined, credit: 'external' });
  assert.equal(t.sale_refunds.length, 1);
  assert.equal(t.documents.length, 0);
});

let resend: any[] = [];
const savedFetch = globalThis.fetch;
test('the outbox sends the business\'s copy (order_owner_copy): from the database\'s answer, to the outbox\'s address, no reply-to', async () => {
  const { sendQueuedEmails } = await import('../src/lib/server/commerce');
  Object.assign(process.env, { RESEND_API_KEY: 're_test', RESEND_FALLBACK_FROM: 'noreply@dream.test', APP_URL: 'https://app.test' });
  resend = [];
  (globalThis as any).fetch = async (url: string, init: any) => {
    if (String(url).startsWith('https://api.resend.com/emails')) { resend.push(JSON.parse(init.body)); return new Response(JSON.stringify({ id: 're_9' }), { status: 200 }); }
    throw new Error(`network call in a test: ${url}`);
  };
  const done: any[] = [];
  const logs: string[] = [];
  const log = console.error, info = console.log;
  console.error = (...a: unknown[]) => { logs.push(a.join(' ')); };
  console.log = (...a: unknown[]) => { logs.push(a.join(' ')); };
  try {
    (globalThis as any).__DP_TEST_ADMIN_DB__ = fakeDb({ stores: [{ id: 's1', business_id: BIZ, name: 'הסטודיו', email: 'shop@example.test' }], store_email_domains: [] }, { rpc: {
      email_outbox_claim: () => [{ id: 'mail-7', order_id: 'o1', store_id: 's1', business_id: BIZ, kind: 'order_owner_copy', ref: '', to_email: 'shop@example.test' }],
      order_owner_copy: () => copyJson(),
      email_outbox_done: (a: any) => { done.push(a); return 'sent'; },
    } });
    assert.deepEqual(await sendQueuedEmails(), { sent: 1, failed: 0 });
  } finally { console.error = log; console.log = info; }
  assert.equal(resend.length, 1);
  assert.deepEqual(resend[0].to, ['shop@example.test']);
  assert.equal(resend[0].reply_to, undefined, 'the business\'s own mail — no customer reply-to');
  assert.match(resend[0].subject, /העתק הזמנה #42/);
  assert.ok(resend[0].text.includes('מספר עסקה ב-PayPlus: TX-<77>') && resend[0].text.includes('https://app.test/store/orders/o1'));
  assert.deepEqual(done[0], { p_id: 'mail-7', p_provider_id: 're_9', p_error: '', p_final: false });
  assert.ok(!logs.join('\n').includes('dana@example.test') && !logs.join('\n').includes('050-0000001'), 'no customer details in the log');

  // a copy of another store's order (the database answered about a different store) is never sent
  resend = []; done.length = 0;
  (globalThis as any).__DP_TEST_ADMIN_DB__ = fakeDb({ stores: [{ id: 's1', business_id: BIZ, name: 'הסטודיו' }], store_email_domains: [] }, { rpc: {
    email_outbox_claim: () => [{ id: 'mail-8', order_id: 'o1', store_id: 's1', business_id: BIZ, kind: 'order_owner_copy', ref: '', to_email: 'shop@example.test' }],
    order_owner_copy: () => copyJson({ store: { id: 's-other', name: 'x', email: '', phone: '' } }),
    email_outbox_done: (a: any) => { done.push(a); return 'failed'; },
  } });
  assert.deepEqual(await sendQueuedEmails(), { sent: 0, failed: 1 });
  assert.equal(resend.length, 0);
  assert.equal(done[0].p_final, true);
  // before migration 7700 there is no order_owner_copy: a final failure, quietly — nothing else changes
  done.length = 0;
  (globalThis as any).__DP_TEST_ADMIN_DB__ = fakeDb({ stores: [{ id: 's1', business_id: BIZ, name: 'הסטודיו' }], store_email_domains: [] }, { rpc: {
    email_outbox_claim: () => [{ id: 'mail-9', order_id: 'o1', store_id: 's1', business_id: BIZ, kind: 'order_owner_copy', ref: '', to_email: 'shop@example.test' }],
    email_outbox_done: (a: any) => { done.push(a); return 'failed'; },
  } });
  assert.deepEqual(await sendQueuedEmails(), { sent: 0, failed: 1 });
  assert.match(done[0].p_error, /7700/);
});

// ---- the production terminal's route ------------------------------------------------------------------------------------------------
const OWN = 'user-own', EDIT = 'user-edit', VIEW = 'user-view';
const B1 = '00000000-0000-4000-8000-00000000c001';
const SEAL = 'route-payment-seal-key-0123456789abcdef';
const rt: Record<string, any[]> = {};
let granted: boolean | null = false;
let offCalls: any[] = [];
function resetRoute() {
  for (const k of Object.keys(rt)) delete rt[k];
  resetRateLimits();
  process.env.PAYMENT_SEAL_KEY = SEAL;
  offCalls = [];
  Object.assign(rt, {
    profiles: [OWN, EDIT, VIEW].map((id) => ({ id, is_super_admin: false })),
    businesses: [{ id: B1, status: 'active', paid_until: null, grace_days: 0 }],
    business_members: [{ business_id: B1, user_id: OWN, role: 'owner', access: 'full' }, { business_id: B1, user_id: EDIT, role: 'editor', access: 'full' },
      { business_id: B1, user_id: VIEW, role: 'viewer', access: 'full' }],
    stores: [{ id: 's1', business_id: B1, checkout_enabled: true }],
    payment_accounts: [{ business_id: B1, provider: 'payplus', mode: 'test', sealed: 'v1.test', page_uid: 'p1', hint: 'te57', connected_at: '2026-12-01T00:00:00Z', verified_at: '2026-12-01T00:00:00Z' }],
    payment_accounts_live: [], orders: [], finance_access_grants: [],
  });
}
function routeDb() {
  return {
    from: (t: string) => fakeDb(rt).from(t),
    auth: { getUser: async (t: string) => ({ data: { user: [OWN, EDIT, VIEW].includes(t) ? { id: t } : null } }) },
    rpc: async (fn: string, a: any) => {
      if (fn === 'business_for_user') return { data: B1, error: null };
      if (fn === 'store_live_granted') return granted === null ? { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.store_live_granted' } } : { data: granted, error: null };
      if (fn === 'store_live_off_server') { offCalls.push(a); return { data: { changed: true }, error: null }; }
      if (fn === 'store_live_disconnect_server') {
        offCalls.push(a);
        const w = rt.orders.filter((o: any) => o.business_id === a.p_business && o.live_account && o.payment_status !== 'paid');
        if (w.length) return { data: { changed: true, connected: true, removed: false, waiting: w.length, orders: w.map((_: any, i: number) => 100 + i) }, error: null };
        rt.payment_accounts_live = rt.payment_accounts_live.filter((x: any) => x.business_id !== a.p_business);
        return { data: { changed: true, connected: true, removed: true, waiting: 0, orders: [] }, error: null };
      }
      return { data: fn === 'commerce_live' || fn === 'payment_links_live' ? false : null, error: null };
    },
  };
}
const callRoute = async (user: string, body?: unknown) => {
  const { GET, POST } = await import('../src/app/api/store/payments/route');
  const req = new Request('http://x/api/store/payments', { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${user}` }, body: body ? JSON.stringify(body) : undefined });
  const r = await (body ? POST(req) : GET(req));
  return { status: r.status, body: await r.json() };
};
const KEYS = { apiKey: 'live-api-key-1234-wxyz', secretKey: 'live-secret-5678-qrst', pageUid: '2b2c3d4e-0000-4000-8000-1234567890ab' };
const liveConnect = { action: 'connect', env: 'live', ...KEYS };

test('the production terminal: only on the allow-list, only the owner — sealed, beside the test terminal, the keys never back nor logged', async () => {
  (globalThis as any).__DP_TEST_ADMIN_DB__ = routeDb();
  resetRoute(); granted = false;
  const logs: string[] = [];
  const saved = [console.log, console.error, console.warn] as const;
  console.log = console.error = console.warn = (...a: unknown[]) => { logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); };
  try {
    const refused = await callRoute(OWN, liveConnect);
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, 'live_not_granted');
    assert.equal(rt.payment_accounts_live.length, 0);
    granted = true;
    const editor = await callRoute(EDIT, liveConnect);
    assert.equal(editor.status, 403);
    assert.equal(editor.body.code, 'store_owner_only');
    assert.equal((await callRoute(VIEW, liveConnect)).status, 403, 'a viewer writes nothing');
    const r = await callRoute(OWN, liveConnect);
    assert.equal(r.status, 200);
    assert.equal(rt.payment_accounts_live.length, 1);
    const row = rt.payment_accounts_live[0];
    assert.match(row.sealed, /^v1\./);
    assert.equal(row.hint, 'wxyz');
    assert.ok(!row.sealed.includes(KEYS.secretKey) && !row.sealed.includes(KEYS.apiKey));
    assert.equal(rt.payment_accounts[0].sealed, 'v1.test', 'the test terminal is untouched');
    assert.equal(r.body.mode, 'test');
    assert.deepEqual({ ...r.body.live, connectedAt: undefined }, { connected: true, hint: 'wxyz', connectedAt: undefined, verifiedAt: null });
    const answer = JSON.stringify(r.body);
    for (const k of [KEYS.apiKey, KEYS.secretKey, row.sealed]) assert.ok(!answer.includes(k), 'nothing secret in the answer');
    granted = null;
    const before = await callRoute(OWN, liveConnect);
    assert.equal(before.status, 503, 'before migration 7700');
    assert.match(before.body.message, /20261214007700/);
    assert.equal((await callRoute(OWN)).body.live, undefined, 'before 7700: no "live" in the answer — the screen shows nothing of it');
  } finally { [console.log, console.error, console.warn] = saved; }
  const all = logs.join('\n');
  for (const k of [KEYS.apiKey, KEYS.secretKey]) assert.ok(!all.includes(k), 'never in a log');
});
test('"בדיקת חיבור" of the production terminal asks the storefront with env live; removing it waits for real orders still paying', async () => {
  (globalThis as any).__DP_TEST_ADMIN_DB__ = routeDb();
  resetRoute(); granted = true;
  process.env.STOREFRONT_URL = 'https://store.test'; process.env.COMMERCE_SECRET = 'commerce-secret-for-tests-0123456789';
  const sent: any[] = [];
  (globalThis as any).fetch = async (url: string, init: any) => { sent.push({ url: String(url), body: JSON.parse(init.body) }); return new Response(JSON.stringify({ ok: true }), { status: 200 }); };
  assert.equal((await callRoute(OWN, { action: 'check', env: 'live' })).body.code, 'no_terminal');
  await callRoute(OWN, liveConnect);
  const c = await callRoute(OWN, { action: 'check', env: 'live' });
  assert.equal(c.status, 200);
  assert.deepEqual(sent.at(-1).body, { action: 'check', business: B1, env: 'live' });
  assert.ok(sent.at(-1).url.startsWith('https://store.test/api/paylink'));
  // the test terminal's check is as it was (no env)
  await callRoute(OWN, { action: 'check' });
  assert.deepEqual(sent.at(-1).body, { action: 'check', business: B1 });

  rt.orders.push({ id: 'o-live', business_id: B1, live_account: true, payment_status: 'pending', created_at: new Date().toISOString() });
  const notOwner = await callRoute(EDIT, { action: 'disconnect', env: 'live' });
  assert.equal(notOwner.status, 403);
  assert.equal(notOwner.body.code, 'store_owner_only', 'only the owner removes the production terminal (owner decision)');
  assert.equal(rt.payment_accounts_live.length, 1);
  const held = await callRoute(OWN, { action: 'disconnect', env: 'live' });
  assert.equal(held.status, 409);
  assert.equal(held.body.code, 'live_pending_orders');
  assert.equal(rt.payment_accounts_live.length, 1);
  assert.match(held.body.message, /#100/, 'the waiting orders are named');
  rt.orders[0].payment_status = 'paid';
  const off = await callRoute(OWN, { action: 'disconnect', env: 'live' });
  assert.equal(off.status, 200);
  assert.deepEqual(offCalls.at(-1), { p_business: B1, p_user: OWN }, 'one database call: off, check and remove together');
  assert.equal(rt.payment_accounts_live.length, 0);
  assert.equal(rt.payment_accounts.length, 1, 'the test terminal stays');
});

beforeEach(() => { delete (globalThis as any).__DP_TEST_ADMIN_DB__; });
before(() => { granted = false; });
after(() => { (globalThis as any).fetch = savedFetch; delete (globalThis as any).__DP_TEST_ADMIN_DB__; });
