/**
 * Site import (2.127.0, CLAUDE.md "ייבוא אתר") — the routes and the runner end to end, on synthetic fixtures only
 * (tests/fixtures/site-import, SITE_IMPORT_FIXTURES — no network), with an in-memory database (site-import-fake.ts):
 *  - the platform owner only; consent and "מי אישר ואיך"; the migration missing; one active job per business
 *  - a scan writes nothing to Dream; the import writes only to the job's business, publishes nothing, never stock_qty, never the
 *    store's status / slug / domains; settings only into empty fields of a draft store; colours only into the draft theme
 *  - a second run writes no new rows, keeps the owner's edits, does not re-create what the owner deleted, never touches the owner's redirects
 *  - a crash between the row and its link's "done" leaves one row; the lease; cancel; a currency mismatch blocks the start
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { siteImportDb } from './site-import-fake';
import { resetRateLimits } from '../src/lib/server/rate-limit';
import { resetPoliteness } from '../src/lib/server/site-import/fetch';
import { runJob } from '../src/lib/server/site-import/runner';
import { SALE_NOTE, DELETED_NOTE } from '../src/features/site-import/plan';
import * as list from '../src/app/api/admin/site-import/route';
import * as one from '../src/app/api/admin/site-import/[id]/route';
import * as step from '../src/app/api/admin/site-import/[id]/step/route';
import * as report from '../src/app/api/admin/site-import/[id]/report/route';
import * as cron from '../src/app/api/cron/site-import/route';
import * as me from '../src/app/api/admin/me/route';

const B1 = '11111111-1111-4111-8111-111111111111', B2 = '22222222-2222-4222-8222-222222222222';
const B3 = '33333333-3333-4333-8333-333333333333', B4 = '44444444-4444-4444-8444-444444444444';
const S1 = 'aaaaaaaa-1111-4111-8111-111111111111', S3 = 'aaaaaaaa-3333-4333-8333-333333333333', S4 = 'aaaaaaaa-4444-4444-8444-444444444444';
const AVIV = 'a0000000-0000-4000-8000-000000000001', SAGIT = 'a0000000-0000-4000-8000-000000000002';
const WOO = 'https://woo.example-shop.test', SHOP = 'https://shopify.example-shop.test';

const store = (id: string, business: string, extra: Record<string, unknown> = {}) => ({
  id, business_id: business, status: 'draft', slug: `shop-${id.slice(-4)}`, currency: 'ILS', logo_url: '', phone: '', whatsapp: '', email: '', password_hash: 'secret', ...extra,
});
const tables: Record<string, any[]> = {
  profiles: [{ id: AVIV, is_super_admin: true }, { id: SAGIT, is_super_admin: false }],
  businesses: [{ id: B1 }, { id: B2 }, { id: B3 }, { id: B4 }],
  stores: [store(S1, B1), store(S3, B3, { status: 'published', phone: '' }), store(S4, B4, { currency: 'USD' })],
  store_domains: [{ id: 'd1', business_id: B1, store_id: S1, host: 'shop.example.co.il', status: 'active' }],
  store_theme_versions: [{ id: 'tv1', business_id: B1, store_id: S1, status: 'draft', template: 'bags', settings: { colors: { primary: '#111111' } } },
    { id: 'tv1p', business_id: B1, store_id: S1, status: 'published', template: 'bags', settings: {} }],
  // the owner's own redirect from an old address the import would want — never touched
  store_redirects: [{ id: 'r-owner', business_id: B1, store_id: S1, from_path: '/product/greeting-card', to_path: '/', auto: false, created_by: SAGIT }],
  // another business's product, with a SKU the import also has — not of this business, so not a conflict
  catalog_items: [{ id: 'other-1', business_id: B2, user_id: SAGIT, name: 'אחר', slug: 'other', sku: 'TEE', price: 1, sort: 1 }],
};
const db = siteImportDb(tables, { users: { [AVIV]: 'aviv@x.com', [SAGIT]: 'sagit@x.com' } });

before(() => {
  process.env.SITE_IMPORT_FIXTURES = path.join(__dirname, 'fixtures/site-import');
  delete process.env.VERCEL;
  process.env.ADMIN_EMAILS = 'sagit@x.com'; // an admin, not the platform owner
  process.env.CRON_SECRET = 'cron-test-secret';
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
});
after(() => { delete (globalThis as any).__DP_TEST_ADMIN_DB__; delete process.env.SITE_IMPORT_FIXTURES; });

const call = (who: string | null, method: string, url: string, body?: unknown) => new Request(`https://app.test${url}`, {
  method, headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${who}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body),
});
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const job = (id: string) => tables.site_import_jobs.find((j) => j.id === id)!;
const items = (id: string, kind?: string) => tables.site_import_items.filter((i) => i.job_id === id && (!kind || i.kind === kind));
const of = (t: string, b = B1) => (tables[t] ?? []).filter((r) => r.business_id === b);
const DREAM = ['catalog_items', 'catalog_options', 'catalog_variants', 'catalog_media', 'catalog_collections', 'catalog_collection_items', 'store_pages', 'stores',
  'store_redirects', 'store_theme_versions', 'store_domains'];

/** the runner until the job reaches one of the statuses (a failed step is retried at once — the test does not wait a minute) */
async function drive(id: string, until: string[]) {
  for (let n = 0; n < 40; n++) {
    resetPoliteness();
    await runJob(db as any, id, { appOrigin: 'https://app.test', ms: 30_000 });
    const j = job(id);
    if (until.includes(j.status)) return j;
    j.next_run_at = new Date(0).toISOString();
  }
  const j = job(id);
  throw new Error(`stuck in ${j.status} at ${JSON.stringify(j.cursor)} — ${j.last_error}`);
}
async function create(who: string, body: Record<string, unknown>) {
  resetRateLimits();
  const r = await list.POST(call(who, 'POST', '/api/admin/site-import', body));
  return { status: r.status, body: await r.json() as any };
}
async function patch(id: string, body: Record<string, unknown>, who = AVIV) {
  resetRateLimits();
  const r = await one.PATCH(call(who, 'PATCH', `/api/admin/site-import/${id}`, body), ctx(id));
  return { status: r.status, body: await r.json() as any };
}

test('the platform owner only: no token / an admin who is not the platform owner → 403 on every route; /api/admin/me tells which', async () => {
  for (const who of [null, SAGIT]) {
    assert.equal((await list.GET(call(who, 'GET', `/api/admin/site-import?businessId=${B1}`))).status, 403);
    assert.equal((await list.POST(call(who, 'POST', '/api/admin/site-import', { businessId: B1, url: WOO, consent: true, consentNote: 'x' }))).status, 403);
    const id = '99999999-9999-4999-8999-999999999999';
    assert.equal((await one.GET(call(who, 'GET', `/api/admin/site-import/${id}`), ctx(id))).status, 403);
    assert.equal((await one.PATCH(call(who, 'PATCH', `/api/admin/site-import/${id}`, { action: 'cancel' }), ctx(id))).status, 403);
    assert.equal((await step.POST(call(who, 'POST', `/api/admin/site-import/${id}/step`), ctx(id))).status, 403);
    assert.equal((await report.GET(call(who, 'GET', `/api/admin/site-import/${id}/report`), ctx(id))).status, 403);
  }
  assert.equal((await cron.GET(new Request('https://app.test/api/cron/site-import'))).status, 403, 'the cron needs CRON_SECRET');
  assert.deepEqual(await (await me.GET(call(AVIV, 'GET', '/api/admin/me'))).json(), { admin: true, superAdmin: true });
  assert.deepEqual(await (await me.GET(call(SAGIT, 'GET', '/api/admin/me'))).json(), { admin: true, superAdmin: false });
});

test('before migration 7500: the routes say which migration is missing', async () => {
  const broken = { ...db, from: (t: string) => (t === 'site_import_jobs' ? { select: () => ({ limit: async () => ({ data: null, error: { code: '42P01', message: 'relation does not exist' } }) }) } : db.from(t)) };
  (globalThis as any).__DP_TEST_ADMIN_DB__ = broken;
  try {
    const r = await create(AVIV, { businessId: B1, url: WOO, consent: true, consentNote: 'בעלת האתר, בוואטסאפ' });
    assert.equal(r.status, 409);
    assert.match(r.body.message, /20261213007500/);
  } finally { (globalThis as any).__DP_TEST_ADMIN_DB__ = db; }
});

test('create: consent, "מי אישר ואיך", a public https address, a supported platform', async () => {
  assert.equal((await create(AVIV, { businessId: B1, url: WOO, consent: false, consentNote: 'x' })).status, 400);
  assert.equal((await create(AVIV, { businessId: B1, url: WOO, consent: true, consentNote: '' })).status, 400);
  assert.equal((await create(AVIV, { businessId: B1, url: WOO, consent: true, consentNote: 'x'.repeat(201) })).status, 400);
  assert.equal((await create(AVIV, { businessId: B1, url: 'http://localhost:3000', consent: true, consentNote: 'x' })).status, 400);
  assert.equal((await create(AVIV, { businessId: B1, url: 'https://10.0.0.1', consent: true, consentNote: 'x' })).status, 400);
  assert.equal((await create(AVIV, { businessId: B2, url: WOO, consent: true, consentNote: 'x' })).status, 400, 'a business without a store');
  const other = await create(AVIV, { businessId: B1, url: 'https://plain.example-shop.test', consent: true, consentNote: 'x' });
  assert.equal(other.status, 422);
  assert.match(other.body.message, /פלטפורמה לא נתמכת/);
  assert.equal(tables.site_import_jobs?.length ?? 0, 0, 'nothing was created');
});

let wooJob = '';
test('scan (WooCommerce): a preview, and nothing is written to Dream', async () => {
  const r = await create(AVIV, { businessId: B1, url: `${WOO}/shop/?utm=1`, consent: true, consentNote: 'בעלת האתר אישרה בוואטסאפ' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.job.platform, 'woocommerce');
  assert.equal(r.body.job.source_origin, WOO);
  assert.equal(r.body.job.lease_token, undefined, 'the lease is never shown');
  wooJob = r.body.job.id;
  const j0 = job(wooJob);
  assert.deepEqual([j0.consent_by, j0.created_by, j0.consent_note], [AVIV, AVIV, 'בעלת האתר אישרה בוואטסאפ']);
  assert.equal((await create(AVIV, { businessId: B1, url: WOO, consent: true, consentNote: 'x' })).status, 409, 'one active job per business');

  const before = db.log.length;
  const j = await drive(wooJob, ['scanned', 'failed']);
  assert.equal(j.status, 'scanned', j.last_error);
  const writes = db.log.slice(before).filter((w) => DREAM.includes(w.table));
  assert.deepEqual(writes, [], 'a scan writes nothing to Dream');
  const scan = j.scan;
  assert.equal(scan.blocked, false);
  assert.equal(scan.counts.products, 5);
  assert.ok(scan.counts.pages >= 4);
  assert.ok(scan.findings.some((f: any) => /מדיניות/.test(f.text)), 'a policy-like page is flagged');
  assert.ok(scan.forms.length >= 1, 'the contact form is listed');
  assert.ok(scan.settings.found.phone, 'contact details found');

  resetRateLimits();
  const view = await (await one.GET(call(AVIV, 'GET', `/api/admin/site-import/${wooJob}?kind=product`), ctx(wooJob))).json() as any;
  assert.equal(view.job.status, 'scanned');
  assert.equal(view.items.length, 5);
  assert.ok(view.counts.product.pending === 5);
  const listed = await (await list.GET(call(AVIV, 'GET', `/api/admin/site-import?businessId=${B1}`))).json() as any;
  assert.equal(listed.jobs[0].id, wooJob);
  assert.equal(listed.store.status, 'draft');
});

test('start: needs confirm, a fresh scan', async () => {
  assert.equal((await patch(wooJob, { action: 'start' })).status, 400);
  const stale = structuredClone(job(wooJob).scan);
  job(wooJob).scan.scannedAt = new Date(Date.now() - 25 * 3600_000).toISOString();
  assert.equal((await patch(wooJob, { action: 'start', confirm: true })).status, 409, 'a scan older than 24h');
  job(wooJob).scan = stale;
  const r = await patch(wooJob, { action: 'start', confirm: true, options: { applyContact: true, applyLogo: true, applyColors: true, bogus: 1 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.job.status, 'importing');
  assert.deepEqual(job(wooJob).options, { active: true, applyLogo: true, applyContact: true, applyColors: true, updateBySku: false });
});

test('import (WooCommerce): drafts only, the job\'s business only, never stock_qty / the store\'s status / domains', async () => {
  const before = db.log.length;
  const storeBefore = structuredClone(tables.stores.find((s) => s.id === S1));
  const domains = structuredClone(tables.store_domains);
  const j = await drive(wooJob, ['done', 'failed']);
  assert.equal(j.status, 'done', `${j.last_error} ${JSON.stringify(items(wooJob).filter((i) => i.state === 'failed').map((i) => [i.kind, i.source_id, i.reason]))}`);
  assert.ok(j.finished_at);

  const writes = db.log.slice(before).filter((w) => DREAM.includes(w.table));
  assert.ok(writes.length > 10);
  for (const w of writes) {
    assert.equal(w.row.business_id, B1, `${w.table} ${w.op} is of the job's business`);
    if (w.op === 'insert') assert.equal(w.raw.business_id, B1, `${w.table}: business_id set explicitly`);
    assert.ok(!('stock_qty' in w.raw), `${w.table}: never stock_qty`);
    for (const k of ['status', 'slug', 'password_hash', 'currency']) if (w.table === 'stores') assert.ok(!(k in w.raw), `stores.${k} never written`);
  }
  assert.ok(!writes.some((w) => w.table === 'store_domains'), 'domains untouched');
  assert.deepEqual(tables.store_domains, domains);

  const products = of('catalog_items');
  assert.equal(products.length, 4, 'grouped product skipped: ' + products.map((p) => p.name).join(', '));
  assert.ok(products.every((p) => p.publish_online === false && p.user_id === AVIV), 'not online; created by the admin');
  assert.ok(products.every((p) => p.active === true), '"פעיל בקופה" on by default');
  const skus = products.map((p) => p.sku).filter(Boolean);
  assert.equal(new Set(skus.map((s) => s.toLowerCase())).size, skus.length, 'no SKU twice');
  const soap = products.find((p) => /סבון/.test(p.name))!;
  assert.equal(Number(soap.price), 29.9);
  assert.equal(Number(soap.compare_at_price), 39.9);
  assert.ok(!/\{(?!​)/.test(soap.description ?? ''), 'a "{" in the text is escaped');
  const soapItem = items(wooJob, 'product').find((i) => i.dest_id === soap.id)!;
  assert.match(soapItem.reason ?? '', new RegExp(SALE_NOTE));
  assert.equal(soapItem.compare?.ok, true, JSON.stringify(soapItem.compare));
  assert.equal(of('catalog_media').filter((m) => m.item_id === soap.id).length, 12, 'at most 12 pictures');
  for (const m of of('catalog_media')) {
    assert.ok(m.path.startsWith(`${B1}/`), 'pictures in the business folder');
    assert.ok(db.files.has(`store-media/${m.path}/${Object.keys(m.sizes).map(Number).sort((a, b) => b - a)[0]}.webp`) || [...db.files.keys()].some((k) => k.startsWith(`store-media/${m.path}/`)));
  }

  const tee = products.find((p) => p.sku === 'TEE' || /חולצ/.test(p.name))!;
  const variants = of('catalog_variants').filter((v) => v.item_id === tee.id);
  assert.ok(variants.length >= 2, 'the variations');
  assert.ok(of('catalog_options').filter((o) => o.item_id === tee.id).length >= 1, 'the options');

  const colls = of('catalog_collections');
  assert.equal(colls.length, 2, 'the empty "uncategorized" is skipped');
  assert.ok(colls.every((c) => c.publish_online === false));
  assert.ok(of('catalog_collection_items').length >= 1);
  const pages = of('store_pages');
  assert.ok(pages.length >= 2 && pages.every((p) => p.published === false && p.store_id === S1));
  assert.ok(!pages.some((p) => p.slug === 'cart'), 'a system page is not imported');

  const s = tables.stores.find((x) => x.id === S1)!;
  assert.equal(s.status, storeBefore.status);
  assert.equal(s.slug, storeBefore.slug);
  assert.equal(s.password_hash, storeBefore.password_hash);
  assert.equal(s.phone, '03-555-0100');
  assert.equal(s.whatsapp, '972505550100');
  assert.equal(s.email, 'hello@example-shop.test');
  assert.match(s.logo_url, /^https:\/\//);
  const draft = tables.store_theme_versions.find((t) => t.id === 'tv1')!;
  assert.equal(draft.settings.colors.primary, '#2d6a4f', 'colour into the draft theme');
  assert.deepEqual(tables.store_theme_versions.find((t) => t.id === 'tv1p')!.settings, {}, 'the published theme untouched');
  const setting = items(wooJob, 'setting')[0];
  assert.equal(setting.compare.colors.before.primary, '#111111', 'the previous colour kept for a revert');

  const redirects = of('store_redirects');
  const owner = redirects.find((r) => r.id === 'r-owner')!;
  assert.equal(owner.to_path, '/', 'the owner\'s redirect is never touched');
  const soapRedirect = redirects.find((r) => r.from_path === '/product/סבון-זית-טבעי');
  assert.ok(soapRedirect, JSON.stringify(redirects.map((r) => r.from_path)));
  assert.equal(soapRedirect!.to_path, `/products/${soap.slug}`);
  assert.equal(soapRedirect!.created_by, AVIV);
  assert.ok(redirects.some((r) => r.from_path.startsWith('/product-category/')));
  assert.match(items(wooJob, 'redirect').find((i) => i.source.from === '/product/greeting-card')!.reason, /בעל העסק/);

  resetRateLimits();
  const res = await report.GET(call(AVIV, 'GET', `/api/admin/site-import/${wooJob}/report`), ctx(wooJob));
  assert.match(res.headers.get('content-type') ?? '', /text\/csv/);
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'a BOM, so Excel reads the Hebrew');
  const csv = new TextDecoder().decode(bytes);
  assert.ok(csv.startsWith('"סוג"'));
  assert.match(csv, /מחיר מבצע/);
});

test('a second run: no new rows, the owner\'s edits kept, what the owner deleted is not re-created', async () => {
  const soap = of('catalog_items').find((p) => /סבון/.test(p.name))!;
  soap.name = 'סבון של בעלת העסק';
  const card = of('catalog_items').find((p) => /כרטיס|ברכה|card/i.test(`${p.name} ${p.slug}`))!;
  tables.catalog_items = tables.catalog_items.filter((p) => p !== card);
  const count = (t: string) => of(t).length;
  const before = Object.fromEntries(DREAM.map((t) => [t, count(t)]));

  const again = await patch(wooJob, { action: 'rescan' });
  assert.equal(again.status, 201, JSON.stringify(again.body));
  const id = again.body.job.id;
  assert.notEqual(id, wooJob);
  assert.equal((await drive(id, ['scanned', 'failed'])).status, 'scanned');
  assert.equal((await patch(id, { action: 'start', confirm: true, options: { applyContact: true } })).status, 200);
  const j = await drive(id, ['done', 'failed']);
  assert.equal(j.status, 'done', j.last_error);

  for (const t of DREAM) assert.equal(count(t), before[t], `${t}: no new rows`);
  assert.equal(of('catalog_items').find((p) => p.id === soap.id)!.name, 'סבון של בעלת העסק', 'the owner\'s edit is kept');
  const soapItem = items(id, 'product').find((i) => i.dest_id === soap.id)!;
  assert.equal(soapItem.state, 'unchanged', 'the source did not change: nothing written over the owner\'s name');
  const cardItem = items(id, 'product').find((i) => i.dest_id === card.id)!;
  assert.equal(cardItem.state, 'skipped');
  assert.equal(cardItem.reason, DELETED_NOTE);
});

let shopJob = '';
test('Shopify on a published store: settings are suggestions only; a crash between the row and its link leaves one row', async () => {
  const r = await create(AVIV, { businessId: B3, url: SHOP, consent: true, consentNote: 'בעל החנות במייל' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.job.platform, 'shopify');
  shopJob = r.body.job.id;
  const scanned = await drive(shopJob, ['scanned', 'failed']);
  assert.equal(scanned.status, 'scanned', scanned.last_error);
  assert.ok(scanned.scan.findings.some((f: any) => /באוויר/.test(f.text)), 'warned: the store is published');
  assert.equal((await patch(shopJob, { action: 'start', confirm: true, options: { applyContact: true, applyLogo: true, applyColors: true } })).status, 200);

  // the process "dies" right after the first product row: its link's "done" fails once
  let armed = true;
  db.faults.push((table, op, raw) => (armed && table === 'site_import_links' && op === 'update' && raw.state === 'done' && of('catalog_items', B3).length === 1
    ? (armed = false, { code: '57P01', message: 'terminating connection' }) : null));
  const j = await drive(shopJob, ['done', 'failed']);
  assert.equal(j.status, 'done', j.last_error);
  assert.equal(armed, false, 'the fault fired');
  const prods = of('catalog_items', B3);
  assert.equal(prods.length, 2, 'one row per product — no duplicate after the crash');
  const links = (tables.site_import_links ?? []).filter((l) => l.business_id === B3 && l.kind === 'product');
  assert.equal(links.length, 2);
  for (const l of links) { assert.equal(l.state, 'done'); assert.ok(prods.some((p) => p.id === l.dest_id)); }
  const mug = prods.find((p) => p.slug === 'ceramic-mug' || /mug|ספל/i.test(p.name))!;
  assert.equal(Number(mug.price), 59);
  assert.equal(Number(mug.compare_at_price), 79);
  const s3 = tables.stores.find((s) => s.id === S3)!;
  assert.equal(s3.email, '', 'a published store gets no settings');
  assert.equal(s3.status, 'published');
  assert.match(JSON.stringify(items(shopJob, 'setting')[0].compare.suggestions), /shop@example-shop\.test/);
  assert.deepEqual(of('store_redirects', B3), [], 'the same addresses in Dream (/products/<handle>, /collections/<handle>) — no redirect to itself');
  assert.ok(!of('store_redirects', B3).some((r) => r.from_path === r.to_path), 'no redirect to itself');
});

test('the lease: a job another runner holds is not run; cancel stops it', async () => {
  const r = await create(AVIV, { businessId: B1, url: SHOP, consent: true, consentNote: 'x' });
  assert.equal(r.status, 201);
  const id = r.body.job.id;
  await db.rpc('site_import_claim', { p_job: id, p_token: 'other-runner', p_seconds: 120 });
  const run = await runJob(db as any, id, { appOrigin: 'https://app.test', ms: 5_000 });
  assert.equal(run.ran, false);
  assert.equal(items(id).length, 0);
  assert.equal((await patch(id, { action: 'cancel' })).status, 200);
  job(id).lease_until = null;
  assert.equal((await runJob(db as any, id, { appOrigin: 'https://app.test', ms: 5_000 })).ran, false, 'a cancelled job is not run');
  assert.equal(job(id).status, 'cancelled');
});

test('a currency mismatch blocks the start; the cron runs due jobs with its secret', async () => {
  const r = await create(AVIV, { businessId: B4, url: SHOP, consent: true, consentNote: 'x' });
  assert.equal(r.status, 201);
  const id = r.body.job.id;
  resetPoliteness();
  const res = await cron.GET(new Request('https://app.test/api/cron/site-import', { headers: { 'x-cron-secret': 'cron-test-secret' } }));
  assert.equal(res.status, 200);
  const j = await drive(id, ['scanned', 'failed']);
  assert.equal(j.scan.blocked, true);
  assert.ok(j.scan.findings.some((f: any) => f.level === 'block' && /ILS/.test(f.text) && /USD/.test(f.text)));
  const start = await patch(id, { action: 'start', confirm: true });
  assert.equal(start.status, 409);
  assert.equal(of('catalog_items', B4).length, 0);
});

test('the site asks to slow down (429): the job keeps its status and waits (Retry-After, default 60s); not run before then', async () => {
  const id = '55555555-5555-4555-8555-555555555555';
  tables.site_import_jobs.push({ id, business_id: B1, store_id: S1, platform: 'woocommerce', source_origin: 'https://slow.example-shop.test', status: 'scanning',
    consent_at: new Date().toISOString(), consent_by: AVIV, consent_note: 'x', options: {}, scan: null, progress: {}, cursor: { stage: 'scan', step: 'home' },
    lease_until: null, lease_token: null, next_run_at: new Date(0).toISOString(), attempts: 0, last_error: null, created_by: AVIV,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString(), started_at: null, finished_at: null });
  resetPoliteness();
  const r = await runJob(db as any, id, { appOrigin: 'https://app.test', ms: 5_000 });
  assert.equal(r.ran, true);
  const j = job(id);
  assert.equal(j.status, 'scanning', 'a backoff never changes the status');
  const wait = Date.parse(j.next_run_at) - Date.now();
  assert.ok(wait > 50_000 && wait <= 60_000, `next run in ~60s (${wait})`);
  assert.match(j.progress.message, /להאט/);
  assert.equal(j.lease_token, null, 'the lease is given back');
  assert.equal((await runJob(db as any, id, { appOrigin: 'https://app.test', ms: 5_000 })).ran, false, 'not before its time');
  j.status = 'cancelled';
});
