import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { EXTERNAL_INVOICE_SENTENCE, orderEmail, ownerCopyEmail, toOwnerCopy, type EmailOrder, type EmailStore } from '../src/features/store/commerce';
import { externalInvoicesTable, tableCsv, toExternalInvoices } from '../src/features/finance/statements';
import { externalInvoiceDue, liveError } from '../src/features/store/live';

/**
 * 2.128.0 — the tester's own probes (independent of tests/external-invoices.test.ts): the owner's requirements word for word,
 * "no document, no numbering" on every path of the source, the production keys' reach, the screens before migration 7700 (the
 * database answers "function / column missing": nothing new is shown, nothing crashes), and the accountant's CSV.
 * Fixtures only: fictitious people and numbers (0000…, example.test).
 */
const SRC = new URL('../src/', import.meta.url).pathname;
function files(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) files(p, out); else if (/\.(ts|tsx)$/.test(n)) out.push(p);
  }
  return out;
}
const ALL = files(SRC);
const read = (p: string) => readFileSync(p, 'utf8');

// ---- 1. the owner's requirements, verbatim ------------------------------------------------------------------------------------------
const store: EmailStore = { name: 'חנות לדוגמה', phone: '03-0000011', email: 'shop@example.test', address: 'רחוב 1, עיר', pickupNote: 'באיסוף מהדלפק', baseUrl: 'https://shop.example.test' };
const order = (over: Partial<EmailOrder> = {}): EmailOrder => ({
  number: 77, isTest: false, currency: 'ILS', subtotal: 230, discount: 0, shipping: 30, total: 260, customerName: 'קונה לדוגמה', deliveryMethod: 'delivery',
  address: { city: 'עיר', street: 'רחוב', house: '1', apartment: '' },
  lines: [{ name: 'תיק', variantLabel: 'שחור', qty: 2, unitPrice: 80, lineTotal: 160 }, { name: 'ארנק', variantLabel: '', qty: 1, unitPrice: 70, lineTotal: 70 }],
  trackingNumber: '', trackingUrl: '', invoiceExternal: true, ...over,
});
test('1. the customer\'s email: the owner\'s sentence exactly once; products, quantities, prices, total, delivery or pickup — no document, no document link, no number', () => {
  for (const method of ['delivery', 'pickup'] as const) {
    const o = order(method === 'pickup' ? { deliveryMethod: 'pickup', shipping: 0, total: 230 } : {});
    const m = orderEmail('order_confirmation', store, o, { orderUrl: 'https://shop.example.test/orders/abc123' });
    const sentence = 'החשבונית תישלח אלייך במייל לאחר שליחת ההזמנה';
    assert.equal(EXTERNAL_INVOICE_SENTENCE, sentence);
    assert.equal(m.text.split(sentence).length - 1, 1, 'exactly once in the text');
    assert.equal(m.html.split(sentence).length - 1, 1, 'and once in the html');
    for (const s of ['תיק — שחור × 2 · ₪80 ליחידה · ₪160', 'ארנק × 1 · ₪70 ליחידה · ₪70', 'סכום המוצרים: ₪230', `סה״כ ששולם: ₪${o.total}`]) assert.ok(m.text.includes(s), s);
    if (method === 'delivery') assert.ok(m.text.includes('משלוח: ₪30') && m.text.includes('כתובת למשלוח: רחוב 1 עיר'), 'delivery fee and address');
    else assert.ok(m.text.includes('איסוף עצמי') && m.text.includes('איסוף: באיסוף מהדלפק'), 'pickup');
    // no document, no link to one, no invoice / receipt number
    assert.ok(!/מסמך|קבלה|חשבונית מס|\/document|\.pdf|share|doc_/i.test(m.text + m.html), 'no document words, no document link');
    const urls = (m.text.match(/https?:\/\/\S+/g) ?? []).map((u) => u.replace(/[.,)]+$/, ''));
    for (const u of urls) assert.ok(/^https:\/\/shop\.example\.test\/(orders\/abc123|policies\/returns)$/.test(u), `only the order page and the policy: ${u}`);
    assert.ok(!/#?\d{6,}/.test(m.text.replace(/https?:\/\/\S+/g, '').replace(/03-0000011/g, '')), 'no invoice-like number in the text');
    assert.match(m.subject, /^תודה שקנית/);
  }
  // the shopper never reads the platform's name, in any of the customer's emails
  for (const kind of ['order_confirmation', 'order_shipped', 'order_ready', 'order_refunded'] as const) {
    const m = orderEmail(kind, store, order(), { orderUrl: 'https://shop.example.test/orders/abc123', refundAmount: 50 });
    assert.ok(!/dream/i.test(m.subject + m.text + m.html), `${kind}: no "Dream"`);
  }
  // shipped / ready / refunded of an external order carry no document either
  for (const kind of ['order_shipped', 'order_ready', 'order_refunded'] as const) {
    const m = orderEmail(kind, store, order({ trackingNumber: 'RR000001' }), { orderUrl: 'https://shop.example.test/orders/abc123', refundAmount: 50 });
    assert.ok(!/ובמסמך|\/document|חשבונית מס/.test(m.text), kind);
  }
});

test('1. the owner\'s copy: everything for the invoice, ₪0 shipping when none — and nothing else sensitive (no keys, no full card, no unknown field)', () => {
  const raw = {
    id: 'o1', number: 77, test: false, invoiceExternal: true, currency: 'ILS', createdAt: '2026-12-12T08:00:00Z', paidAt: '2026-12-12T08:01:00Z', status: 'paid',
    customer: { name: 'קונה לדוגמה', email: 'buyer@example.test', phone: '050-0000011' }, deliveryMethod: 'pickup', address: { city: '', street: '', house: '', apartment: '' }, notes: '',
    lines: [{ name: 'תיק', variant: 'שחור', sku: 'BAG1', qty: 2, unitPrice: 80, lineTotal: 160 }], subtotal: 160, discount: 0, coupon: '', shipping: 0, total: 160,
    payment: { provider: 'payplus', method: 'card', methodLabel: 'כרטיס אשראי (PayPlus)', transactionId: 'PP-TXN-0000001',
      // what a careless database answer could carry — the mail must never print it
      card_number: '0000000000000000', cardNumber: '0000000000000000', sealed: 'v1.live.secret', apiKey: 'api-key-0000', secret_key: 'secret-0000' },
    sealed: 'v1.live.secret', page_uid: 'page-live-0000', api_key: 'api-key-0000', externalInvoiceNumber: '', store: { id: 's1', name: 'חנות לדוגמה', email: 'shop@example.test', phone: '03-0000011' },
  };
  const c = toOwnerCopy(raw)!;
  const m = ownerCopyEmail(c, { orderUrl: 'https://app.example.test/store/orders/o1' });
  for (const s of ['שם: קונה לדוגמה', 'אימייל: buyer@example.test', 'טלפון: 050-0000011', 'תיק — שחור (מק״ט BAG1) × 2 · ₪80 ליחידה · ₪160', 'דמי משלוח: ₪0', 'סה״כ ששולם: ₪160',
    'אמצעי תשלום: כרטיס אשראי (PayPlus)', 'מספר עסקה ב-PayPlus: PP-TXN-0000001']) assert.ok(m.text.includes(s), s);
  const everything = JSON.stringify(c) + m.text + m.html + m.subject;
  for (const bad of ['v1.live', 'page-live', 'api-key-0000', 'secret-0000', '0000000000000000', 'sealed', 'card_number']) assert.ok(!everything.includes(bad), `never ${bad}`);
});

// ---- 2. no document and no numbering — every path of the source -------------------------------------------------------------------------
test('2. issueOrderDocument is called from one place only (finalizeOrder), after the external check — and refuses an external order itself', () => {
  const calls = ALL.flatMap((p) => read(p).split('\n').map((l, i) => ({ p: p.replace(SRC, ''), i: i + 1, l })).filter((x) => /issueOrderDocument\(/.test(x.l) && !/^\s*(\*|\/\/)/.test(x.l)));
  const defs = calls.filter((c) => /function issueOrderDocument/.test(c.l));
  const uses = calls.filter((c) => !/function issueOrderDocument/.test(c.l));
  assert.equal(defs.length, 1, 'one definition');
  assert.deepEqual(uses.map((u) => u.p), ['lib/server/commerce.ts'], 'one caller: finalizeOrder (the cron, the owner\'s retry and the storefront call all end in it)');
  const src = read(join(SRC, 'lib/server/commerce.ts'));
  assert.ok(src.indexOf("if (o.invoice_external === true || (fresh as { invoice_external?: boolean }).invoice_external === true) return { order: o.id, sale, document: 'external' }") < src.indexOf('await issueOrderDocument(db, fresh'),
    'the external check comes before the document is asked for');
  const fn = /async function issueOrderDocument[\s\S]*?\n}\n/.exec(src)![0];
  assert.ok(/if \(o\.invoice_external === true\) return \{ document: 'external' \}/.test(fn.split('const key')[0]), 'the second lock is the first line of issueOrderDocument');
});
test('2. every route that reaches finalizeOrder / documents for an order goes through commerce.ts (no second document path for an order)', () => {
  // an order's document is written with idempotency_key "sale:<id>" — only commerce.ts writes that key for an order
  const writers = ALL.filter((p) => /`sale:\$\{/.test(read(p))).map((p) => p.replace(SRC, '')).sort();
  // the register (its own sales), the money screen's bulk button (fed only by salesWithoutDocument — which leaves out an external order's sale)
  // and the order's server path (finalizeOrder). A new writer of "sale:<id>" must be looked at by hand.
  assert.deepEqual(writers, ['features/finance/Income.tsx', 'features/register/RegisterScreen.tsx', 'lib/server/commerce.ts']);
  const income = read(join(SRC, 'features/finance/Income.tsx'));
  assert.ok(/setMissing\(salesWithoutDocument\(/.test(income), 'the bulk button\'s list is salesWithoutDocument\'s only');
  assert.ok(!/setMissing\(\s*\(/.test(income.replace(/setMissing\(\[\]\)/g, '')), 'no other way to fill that list');
  const routes = ALL.filter((p) => /finalizeOrder|finalizePending/.test(read(p))).map((p) => p.replace(SRC, '')).sort();
  assert.deepEqual(routes, ['app/api/commerce/finalize/route.ts', 'app/api/cron/commerce/route.ts', 'lib/server/commerce.ts']);
});
test('2. a refund of an external order issues nothing here (recordOrderRefund answers "external" before any document is built)', () => {
  const src = read(join(SRC, 'lib/server/commerce.ts'));
  const refund = src.slice(src.indexOf('export async function recordOrderRefund'));
  const ext = refund.indexOf("credit: 'external'");
  assert.ok(ext > 0);
  for (const doc of ['toDoc(', 'creditForRefund(', 'refundReceiptForRefund(', "from('documents').insert", 'documentRow(']) {
    const at = refund.indexOf(doc);
    assert.ok(at === -1 || at > ext, `${doc} only after the external answer`);
  }
});

// ---- 3. security: the production keys' reach ------------------------------------------------------------------------------------------
test('3. payment_accounts_live is read / written by one server route only; no client file or bundle source touches it, none logs a key', () => {
  const touching = ALL.filter((p) => /\.from\(\s*['"]payment_accounts_live['"]\s*\)/.test(read(p))).map((p) => p.replace(SRC, ''));
  assert.deepEqual(touching, ['app/api/store/payments/route.ts']);
  const route = read(join(SRC, 'app/api/store/payments/route.ts'));
  assert.ok(!/console\.(log|error|warn|info)\([^)]*(apiKey|secretKey|sealed|body)/.test(route), 'the payments route logs no key / body');
  for (const p of ALL.filter((x) => /^'use client'/m.test(read(x).slice(0, 40)))) {
    const t = read(p);
    assert.ok(!/payment_accounts_live|sf_live_account|sf_order_account|store_live_off_server|order_owner_copy'\s*,\s*\{/.test(t.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), `${p.replace(SRC, '')} (client) never asks for keys`);
  }
  // the answers the screen receives carry the hint and the dates — the type has no field for a key
  const live = read(join(SRC, 'features/store/live.ts'));
  assert.ok(!/sealed|secret_?key|api_?key/i.test(/export interface LiveTerminal[^}]*}/.exec(live)![0]));
});
test('3. the connect step of the production terminal checks the owner and the allow-list BEFORE sealing anything', () => {
  const route = read(join(SRC, 'app/api/store/payments/route.ts'));
  const live = /async function liveAction[\s\S]*?if \(body\?\.action === 'check'\)/.exec(route)![0];
  const iOwner = live.indexOf('isOwner('), iGrant = live.indexOf('liveGranted('), iSeal = live.indexOf('sealPaymentKeys(');
  assert.ok(iOwner > 0 && iGrant > iOwner && iSeal > iGrant, 'owner → allow-list → seal');
  assert.ok(/role === 'owner' && \(m\.access \?\? 'full'\) === 'full'/.test(route), 'owner = role owner with full access (a super admin is not the owner)');
});

// ---- 4. before migration 7700: the data layer says "nothing new", never throws ---------------------------------------------------------
const realFetch = globalThis.fetch;
const hits: string[] = [];
before(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://db.example.test';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key-0000';
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(typeof input === 'string' || input instanceof URL ? input : (input as Request).url);
    hits.push(url);
    const h = { 'content-type': 'application/json' };
    // PostgREST before the migration: no such function (404 PGRST202), no such column (400 42703)
    if (/\/rest\/v1\/rpc\//.test(url)) {
      const fn = url.split('/rpc/')[1];
      return new Response(JSON.stringify({ code: 'PGRST202', message: `Could not find the function public.${fn} in the schema cache`, details: null, hint: null }), { status: 404, headers: h });
    }
    if (/invoice_external/.test(decodeURIComponent(url))) {
      return new Response(JSON.stringify({ code: '42703', message: 'column orders.invoice_external does not exist', details: null, hint: null }), { status: 400, headers: h });
    }
    return new Response('[]', { status: 200, headers: h });
  }) as typeof fetch;
});
after(() => { globalThis.fetch = realFetch; });

test('4. before 7700: store_live_state / the due list / the report\'s readiness answer "nothing new" — no crash, no error banner', async () => {
  const data = await import('../src/features/store/data');
  const live = await data.loadLiveState();
  assert.deepEqual(live, { ok: true, data: null }, 'the live block stays hidden');
  const due = await data.loadExternalDue();
  assert.deepEqual(due, { ok: true, data: null }, 'no reminder tab, no notice');
  const reports = await import('../src/features/finance/reports-data');
  assert.equal(await reports.externalInvoicesReady(), false, 'no report card, no marks');
  const rep = await reports.loadExternalInvoices({ from: '2026-12-01', to: '2026-12-31' } as any);
  assert.equal(rep.ok, false, 'the report itself is refused politely');
  assert.ok(!(rep as any).error || typeof (rep as any).error === 'string');
  for (const fn of [data.setExternalInvoices, data.confirmLive, data.liveOff]) {
    const r = await (fn as any)(true);
    assert.equal(r.ok, false);
    assert.match(r.error, /20261214007700/, 'the way to fix it is named, in Hebrew');
  }
  const r = await data.setOrderExternalInvoice('00000000-0000-4000-8000-000000000001', '5');
  assert.equal(r.ok, false);
  assert.match((r as any).error, /20261214007700/);
  assert.ok(hits.length >= 5);
});

// ---- 5. Hebrew for every refusal the checkout can give ---------------------------------------------------------------------------------
test('5. live_not_ready is Hebrew on the storefront and every refusal code the database can raise reads in Hebrew', () => {
  // 2.135: the storefront's checkout words live in its Hebrew dictionary (checkout.ts maps codes to them)
  const sf = readFileSync(new URL('../../storefront/src/lib/i18n/dict/he.client.ts', import.meta.url), 'utf8');
  const m = /live_not_ready:\s*'([^']+)'/.exec(sf);
  assert.ok(m && /[א-ת]/.test(m[1]) && !/live_not_ready|Dream/.test(m[1]), 'the shopper reads Hebrew, no code, no Dream');
  for (const code of ['store_owner_only', 'live_not_granted', 'live_needs_external', 'live_terminal_unverified', 'live_ack', 'order_not_external', 'order_not_paid', 'external_number', 'sale_invoiced_externally']) {
    const t = liveError({ message: `${code}: whatever` });
    assert.ok(/[א-ת]/.test(t) && !t.includes(code), code);
  }
  // a refusal of the database's permissions is Hebrew too
  assert.ok(/[א-ת]/.test(liveError({ code: '42501', message: 'not allowed' })));
});

// ---- 7. the CSV ------------------------------------------------------------------------------------------------------------------------
test('7. CSV: BOM, Hebrew headers, totals equal the rows, a cell that starts like a formula is neutralised, refunds and a missing VAT are blank', () => {
  const row = (n: number, over: Record<string, unknown> = {}) => ({
    orderId: `o${n}`, number: n, paidAt: '2026-12-10T10:00:00Z', paidOn: '2026-12-10', customerName: 'קונה לדוגמה', customerPhone: '050-0000011', customerEmail: 'b@example.test',
    currency: 'ILS', total: 100.1, shipping: 10, vat: 15.27, refunded: 0, status: 'paid', fulfillment: 'delivered', shippedAt: '2026-12-11T08:00:00Z', deliveryMethod: 'delivery',
    externalNumber: String(9000 + n), externalAt: '2026-12-11T09:00:00Z', transactionId: `TX${n}`, due: false, docLabel: "מופק ב'יש חשבונית'", ...over,
  });
  const rows = [row(1), row(2, { total: 200.2, vat: 30.54, customerName: '=HYPERLINK("http://example.test","x")' }), row(3, { total: 50.05, vat: null, refunded: 20.01, status: 'partially_refunded', externalNumber: '' })];
  const total = rows.reduce((a, r) => a + Math.round(r.total * 100), 0) / 100;
  const vat = rows.reduce((a, r) => a + Math.round((r.vat ?? 0) * 100), 0) / 100;
  const refunded = 20.01;
  const rep = toExternalInvoices({ from: '2026-12-01', to: '2026-12-31', count: 3, total, vat, refunded, missing: 1, due: 0, rows });
  const file = tableCsv(externalInvoicesTable(rep));
  assert.equal(file.charCodeAt(0), 0xFEFF, 'BOM');
  const lines = file.slice(1).split('\r\n');
  assert.equal(lines.length, 1 + 3 + 1, 'header + rows + total');
  assert.ok(lines[0].startsWith('"תאריך תשלום","הזמנה","לקוח"'), 'Hebrew headers');
  assert.ok(lines[2].includes('"\'=HYPERLINK') && !lines[2].includes('"=HYPERLINK'), 'a formula is never the start of a cell');
  const cell = (l: string, i: number) => [...l.matchAll(/"((?:[^"]|"")*)"/g)][i][1];
  const sum = (i: number) => Math.round(lines.slice(1, 4).reduce((a, l) => a + (Number(cell(l, i)) || 0), 0) * 100) / 100;
  const tot = lines[4];
  assert.equal(cell(tot, 5), sum(5).toFixed(2), 'the total of the totals');
  assert.equal(cell(tot, 7), sum(7).toFixed(2), 'the total of the VAT (a missing VAT counts 0)');
  assert.equal(cell(tot, 8), refunded.toFixed(2), 'the refunded');
  assert.equal(cell(tot, 12), '1 בלי מספר');
  assert.equal(cell(lines[3], 7), '', 'a sale without VAT yet: blank, not 0');
  assert.equal(cell(lines[3], 8), '20.01');
  assert.equal(cell(lines[3], 12), 'חסר', 'no number');
  assert.equal(cell(lines[1], 0), '10/12/2026', 'a date as dd/mm/yyyy');
  assert.equal(cell(lines[1], 5), '100.10', 'two decimals');
});

test('the reminder rule: shipped / delivered, or ready for a pickup — and never a test, a number, a pending or a fully refunded order', () => {
  const base = { invoiceExternal: true, isTest: false, externalInvoiceNumber: '', paymentStatus: 'paid', fulfillmentStatus: 'shipped', deliveryMethod: 'delivery' };
  assert.equal(externalInvoiceDue(base), true);
  assert.equal(externalInvoiceDue({ ...base, fulfillmentStatus: 'ready' }), false, 'ready is only for a pickup');
  assert.equal(externalInvoiceDue({ ...base, fulfillmentStatus: 'ready', deliveryMethod: 'pickup' }), true);
  for (const o of [{ isTest: true }, { externalInvoiceNumber: '1' }, { paymentStatus: 'pending' }, { paymentStatus: 'refunded' }, { paymentStatus: 'test_paid' }, { fulfillmentStatus: 'processing' }, { invoiceExternal: false }])
    assert.equal(externalInvoiceDue({ ...base, ...o }), false, JSON.stringify(o));
});
