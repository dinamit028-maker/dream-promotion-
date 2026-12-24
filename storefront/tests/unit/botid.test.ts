/**
 * 2.155.0 — Vercel BotID in the storefront: off unless VERCEL=1 and BOTID=1 (no request, no block — the unit and browser tests
 * run without the network); the protected paths are the addresses the browser calls on the store's own host; the CSP lets
 * BotID's script (started by the page's own nonce script — 'strict-dynamic') and its same-origin requests in, and stays
 * strict otherwise; the proxy never takes BotID's address for a store's page.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { BOTID_TIMEOUT_MS, botidOn, isBot } from '../../src/lib/bot';
import { FORM_TIMEOUT_MS, postJson } from '../../src/components/cart-client';
import { BOTID_PREFIX, BOTID_PROTECT } from '../../src/lib/botid-paths';
import { buildCsp } from '../../src/lib/csp';

const SRC = path.resolve(__dirname, '../../src');
const read = (p: string) => fs.readFileSync(path.join(SRC, p), 'utf8');

test('off unless VERCEL=1 and BOTID=1; a failed or slow check lets the request through', async () => {
  let asked = 0;
  const bot = async () => { asked += 1; return { isBot: true }; };
  const on = { VERCEL: '1', BOTID: '1' };
  assert.equal(await isBot({ env: {}, check: bot }), false);
  assert.equal(await isBot({ env: { VERCEL: '1' }, check: bot }), false, 'on Vercel but not switched on');
  assert.equal(await isBot({ env: { BOTID: '1' }, check: bot }), false, 'switched on but not on Vercel');
  assert.equal(asked, 0);
  assert.equal(botidOn(on), true);
  assert.equal(await isBot({ env: on, check: bot }), true);
  const err = console.error; const logged: string[] = []; console.error = (m: string) => { logged.push(m); };
  try {
    assert.equal(await isBot({ env: on, check: async () => { throw new Error('no OIDC'); } }), false);
    assert.equal(await isBot({ env: on, check: () => new Promise(() => {}), timeoutMs: 30 }), false, 'a check that never answers');
    assert.ok(logged.includes('[botid] timeout'));
  } finally { console.error = err; }
  assert.equal(BOTID_TIMEOUT_MS, 2000);
  assert.equal(await isBot(), false, 'this process is not switched on');
});

test('the build: BotID\'s browser part and withBotId only with VERCEL=1 and BOTID=1', () => {
  const cfg = fs.readFileSync(path.resolve(__dirname, '../../next.config.ts'), 'utf8');
  assert.match(cfg, /process\.env\.VERCEL === '1' && process\.env\.BOTID === '1'/);
  assert.match(cfg, /BOTID_ON \? withBotId\(config\) : config/);
});

test('the forms give up after 15 s ("reload the page") instead of spinning', async () => {
  assert.equal(FORM_TIMEOUT_MS, 15_000);
  for (const f of ['components/LeadForm.tsx', 'components/OrderRequest.tsx', 'components/AccountLogin.tsx']) {
    assert.match(read(f), /timeoutMs: FORM_TIMEOUT_MS/, f);
  }
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((_u: unknown, init: RequestInit) => new Promise((_ok, no) => {
    init.signal?.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError')));
  })) as typeof fetch;
  try {
    const r = await postJson('/api/lead', {}, { timeoutMs: 20 });
    assert.equal(r.ok, false); assert.equal(r.error, 'net_slow');
  } finally { globalThis.fetch = realFetch; }
});

test('the package itself answers "human" outside production, without the network', async () => {
  const { checkBotId } = await import('botid/server');
  const warn = console.warn; console.warn = () => {};
  try { assert.equal((await checkBotId()).isBot, false); } finally { console.warn = warn; }
});

test('the protected paths are the ones the forms call (the store\'s host, not /site/<host>/…)', () => {
  const match = (pattern: string, p: string) => new RegExp(`^${pattern.replace(/[.?+^$[\]\\(){}|-]/g, '\\$&').split('*').join('.*')}$`).test(p);
  const hit = (p: string) => BOTID_PROTECT.some((x) => x.method === 'POST' && match(x.path, p));
  for (const [file, url] of [['components/LeadForm.tsx', '/api/lead'], ['components/OrderRequest.tsx', '/api/order-request'], ['components/AccountLogin.tsx', '/api/account/code']]) {
    assert.ok(read(file).includes(`postJson('${url}'`), `${file} posts to ${url}`);
    assert.ok(hit(url), url);
    assert.ok(!hit(`/site/shop.example.test${url}`), 'never the rewritten address');
  }
  assert.ok(!hit('/api/cart') && !hit('/api/checkout'), 'only the forms');
  assert.ok(!hit('/api/account'), 'signing in with the code and signing out are not protected');
  assert.match(read('instrumentation-client.ts'), /process\.env\.NEXT_PUBLIC_BOTID === '1'/, 'only in a build made on Vercel');
});

test('the CSP lets BotID in and stays strict: nonce + strict-dynamic, same-origin connections, no eval in production', () => {
  const csp = buildCsp('TESTNONCE');
  const dir = (n: string) => csp.split('; ').find((d) => d.startsWith(`${n} `)) ?? '';
  assert.equal(dir('script-src'), "script-src 'self' 'nonce-TESTNONCE' 'strict-dynamic'");
  assert.ok(!csp.includes('unsafe-eval') && !csp.includes('unsafe-inline'));
  assert.match(dir('connect-src'), /^connect-src 'self' /);
  assert.equal(dir('frame-ancestors'), "frame-ancestors 'none'");
});

test('the proxy leaves BotID\'s address alone (never rewritten to a store\'s page)', () => {
  const proxy = read('proxy.ts');
  const m = proxy.match(/matcher: \['(.*)'\]/);
  assert.ok(m);
  const re = new RegExp(`^${m![1]}$`);
  assert.ok(!re.test(`/${BOTID_PREFIX}/2d206a39-8ed7-437e-a3be-862e0f06eea3/a-4-a/c.js`));
  assert.ok(re.test('/api/lead') && re.test('/products/x'), 'every store page still goes through it');
  const pkg = fs.readFileSync(path.resolve(__dirname, '../../node_modules/botid/dist/client/core/index.mjs'), 'utf8');
  assert.ok(pkg.includes(`/${BOTID_PREFIX}/`), 'the prefix is the package\'s');
});
