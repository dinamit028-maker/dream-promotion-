/**
 * Dream Commerce stage 4 on the storefront: the signed order link of an email (the same example as the dashboard's test —
 * the two servers must agree), and the call that tells the dashboard an order was paid (never fatal, never without a secret).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderRef, orderRefOk } from '../../src/lib/order-link';
import { documentPdf, notifyPaid } from '../../src/lib/dashboard';
import { EXTERNAL_INVOICE_TEXT, FULFILLMENT_TEXT, REQUEST_ERRORS } from '../../src/lib/orders';
import { requestDoneText, requestText } from '../../src/lib/shop-messages';
import { heClient } from '../../src/lib/i18n/dict/he.client';
import { clientT, getT } from '../../src/lib/i18n/t';

const ID = '3f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b', SECRET = 'test-secret-0123456789';

test('the order link: the same HMAC as the dashboard (dream-promotion/tests/commerce-finance.test.ts)', () => {
  assert.equal(orderRef(ID, SECRET), `${ID}.i0PORRpTW-5HQ4PuVM_J47zzXhuXRnnL`);
  assert.equal(orderRefOk(`${ID}.i0PORRpTW-5HQ4PuVM_J47zzXhuXRnnL`, SECRET), ID);
  assert.equal(orderRefOk(`${ID}.i0PORRpTW-5HQ4PuVM_J47zzXhuXRnnL`, `${SECRET}x`), null, 'another secret');
  assert.equal(orderRefOk(`${ID.replace('3f', '4f')}.i0PORRpTW-5HQ4PuVM_J47zzXhuXRnnL`, SECRET), null, 'another order');
  assert.equal(orderRefOk('x', SECRET), null);
  assert.equal(orderRef(ID, ''), null, 'no secret, no link');
});

test('"paid" reaches the dashboard with the shared secret; without its settings nothing is sent', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response('{}', { status: 200 }); }) as any;
  try {
    delete process.env.DASHBOARD_URL; delete process.env.COMMERCE_SECRET;
    assert.equal(await notifyPaid(ID), false);
    process.env.DASHBOARD_URL = 'https://dash.example/'; process.env.COMMERCE_SECRET = 'short';
    assert.equal(await notifyPaid(ID), false, 'a short secret is not a secret');
    process.env.COMMERCE_SECRET = 'commerce-secret-0123456789';
    assert.equal(await notifyPaid(ID), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://dash.example/api/commerce/finalize');
    assert.equal((calls[0].init.headers as Record<string, string>)['x-commerce-secret'], 'commerce-secret-0123456789');
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), { orderId: ID });
    assert.equal(await documentPdf('../../etc'), null, 'only a share token goes to the dashboard');
    // 2.119: the storefront names its channel; a document waiting for its allocation number is 'awaiting', never a file
    const asked: string[] = [];
    const sent: RequestInit[] = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => { asked.push(url); sent.push(init); return new Response(JSON.stringify({ code: 'awaiting_allocation', message: 'x' }), { status: 409 }); }) as any;
    assert.equal(await documentPdf('e'.repeat(64)), 'awaiting');
    assert.equal(asked[0], `https://dash.example/api/doc/${'e'.repeat(64)}/pdf?via=storefront`);
    // 2.154.0: the dashboard counts the storefront's channel only with the shared secret
    assert.equal((sent[0].headers as Record<string, string>)['x-commerce-secret'], 'commerce-secret-0123456789');
    globalThis.fetch = (async () => new Response(JSON.stringify({ code: 'not_found' }), { status: 404 })) as any;
    assert.equal(await documentPdf('e'.repeat(64)), null);
    const route = await import('../../src/app/site/[host]/orders/[ref]/document/route');
    const h = await route.HEAD();
    assert.equal(h.status, 405, 'HEAD records nothing');
    globalThis.fetch = (async () => { throw new Error('down'); }) as any;
    assert.equal(await notifyPaid(ID), false, 'the dashboard is down: the cron will finish it');
  } finally {
    globalThis.fetch = real;
    delete process.env.DASHBOARD_URL; delete process.env.COMMERCE_SECRET;
  }
});

test('a failed cron run says why, and never with a key in it (2.57.4)', async () => {
  const { failureReason } = await import('../../src/lib/failure');
  const cause = new TypeError('Cannot convert argument to a ByteString because the character at index 18 has a value of 8226');
  assert.equal(failureReason(new TypeError('fetch failed', { cause })),
    'TypeError: fetch failed ← TypeError: Cannot convert argument to a ByteString because the character at index 18 has a value of 8226');
  assert.equal(failureReason(new Error('sf_orders_unconfirmed: 401')), 'Error: sf_orders_unconfirmed: 401');
  const leaky = failureReason(new Error('bad key sb_secret_AbCdEf0123456789xyz and eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZSJ9.sig and ' + 'x'.repeat(40)));
  assert.ok(!leaky.includes('AbCdEf') && !leaky.includes('eyJhbGci') && !leaky.includes('x'.repeat(40)), leaky);
  assert.equal(failureReason(undefined), 'unknown');
  assert.equal(failureReason('plain'), 'plain');
});

// ---- 2.135: a request to cancel / return answers a code; the order's pages in the store's language -------------------------
test('2.135 — a request\'s answer: the Hebrew exactly as before (the server\'s `message`), and the same codes in English and Arabic', () => {
  const OLD: Record<string, string> = {
    bad_request: 'משהו בבקשה לא תקין. נסו שוב.',
    not_found: 'לא מצאנו הזמנה עם הפרטים האלה. בדקו את מספר ההזמנה ואת האימייל שאיתו הוזמן.',
    not_paid: 'אפשר לבקש ביטול או החזרה רק על הזמנה ששולמה. בשאלות — צרו איתנו קשר.',
    already: 'כבר התקבלה בקשה על ההזמנה הזו. נחזור אליכם.',
    rate: 'יותר מדי בקשות. חכו כמה דקות ונסו שוב.',
    bot: 'משהו בבקשה לא תקין. רעננו את הדף ונסו שוב.',
  };
  assert.deepEqual(REQUEST_ERRORS, OLD);
  for (const [code, words] of Object.entries(OLD)) assert.equal(requestText(heClient, code), words, code);
  assert.equal(requestText(heClient, 'nonsense'), OLD.bad_request);
  assert.equal(requestText(heClient, undefined), OLD.bad_request);
  assert.equal(requestDoneText(heClient, 'cancel'), 'בקשת הביטול התקבלה. נחזור אליכם בהקדם.');
  assert.equal(requestDoneText(heClient, 'return'), 'בקשת ההחזרה התקבלה. נחזור אליכם עם הפרטים.');
  assert.equal(requestDoneText(heClient, ''), 'הבקשה התקבלה.');
  for (const lang of ['en', 'ar'] as const) {
    const t = clientT(lang);
    for (const code of Object.keys(OLD)) assert.doesNotMatch(requestText(t, code), /[\u0590-\u05FF]/, `${lang} ${code}`);
    assert.notEqual(requestDoneText(t, 'cancel'), requestDoneText(t, 'return'));
  }
  assert.equal(requestText(clientT('en'), 'already'), 'A request for this order was already received. We will get back to you.');
});

test('2.135 — the order\'s words: Hebrew as before (the "יש חשבונית" sentence, the shipping states), every state in each language', () => {
  assert.equal(EXTERNAL_INVOICE_TEXT, 'החשבונית תישלח אלייך במייל לאחר שליחת ההזמנה.');
  assert.deepEqual(FULFILLMENT_TEXT, {
    unfulfilled: 'ההזמנה התקבלה ומחכה לטיפול.', processing: 'ההזמנה בהכנה.', ready: 'ההזמנה מוכנה לאיסוף.',
    shipped: 'ההזמנה נשלחה.', delivered: 'ההזמנה נמסרה.', returned: 'ההזמנה הוחזרה.',
  });
  assert.equal(getT('he').orders.providerItem(12, 'חנות'), 'הזמנה 12 — חנות');
  assert.equal(getT('he').orders.items(3), '3 פריטים');
  assert.equal(getT('en').orders.items(1), '1 item');
  assert.equal(getT('en').orders.items(3), '3 items');
  for (const lang of ['en', 'ar'] as const) {
    assert.deepEqual(Object.keys(getT(lang).orders.fulfillment).sort(), Object.keys(FULFILLMENT_TEXT).sort(), lang);
    assert.deepEqual(Object.keys(getT(lang).orders.requested).sort(), ['cancel', 'return'], lang);
  }
});
