/**
 * 2.139 QA: what the first test file leaves out, through the real outbox — an Arabic order's email (rtl, the 'יש חשבונית' sentence in
 * Arabic, the line by shopper_name), an English email's /en links only while English is on, and the business's copy staying Hebrew
 * (identical) for an English order. Fictitious data only.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ORDER_EMAIL_WORDS } from '../src/features/store/order-email-words';
import { fakeDb } from './fakedb';

const BIZ = '00000000-0000-4000-8000-0000000000e1';
const ORDER = '00000000-0000-4000-8000-0000000000f1';
const HEBREW = /[\u0590-\u05FF]/;

async function send(kind: string, orderRow: Record<string, unknown>, storeRow: Record<string, unknown>, rpc: Record<string, (a: any) => unknown> = {}) {
  const { sendQueuedEmails } = await import('../src/lib/server/commerce');
  Object.assign(process.env, { RESEND_API_KEY: 're_test', RESEND_FALLBACK_FROM: 'noreply@dream.test', ORDER_LINK_SECRET: 'order-link-secret-for-tests-0123', APP_URL: 'https://app.test' });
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
      order_lines: [{ order_id: ORDER, name: 'ספל', shopper_name: 'قدح', variant_label: '', qty: 2, unit_price: 40, line_total: 80, position: 1 }],
      stores: [{ id: 's1', business_id: BIZ, name: 'סטודיו חימר', phone: '', email: 'owner@example.test', address: 'הרצל 1', pickup_note: '', lang: 'he', languages: ['en', 'ar'],
        translations: { ar: { name: 'استوديو الفخار', address: 'شارع هرتسل 1' }, en: { name: 'Clay Studio', address: '1 Herzl St' } }, ...storeRow }],
      store_email_domains: [], store_domains: [{ store_id: 's1', domain: 'shop.example.test', is_primary: true, status: 'active' }],
    }, { rpc: {
      email_outbox_claim: () => [{ id: 'mail-1', order_id: ORDER, store_id: 's1', business_id: BIZ, kind, ref: '', to_email: 'dana@example.test' }],
      email_outbox_done: () => 'sent', ...rpc,
    } });
    assert.deepEqual(await sendQueuedEmails(), { sent: 1, failed: 0 });
  } finally { (globalThis as any).fetch = saved; }
  return sent[0];
}

test('2.139 QA: an Arabic order — rtl, Arabic words and store name, the line by shopper_name, /ar links, the \'יש חשבונית\' sentence in Arabic', async () => {
  const m = await send('order_confirmation', { lang: 'ar', invoice_external: true }, {});
  assert.ok(m.html.startsWith('<!doctype html><html lang="ar" dir="rtl">'));
  assert.ok(m.subject.includes('استوديو الفخار'), 'the store\'s Arabic name');
  assert.ok(m.text.includes('قدح') && m.html.includes('قدح') && !m.text.includes('ספל'), 'the shopper\'s name for the line, not the stored one');
  assert.ok(m.text.includes(ORDER_EMAIL_WORDS.ar.externalInvoice) && !m.text.includes('החשבונית'), 'the Arabic \'יש חשבונית\' sentence');
  assert.ok(m.html.includes(ORDER_EMAIL_WORDS.ar.externalInvoice));
  assert.ok(m.text.includes('https://shop.example.test/ar/policies/returns'), '/ar links');
  assert.ok(!HEBREW.test(m.subject + m.text + m.html), 'no Hebrew anywhere');
});

test('2.139 QA: an English order — /en links only while English is on in the store; the same words either way', async () => {
  const on = await send('order_confirmation', { lang: 'en' }, { languages: ['en'] });
  assert.ok(on.text.includes(`https://shop.example.test/en/orders/${ORDER}.`) && on.text.includes('https://shop.example.test/en/policies/returns'));
  for (const languages of [[], ['ar']]) {
    const off = await send('order_confirmation', { lang: 'en' }, { languages });
    assert.ok(off.text.includes(`https://shop.example.test/orders/${ORDER}.`) && !off.text.includes('/en/'), `languages ${JSON.stringify(languages)}: the store's own pages`);
    assert.ok(off.html.startsWith('<!doctype html><html lang="en" dir="ltr">'), 'still English words');
  }
});

test('2.139 QA: the business\'s copy of an English / Arabic order is the same Hebrew email as of a Hebrew one', async () => {
  const copy = (lang: string) => ({
    id: ORDER, number: 7, test: false, invoiceExternal: true, currency: 'ILS', createdAt: '2026-12-12T08:00:00Z', paidAt: '2026-12-12T08:01:00Z', status: 'paid', lang,
    customer: { name: 'Dana', email: 'dana@example.test', phone: '050-0000001' }, deliveryMethod: 'pickup', address: {}, notes: '',
    lines: [{ name: 'ספל', shopperName: 'Mug', variant: '', sku: '', qty: 2, unitPrice: 40, lineTotal: 80 }], subtotal: 80, discount: 0, coupon: '', shipping: 0, total: 80,
    payment: { provider: 'payplus', method: 'card', methodLabel: 'כרטיס אשראי (PayPlus)', transactionId: 'TX-1' }, externalInvoiceNumber: '',
    store: { id: 's1', name: 'סטודיו חימר', email: 'owner@example.test', phone: '' },
  });
  const he = await send('order_owner_copy', { lang: 'he' }, {}, { order_owner_copy: () => copy('he') });
  for (const lang of ['en', 'ar']) {
    const m = await send('order_owner_copy', { lang }, {}, { order_owner_copy: () => copy(lang) });
    assert.match(m.subject, /^העתק הזמנה #7/);
    assert.ok(m.html.startsWith('<!doctype html><html lang="he" dir="rtl">') || !/lang="(en|ar)"/.test(m.html), 'not an English / Arabic page');
    assert.equal(m.subject, he.subject);
    assert.equal(m.text, he.text);
    assert.equal(m.html, he.html);
    assert.ok(m.text.includes('ספל') && !m.text.includes('Mug'), 'the stored name, never the shopper\'s');
  }
});
