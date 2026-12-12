/**
 * Site import (2.127.0) — reading a public site safely (safeFetchPublic + SiteFetcher), with a stand-in DNS and transport (no network):
 * https only, port 443, no credentials, no IP literal, every resolved address public (169.254.169.254, ::ffff:127.0.0.1 — also in
 * hex), redirects re-checked (≤ 3), the deadline covers the body, size caps, DNS pinning; politeness (≥ 400ms per host),
 * Retry-After, a JSON endpoint that answers HTML, pictures sniffed (GIF too); the fixtures mode.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { BlockedUrlError, pinnedLookup, publicAddress, safeFetchPublic, type PublicFetchDeps } from '../src/lib/server/safe-fetch';
import { FetchProblem, RetryLater, SiteFetcher, CapReached, resetPoliteness, retryAfterSeconds, sniffImport, userAgent } from '../src/lib/server/site-import/fetch';
import { API_BLOCKED } from '../src/features/site-import/detect';

const PUBLIC = [{ address: '93.184.216.34', family: 4 }];
const dns = (map: Record<string, { address: string; family: number }[]>) => async (h: string) => map[h] ?? [];
const deps = (map: Record<string, { address: string; family: number }[]>, request: NonNullable<PublicFetchDeps['request']>): PublicFetchDeps => ({ lookup: dns(map), request });
const ok = (body: string, headers: Record<string, string> = { 'content-type': 'application/json' }, status = 200) => async () => new Response(body, { status, headers });
const opts = { maxBytes: 1000, timeoutMs: 500 };
const blocked = async (p: Promise<unknown>, re: RegExp) => { await assert.rejects(p, (e: any) => e instanceof BlockedUrlError && re.test(e.message)); };

beforeEach(() => { resetPoliteness(); delete process.env.SITE_IMPORT_FIXTURES; });

test('only https on 443, a name (never an IP), no credentials, no internal names', async () => {
  const d = deps({ 'shop.example-shop.test': PUBLIC }, ok('[]'));
  await blocked(safeFetchPublic('http://shop.example-shop.test/', opts, d), /only https/);
  await blocked(safeFetchPublic('https://shop.example-shop.test:8443/', opts, d), /port/);
  await blocked(safeFetchPublic('https://u:p@shop.example-shop.test/', opts, d), /credentials/);
  await blocked(safeFetchPublic('https://169.254.169.254/latest/meta-data/', opts, d), /ip addresses/);
  await blocked(safeFetchPublic('https://[::1]/', opts, d), /ip addresses/);
  await blocked(safeFetchPublic('https://localhost/', opts, d), /internal/);
  await blocked(safeFetchPublic('https://nowhere.example-shop.test/', opts, d), /cannot resolve/);
  const r = await safeFetchPublic('https://shop.example-shop.test/x', opts, d);
  assert.equal(r.status, 200);
  assert.equal(new TextDecoder().decode(r.bytes), '[]');
});

test('every address the name resolves to must be public — metadata, loopback, private, IPv4-mapped IPv6 (also in hex)', async () => {
  for (const address of ['169.254.169.254', '127.0.0.1', '10.0.0.8', '192.168.1.1', '172.20.0.1', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe']) {
    const family = address.includes(':') ? 6 : 4;
    await blocked(safeFetchPublic('https://evil.example-shop.test/', opts, deps({ 'evil.example-shop.test': [PUBLIC[0], { address, family }] }, ok('[]'))), /private/);
    assert.equal(publicAddress(address), false, address);
  }
  assert.equal(publicAddress('93.184.216.34'), true);
  assert.equal(publicAddress('2606:2800:220:1::1'), true);
});

test('redirects: followed by hand, each hop checked again (a redirect into the metadata service is refused); at most 3', async () => {
  let n = 0;
  const hop = async (u: URL) => {
    n++;
    if (u.pathname === '/to-meta') return new Response(null, { status: 302, headers: { location: 'https://meta.example-shop.test/latest' } });
    if (u.pathname === '/to-ip') return new Response(null, { status: 301, headers: { location: 'https://169.254.169.254/' } });
    if (u.pathname.startsWith('/loop')) return new Response(null, { status: 302, headers: { location: `/loop${n}` } });
    if (u.pathname === '/moved') return new Response(null, { status: 301, headers: { location: '/final' } });
    return new Response('{"ok":1}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const d = deps({ 'shop.example-shop.test': PUBLIC, 'meta.example-shop.test': [{ address: '169.254.169.254', family: 4 }] }, hop);
  await blocked(safeFetchPublic('https://shop.example-shop.test/to-meta', opts, d), /private/);
  await blocked(safeFetchPublic('https://shop.example-shop.test/to-ip', opts, d), /ip addresses/);
  n = 0;
  await blocked(safeFetchPublic('https://shop.example-shop.test/loop', opts, d), /too many redirects/);
  assert.equal(n, 4, 'the first request and 3 redirects');
  const r = await safeFetchPublic('https://shop.example-shop.test/moved', opts, d);
  assert.equal(r.url, 'https://shop.example-shop.test/final');
});

test('the deadline covers the body: headers at once, a body that drips forever → timeout; size caps', async () => {
  const drip = async (_u: URL, init: { signal: AbortSignal }) => new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode('[')); },
    pull() { return new Promise((r) => setTimeout(r, 10_000)); },
    cancel() {},
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  const t0 = Date.now();
  await blocked(safeFetchPublic('https://shop.example-shop.test/', { maxBytes: 1000, timeoutMs: 150 }, deps({ 'shop.example-shop.test': PUBLIC }, drip)), /timeout/);
  assert.ok(Date.now() - t0 < 2000, 'cut at the deadline, not when the body ends');
  await blocked(safeFetchPublic('https://shop.example-shop.test/', { maxBytes: 10, timeoutMs: 500 }, deps({ 'shop.example-shop.test': PUBLIC }, ok('x'.repeat(11), { 'content-type': 'text/plain' }))), /too large/);
  await blocked(safeFetchPublic('https://shop.example-shop.test/', { maxBytes: 10, timeoutMs: 500 }, deps({ 'shop.example-shop.test': PUBLIC }, ok('x', { 'content-length': '99999' }))), /too large/);
});

test('DNS pinning: the connection asks the pinned lookup — the checked addresses, for that host only; no cookies or auth sent', async () => {
  const look = pinnedLookup('shop.example-shop.test', [{ address: '93.184.216.34', family: 4 }, { address: '2606:2800:220:1::1', family: 6 }]);
  const one = await new Promise<any[]>((r) => look('shop.example-shop.test', {}, (...a: any[]) => r(a)));
  assert.deepEqual(one, [null, '93.184.216.34', 4]);
  const all = await new Promise<any[]>((r) => look('shop.example-shop.test', { all: true }, (...a: any[]) => r(a)));
  assert.equal(all[1].length, 2);
  const six = await new Promise<any[]>((r) => look('shop.example-shop.test', { family: 6 }, (...a: any[]) => r(a)));
  assert.deepEqual(six, [null, '2606:2800:220:1::1', 6]);
  const other = await new Promise<any[]>((r) => look('rebind.example-shop.test', {}, (...a: any[]) => r(a)));
  assert.equal(other[0].code, 'ENOTFOUND');
  let seen: any = null;
  await safeFetchPublic('https://shop.example-shop.test/', { ...opts, headers: { cookie: 'x', Authorization: 'y', 'user-agent': 'ua' } },
    deps({ 'shop.example-shop.test': PUBLIC }, async (_u, init) => { seen = init; return new Response('[]'); }));
  assert.deepEqual(seen.headers, { 'user-agent': 'ua' });
  assert.deepEqual(seen.pinned, PUBLIC, 'the transport gets the checked addresses');
});

test('the fetcher: one at a time per host, ≥ 400ms apart; Retry-After; HTML where JSON was asked; pictures sniffed; caps', async () => {
  const waits: number[] = [];
  const budget = { requests: 0, bytes: 0 };
  const f = new SiteFetcher({ appOrigin: 'https://app.test', budget, gapMs: 400, sleep: async (ms) => { waits.push(ms); }, deps: deps({ 'shop.example-shop.test': PUBLIC }, ok('[1]')) });
  await Promise.all([f.json('https://shop.example-shop.test/a'), f.json('https://shop.example-shop.test/b'), f.json('https://shop.example-shop.test/c')]);
  assert.equal(waits.length, 2, 'the 2nd and 3rd waited');
  assert.ok(waits.every((w) => w > 300 && w <= 400));
  assert.equal(budget.requests, 3);
  assert.equal(budget.bytes, 9);
  const slow = new SiteFetcher({ appOrigin: '', budget: { requests: 0, bytes: 0 }, gapMs: 0, deps: deps({ 'shop.example-shop.test': PUBLIC }, ok('', { 'retry-after': '120' }, 429)) });
  await assert.rejects(slow.json('https://shop.example-shop.test/'), (e: any) => e instanceof RetryLater && e.seconds === 120);
  assert.equal(retryAfterSeconds('99999'), 600, 'at most 10 minutes');
  assert.equal(retryAfterSeconds(null), 60);
  assert.equal(retryAfterSeconds(new Date(Date.now() + 30_000).toUTCString()), 30);
  const html = new SiteFetcher({ appOrigin: '', budget: { requests: 0, bytes: 0 }, gapMs: 0, deps: deps({ 'shop.example-shop.test': PUBLIC }, ok('<html>login</html>', { 'content-type': 'text/html' })) });
  await assert.rejects(html.json('https://shop.example-shop.test/wp-json/x'), (e: any) => e instanceof FetchProblem && e.message === API_BLOCKED);
  const missing = new SiteFetcher({ appOrigin: '', budget: { requests: 0, bytes: 0 }, gapMs: 0, deps: deps({ 'shop.example-shop.test': PUBLIC }, ok('', {}, 404)) });
  assert.deepEqual(await missing.json('https://shop.example-shop.test/pages.json'), { status: 404, body: null });
  const notImg = new SiteFetcher({ appOrigin: '', budget: { requests: 0, bytes: 0 }, gapMs: 0, deps: deps({ 'shop.example-shop.test': PUBLIC }, ok('<svg/>', { 'content-type': 'image/jpeg' })) });
  await assert.rejects(notImg.image('https://shop.example-shop.test/a.jpg'), /אינו תמונה/);
  assert.equal(sniffImport(new TextEncoder().encode('GIF89a....')), 'image/gif');
  assert.equal(sniffImport(new Uint8Array([0xff, 0xd8, 0xff, 0])), 'image/jpeg');
  assert.equal(sniffImport(new TextEncoder().encode('<svg>')), null);
  const capped = new SiteFetcher({ appOrigin: '', budget: { requests: 20_000, bytes: 0 }, gapMs: 0, deps: deps({}, ok('')) });
  await assert.rejects(capped.json('https://shop.example-shop.test/'), CapReached);
  assert.equal(userAgent('https://app.test'), 'Mozilla/5.0 (compatible; DreamSiteImport/1.0; +https://app.test)');
});

test('the fixtures mode: synthetic files, drawn pictures, 404 for anything else — never on Vercel', async () => {
  process.env.SITE_IMPORT_FIXTURES = path.join(__dirname, 'fixtures/site-import');
  const f = new SiteFetcher({ appOrigin: '', budget: { requests: 0, bytes: 0 }, deps: { lookup: async () => { throw new Error('no network in fixtures mode'); } } });
  const r = await f.json('https://woo.example-shop.test/wp-json/wc/store/v1/products?per_page=1');
  assert.equal((r.body as any[])[0].id, 201);
  assert.equal((await f.json('https://woo.example-shop.test/meta.json')).status, 404);
  const img = await f.image('https://woo.example-shop.test/wp-content/uploads/2026/05/soap-1.jpg');
  assert.equal(img.type, 'image/png');
  process.env.VERCEL = '1';
  try {
    const live = new SiteFetcher({ appOrigin: '', budget: { requests: 0, bytes: 0 }, gapMs: 0, deps: { lookup: async () => [], request: ok('') } });
    await assert.rejects(live.json('https://woo.example-shop.test/wp-json/wc/store/v1/products?per_page=1'), /cannot resolve/, 'on Vercel the fixtures are ignored');
  } finally { delete process.env.VERCEL; }
});
