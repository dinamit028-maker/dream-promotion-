/**
 * 2.128 (migration 20261214007700): every order is verified on the terminal it was made on — never on the one the store uses now.
 * A test order made before the store switched to its production terminal is still asked about on PayPlus's TEST address with the
 * test keys; a real one on the production address with the production keys. A provider's notice is checked with the keys of the
 * order it names. Before the migration (no sf_order_account) the store's current terminal, as before. The database and PayPlus are
 * stand-ins here (the real SQL: dream-promotion/tests/sql/external-invoices.check.sql; the whole path: tests/e2e).
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { confirmOrder, CHECKOUT_ERRORS, noticeAccount } from '../../src/lib/checkout';
import { data, DataError, missingFunction } from '../../src/lib/data';
import { payplus } from '../../src/lib/pay/payplus';
import { sealKeys } from '../../src/lib/seal';
import type { PaymentAccount } from '../../src/lib/types';

const SEAL = 'storefront-test-seal-key-0123456789abcdef';
const STORE = '11111111-0000-4000-8000-000000000001';
const ORDER = '22222222-0000-4000-8000-000000000002';
const TEST_KEYS = { api_key: 'test-api-0001', secret_key: 'test-secret-0001' };
const LIVE_KEYS = { api_key: 'live-api-0002', secret_key: 'live-secret-0002' };
const acc = (mode: 'test' | 'live', keys: typeof TEST_KEYS): PaymentAccount => ({ provider: 'payplus', mode, sealed: sealKeys(keys, SEAL), page_uid: `${mode}-page` });

const saved = { ...data };
const savedFetch = globalThis.fetch;
let asked: { url: string; headers: Record<string, string> }[] = [];
let calls: string[] = [];
beforeEach(() => {
  process.env.PAYMENT_SEAL_KEY = SEAL;
  asked = []; calls = [];
  (globalThis as any).fetch = async (url: string, init: any) => {
    asked.push({ url: String(url), headers: init?.headers ?? {} });
    if (String(url).includes('/PaymentPages/ipn')) {
      return new Response(JSON.stringify({ data: { status_code: '000', transaction_uid: 'txn-777', amount: 66, currency_code: 'ILS', more_info: ORDER } }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  };
  Object.assign(data, {
    paymentEvent: async () => { calls.push('paymentEvent'); return true; },
    orderPaid: async (_s: string, _o: string, _p: string, txn: string) => { calls.push(`orderPaid:${txn}`); return { result: 'ok', status: 'paid' }; },
    orderFailed: async () => ({ result: 'ok', status: 'failed' }),
    paymentAccount: async () => { calls.push('paymentAccount'); return acc('live', LIVE_KEYS); },
  });
});
afterEach(() => { Object.assign(data, saved); (globalThis as any).fetch = savedFetch; });

const pending = { id: ORDER, status: 'pending' as const, provider: 'payplus' as const, page: 'pp-1' };

test('a test order made before the store switched to its production terminal: asked on the TEST address, with the test keys', async () => {
  data.orderAccount = async (store, order) => { calls.push(`orderAccount:${store}:${order}`); return acc('test', TEST_KEYS); };
  await confirmOrder(STORE, pending, 'return');
  assert.ok(calls.includes(`orderAccount:${STORE}:${ORDER}`), 'the order\'s own terminal');
  assert.ok(!calls.includes('paymentAccount'), 'never the store\'s current one');
  const ipn = asked.find((a) => a.url.includes('/PaymentPages/ipn'))!;
  assert.match(ipn.url, /^https:\/\/restapidev\.payplus\.co\.il\//);
  assert.equal(ipn.headers['api-key'], TEST_KEYS.api_key);
  assert.ok(calls.includes('orderPaid:txn-777'), 'the payment company\'s transaction id is what is recorded (provider_txn)');
});

test('a real order on the store\'s production terminal: asked on PayPlus\'s production address, with the production keys', async () => {
  data.orderAccount = async () => acc('live', LIVE_KEYS);
  await confirmOrder(STORE, pending, 'callback');
  const ipn = asked.find((a) => a.url.includes('/PaymentPages/ipn'))!;
  assert.match(ipn.url, /^https:\/\/restapi\.payplus\.co\.il\//);
  assert.equal(ipn.headers['secret-key'], LIVE_KEYS.secret_key);
});

test('no terminal for the order any more (removed): nothing is asked, nothing changes', async () => {
  data.orderAccount = async () => null;
  assert.equal(await confirmOrder(STORE, pending, 'poll'), 'pending');
  assert.equal(asked.length, 0);
  assert.ok(!calls.some((c) => c.startsWith('orderPaid')));
});

test('a notice is checked with the keys of the order it names; one that names no order of ours — the store\'s current terminal', async () => {
  const p = payplus(async () => new Response('{}'));
  data.orderAccount = async (_s, order) => { calls.push(`orderAccount:${order}`); return acc('test', TEST_KEYS); };
  const body = JSON.stringify({ transaction: { payment_page_request_uid: 'pp-1', more_info: ORDER } });
  const a = await noticeAccount(STORE, p, body);
  assert.equal(a?.mode, 'test');
  assert.deepEqual(calls, [`orderAccount:${ORDER}`]);
  // the signature is then checked with THAT terminal's secret: the test terminal's signs, the production one's does not
  const { createHmac } = await import('node:crypto');
  const h = (secret: string) => new Headers({ 'user-agent': 'PayPlus', hash: createHmac('sha256', secret).update(body).digest('base64') });
  assert.equal(p.readNotice(TEST_KEYS, body, h(TEST_KEYS.secret_key)).signature, true);
  assert.equal(p.readNotice(TEST_KEYS, body, h(LIVE_KEYS.secret_key)).signature, false, 'another terminal\'s signature is refused');
  calls = [];
  const none = await noticeAccount(STORE, p, JSON.stringify({ transaction: { more_info: 'check-xyz' } }));
  assert.equal(none?.mode, 'live');
  assert.deepEqual(calls, ['paymentAccount']);
});

test('before the migration: sf_order_account is missing → the store\'s current terminal (as before); a real failure is not hidden', () => {
  assert.equal(missingFunction(new DataError('sf_order_account: 404')), true, 'PostgREST: no such function');
  assert.equal(missingFunction({ code: '42883', message: 'function public.sf_order_account(uuid, uuid) does not exist' }), true);
  assert.equal(missingFunction(new DataError('sf_order_account: 500')), false);
  assert.equal(missingFunction(new DataError('sf_order_account: 401')), false);
  assert.equal(missingFunction(new Error('timeout')), false);
});

test('the shopper reads "live_not_ready" in Hebrew — never a word of the platform', () => {
  assert.match(CHECKOUT_ERRORS.live_not_ready, /אי אפשר לשלם באתר כרגע/);
  assert.doesNotMatch(CHECKOUT_ERRORS.live_not_ready, /dream/i);
});

test('"בדיקת חיבור" of the production terminal: its own keys, a page on the production address, verified only by them', async () => {
  const { checkTerminal } = await import('../../src/lib/paylinks');
  const made: { test: boolean; keys: unknown }[] = [];
  const verified: string[] = [];
  const deps: any = {
    data: {
      paylinkAccount: async () => { throw new Error('the test terminal is not asked'); },
      paylinkVerified: async () => { throw new Error('the test terminal is not marked'); },
      liveAccount: async (b: string) => ({ ...acc('live', LIVE_KEYS), business_name: `biz ${b.slice(0, 4)}` }),
      liveVerified: async (b: string, sealed: string) => { verified.push(`${b}:${sealed.slice(0, 3)}`); return true; },
    },
    provider: () => ({ id: 'payplus', async createPage(k: unknown, _u: string, t: boolean) { made.push({ test: t, keys: k }); return { url: 'https://x', page: 'p' }; } }),
    open: (s: string) => (s.startsWith('v1.') ? LIVE_KEYS : null),
    paid: () => undefined,
  };
  assert.deepEqual(await checkTerminal(STORE, 'https://shop.test', deps, 'live'), { ok: true });
  assert.deepEqual(made, [{ test: false, keys: LIVE_KEYS }], 'the production address (test = false), the production keys');
  assert.deepEqual(verified, [`${STORE}:v1.`]);
  // a storefront that has no production functions in its deps: nothing is checked
  assert.deepEqual(await checkTerminal(STORE, 'https://shop.test', { ...deps, data: { ...deps.data, liveAccount: undefined } }, 'live'), { ok: false, error: 'no_terminal' });
});
