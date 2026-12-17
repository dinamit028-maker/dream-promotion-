/**
 * 2.139 QA: startCheckout end to end (with the data layer stubbed, the pretend provider) — the order's language is recorded only when
 * the route asks for it (orderLang), always before the provider's page, and a refusal or a failure of sf_order_lang never stops
 * the payment. Fictitious data only.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { data, DataError } from '../../src/lib/data';
import { startCheckout } from '../../src/lib/checkout';
import { sealKeys } from '../../src/lib/seal';

const STORE = '00000000-0000-4000-8000-0000000000a1', ORDER = '00000000-0000-4000-8000-0000000000b1';
const SEAL = 'test-payment-seal-key-0123456789abcdef';

async function run(orderLang: 'en' | 'ar' | undefined, lang: () => Promise<any>) {
  const old = { ...data } as Record<string, unknown>;
  const env = { PAYMENT_MOCK: process.env.PAYMENT_MOCK, VERCEL: process.env.VERCEL, PAYMENT_SEAL_KEY: process.env.PAYMENT_SEAL_KEY };
  Object.assign(process.env, { PAYMENT_MOCK: '1', PAYMENT_SEAL_KEY: SEAL });
  delete process.env.VERCEL;
  const order: string[] = [];
  const warn = console.warn;
  const warns: unknown[][] = [];
  console.warn = (...a: unknown[]) => { warns.push(a); };
  const d = data as unknown as Record<string, unknown>;
  d.checkoutStart = async () => { order.push('start'); return { ok: true, order: { id: ORDER, number: 5, total: 80, currency: 'ILS', name: 'Dana', email: 'dana@example.test', phone: '050-0000001', expires_at: '', lines: [], shipping: 0, discount: 0 },
    account: { provider: 'mock', mode: 'test', page_uid: 'x', sealed: sealKeys({ api_key: 'a', secret_key: 's' }, SEAL) } }; };
  d.orderLang = async (...a: unknown[]) => { order.push(`lang:${a[2]}`); return lang(); };
  d.orderPage = async () => { order.push('page'); return null; };
  d.orderFailed = async () => { order.push('failed'); return null; };
  try {
    const r = await startCheckout({ storeId: STORE, storeName: 'Clay', preview: false, origin: 'https://shop.example.test', cart: 'c'.repeat(43), customer: {}, shopper: 'k', orderLang });
    return { r, order, warns };
  } finally {
    console.warn = warn;
    Object.assign(data, old);
    for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

test('2.139 QA: orderLang given — sf_order_lang runs once, between the order and the provider\'s page', async () => {
  const { r, order } = await run('en', async () => ({ ok: true, lang: 'en', changed: true }));
  assert.equal(r.ok, true);
  assert.deepEqual(order, ['start', 'lang:en', 'page']);
});

test('2.139 QA: orderLang not given (a store with one language, or the owner\'s preview of an off language) — sf_order_lang is never called', async () => {
  const { r, order } = await run(undefined, async () => { throw new Error('must not be called'); });
  assert.equal(r.ok, true);
  assert.deepEqual(order, ['start', 'page']);
});

test('2.139 QA: sf_order_lang fails (a refusal, a thrown error, a REST 500) — the payment page is still made, nothing sensitive in the log', async () => {
  for (const lang of [async () => ({ ok: false, error: 'state' }), async () => { throw new DataError('sf_order_lang: 500'); }, async () => { throw new Error('dana@example.test 050-0000001'); }, async () => null]) {
    const { r, order, warns } = await run('ar', lang as () => Promise<any>);
    assert.equal(r.ok, true, 'payment goes on');
    assert.ok(r.url?.includes('/pay-mock/'));
    assert.deepEqual(order, ['start', 'lang:ar', 'page'], 'the order is not failed');
    assert.ok(!JSON.stringify(warns).includes('dana@') && !JSON.stringify(warns).includes(ORDER), 'log: the code only');
  }
});
