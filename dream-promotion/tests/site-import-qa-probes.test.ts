/**
 * QA probes for "ייבוא אתר" (2.127.0) — written independently of the builder's tests (site-import-*.test.ts).
 * Synthetic data only (*.example-shop.test); no network (deps.lookup / deps.request are stubs, pages come from SITE_IMPORT_FIXTURES).
 *  1. SSRF in safeFetchPublic: private / mapped / hex-mapped / compatible / SIIT / NAT64 / 6to4 / site-local IPs from DNS, redirects to private hosts, non-https schemes, IP literals
 *  2. every /api/admin/site-import route (every method) → 403 for no token, a garbage token, and an admin who is not the platform owner
 *  3. the cron: no secret configured, no header, a wrong secret → 403 (and no job ran)
 *  4. idempotency: importing the same fixture twice (also through a fresh job) creates no duplicates
 *  5. sanitizer: script / on* handlers / javascript: / Flatsome shortcodes never reach the stored text
 *  6. imported products, collections and pages are drafts (not online / not published)
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { safeFetchPublic, BlockedUrlError, publicAddress } from '../src/lib/server/safe-fetch';
import { siteImportDb } from './site-import-fake';
import { resetRateLimits } from '../src/lib/server/rate-limit';
import { resetPoliteness } from '../src/lib/server/site-import/fetch';
import { runJob } from '../src/lib/server/site-import/runner';
import { htmlToText } from '../src/features/site-import/html';
import * as list from '../src/app/api/admin/site-import/route';
import * as one from '../src/app/api/admin/site-import/[id]/route';
import * as step from '../src/app/api/admin/site-import/[id]/step/route';
import * as report from '../src/app/api/admin/site-import/[id]/report/route';
import * as cron from '../src/app/api/cron/site-import/route';

const OK = { maxBytes: 1_000_000, timeoutMs: 5_000 };
const pub = [{ address: '93.184.216.34', family: 4 }];
const res = (status: number, body = 'x', headers: Record<string, string> = {}) => new Response(body, { status, headers });

// ---------------------------------------------------------------- 1. SSRF
test('SSRF: every private / loopback / metadata / mapped address a name resolves to is refused, and nothing is requested', async () => {
  const bad = [
    '127.0.0.1', '127.1.2.3', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '224.0.0.1', '255.255.255.255', '198.18.0.1', '192.0.0.8',
    '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:169.254.169.254', '::ffff:7f00:1', '::ffff:a00:1', '::ffff:a9fe:a9fe', '::FFFF:7F00:0001',
    '0:0:0:0:0:ffff:7f00:1', '64:ff9b::7f00:1',
  ];
  for (const address of bad) {
    let requested = false;
    const family = address.includes(':') ? 6 : 4;
    await assert.rejects(
      safeFetchPublic('https://shop.example-shop.test/', OK, { lookup: async () => [{ address, family }], request: async () => { requested = true; return res(200); } }),
      (e: any) => e instanceof BlockedUrlError, `refused: ${address}`);
    assert.equal(requested, false, `no request made for ${address}`);
  }
});

test('SSRF: ONE private address among public ones (a dual-answer DNS) refuses the host', async () => {
  let requested = false;
  await assert.rejects(safeFetchPublic('https://shop.example-shop.test/', OK, {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }],
    request: async () => { requested = true; return res(200); } }), BlockedUrlError);
  assert.equal(requested, false);
});

test('SSRF: public answers are fetched (control) and the request is pinned to the checked addresses', async () => {
  let pinned: unknown = null;
  const r = await safeFetchPublic('https://shop.example-shop.test/a', OK, { lookup: async () => pub, request: async (_u, init) => { pinned = init.pinned; return res(200, 'hello'); } });
  assert.equal(r.status, 200);
  assert.equal(new TextDecoder().decode(r.bytes), 'hello');
  assert.deepEqual(pinned, pub);
});

test('SSRF: redirects to a private host / metadata / mapped IPv6 / IP literal / http / file / data are refused (each hop re-checked)', async () => {
  const targets: [string, string][] = [
    ['https://internal.example-shop.test/', 'dns → 10.0.0.9'],
    ['https://metadata.example-shop.test/latest', 'dns → 169.254.169.254'],
    ['https://v6.example-shop.test/', 'dns → ::ffff:7f00:1'],
    ['https://127.0.0.1/', 'literal IPv4'],
    ['https://[::1]/', 'literal IPv6'],
    ['https://169.254.169.254/latest/meta-data/', 'literal metadata'],
    ['https://2130706433/', 'decimal-encoded loopback (URL parser turns it into 127.0.0.1)'],
    ['https://0x7f.1/', 'hex-encoded loopback'],
    ['http://shop.example-shop.test/', 'http downgrade'],
    ['file:///etc/passwd', 'file'],
    ['ftp://shop.example-shop.test/x', 'ftp'],
    ['gopher://shop.example-shop.test/x', 'gopher'],
    ['data:text/html,<script>alert(1)</script>', 'data'],
    ['javascript:alert(1)', 'javascript'],
    ['https://user:pw@shop.example-shop.test/', 'credentials'],
    ['https://shop.example-shop.test:8443/', 'port'],
    ['https://localhost/', 'localhost'],
    ['https://svc.internal/', '.internal'],
    ['https://intranet/', 'dotless host'],
  ];
  const dns: Record<string, string> = { 'internal.example-shop.test': '10.0.0.9', 'metadata.example-shop.test': '169.254.169.254', 'v6.example-shop.test': '::ffff:7f00:1' };
  for (const [to, why] of targets) {
    const hit: string[] = [];
    await assert.rejects(safeFetchPublic('https://shop.example-shop.test/start', OK, {
      lookup: async (h) => (dns[h] ? [{ address: dns[h], family: dns[h].includes(':') ? 6 : 4 }] : pub),
      request: async (u) => { hit.push(u.toString()); return u.hostname === 'shop.example-shop.test' && u.pathname === '/start' ? res(302, '', { location: to }) : res(200, 'LEAK'); },
    }), (e: any) => e instanceof BlockedUrlError, `${why}: ${to}`);
    assert.deepEqual(hit, ['https://shop.example-shop.test/start'], `${why}: only the first hop was requested`);
  }
});

test('SSRF: a relative redirect stays on the host; more than 3 redirects → refused; a loop → refused', async () => {
  let n = 0;
  const ok = await safeFetchPublic('https://shop.example-shop.test/a', OK, { lookup: async () => pub, request: async (u) => (u.pathname === '/a' ? res(301, '', { location: '/b' }) : res(200, 'b')) });
  assert.equal(ok.url, 'https://shop.example-shop.test/b');
  await assert.rejects(safeFetchPublic('https://shop.example-shop.test/a', OK, { lookup: async () => pub, request: async () => { n++; return res(302, '', { location: '/loop' }); } }), BlockedUrlError);
  assert.ok(n <= 4, `at most 4 requests (${n})`);
});

test('SSRF: direct non-https / IP / odd inputs refused before any lookup', async () => {
  let looked = false;
  const deps = { lookup: async () => { looked = true; return pub; }, request: async () => res(200) };
  for (const u of ['http://shop.example-shop.test/', 'ftp://shop.example-shop.test/', 'file:///etc/passwd', 'not a url', '', 'https://1.2.3.4/', 'https://[2001:db8::1]/', 'https://shop.example-shop.test:444/']) {
    await assert.rejects(safeFetchPublic(u, OK, deps), BlockedUrlError, u);
  }
  assert.equal(looked, false, 'no DNS lookup for any of them');
});

test('SSRF: caller cookies / authorization are never forwarded', async () => {
  let sent: Record<string, string> = {};
  await safeFetchPublic('https://shop.example-shop.test/', { ...OK, headers: { Cookie: 'a=b', Authorization: 'Bearer z', 'Proxy-Authorization': 'x', 'x-ok': '1' } },
    { lookup: async () => pub, request: async (_u, init) => { sent = init.headers; return res(200); } });
  assert.deepEqual(Object.keys(sent).map((k) => k.toLowerCase()).sort(), ['x-ok']);
});

test('SSRF: publicAddress — IPv6 forms that carry a private IPv4, and link/site-local, are blocked', () => {
  const blocked = ['::127.0.0.1', '::7f00:1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:0:7f00:1', '64:ff9b::a00:1', '2002:7f00:1::',
    '2002:a9fe:a9fe::1', 'fec0::1', 'fe80::1', '::1', '::', 'fd00::1'];
  for (const ip of blocked) assert.equal(publicAddress(ip), false, ip);
  for (const ip of ['2002:808:808::1', '2606:4700::1111', '::ffff:8.8.8.8', '64:ff9b::808:808', '8.8.8.8']) assert.equal(publicAddress(ip), true, ip);
});

// ---------------------------------------------------------------- shared importer setup
const B1 = '11111111-1111-4111-8111-1111111111aa', S1 = 'aaaaaaaa-1111-4111-8111-1111111111aa';
const AVIV = 'a0000000-0000-4000-8000-0000000000a1', RANDOM_ADMIN = 'a0000000-0000-4000-8000-0000000000a2';
const WOO = 'https://woo.example-shop.test';
const tables: Record<string, any[]> = {
  profiles: [{ id: AVIV, is_super_admin: true }, { id: RANDOM_ADMIN, is_super_admin: false }],
  businesses: [{ id: B1 }],
  stores: [{ id: S1, business_id: B1, status: 'draft', slug: 'qa-shop', currency: 'ILS', logo_url: '', phone: '', whatsapp: '', email: '' }],
  store_theme_versions: [{ id: 'tvq', business_id: B1, store_id: S1, status: 'draft', template: 'bags', settings: {} }],
};
const db = siteImportDb(tables, { users: { [AVIV]: 'aviv@x.com', [RANDOM_ADMIN]: 'qa-admin@x.com' } });
const saved: Record<string, string | undefined> = {};
before(() => {
  for (const k of ['SITE_IMPORT_FIXTURES', 'VERCEL', 'ADMIN_EMAILS', 'CRON_SECRET']) saved[k] = process.env[k];
  process.env.SITE_IMPORT_FIXTURES = path.join(__dirname, 'fixtures/site-import');
  delete process.env.VERCEL;
  process.env.ADMIN_EMAILS = 'qa-admin@x.com';
  process.env.CRON_SECRET = 'qa-cron-secret';
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
});
after(() => {
  delete (globalThis as any).__DP_TEST_ADMIN_DB__;
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});
const call = (who: string | null, method: string, url: string, body?: unknown, extra: Record<string, string> = {}) => new Request(`https://app.test${url}`, {
  method, headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${who}` } : {}), ...extra }, body: body === undefined ? undefined : JSON.stringify(body),
});
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const DREAM = ['catalog_items', 'catalog_options', 'catalog_variants', 'catalog_media', 'catalog_collections', 'catalog_collection_items', 'store_pages', 'stores', 'store_redirects', 'store_theme_versions', 'store_domains'];
const of = (t: string) => (tables[t] ?? []).filter((r) => r.business_id === B1);
const job = (id: string) => tables.site_import_jobs.find((j) => j.id === id)!;
async function drive(id: string, until: string[]) {
  for (let n = 0; n < 40; n++) {
    resetPoliteness();
    await runJob(db as any, id, { appOrigin: 'https://app.test', ms: 30_000 });
    const j = job(id);
    if (until.includes(j.status)) return j;
    j.next_run_at = new Date(0).toISOString();
  }
  throw new Error(`stuck: ${job(id).status} ${job(id).last_error}`);
}

// ---------------------------------------------------------------- 2. 403 for non-super-admins
test('403: every method of every site-import route, for no token / a garbage token / an admin who is not the platform owner', async () => {
  const id = '99999999-9999-4999-8999-999999999999';
  const body = { businessId: B1, url: WOO, consent: true, consentNote: 'x', action: 'cancel' };
  for (const who of [null, 'garbage-token', RANDOM_ADMIN]) {
    resetRateLimits();
    const label = String(who);
    const before = db.log.length;
    const out: Record<string, number> = {
      'GET list': (await list.GET(call(who, 'GET', `/api/admin/site-import?businessId=${B1}`))).status,
      'POST list': (await list.POST(call(who, 'POST', '/api/admin/site-import', body))).status,
      'GET one': (await one.GET(call(who, 'GET', `/api/admin/site-import/${id}`), ctx(id))).status,
      'PATCH one': (await one.PATCH(call(who, 'PATCH', `/api/admin/site-import/${id}`, body), ctx(id))).status,
      'POST step': (await step.POST(call(who, 'POST', `/api/admin/site-import/${id}/step`), ctx(id))).status,
      'GET report': (await report.GET(call(who, 'GET', `/api/admin/site-import/${id}/report`), ctx(id))).status,
    };
    for (const [k, s] of Object.entries(out)) assert.equal(s, 403, `${label}: ${k} → ${s}`);
    assert.equal(db.log.length, before, `${label}: nothing written`);
  }
  // exported handlers: only the expected methods exist (no surprise DELETE / PUT)
  for (const m of [list, one, step, report] as any[]) for (const bad of ['DELETE', 'PUT']) assert.equal(m[bad], undefined, `no ${bad} handler`);
});

// ---------------------------------------------------------------- 3. cron secret
test('cron: no header / wrong secret / right secret in the wrong header shape / prefix of the secret → 403; with no CRON_SECRET configured even an empty one is refused', async () => {
  const url = 'https://app.test/api/cron/site-import';
  const bads: Record<string, string>[] = [{}, { authorization: 'Bearer wrong' }, { authorization: 'qa-cron-secret' }, { authorization: 'Bearer qa-cron-secre' },
    { 'x-cron-secret': 'wrong' }, { 'x-cron-secret': '' }, { authorization: 'bearer qa-cron-secret' }];
  for (const h of bads) {
    for (const [name, fn] of [['GET', cron.GET], ['POST', cron.POST]] as const) {
      const r = await fn(new Request(url, { method: name, headers: h }));
      assert.equal(r.status, 403, `${name} ${JSON.stringify(h)}`);
    }
  }
  const good = await cron.GET(new Request(url, { headers: { authorization: 'Bearer qa-cron-secret' } }));
  assert.equal(good.status, 200, 'control: the right secret passes');
  const good2 = await cron.POST(new Request(url, { method: 'POST', headers: { 'x-cron-secret': 'qa-cron-secret' } }));
  assert.equal(good2.status, 200);
  delete process.env.CRON_SECRET;
  try {
    for (const h of <Record<string, string>[]>[{}, { authorization: 'Bearer ' }, { authorization: 'Bearer undefined' }, { 'x-cron-secret': '' }, { 'x-cron-secret': 'undefined' }]) {
      assert.equal((await cron.GET(new Request(url, { headers: h }))).status, 403, `no secret configured: ${JSON.stringify(h)}`);
    }
  } finally { process.env.CRON_SECRET = 'qa-cron-secret'; }
});

// ---------------------------------------------------------------- 5. sanitizer
test('sanitizer: script / handlers / javascript: / iframe / Flatsome + Elementor-style shortcodes never survive; "{" is neutralised', () => {
  const html = '<p onclick="steal()">שלום <b onmouseover=x>עולם</b></p><script>alert(1)</script><SCRIPT SRC=//evil.test/x.js></SCRIPT>'
    + '<img src=x onerror=alert(2)><a href="javascript:alert(3)">קישור</a><iframe src="https://evil.test"></iframe><style>body{display:none}</style>'
    + '[row][col span="6"][ux_banner bg="12"]טקסט[/ux_banner][/col][/row][contact-form-7 id="5"]<p>{business_name} {{x}}</p><!-- <script>c()</script> -->';
  const text = htmlToText(html);
  for (const bad of [/<\s*script/i, /onerror/i, /onclick/i, /onmouseover/i, /javascript:/i, /alert\(/, /<\s*iframe/i, /display:none/, /\[\/?(row|col|ux_banner|contact-form-7)/i, /evil\.test/]) {
    assert.doesNotMatch(text, bad, `stripped: ${bad} — got ${JSON.stringify(text)}`);
  }
  assert.match(text, /שלום/); assert.match(text, /עולם/); assert.match(text, /טקסט/);
  assert.doesNotMatch(text, /<[a-z!\/]/i, 'no markup at all');
  assert.doesNotMatch(text, /\{(?!​)/, 'every "{" is followed by a zero-width space');
});

// ---------------------------------------------------------------- 4 + 6 import, idempotency, drafts
async function scanAndImport(): Promise<string> {
  resetRateLimits();
  const c = await list.POST(call(AVIV, 'POST', '/api/admin/site-import', { businessId: B1, url: WOO, consent: true, consentNote: 'QA, synthetic' }));
  assert.equal(c.status, 201, JSON.stringify(await c.clone().json()));
  const id = (await c.json() as any).job.id;
  assert.equal((await drive(id, ['scanned', 'failed'])).status, 'scanned');
  resetRateLimits();
  const s = await one.PATCH(call(AVIV, 'PATCH', `/api/admin/site-import/${id}`, { action: 'start', confirm: true, options: { applyContact: true, applyLogo: true, applyColors: true } }), ctx(id));
  assert.equal(s.status, 200, JSON.stringify(await s.clone().json()));
  const j = await drive(id, ['done', 'failed']);
  assert.equal(j.status, 'done', j.last_error);
  return id;
}
const snapshot = () => Object.fromEntries(DREAM.concat(['site_import_links']).map((t) => [t, of(t).map((r) => r.id).sort()]));

test('import 1: everything is a draft; no stock_qty; business_id explicit; no page body keeps markup or shortcodes', async () => {
  const before = db.log.length;
  const id = await scanAndImport();
  const items = of('catalog_items');
  assert.ok(items.length >= 3, `products imported: ${items.length}`);
  assert.ok(items.every((p) => p.publish_online === false), 'products: publish_online=false');
  assert.ok(items.every((p) => p.stock_qty == null), 'products: stock_qty never set');
  assert.ok(of('catalog_collections').length > 0 && of('catalog_collections').every((c) => c.publish_online === false), 'collections: unpublished');
  assert.ok(of('store_pages').length > 0 && of('store_pages').every((p) => p.published === false), 'pages: unpublished');
  const s = tables.stores.find((x) => x.id === S1)!;
  assert.equal(s.status, 'draft'); assert.equal(s.slug, 'qa-shop');
  for (const w of db.log.slice(before).filter((w) => DREAM.includes(w.table))) {
    assert.equal(w.row.business_id, B1, `${w.table}/${w.op} business_id`);
    assert.ok(!('stock_qty' in w.raw), `${w.table}: no stock_qty in the write`);
  }
  for (const col of ['name', 'description', 'title', 'body', 'content']) {
    for (const r of [...items, ...of('store_pages'), ...of('catalog_collections')]) {
      const v = r[col];
      if (typeof v !== 'string') continue;
      assert.doesNotMatch(v, /<\s*(script|iframe|img|style)|\son\w+\s*=|javascript:|\[\/?(row|col|ux_[a-z_]+)\b/i, `${col} of ${r.id} is plain text`);
    }
  }
  assert.ok(tables.site_import_jobs.find((j) => j.id === id)!.consent_note.length > 0);
});

test('import 2 (same fixture, a fresh job): no new rows in any table, links unchanged', async () => {
  const snap = snapshot();
  const counts = Object.fromEntries(Object.entries(snap).map(([k, v]) => [k, v.length]));
  const id = await scanAndImport();
  assert.deepEqual(snapshot(), snap, `identical ids after a re-import: ${JSON.stringify(counts)}`);
  const skus = of('catalog_items').map((p) => p.sku).filter(Boolean).map((x: string) => x.toLowerCase());
  assert.equal(new Set(skus).size, skus.length, 'no duplicate SKU');
  const slugs = of('catalog_items').map((p) => p.slug);
  assert.equal(new Set(slugs).size, slugs.length, 'no duplicate slug');
  const paths = of('store_redirects').map((r) => r.from_path);
  assert.equal(new Set(paths).size, paths.length, 'no duplicate redirect');
  assert.ok(job(id).status === 'done');
});

test('import 3: re-running the SAME job after done (step route again) writes nothing', async () => {
  const id = tables.site_import_jobs[tables.site_import_jobs.length - 1].id;
  const before = db.log.filter((w) => DREAM.includes(w.table)).length;
  resetRateLimits();
  const r = await step.POST(call(AVIV, 'POST', `/api/admin/site-import/${id}/step`), ctx(id));
  assert.ok(r.status < 500, `step on a finished job: ${r.status}`);
  assert.equal(db.log.filter((w) => DREAM.includes(w.table)).length, before, 'no Dream writes');
});
