/**
 * 2.139: the customer's order emails in the language the order was bought in (orders.lang; null = the store's own). The words
 * live in one place (features/store/order-email-words.ts); Hebrew is byte-identical to 2.138 (fixtures/order-emails); the
 * business's copy stays Hebrew; the documents never change (their line name stays `name`). And the order page's badge.
 * Fictitious data only.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { EXTERNAL_INVOICE_SENTENCE, orderEmail, type EmailKind, type EmailOrder, type EmailStore } from '../src/features/store/commerce';
import { EMAIL_LANGS, emailPrefix, ORDER_EMAIL_WORDS, orderEmailLang, storeWordsIn } from '../src/features/store/order-email-words';
import { shopperLangBadge, toOrder } from '../src/features/store/checkout';
import { CASES } from './fixtures/order-emails/cases';
import { fakeDb } from './fakedb';

const ROOT = path.resolve(__dirname, '..');
const GOLD = JSON.parse(readFileSync(path.join(__dirname, 'fixtures/order-emails/he-2.138.json'), 'utf8')) as { id: string; mail: unknown }[];
const HEBREW = /[\u0590-\u05FF]/;
const KINDS: EmailKind[] = ['order_confirmation', 'order_ready', 'order_shipped', 'order_refunded'];

test('2.139: a Hebrew order\'s email is byte-identical to 2.138 — every kind, test, external invoice, pickup, no links', () => {
  assert.equal(GOLD.length, CASES.length);
  assert.ok(CASES.length >= 50);
  CASES.forEach((c, i) => {
    assert.equal(GOLD[i].id, c.id);
    for (const x of [c.x, { ...c.x, lang: 'he' as const }]) {
      const m = orderEmail(c.kind, c.store as EmailStore, c.order as unknown as EmailOrder, x);
      assert.equal(JSON.stringify(m), JSON.stringify(GOLD[i].mail), `${c.id} (${x === c.x ? 'no lang' : 'he'})`);
    }
  });
});

test('2.139: the words — every language has every key; Hebrew is the text of before; the \'יש חשבונית\' sentence in each', () => {
  const keys = Object.keys(ORDER_EMAIL_WORDS.he).sort();
  for (const l of EMAIL_LANGS) assert.deepEqual(Object.keys(ORDER_EMAIL_WORDS[l]).sort(), keys, l);
  assert.equal(ORDER_EMAIL_WORDS.he.externalInvoice, EXTERNAL_INVOICE_SENTENCE);
  assert.equal(EXTERNAL_INVOICE_SENTENCE, 'החשבונית תישלח אלייך במייל לאחר שליחת ההזמנה', 'the owner\'s sentence, word for word');
  assert.deepEqual([ORDER_EMAIL_WORDS.he.dir, ORDER_EMAIL_WORDS.en.dir, ORDER_EMAIL_WORDS.ar.dir], ['rtl', 'ltr', 'rtl']);
  for (const l of ['en', 'ar'] as const) {
    const w = ORDER_EMAIL_WORDS[l];
    for (const [k, v] of Object.entries(w)) {
      if (k === 'dir') continue;
      const out = typeof v === 'function' ? (v as (...a: unknown[]) => string)(1001, 'X', '') : String(v);
      assert.ok(!HEBREW.test(out), `${l}.${k}: no Hebrew`);
      assert.notEqual(out, typeof ORDER_EMAIL_WORDS.he[k as keyof typeof w] === 'function' ? (ORDER_EMAIL_WORDS.he[k as keyof typeof w] as (...a: unknown[]) => string)(1001, 'X', '') : ORDER_EMAIL_WORDS.he[k as keyof typeof w], `${l}.${k}: translated`);
    }
  }
});

const store: EmailStore = { name: 'Clay Studio', phone: '03-5555555', email: 'hi@shop.example.test', address: '1 Herzl St, Tel Aviv', pickupNote: 'Sun–Thu 10–18', baseUrl: 'https://shop.example.test/en' };
const order: EmailOrder = {
  number: 1001, isTest: false, currency: 'ILS', subtotal: 80, discount: 10, shipping: 0, total: 70, customerName: 'Dana <b>',
  deliveryMethod: 'delivery', address: { city: 'Haifa', street: 'Hagefen', house: '3', apartment: '2' },
  lines: [{ name: 'Mug', variantLabel: 'White', qty: 2, lineTotal: 80, unitPrice: 40 }], trackingNumber: 'RR1', trackingUrl: 'https://track.example.test/RR1',
};

test('2.139: an English / Arabic order\'s emails — its words only, lang and dir on the html, values still escaped', () => {
  for (const lang of ['en', 'ar'] as const) {
    for (const kind of KINDS) {
      for (const o of [order, { ...order, isTest: true }, { ...order, invoiceExternal: true }, { ...order, deliveryMethod: 'pickup' as const }]) {
        const m = orderEmail(kind, store, o, { orderUrl: 'https://shop.example.test/en/orders/abc.def', refundAmount: 20, lang });
        assert.ok(!HEBREW.test(m.subject + m.text + m.html), `${lang} ${kind}: no Hebrew word`);
        assert.ok(m.html.startsWith(`<!doctype html><html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}">`), `${lang} ${kind}: lang / dir`);
        assert.ok(!m.html.includes('<b>') && m.html.includes('Dana &lt;b&gt;'), 'escaped');
        assert.ok(!/dream/i.test(m.subject + m.html), 'never the platform\'s name');
      }
    }
  }
  const en = orderEmail('order_confirmation', store, order, { orderUrl: 'https://shop.example.test/en/orders/abc.def', lang: 'en' });
  assert.equal(en.subject, 'Order confirmation #1001 — Clay Studio');
  for (const s of ['Hello Dana <b>,', 'Mug — White × 2 · ₪80', 'Discount: −₪10', 'Shipping: free', 'Total paid: ₪70', 'Shipping address: Hagefen 3 apt. 2 Haifa',
    'View the order and its document: https://shop.example.test/en/orders/abc.def', 'Cancellation and returns policy: https://shop.example.test/en/policies/returns'])
    assert.ok(en.text.includes(s), s);
  const ext = orderEmail('order_confirmation', store, { ...order, invoiceExternal: true }, { orderUrl: null, lang: 'en' });
  assert.ok(ext.text.includes(ORDER_EMAIL_WORDS.en.externalInvoice) && ext.text.includes('₪40 each'), 'the \'יש חשבונית\' sentence, translated');
  assert.ok(!ext.text.includes('document'), 'no document for an external invoice');
  const arExt = orderEmail('order_refunded', store, { ...order, invoiceExternal: true }, { orderUrl: null, refundAmount: 20, lang: 'ar' });
  assert.ok(arExt.text.includes(ORDER_EMAIL_WORDS.ar.externalCredit));
  const test2 = orderEmail('order_shipped', store, { ...order, isTest: true }, { orderUrl: null, lang: 'ar' });
  assert.ok(test2.subject.endsWith(' (طلب تجريبي)'));
});

test('2.139: the language, the links\' prefix and the store\'s words in it', () => {
  assert.equal(orderEmailLang(null, 'he'), 'he');
  assert.equal(orderEmailLang(null, 'en'), 'en', 'no language on the order: the store\'s');
  assert.equal(orderEmailLang('ar', 'he'), 'ar');
  assert.equal(orderEmailLang('fr', 'xx'), 'he');
  assert.equal(emailPrefix('en', 'he', ['en', 'ar']), '/en');
  assert.equal(emailPrefix('ar', 'he', ['en']), '', 'the site no longer has it: the store\'s own pages');
  assert.equal(emailPrefix('he', 'he', ['en']), '');
  assert.equal(emailPrefix('he', 'en', ['he']), '/he');
  const own = { name: 'סטודיו חימר', address: 'הרצל 1' };
  assert.deepEqual(storeWordsIn('en', 'he', { en: { name: ' Clay Studio ', address: '' } }, own), { name: 'Clay Studio', address: 'הרצל 1' });
  assert.deepEqual(storeWordsIn('ar', 'he', null, own), own);
  assert.deepEqual(storeWordsIn('he', 'he', { he: { name: 'x' } }, own), own, 'the store\'s own language: its own words');
});

test('2.139: the order page\'s badge — only when the order\'s language is set and differs from the store\'s', () => {
  assert.equal(shopperLangBadge('en', 'he'), 'הקונה קנה/ה באנגלית');
  assert.equal(shopperLangBadge('ar', 'he'), 'הקונה קנה/ה בערבית');
  assert.equal(shopperLangBadge('he', 'en'), 'הקונה קנה/ה בעברית');
  assert.equal(shopperLangBadge('he', 'he'), null);
  assert.equal(shopperLangBadge(null, 'he'), null);
  assert.equal(shopperLangBadge('en', 'en'), null);
  assert.equal(toOrder({ id: 'o', lang: 'en' }).lang, 'en');
  assert.equal(toOrder({ id: 'o', lang: 'fr' }).lang, null);
  assert.equal(toOrder({ id: 'o' }).lang, null, 'before the migration: no badge');
  const screen = readFileSync(path.join(ROOT, 'src/features/store/StoreOrders.tsx'), 'utf8');
  assert.match(screen, /shopperLangBadge\(o\.lang, d\.storeLang\) && <p className="mt-1"><Pill>/);
});

const BIZ = '00000000-0000-4000-8000-0000000000e1';
const ORDER = '00000000-0000-4000-8000-0000000000f1';
const errOf = (code: string) => code === '42703' ? { code, message: 'column does not exist' } : { code, message: 'fetch failed' };
async function sendWith(orderRow: Record<string, unknown>, storeRow: Record<string, unknown>, kind = 'order_confirmation', missing: string[] = [], errorCode = '42703') {
  const { sendQueuedEmails } = await import('../src/lib/server/commerce');
  Object.assign(process.env, { RESEND_API_KEY: 're_test', RESEND_FALLBACK_FROM: 'noreply@dream.test', ORDER_LINK_SECRET: 'order-link-secret-for-tests-0123' });
  const sent: any[] = [];
  const saved = globalThis.fetch;
  (globalThis as any).fetch = async (url: string, init: any) => {
    if (String(url).startsWith('https://api.resend.com/emails')) { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ id: 're_1' }), { status: 200 }); }
    throw new Error(`network call in a test: ${url}`);
  };
  try {
    (globalThis as any).__DP_TEST_ADMIN_DB__ = fakeDb({
      orders: [{ id: ORDER, business_id: BIZ, store_id: 's1', number: 7, is_test: false, currency: 'ILS', subtotal: 80, discount: 0, shipping: 0, total: 80,
        customer_name: 'Dana', delivery_method: 'pickup', address: {}, tracking_number: '', tracking_url: '', invoice_external: false, ...orderRow }],
      order_lines: [{ order_id: ORDER, name: 'ספל', shopper_name: 'Mug', variant_label: 'לבן', qty: 2, unit_price: 40, line_total: 80, position: 1 },
        { order_id: ORDER, name: 'צלחת', shopper_name: null, variant_label: '', qty: 1, unit_price: 0, line_total: 0, position: 2 }],
      stores: [{ id: 's1', business_id: BIZ, name: 'סטודיו חימר', phone: '', email: '', address: 'הרצל 1', pickup_note: '', lang: 'he', languages: ['en', 'ar'],
        translations: { en: { name: 'Clay Studio', address: '1 Herzl St' } }, ...storeRow }],
      store_email_domains: [], store_domains: [{ store_id: 's1', domain: 'shop.example.test', is_primary: true, status: 'active' }],
    }, { rpc: {
      email_outbox_claim: () => [{ id: 'mail-1', order_id: ORDER, store_id: 's1', business_id: BIZ, kind, ref: '', to_email: 'dana@example.test' }],
      email_outbox_done: () => 'sent',
    } });
    if (missing.length) {
      // a database before migration 7900: a select naming one of its columns answers 42703 (PostgREST: column does not exist)
      const db = (globalThis as any).__DP_TEST_ADMIN_DB__, from = db.from.bind(db);
      db.from = (t: string) => {
        const q = from(t), select = q.select.bind(q);
        q.select = (cols?: string) => (cols && missing.some((c) => cols.includes(c))
          ? { eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: errOf(errorCode) }) }),
                           order: async () => ({ data: null, error: errOf(errorCode) }) }) }
          : select(cols));
        return q;
      };
    }
    const r = await sendQueuedEmails();
    if (errorCode === '42703') assert.deepEqual(r, { sent: 1, failed: 0 });
    else { assert.deepEqual(r, { sent: 0, failed: 1 }); assert.equal(sent.length, 0, 'nothing sent: retried later'); }
  } finally {
    (globalThis as any).fetch = saved;
  }
  return sent[0];
}

test('2.139 the outbox: an order bought in English — its words, the store\'s English name, /en links, the shopper\'s line names', async () => {
  const m = await sendWith({ lang: 'en' }, {});
  assert.equal(m.subject, 'Order confirmation #7 — Clay Studio');
  assert.ok(m.html.startsWith('<!doctype html><html lang="en" dir="ltr">'));
  assert.ok(m.text.includes('Mug — לבן × 2'), 'the translated name (a variant\'s label is the store\'s own)');
  assert.ok(m.text.includes('צלחת × 1'), 'no shopper_name: the stored name');
  assert.ok(m.text.includes(`https://shop.example.test/en/orders/${ORDER}.`), 'the order page in English');
  assert.ok(m.text.includes('https://shop.example.test/en/policies/returns'));
  assert.ok(m.text.includes('Pickup: 1 Herzl St'));
});

test('2.139 the outbox: no language on the order (or Hebrew) — the Hebrew email exactly as before; the stored names', async () => {
  for (const lang of [null, 'he']) {
    const m = await sendWith({ lang }, {});
    assert.equal(m.subject, 'אישור הזמנה #7 — סטודיו חימר');
    assert.ok(m.html.startsWith('<!doctype html><html lang="he" dir="rtl">'));
    assert.ok(m.text.includes(`https://shop.example.test/orders/${ORDER}.`));
    // shopper_name is filled only for another language (sf_order_lang); a Hebrew order's lines carry none
  }
  const ar = await sendWith({ lang: 'ar' }, { languages: ['en'] });
  assert.ok(ar.html.startsWith('<!doctype html><html lang="ar" dir="rtl">'));
  assert.ok(ar.text.includes(`https://shop.example.test/orders/${ORDER}.`), 'Arabic turned off since: the store\'s own pages');
  assert.ok(ar.subject.endsWith('— סטודיו חימר'), 'no Arabic name: the store\'s own');
});

test('2.139: the owner\'s copy stays Hebrew; documents keep the stored name (no shopper_name outside the customer\'s email)', () => {
  const server = readFileSync(path.join(ROOT, 'src/lib/server/commerce.ts'), 'utf8');
  const copy = server.slice(server.indexOf('async function sendOwnerCopy'), server.indexOf('async function sendOwnerCopy') + 1500);
  assert.match(copy, /ownerCopyEmail\(copy, \{ orderUrl: dashboardOrderUrl\(copy\.id\) \}\)/);
  assert.doesNotMatch(copy, /lang/);
  const code = server.split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n');
  assert.deepEqual(code.match(/[\w.]*shopper_name[\w|.]*/g), ['shopper_name', 'l.shopper_name'], 'read and used only for the customer\'s email');
  for (const f of ['src/features/store/commerce.ts', 'src/features/documents/documents.ts', 'src/features/finance/rows.ts'])
    assert.doesNotMatch(readFileSync(path.join(ROOT, f), 'utf8'), /shopper_name/, `${f}: documents name the line by \`name\``);
});

test('2.139 (QA): a phone, an email and a tracking number stay whole in an Arabic / English line — isolated; Hebrew untouched', () => {
  const s: EmailStore = { ...store, phone: '03-0000012', email: 'hi@shop.example.test' };
  for (const lang of ['ar', 'en'] as const) {
    const m = orderEmail('order_shipped', s, order, { orderUrl: 'https://shop.example.test/en/orders/abc.def', lang });
    assert.ok(m.text.includes('\u206603-0000012\u2069') && m.text.includes('\u2066hi@shop.example.test\u2069') && m.text.includes('\u2066RR1\u2069'), `${lang}: text isolates`);
    assert.ok(m.html.includes('<bdi dir="ltr">03-0000012</bdi>') && m.html.includes('<bdi dir="ltr">hi@shop.example.test</bdi>') && m.html.includes('<bdi dir="ltr">RR1</bdi>'), `${lang}: html bdi`);
    assert.ok(!/[\u2066\u2069]/.test(m.html), `${lang}: no bare isolate left in the html`);
    assert.ok(m.html.includes('<a href="https://shop.example.test/en/orders/abc.def">'), 'links untouched');
  }
  const ar = orderEmail('order_confirmation', s, order, { orderUrl: null, lang: 'ar' });
  assert.ok(ar.text.includes('تفاصيل البائع: Clay Studio · هاتف \u206603-0000012\u2069'));
  const he = orderEmail('order_shipped', s, order, { orderUrl: null, lang: 'he' });
  assert.ok(!/[\u2066\u2069]|<bdi/.test(he.text + he.html), 'Hebrew: as before (the fixture test checks every byte)');
});

test('2.139 (review): a database without 7900\'s columns — read again without them, the Hebrew email as before (never a failure)', async () => {
  const m = await sendWith({ lang: 'en' }, { lang: 'en' }, 'order_confirmation', ['shopper_name', 'translations']);
  assert.equal(m.subject, 'אישור הזמנה #7 — סטודיו חימר');
  assert.ok(m.html.startsWith('<!doctype html><html lang="he" dir="rtl">'));
  assert.ok(m.text.includes('ספל — לבן × 2') && !m.text.includes('Mug'), 'the stored names');
  assert.ok(m.text.includes(`https://shop.example.test/orders/${ORDER}.`));
});

test('2.139 (review): a tracking address stays one link in en / ar; isolates never touch a Hebrew email', () => {
  const url = 'https://track.example.test/123';
  for (const lang of ['en', 'ar'] as const) {
    const m = orderEmail('order_shipped', store, { ...order, trackingNumber: url, trackingUrl: '' }, { orderUrl: null, lang });
    const hrefs = [...m.html.matchAll(/<a href="([^"]*)">/g)].map((x) => x[1]);
    assert.deepEqual(hrefs, [url], `${lang}: the href is exactly the address`);
    assert.equal((m.html.match(/<bdi dir="ltr">/g) ?? []).length, (m.html.match(/<\/bdi>/g) ?? []).length, `${lang}: balanced <bdi>`);
    assert.ok(!/[\u2066-\u2069]/.test(m.html));
    assert.ok(m.text.includes(url) && !m.text.includes(`\u2066${url}`), 'a web address is not wrapped');
  }
  const named = { ...order, customerName: 'דנה \u2066X\u2069', lines: [{ ...order.lines[0], name: 'ספל \u2066A\u2069' }] };
  for (const kind of KINDS) {
    const he = orderEmail(kind, { ...store, name: 'סטודיו' }, named, { orderUrl: null, lang: 'he' });
    assert.ok(!he.html.includes('<bdi') && he.html.includes('\u2066A\u2069') || kind !== 'order_confirmation', `${kind}: the characters as they are, no <bdi>`);
    assert.ok(!he.html.includes('<bdi'), `${kind}: Hebrew — no isolates run`);
  }
});

test('2.139 the outbox: a passing read error (not a missing column) — not sent in Hebrew; retried later, not a final failure', async () => {
  await sendWith({ lang: 'en' }, {}, 'order_confirmation', ['shopper_name', 'translations'], '57014');   // 57014: a statement timeout
});
