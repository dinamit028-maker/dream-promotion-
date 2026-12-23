/**
 * Stage 3 on the storefront's server: the sealed payment keys, the PayPlus adapter (what it sends, what counts as paid, the
 * notice's signature), the pretend provider's lock, the customer's form, and same-origin requests. 2.135: the answers' codes
 * and their words in each language (lib/shop-messages.ts) — the Hebrew exactly as before; the provider's line in the store's language.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { CART_ERRORS, CHECKOUT_ERRORS, COUPON_ERRORS, couponMessage, customerOf, FIELD_LABELS } from '../../src/lib/checkout';
import { cartCouponText, cartText, checkoutText, couponText } from '../../src/lib/shop-messages';
import { heClient } from '../../src/lib/i18n/dict/he.client';
import { clientT } from '../../src/lib/i18n/t';
import { providerOf } from '../../src/lib/pay';
import { mockAllowed } from '../../src/lib/pay/mock';
import { payplus } from '../../src/lib/pay/payplus';
import { ProviderError } from '../../src/lib/pay/types';
import { readJson, sameOrigin } from '../../src/lib/request';
import { openKeys, sealKeys } from '../../src/lib/seal';
import { hashToken, isToken, newToken, shopperKey } from '../../src/lib/tokens';

const KEY = 'test-payment-seal-key-0123456789abcdef';
const keys = { api_key: 'api-1234', secret_key: 'secret-5678' };

test('payment keys: sealed and opened with the shared key only', () => {
  const s = sealKeys(keys, KEY);
  assert.match(s, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.ok(!s.includes('secret-5678') && !s.includes('api-1234'), 'nothing readable in the sealed value');
  assert.deepEqual(openKeys(s, KEY), keys);
  assert.equal(openKeys(s, `${KEY}-other`), null, 'another key opens nothing');
  const parts = s.split('.'); parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith('A') ? 'BB' : 'AA');
  assert.equal(openKeys(parts.join('.'), KEY), null, 'a changed value is refused');
  assert.equal(openKeys('v2.x.y.z', KEY), null);
  assert.throws(() => sealKeys(keys, 'short'), /PAYMENT_SEAL_KEY/);
});

test('tokens: random, 43 characters, only their hash goes to the database', () => {
  const a = newToken(), b = newToken();
  assert.ok(isToken(a) && isToken(b) && a !== b);
  assert.ok(!isToken('x') && !isToken(`${a}!`) && !isToken(null));
  assert.match(hashToken(a), /^[0-9a-f]{64}$/);
  assert.equal(shopperKey('1.2.3.4', 's1'), shopperKey('1.2.3.4', 's1'));
  assert.notEqual(shopperKey('1.2.3.4', 's1'), shopperKey('1.2.3.4', 's2'), 'per store');
  assert.ok(!shopperKey('1.2.3.4', 's1').includes('1.2.3.4'));
});

function fakeFetch(answer: unknown, status = 200) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(answer), { status, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const pageReq = {
  orderId: '11111111-2222-4333-8444-555555555555', number: 1001, amount: 111, currency: 'ILS',
  customer: { name: 'דנה', email: 'd@example.com', phone: '0501234567' },
  successUrl: 'https://shop.test/checkout/return?o=tok', failureUrl: 'https://shop.test/checkout/return?o=tok&r=failed',
  callbackUrl: 'https://shop.test/api/pay/payplus/webhook', storeName: 'חנות',
};

test('PayPlus: the payment page — staging in test, our amount and order, no invoice from the provider', async () => {
  const { f, calls } = fakeFetch({ results: { status: 'success' }, data: { payment_page_link: 'https://payments.payplus.co.il/x', page_request_uid: 'pr-1' } });
  const r = await payplus(f).createPage(keys, 'page-uid', true, pageReq);
  assert.deepEqual(r, { url: 'https://payments.payplus.co.il/x', page: 'pr-1' });
  assert.equal(calls[0].url, 'https://restapidev.payplus.co.il/api/v1.0/PaymentPages/generateLink');
  const h = calls[0].init.headers as Record<string, string>;
  assert.equal(h['api-key'], 'api-1234'); assert.equal(h['secret-key'], 'secret-5678');
  const body = JSON.parse(String(calls[0].init.body));
  assert.equal(body.payment_page_uid, 'page-uid');
  assert.equal(body.amount, 111); assert.equal(body.currency_code, 'ILS');
  assert.equal(body.more_info, pageReq.orderId);
  assert.equal(body.initial_invoice, false, 'the provider issues no invoice — our documents are the only ones');
  assert.equal(body.refURL_callback, pageReq.callbackUrl);
  assert.equal(body.items.reduce((s: number, i: { price: number; quantity: number }) => s + i.price * i.quantity, 0), 111, 'the items add up to the amount');
  // production when not in test
  const live = fakeFetch({ results: { status: 'success' }, data: { payment_page_link: 'https://p.test/y', page_request_uid: 'pr-2' } });
  await payplus(live.f).createPage(keys, 'page-uid', false, pageReq);
  assert.equal(live.calls[0].url, 'https://restapi.payplus.co.il/api/v1.0/PaymentPages/generateLink');
});

test('PayPlus: no page without a success and an https link', async () => {
  await assert.rejects(payplus(fakeFetch({ results: { status: 'error' } }).f).createPage(keys, 'u', true, pageReq), ProviderError);
  await assert.rejects(payplus(fakeFetch({ results: { status: 'success' }, data: { payment_page_link: 'javascript:alert(1)', page_request_uid: 'p' } }).f)
    .createPage(keys, 'u', true, pageReq), ProviderError);
  await assert.rejects(payplus(fakeFetch({}, 500).f).createPage(keys, 'u', true, pageReq), ProviderError);
  await assert.rejects(payplus(fakeFetch({}).f).createPage(keys, '', true, pageReq), ProviderError, 'no page uid configured');
});

test('PayPlus: only status 000 with a transaction is "approved"', async () => {
  const ok = fakeFetch({ results: { status: 'success' }, data: { status_code: '000', transaction_uid: 't-1', amount: '111.00', currency_code: 'ils', more_info: pageReq.orderId } });
  const v = await payplus(ok.f).verify(keys, true, 'pr-1');
  assert.deepEqual({ ...v, detail: '' }, { status: 'approved', txn: 't-1', amount: 111, currency: 'ILS', orderId: pageReq.orderId, detail: '' });
  assert.equal(ok.calls[0].url, 'https://restapidev.payplus.co.il/api/v1.0/PaymentPages/ipn');
  assert.deepEqual(JSON.parse(String(ok.calls[0].init.body)), { payment_request_uid: 'pr-1' });
  assert.equal((await payplus(fakeFetch({ data: { status_code: '000' } }).f).verify(keys, true, 'p')).status, 'pending', '000 without a transaction');
  assert.equal((await payplus(fakeFetch({ data: { status_code: '003', transaction_uid: 't' } }).f).verify(keys, true, 'p')).status, 'declined');
  assert.equal((await payplus(fakeFetch({ data: {} }).f).verify(keys, true, 'p')).status, 'pending', 'nothing yet');
  assert.equal((await payplus(fakeFetch({ data: { status_code: '000', transaction_uid: 't', amount: 'abc' } }).f).verify(keys, true, 'p')).amount, null);
});

test("PayPlus: a notice is signed with the terminal's secret (or it is refused)", () => {
  const body = JSON.stringify({ transaction: { payment_page_request_uid: 'pr-1', more_info: pageReq.orderId, status_code: '000' } });
  const sig = createHmac('sha256', keys.secret_key).update(body).digest('base64');
  const p = payplus(fakeFetch({}).f);
  assert.deepEqual(p.readNotice(keys, body, new Headers({ hash: sig, 'user-agent': 'PayPlus' })), { signature: true, page: 'pr-1', orderId: pageReq.orderId });
  assert.equal(p.readNotice(keys, body, new Headers({ hash: sig, 'user-agent': 'curl' })).signature, false, 'not from PayPlus');
  assert.equal(p.readNotice(keys, `${body} `, new Headers({ hash: sig, 'user-agent': 'PayPlus' })).signature, false, 'a changed body');
  assert.equal(p.readNotice({ ...keys, secret_key: 'other' }, body, new Headers({ hash: sig, 'user-agent': 'PayPlus' })).signature, false, 'another terminal');
  assert.equal(p.readNotice(keys, body, new Headers()).signature, null, 'no signature: the direct question decides');
  assert.deepEqual(p.readNotice(keys, 'not json', new Headers()), { signature: null, page: '', orderId: '' });
});

test('the pretend provider exists only in local tests', () => {
  assert.equal(mockAllowed({ PAYMENT_MOCK: '1' }), true);
  assert.equal(mockAllowed({ PAYMENT_MOCK: '1', VERCEL: '1' }), false, 'never on Vercel');
  assert.equal(mockAllowed({}), false, 'never without PAYMENT_MOCK=1');
  const before = { m: process.env.PAYMENT_MOCK, v: process.env.VERCEL };
  process.env.PAYMENT_MOCK = '1'; process.env.VERCEL = '1';
  assert.throws(() => providerOf('mock'), ProviderError);
  delete process.env.VERCEL; delete process.env.PAYMENT_MOCK;
  assert.throws(() => providerOf('mock'), ProviderError);
  assert.equal(providerOf('payplus').id, 'payplus');
  assert.throws(() => providerOf('cardcom'), ProviderError);
  if (before.m !== undefined) process.env.PAYMENT_MOCK = before.m;
  if (before.v !== undefined) process.env.VERCEL = before.v;
});

test("the customer's form: known fields only — a price or a total from the browser is dropped", () => {
  const c = customerOf({ name: 'דנה', phone: '050', email: 'd@x.co', method: 'pickup', terms: true, price: 1, total: 1, store: 'x', notes: 'n'.repeat(900) });
  assert.deepEqual(Object.keys(c).sort(), ['apartment', 'city', 'email', 'house', 'method', 'name', 'notes', 'phone', 'street', 'terms']);
  assert.equal(c.terms, 'true');
  assert.equal(c.notes.length, 600);
  assert.equal(customerOf({ terms: 'yes' }).terms, 'false');
  assert.equal(customerOf({ name: 5 }).name, '');
});

test('a cart or a checkout is changed only from a page of the same host', async () => {
  const req = (h: Record<string, string>) => new Request('http://shop.test/api/cart', { method: 'POST', headers: h, body: '{"a":1}' });
  assert.equal(sameOrigin(req({ host: 'shop.test', origin: 'https://shop.test' })), true);
  assert.equal(sameOrigin(req({ host: 'shop.test:3231', origin: 'http://shop.test:3231' })), true);
  assert.equal(sameOrigin(req({ host: 'shop.test', origin: 'https://evil.test' })), false);
  assert.equal(sameOrigin(req({ host: 'shop.test' })), false, 'no Origin header');
  assert.equal(sameOrigin(req({ host: 'shop.test', origin: 'null' })), false);
  assert.deepEqual(await readJson(req({ host: 'shop.test' })), { a: 1 });
  assert.equal(await readJson(new Request('http://x.test', { method: 'POST', body: '[1]' })), null);
  assert.equal(await readJson(new Request('http://x.test', { method: 'POST', body: 'x'.repeat(9000) })), null);
});

test('2.128.1 — PayPlus refuses "בדיקת חיבור": its answer (status, code, words) comes back and is logged — never a key', async () => {
  const logs: string[] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
  try {
    // HTTP 200 with a refusal inside, a description that echoes the key
    const bad = fakeFetch({ results: { status: 'error', code: 401, description: `Invalid api key ${keys.api_key} or secret` } });
    const e1 = await payplus(bad.f).createPage(keys, 'page-uid', false, pageReq).then(() => null, (e) => e);
    assert.ok(e1 instanceof ProviderError);
    assert.equal(e1.answer!.kind, 'keys');
    assert.equal(e1.answer!.code, '401');
    assert.ok(!e1.answer!.description.includes(keys.api_key), 'the key is cut from PayPlus\'s words');
    assert.equal(bad.calls[0].url, 'https://restapi.payplus.co.il/api/v1.0/PaymentPages/generateLink', 'production, not restapidev');
    // a wrong page uid / a blocked IP, as an HTTP error
    const page = await payplus(fakeFetch({ results: { status: 'error', description: 'payment page not found' } }, 404).f).createPage(keys, 'x', false, pageReq).catch((e) => e);
    assert.equal(page.answer.kind, 'page');
    const ip = await payplus(fakeFetch({ results: { status: 'error', description: 'Your IP is not allowed' } }, 403).f).createPage(keys, 'x', false, pageReq).catch((e) => e);
    assert.equal(ip.answer.kind, 'origin');
    assert.equal(ip.answer.http, 403);
    assert.ok(logs.length >= 3 && logs.every((l) => l.startsWith('[payplus] production')));
    for (const l of logs) for (const k of [keys.api_key, keys.secret_key]) assert.ok(!l.includes(k), 'never a key in the log');
  } finally { console.warn = warn; }
});

test('2.128.1 — the check page sends no empty customer email / phone (PayPlus may refuse an empty one)', async () => {
  const ok = fakeFetch({ results: { status: 'success' }, data: { payment_page_link: 'https://p.test/y', page_request_uid: 'pr-2' } });
  await payplus(ok.f).createPage(keys, 'page-uid', false, { ...pageReq, customer: { name: 'בדיקה', email: '', phone: '' }, check: true });
  const body = JSON.parse(String(ok.calls[0].init.body));
  assert.deepEqual(body.customer, { customer_name: 'בדיקה' });
  // an order / a payment link: as before (the fields are sent, even empty)
  const order = fakeFetch({ results: { status: 'success' }, data: { payment_page_link: 'https://p.test/y', page_request_uid: 'pr-3' } });
  await payplus(order.f).createPage(keys, 'page-uid', false, { ...pageReq, customer: { name: 'דנה', email: '', phone: '' } });
  assert.deepEqual(JSON.parse(String(order.calls[0].init.body)).customer, { customer_name: 'דנה', email: '', phone: '' });
  const h = ok.calls[0].init.headers as Record<string, string>;
  assert.deepEqual(JSON.parse(h.Authorization), { api_key: keys.api_key, secret_key: keys.secret_key }, 'the Authorization JSON, as PayPlus\'s own plugin sends it');
});

test('2.128.1 — the logged answer: no customer detail PayPlus quotes, a key cut across a non-JSON page, code and status cleaned, the real host', async () => {
  const warn = console.warn; const logs: string[] = [];
  console.warn = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
  try {
    const cust = { name: 'דנה כהן', email: 'dana@example.test', phone: '050-0000001' };
    const v = await payplus(fakeFetch({ results: { status: 'error', code: 'E1', description: `customer email ${cust.email} / phone ${cust.phone} is invalid` } }).f)
      .createPage(keys, 'u', false, { ...pageReq, customer: cust }).catch((e) => e);
    assert.ok(!v.answer.description.includes(cust.email) && !v.answer.description.includes(cust.phone), 'the customer is cut out');
    assert.equal(v.answer.env, 'production');
    const longKeys = { api_key: 'live-api-key-abcdefghijklmnop', secret_key: 'live-secret-qrstuvwxyz012345' };
    const html = `${'x'.repeat(190)} Authorization: {"api_key":"${longKeys.api_key}"} ${longKeys.secret_key.slice(0, 10)}`;
    const f = (async () => new Response(html, { status: 502 })) as unknown as typeof fetch;
    const w = await payplus(f).createPage(longKeys, 'u', true, pageReq).catch((e) => e);
    assert.equal(w.answer.env, 'staging');
    for (const part of [longKeys.api_key, longKeys.api_key.slice(0, 8), longKeys.secret_key.slice(0, 8)]) assert.ok(!w.answer.description.includes(part), `no ${part.length} characters of a key`);
    assert.equal((await payplus(fakeFetch({ results: { status: 'error', description: 'api key not allowed' } }, 403).f).createPage(keys, 'u', false, pageReq).catch((e) => e)).answer.kind, 'keys', 'a key named: keys, not IP');
    for (const l of logs) for (const x of [cust.email, cust.phone, longKeys.api_key, longKeys.api_key.slice(0, 8)]) assert.ok(!l.includes(x));
  } finally { console.warn = warn; }
});

// ---- 2.135: the cart's and the checkout's answers are codes; the page words them in its language ----------------------------

/** the Hebrew the servers wrote before 2.135 — word for word (the answers' `message` and every page must keep it) */
const OLD = {
  cart: { gone: 'המוצר הזה כבר לא זמין באתר.', variant: 'צריך לבחור מידה / צבע.', not_enough: 'אין מספיק במלאי.', max_qty: 'אפשר עד 20 יחידות מכל מוצר.',
    max_lines: 'בסל יש כבר 30 מוצרים שונים.', cart: 'הסל התחלף. נסו שוב.', store: 'החנות לא מוכרת כרגע באתר.', bad_request: 'משהו בבקשה לא תקין. נסו שוב.',
    empty: 'הסל ריק.', rate: 'יותר מדי בקשות. חכו דקה ונסו שוב.' } as Record<string, string>,
  coupon: { not_found: 'הקופון הזה לא קיים.', not_started: 'הקופון עוד לא בתוקף.', ended: 'הקופון כבר לא בתוקף.', used_up: 'הקופון כבר נוצל.',
    min_subtotal: 'הקופון תקף מסכום מינימלי' } as Record<string, string>,
  checkout: { checkout_off: 'החנות לא מקבלת הזמנות באתר כרגע.', payment: 'אי אפשר לשלם באתר כרגע. נסו שוב מאוחר יותר.',
    live_not_yet: 'אי אפשר לשלם באתר כרגע. נסו שוב מאוחר יותר.', live_not_ready: 'אי אפשר לשלם באתר כרגע. נסו שוב מאוחר יותר, או צרו איתנו קשר.',
    details: 'יש פרטים שצריך לתקן.', too_many_open: 'יש כבר כמה הזמנות פתוחות מהמכשיר הזה. סיימו אחת מהן, או חכו רבע שעה.',
    stock: 'חלק מהמוצרים כבר לא במלאי בכמות שבחרתם. עדכנו את הסל.', coupon: 'יש בעיה בקופון.', zero_total: 'הסכום לתשלום הוא 0. צרו איתנו קשר להשלמת ההזמנה.',
    provider: 'לא הצלחנו לפתוח את עמוד התשלום. נסו שוב בעוד רגע.', bot: 'משהו בבקשה לא תקין. רעננו את הדף ונסו שוב.' } as Record<string, string>,
};

test('2.135 — the Hebrew answers are exactly as before: every code of the cart, the coupon and the checkout', () => {
  assert.deepEqual(CART_ERRORS, OLD.cart);
  assert.deepEqual(COUPON_ERRORS, OLD.coupon);
  assert.deepEqual(CHECKOUT_ERRORS, { ...OLD.cart, ...OLD.checkout });
  assert.deepEqual(Object.keys(FIELD_LABELS).sort(), ['apartment', 'city', 'email', 'house', 'method', 'name', 'notes', 'phone', 'street', 'terms']);
  // the cart (api/cart): a code, not_enough with the count left
  for (const [code, words] of Object.entries(OLD.cart)) assert.equal(cartText(heClient, { error: code }), words, code);
  assert.equal(cartText(heClient, { error: 'not_enough', available: 3 }), 'נשארו רק 3 במלאי.');
  assert.equal(cartText(heClient, { error: 'not_enough', available: 0 }), 'המוצר אזל מהמלאי.');
  assert.equal(cartText(heClient, { error: 'not_enough' }), 'אין מספיק במלאי.', 'no count: the code\'s words');
  assert.equal(cartText(heClient, {}), OLD.cart.bad_request, 'no answer of the database');
  assert.equal(cartText(heClient, { error: 'nonsense' }), OLD.cart.bad_request);
  assert.equal(cartText(heClient, { error: 'toString' }), OLD.cart.bad_request, 'an inherited name is not a code');
  // a coupon (api/cart, "coupon"): the cart's codes first, then the coupon's own; min_subtotal with its minimum
  assert.equal(cartCouponText(heClient, { error: 'rate' }), OLD.cart.rate);
  assert.equal(cartCouponText(heClient, { error: 'not_found' }), 'הקופון הזה לא קיים.');
  assert.equal(cartCouponText(heClient, { error: 'min_subtotal', min: 100 }), 'הקופון תקף מסכום מינימלי של 100 ₪.');
  assert.equal(cartCouponText(heClient, { error: 'min_subtotal' }), 'הקופון תקף מסכום מינימלי');
  assert.equal(cartCouponText(heClient, { error: 'nonsense' }), '', 'unknown: no words (the page says "משהו השתבש")');
  assert.equal(couponMessage({ code: '', error: 'ended' }), 'הקופון כבר לא בתוקף.');
  assert.equal(couponMessage(null), '');
  // the checkout (api/checkout): its codes and the cart's; a coupon by its reason
  for (const [code, words] of Object.entries({ ...OLD.cart, ...OLD.checkout })) assert.equal(checkoutText(heClient, { error: code }), words, code);
  assert.equal(checkoutText(heClient, { error: 'coupon', reason: 'used_up' }), 'הקופון כבר נוצל.');
  assert.equal(checkoutText(heClient, { error: 'coupon', reason: 'min_subtotal', min: 50 }), 'הקופון תקף מסכום מינימלי של 50 ₪.');
  assert.equal(checkoutText(heClient, { error: 'coupon', reason: 'nonsense' }), OLD.checkout.coupon, 'an unknown reason: the code\'s words');
  assert.equal(checkoutText(heClient, { error: 'coupon' }), OLD.checkout.coupon);
  assert.equal(checkoutText(heClient, { error: 'nonsense' }), OLD.cart.bad_request);
  assert.equal(checkoutText(heClient, {}), OLD.cart.bad_request);
});

test('2.135 — the same codes in English and Arabic: every one has its words, none in Hebrew, the counts in Latin digits', () => {
  const HEBREW = /[\u0590-\u05FF]/;
  for (const lang of ['en', 'ar'] as const) {
    const t = clientT(lang);
    for (const code of Object.keys(OLD.cart)) { const w = cartText(t, { error: code }); assert.ok(w && !HEBREW.test(w), `${lang} cart ${code}`); }
    for (const code of Object.keys({ ...OLD.cart, ...OLD.checkout })) { const w = checkoutText(t, { error: code }); assert.ok(w && !HEBREW.test(w), `${lang} checkout ${code}`); }
    for (const code of Object.keys(OLD.coupon)) { const w = couponText(t, code); assert.ok(w && !HEBREW.test(w), `${lang} coupon ${code}`); }
    assert.match(cartText(t, { error: 'not_enough', available: 3 }), /\b3\b/);
    assert.match(checkoutText(t, { error: 'coupon', reason: 'min_subtotal', min: 1500 }), /1,500/);
    assert.equal(checkoutText(t, { error: 'nonsense' }), t.checkout.errors.bad_request);
  }
  assert.equal(cartText(clientT('en'), { error: 'not_enough', available: 3 }), 'Only 3 left in stock.');
  assert.equal(cartText(clientT('en'), { error: 'not_enough', available: 0 }), 'This product is out of stock.');
  assert.equal(checkoutText(clientT('en'), { error: 'details' }), 'Some details need to be corrected.');
  assert.equal(clientT('en').cart.link(1), 'Shopping cart, 1 item');
  assert.equal(clientT('en').cart.link(3), 'Shopping cart, 3 items');
  assert.equal(clientT('he').cart.link(1), 'סל הקניות, 1 פריטים', 'Hebrew as before');
  assert.equal(clientT('he').cart.link(0), 'סל הקניות');
  assert.equal(clientT('ar').cart.link(2), 'سلة التسوق، منتجان');
});

test('2.135 — the provider\'s page names the order in the store\'s language; Hebrew as before; no language_code sent', async () => {
  const he = fakeFetch({ results: { status: 'success' }, data: { payment_page_link: 'https://p.test/a', page_request_uid: 'pr-a' } });
  await payplus(he.f).createPage(keys, 'page-uid', true, pageReq);
  const heBody = JSON.parse(String(he.calls[0].init.body));
  assert.equal(heBody.items[0].name, 'הזמנה 1001 — חנות');
  assert.equal('language_code' in heBody, false);
  const en = fakeFetch({ results: { status: 'success' }, data: { payment_page_link: 'https://p.test/b', page_request_uid: 'pr-b' } });
  await payplus(en.f).createPage(keys, 'page-uid', true, { ...pageReq, storeName: 'Shop', lang: 'en' });
  const enBody = JSON.parse(String(en.calls[0].init.body));
  assert.equal(enBody.items[0].name, 'Order 1001 — Shop');
  assert.equal('language_code' in enBody, false, 'PayPlus\'s language is not sent until it is verified');
  assert.equal(enBody.amount, heBody.amount, 'only the words change');
  assert.deepEqual({ ...enBody, items: undefined, customer: undefined }, { ...heBody, items: undefined, customer: undefined });
  const link = fakeFetch({ results: { status: 'success' }, data: { payment_page_link: 'https://p.test/c', page_request_uid: 'pr-c' } });
  await payplus(link.f).createPage(keys, 'page-uid', true, { ...pageReq, itemName: 'X — Y', lang: 'en' });
  assert.equal(JSON.parse(String(link.calls[0].init.body)).items[0].name, 'X — Y', 'a payment link keeps its own label');
});

test('2.135: the store\'s language reaches the provider — the checkout route gives it, startCheckout passes it to createPage', async () => {
  const { readFileSync } = await import('node:fs');
  const route = readFileSync(new URL('../../src/app/site/[host]/api/checkout/route.ts', import.meta.url), 'utf8');
  const lib = readFileSync(new URL('../../src/lib/checkout.ts', import.meta.url), 'utf8');
  // 2.136: the page's language when the form sends one this store's site has, else the store's own (site.defaultLang) — only
  // for the way back (the return address's prefix). 2.136 review: the provider's line stays in the store's own language and
  // name, even when bought on /en (never `lang` of the page, never the translated store.name)
  assert.match(route, /const pageLang = isLang\(body\.lang\) && langs\.includes\(body\.lang\) \? body\.lang : site\.defaultLang;/);
  assert.match(route, /startCheckout\(\{[\s\S]*?storeName: site\.ownName,[\s\S]*?\blang: site\.defaultLang,\s*prefix: prefixOf\(pageLang, site\.defaultLang\)/);
  assert.doesNotMatch(route, /store\.name|\blang: pageLang|\blang,/, 'the page\'s language / name never reaches the provider\'s line');
  assert.match(lib, /provider\.createPage\([\s\S]*?lang:\s*o\.lang,[\s\S]*?\}\);/);
});

test('2.135: a coupon\'s minimum says its currency in every language', () => {
  for (const lang of ['he', 'en', 'ar'] as const) assert.match(clientT(lang).coupon.minSubtotal(100), /₪/, lang);
});
