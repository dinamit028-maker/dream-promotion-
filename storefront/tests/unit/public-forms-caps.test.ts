/**
 * 2.155.0 — the store's public forms (api/lead, api/order-request, api/account/code) with a fake database, a fake dashboard
 * call and a stand-in for Vercel BotID: a bot gets the visible "reload the page" error and nothing is recorded or sent. A
 * real lead is ALWAYS recorded and the dashboard always told — the store's hourly cap lives in the dashboard's routing
 * (routeSiteRequest), where over it only the WhatsApp / push / email are skipped (tests/site-leads.test.ts there).
 * All fictitious data (example.test).
 */
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import path from 'node:path';

const SRC = path.resolve(__dirname, '../../src');
const STORE = 'aaaaaaaa-0000-4000-8000-0000000000b2';
const calls = { lead: [] as any[], notify: [] as any[], order: [] as any[], code: [] as any[], keys: [] as string[] };
const fake = { bot: false, capped: '' as string, rateThrows: false };
type Post = (req: Request, ctx: { params: Promise<{ host: string }> }) => Promise<Response>;
let lead: Post, orderReq: Post, code: Post;

before(async () => {
  const M: any = Module;
  const real = M._load;
  M._load = function (request: string, parent: any, ...rest: any[]) {
    let file = '';
    try { file = M._resolveFilename(request, parent); } catch { /* a package */ }
    const is = (p: string) => file === path.join(SRC, p) || file === path.join(SRC, p.replace(/\.ts$/, '/index.ts'));
    if (request === 'next/headers') return { cookies: async () => ({ get: () => undefined }) };
    if (request === 'next/server') {
      const actual = real.call(this, request, parent, ...rest);
      return { ...actual, after: (fn: () => unknown) => { void fn(); } };
    }
    if (is('lib/data.ts')) return { data: {
      rateHit: async (key: string) => {
        calls.keys.push(key);
        if (fake.rateThrows) throw new Error('db down');
        return !(fake.capped && key.startsWith(fake.capped));
      },
      leadRequest: async (...a: any[]) => { calls.lead.push(a); return { ok: true, already: false }; },
      orderRequestByNumber: async (...a: any[]) => { calls.order.push(a); return { ok: true, kind: a[3] }; },
      accountCode: async (...a: any[]) => { calls.code.push(a); return { ok: true, request: 'req-1' }; },
    } };
    if (is('lib/dashboard.ts')) return { notifyLead: async (...a: any[]) => { calls.notify.push(a); return true; }, sendAccountCode: async () => true };
    if (is('lib/site.ts')) return { getSite: async () => ({ live: true, storeId: STORE, preview: false, store: { id: STORE, name: 'x', theme: {} } }), hostOf: (h: string) => h };
    if (is('lib/bot.ts')) return { isBot: async () => fake.bot };
    return real.call(this, request, parent, ...rest);
  };
  lead = (await import('../../src/app/site/[host]/api/lead/route')).POST;
  orderReq = (await import('../../src/app/site/[host]/api/order-request/route')).POST;
  code = (await import('../../src/app/site/[host]/api/account/code/route')).POST;
});
beforeEach(() => {
  calls.lead = []; calls.notify = []; calls.order = []; calls.code = []; calls.keys = [];
  fake.bot = false; fake.capped = ''; fake.rateThrows = false;
});

const send = (route: Post, url: string, body: unknown) => route(new Request(`https://shop.example.test${url}`, { method: 'POST', body: JSON.stringify(body),
  headers: { host: 'shop.example.test', origin: 'https://shop.example.test', 'content-type': 'application/json', 'x-forwarded-for': '192.0.2.44' } }),
  { params: Promise.resolve({ host: 'shop.example.test' }) });
const aLead = () => ({ kind: 'contact', request: 'bbbbbbbb-0000-4000-8000-000000000001', name: 'קונה לדוגמה', phone: '050-0000000', notes: 'שאלה' });
const anOrderRequest = () => ({ kind: 'cancel', number: '1001', email: 'shopper@example.test', note: '' });

test('lead: a real request is recorded and the dashboard is told; no store-wide refusal here', async () => {
  const r = await send(lead, '/api/lead', aLead());
  assert.equal(r.status, 200); assert.equal((await r.json()).ok, true);
  assert.equal(calls.lead.length, 1); assert.equal(calls.notify.length, 1);
  assert.ok(!calls.keys.some((k) => k.startsWith('lead-biz:')), 'the cap is the dashboard\'s, counted once per recorded request');
});

test('lead: a bot gets the honeypot\'s visible "reload" answer — nothing recorded, nothing sent', async () => {
  const honeypot = await (await send(lead, '/api/lead', { ...aLead(), website: 'x' })).json();
  assert.equal(honeypot.error, 'bot'); assert.match(honeypot.message, /רעננו/);
  fake.bot = true;
  const r = await send(lead, '/api/lead', aLead());
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), honeypot, 'the very same answer');
  assert.equal(calls.lead.length, 0); assert.equal(calls.notify.length, 0);
});

test('lead: a flood is still recorded — a lead is never lost to a cap (the counter is never asked here, so it cannot refuse)', async () => {
  fake.capped = 'lead-biz:'; fake.rateThrows = false;
  for (let n = 0; n < 3; n += 1) assert.equal((await send(lead, '/api/lead', { ...aLead(), request: `bbbbbbbb-0000-4000-8000-00000000000${n + 2}` })).status, 200);
  assert.equal(calls.lead.length, 3);
});

test('order-request: a bot gets the honeypot\'s answer, nothing recorded; no store-wide cap (a wrong number must never use up the real buyers\' requests)', async () => {
  assert.equal((await send(orderReq, '/api/order-request', anOrderRequest())).status, 200);
  assert.equal(calls.order.length, 1);
  assert.ok(!calls.keys.some((k: string) => k.startsWith('order-req-biz:')));
  const honeypot = await (await send(orderReq, '/api/order-request', { ...anOrderRequest(), website: 'x' })).json();
  fake.bot = true;
  assert.deepEqual(await (await send(orderReq, '/api/order-request', anOrderRequest())).json(), honeypot);
  assert.equal(calls.order.length, 1);
  fake.bot = false;
});

test('account code: a bot gets the visible "reload" error, before any lookup — no code made or sent', async () => {
  fake.bot = true;
  const r = await send(code, '/api/account/code', { email: 'shopper@example.test' });
  assert.equal(r.status, 403); assert.deepEqual(await r.json(), { ok: false, error: 'reload' });
  assert.equal(calls.code.length, 0);
  fake.bot = false;
  const ok = await send(code, '/api/account/code', { email: 'shopper@example.test' });
  assert.equal(ok.status, 200); assert.deepEqual(await ok.json(), { ok: true });
  assert.equal(calls.code.length, 1);
});
