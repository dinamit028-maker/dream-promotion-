/**
 * Site import (2.127.x) — regressions of the review of 2.127.0, one test (or more) per finding. Synthetic sites only
 * (tests/fixtures/site-import, copied to a temporary folder with a few variations; *.example-shop.test) — no network: the one
 * HTTP test (#2) talks to a server on 127.0.0.1 inside this process.
 *   #1  an owner's product linked by SKU is never written on a later run (name, price, pictures, variants)
 *   #2  the undici requester streams the body (a gzip bomb is cut at maxBytes) and asks for no compression
 *   #3  an unknown currency blocks the import
 *   #4  the plan reads only the columns it needs; no progress 3 times in a row → the job fails (never a silent loop)
 *   #6  pause / cancel / rescan take the lease: a runner mid-run cannot write the cursor back; a same-job rescan waits for it
 *   #7  a cancel stops a running import (the cancel's message stays)
 *   #8  the counts are counted by the database (head), and the screen waits after a step that did not run
 *   #9  a picture is not started without its time before the 60s end
 *   #10 the fixtures never in production
 *   #11 http:// pictures: tried as https://, else skipped at once with the reason
 *   #13 a bad businessId → 400
 *   #14 a variant that fails once is tried again (failed only on the 3rd attempt)
 *   #15 the logo's upload id is kept in the setting's plan (a retry reuses it)
 * Second review:
 *   R1  the link of an owner's product is marked link-only from its first write (a run that dies before "done" cannot unmark it)
 *   R3  after an "update by SKU" run the owner's product stays link-only: a later run without the tick never writes to it
 *   R4  an owner's product updated by SKU is reported 'updated', never 'created'
 *   R5  a cancel stops the import before the settings (no logo / contacts / colours)
 *   R6  a pause during the scan stops the old runner: it never writes its items into the new scan
 *   R7  pause / cancel clear only the lease's token (lease_until is the database's); a resume waits for it, and the screen says so
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import zlib from 'node:zlib';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { siteImportDb } from './site-import-fake';
import { resetRateLimits } from '../src/lib/server/rate-limit';
import { fixturesDir, resetPoliteness } from '../src/lib/server/site-import/fetch';
import { runJob } from '../src/lib/server/site-import/runner';
import { PLAN_STALLED, PlanStalled, UNKNOWN_CURRENCY, planAll } from '../src/lib/server/site-import/scan';
import { itemCounts } from '../src/lib/server/site-import/api';
import { BlockedUrlError, safeFetchPublic, undiciRequest } from '../src/lib/server/safe-fetch';
import { DELETED_NOTE, LINKED_ONLY, SkuBook, isLinkedOnly, linkKey, planProduct, type DreamState } from '../src/features/site-import/plan';
import { wooProduct } from '../src/features/site-import/woocommerce';
import { DEFAULT_OPTIONS, STEP_IDLE_MS, stepPause } from '../src/features/site-import/types';
import * as list from '../src/app/api/admin/site-import/route';
import * as one from '../src/app/api/admin/site-import/[id]/route';

const AVIV = 'a0000000-0000-4000-8000-000000000001', SAGIT = 'a0000000-0000-4000-8000-000000000002';
const B = (n: number) => `${n}${n}${n}${n}${n}${n}${n}${n}-${n}${n}${n}${n}-4${n}${n}${n}-8${n}${n}${n}-${String(n).repeat(12)}`;
const S = (n: number) => `bbbbbbbb-${n}${n}${n}${n}-4${n}${n}${n}-8${n}${n}${n}-${String(n).repeat(12)}`;
const OWN = 'cccccccc-0000-4000-8000-000000000001';
// the second review's businesses (10 and up: a uuid of their own shape)
const BX = (n: number) => `eeeeeeee-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SX = (n: number) => `ffffffff-0000-4000-8000-${String(n).padStart(12, '0')}`;
const OWN10 = 'cccccccc-0000-4000-8000-000000000010', OWN11 = 'cccccccc-0000-4000-8000-000000000011';
const SKU2 = 'https://skutwo.example-shop.test';
const NOSKU = 'https://nosku.example-shop.test';
const HTTPIMG = 'https://httpimg.example-shop.test', NOCUR = 'https://nocur.example-shop.test', WOO = 'https://woo.example-shop.test';

const store = (n: number, extra: Record<string, unknown> = {}) => ({
  id: S(n), business_id: B(n), status: 'draft', slug: `shop-${n}`, currency: 'ILS', logo_url: '', phone: '', whatsapp: '', email: '', ...extra,
});
const owner = { id: OWN, business_id: B(5), user_id: SAGIT, name: 'חולצה של הבעלים', slug: 'owner-tee', sku: 'TEE', price: 120, compare_at_price: null,
  description: 'תיאור של הבעלים', seo_description: '', tags: 'שלי', manufacturer: '', sort: 1, publish_online: true, active: true };
const tables: Record<string, any[]> = {
  profiles: [{ id: AVIV, is_super_admin: true }, { id: SAGIT, is_super_admin: false }],
  businesses: [...[5, 6, 7, 8, 9].map((n) => ({ id: B(n) })), ...[10, 11, 12, 13, 14].map((n) => ({ id: BX(n) }))],
  stores: [...[5, 6, 7, 8, 9].map((n) => store(n)), ...[10, 11, 12, 13, 14].map((n) => ({ ...store(n), id: SX(n), business_id: BX(n) }))],
  store_theme_versions: [{ id: 'tv12', business_id: BX(12), store_id: SX(12), status: 'draft', template: 'bags', settings: { colors: { primary: '#111111' } } }],
  catalog_items: [structuredClone(owner), { ...structuredClone(owner), id: OWN10, business_id: BX(10), slug: 'owner-tee-10' },
    { ...structuredClone(owner), id: OWN11, business_id: BX(11), slug: 'owner-soap', sku: 'SOAP-01', name: 'סבון של הבעלים', price: 50 }],
};
const db = siteImportDb(tables, { users: { [AVIV]: 'aviv@x.com', [SAGIT]: 'sagit@x.com' } });
let tmp = '';

before(() => {
  // the synthetic sites, plus two variations of them made here
  tmp = mkdtempSync(path.join(os.tmpdir(), 'site-import-review-'));
  cpSync(path.join(__dirname, 'fixtures/site-import'), tmp, { recursive: true });
  // nocur: a Shopify store whose meta.json (the currency) is blocked
  cpSync(path.join(tmp, 'shopify'), path.join(tmp, 'nocur'), { recursive: true });
  const r = JSON.parse(readFileSync(path.join(tmp, 'nocur/routes.json'), 'utf8'));
  r['/meta.json'] = 403;
  writeFileSync(path.join(tmp, 'nocur/routes.json'), JSON.stringify(r));
  // httpimg: the WooCommerce site, with two old http:// pictures of the soap (one there as https, one not)
  cpSync(path.join(tmp, 'woo'), path.join(tmp, 'httpimg'), { recursive: true });
  const prods = JSON.parse(readFileSync(path.join(tmp, 'httpimg/products-1.json'), 'utf8'));
  prods[0].images[0].src = 'http://woo.example-shop.test/wp-content/uploads/2026/05/soap-1.jpg';
  prods[0].images[1].src = 'http://woo.example-shop.test/wp-content/uploads/2026/05/soap-2.missing';
  writeFileSync(path.join(tmp, 'httpimg/products-1.json'), JSON.stringify(prods));
  // nosku: every product without a SKU, Hebrew slugs, and the main picture listed twice in a gallery (sagitperez.com, 12.12.2026)
  cpSync(path.join(tmp, 'woo'), path.join(tmp, 'nosku'), { recursive: true });
  const ns = JSON.parse(readFileSync(path.join(tmp, 'nosku/products-1.json'), 'utf8'));
  for (const p of ns) { p.sku = ''; if (p.images?.length) p.images.push({ ...p.images[0] }); }
  writeFileSync(path.join(tmp, 'nosku/products-1.json'), JSON.stringify(ns));
  // skutwo: the WooCommerce site again (its prices change between two runs of R3)
  cpSync(path.join(tmp, 'woo'), path.join(tmp, 'skutwo'), { recursive: true });

  process.env.SITE_IMPORT_FIXTURES = tmp;
  delete process.env.VERCEL;
  process.env.ADMIN_EMAILS = 'sagit@x.com';
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
});
after(() => { delete (globalThis as any).__DP_TEST_ADMIN_DB__; delete process.env.SITE_IMPORT_FIXTURES; if (tmp) rmSync(tmp, { recursive: true, force: true }); });

const call = (method: string, url: string, body?: unknown) => new Request(`https://app.test${url}`, {
  method, headers: { 'content-type': 'application/json', authorization: `Bearer ${AVIV}` }, body: body === undefined ? undefined : JSON.stringify(body),
});
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const job = (id: string) => tables.site_import_jobs.find((j) => j.id === id)!;
const items = (id: string, kind?: string) => tables.site_import_items.filter((i) => i.job_id === id && (!kind || i.kind === kind));
const of = (t: string, b: string) => (tables[t] ?? []).filter((r) => r.business_id === b);

async function drive(id: string, until: string[], o: { hardStop?: () => number } = {}) {
  for (let n = 0; n < 40; n++) {
    resetPoliteness();
    await runJob(db as any, id, { appOrigin: 'https://app.test', ms: 30_000, hardStop: o.hardStop?.() });
    const j = job(id);
    if (until.includes(j.status)) return j;
    j.next_run_at = new Date(0).toISOString();
    j.lease_until = null;
  }
  const j = job(id);
  throw new Error(`stuck in ${j.status} at ${JSON.stringify(j.cursor)} — ${j.last_error}`);
}
async function create(n: number, url: string) {
  resetRateLimits();
  const r = await list.POST(call('POST', '/api/admin/site-import', { businessId: n >= 10 ? BX(n) : B(n), url, consent: true, consentNote: 'בעלת האתר, בוואטסאפ' }));
  const body = await r.json() as any;
  assert.equal(r.status, 201, JSON.stringify(body));
  return body.job.id as string;
}
async function patch(id: string, body: Record<string, unknown>) {
  resetRateLimits();
  const r = await one.PATCH(call('PATCH', `/api/admin/site-import/${id}`, body), ctx(id));
  return { status: r.status, body: await r.json() as any };
}
async function scanned(n: number, url: string) {
  const id = await create(n, url);
  const j = await drive(id, ['scanned', 'failed']);
  assert.equal(j.status, 'scanned', j.last_error);
  return id;
}

// ---- #1 + #11 + #15 -----------------------------------------------------------------------------------------------------------
test('#1 an owner\'s product linked by SKU stays as it is on the next run; #11 http:// pictures; #15 the logo\'s upload id is kept', async () => {
  const id = await scanned(5, HTTPIMG);
  assert.equal((await patch(id, { action: 'start', confirm: true, options: { applyLogo: true } })).status, 200);
  assert.equal((await drive(id, ['done', 'failed'])).status, 'done', job(id).last_error);

  const mine = () => of('catalog_items', B(5)).find((p) => p.id === OWN)!;
  const check = (run: string) => {
    const p = mine();
    for (const k of ['name', 'price', 'compare_at_price', 'description', 'tags', 'sku', 'publish_online']) assert.deepEqual(p[k], (owner as any)[k], `${run}: ${k} unchanged`);
    assert.equal(of('catalog_media', B(5)).filter((m) => m.item_id === OWN).length, 0, `${run}: no pictures added to the owner's product`);
    assert.equal(of('catalog_variants', B(5)).filter((v) => v.item_id === OWN).length, 0, `${run}: no variants added to the owner's product`);
    assert.equal(of('catalog_options', B(5)).filter((o) => o.item_id === OWN).length, 0, `${run}: no options added`);
  };
  check('first run');
  const link = tables.site_import_links.find((l) => l.business_id === B(5) && l.kind === 'product' && l.dest_id === OWN)!;
  assert.deepEqual([link.state, link.applied], ['done', { [LINKED_ONLY]: true }], 'the link is marked link-only (in applied)');
  assert.equal(items(id, 'product').find((i) => i.dest_id === OWN)!.state, 'linked');

  // #11: http://…/soap-1.jpg was fetched as https://; http://…/soap-2.missing skipped at once, with the reason (1 attempt, not 3)
  const soap = of('catalog_items', B(5)).find((p) => /סבון/.test(p.name))!;
  const soapPics = items(id, 'image').filter((i) => i.parent_source_id === 'p:201' || (i.plan?.itemSourceId === 'p:201'));
  const first = soapPics.find((i) => /soap-1\.jpg$/.test(i.plan.src))!, missing = soapPics.find((i) => /soap-2\.missing$/.test(i.plan.src))!;
  assert.equal(first.state, 'created', JSON.stringify(first));
  assert.ok(of('catalog_media', B(5)).some((m) => m.item_id === soap.id && m.id === first.dest_id));
  assert.equal(missing.state, 'skipped');
  assert.equal(missing.attempts, 1, 'skipped on the first try — no three retries of a refusal');
  assert.match(missing.reason, /http:\/\/.*https:\/\//);

  // #15: the logo's upload id was written into the setting's plan, and the logo is in that folder
  const setting = items(id, 'setting')[0];
  assert.match(setting.plan?.logoUpload ?? '', /^[0-9a-f-]{36}$/);
  const s5 = tables.stores.find((s) => s.id === S(5))!;
  assert.ok(s5.logo_url.includes(`/store/${setting.plan.logoUpload}/`), s5.logo_url);

  // the next run (a new job after the import): nothing of the owner's product changes — before the fix every column was overwritten
  mine().name = owner.name; // (untouched anyway)
  const again = await patch(id, { action: 'rescan' });
  assert.equal(again.status, 201, JSON.stringify(again.body));
  const id2 = again.body.job.id;
  assert.equal((await drive(id2, ['scanned', 'failed'])).status, 'scanned');
  const preview = job(id2).scan.sample.find((x: any) => x.sku === 'TEE');
  assert.equal(preview?.action, 'link', 'the preview says "linked", not "update"');
  assert.equal((await patch(id2, { action: 'start', confirm: true })).status, 200);
  assert.equal((await drive(id2, ['done', 'failed'])).status, 'done', job(id2).last_error);
  check('second run');
  assert.equal(items(id2, 'product').find((i) => i.dest_id === OWN)!.state, 'linked');
  assert.ok(items(id2, 'variant').every((v) => v.state !== 'created'), 'no variant created for it');
});

test('#1 the plan: a link-only product (also the old empty "applied") is linked, updated only with "update by SKU", never re-created', () => {
  const W = 'https://woo.example-shop.test';
  const p = wooProduct(JSON.parse(readFileSync(path.join(__dirname, 'fixtures/site-import/woo/products-1.json'), 'utf8'))[0], W);
  const row = { name: 'של הבעלים', price: 1, sku: p.sku, description: 'x' };
  const d = (applied: Record<string, unknown>, rows = new Map([['own', row]])): DreamState => ({
    itemSlugs: new Set(), collectionSlugs: new Set(), pageSlugs: new Set(), skus: new Map([[p.sku.toLowerCase(), { table: 'catalog_items' as const, id: 'own' }]]),
    links: new Map([[linkKey('product', p.id), { destId: 'own', destTable: 'catalog_items', state: 'done' as const, applied, firstJobId: 'j1' }]]), rows,
  });
  const c = (dream: DreamState, updateBySku = false) => ({ platform: 'woocommerce' as const, options: { ...DEFAULT_OPTIONS, updateBySku }, dream, skus: new SkuBook(dream.skus),
    takenSlugs: new Set<string>(), jobId: 'j2', newId: () => 'new' });
  for (const applied of [{ [LINKED_ONLY]: true }, {}]) {
    const plan = planProduct(p, c(d(applied)));
    assert.equal(plan.action, 'link', JSON.stringify(applied));
    assert.deepEqual([plan.destId, plan.variants.length, plan.images.length], ['own', 0, 0]);
    assert.equal(planProduct(p, c(d(applied), true)).action, 'update', '"update by SKU" ticked: updated');
    const gone = planProduct(p, c(d(applied, new Map())));
    assert.deepEqual([gone.action, gone.reason], ['skip', DELETED_NOTE], 'the owner deleted it: never created by the import');
  }
  assert.equal(isLinkedOnly({ state: 'creating', applied: {} }), false, 'a link still being written is not link-only');
  assert.equal(isLinkedOnly({ state: 'done', applied: { name: 'x' } }), false);
});

// ---- #3 + #4 --------------------------------------------------------------------------------------------------------------------
let nocurJob = '';
test('#3 the source\'s currency is unknown (Shopify meta.json blocked): a blocking finding, the import cannot start', async () => {
  nocurJob = await scanned(6, NOCUR);
  const scan = job(nocurJob).scan;
  assert.deepEqual(scan.currencies, []);
  assert.equal(scan.blocked, true);
  assert.ok(scan.findings.some((f: any) => f.level === 'block' && f.text === UNKNOWN_CURRENCY), JSON.stringify(scan.findings));
  assert.equal((await patch(nocurJob, { action: 'start', confirm: true })).status, 409);
  assert.equal(of('catalog_items', B(6)).length, 0);
});

test('#4 the plan reads only the columns it needs; no progress in 3 calls → PlanStalled; the runner fails the job with the reason', async () => {
  const j = structuredClone(job(nocurJob));
  db.reads.length = 0;
  assert.equal(await planAll({ db: db as any, job: j, fetcher: null as any, deadline: Date.now() + 30_000, cursor: { stage: 'import', step: 'plan' } }, 'import'), true);
  const itemReads = db.reads.filter((r) => r.table === 'site_import_items');
  assert.ok(itemReads.length >= 2);
  assert.ok(itemReads.every((r) => r.cols.trim() !== '*'), 'never select(*) of the items');
  assert.ok(itemReads.some((r) => !/\bsource\b/.test(r.cols)), 'variants / pictures without their source');

  // the deadline is gone before any batch: 1, 2, then the job fails (before: planAt stayed 0 and it looped for ever)
  const cursor: any = { stage: 'import', step: 'plan' };
  const late = () => ({ db: db as any, job: structuredClone(job(nocurJob)), fetcher: null as any, deadline: Date.now() - 1, cursor });
  assert.equal(await planAll(late(), 'import'), false); assert.equal(cursor.planStalls, 1);
  assert.equal(await planAll(late(), 'import'), false); assert.equal(cursor.planStalls, 2);
  await assert.rejects(planAll(late(), 'import'), (e: any) => e instanceof PlanStalled && e.message === PLAN_STALLED);

  // through the runner: reads that take longer than the budget → failed, with the Hebrew reason
  const row = job(nocurJob);
  Object.assign(row, { status: 'importing', cursor: { stage: 'import', step: 'plan', planStalls: 2 }, next_run_at: new Date(0).toISOString(), lease_until: null, lease_token: null });
  const slow = { ...db, from: (t: string) => {
    const q = db.from(t);
    if (t !== 'catalog_items') return q;
    const then = q.then.bind(q);
    q.then = (res: any, rej: any) => new Promise((r) => setTimeout(r, 150)).then(() => then(res, rej));
    return q;
  } };
  const r = await runJob(slow as any, nocurJob, { appOrigin: 'https://app.test', ms: 60 });
  assert.equal(r.status, 'failed');
  assert.equal(job(nocurJob).status, 'failed');
  assert.equal(job(nocurJob).last_error, PLAN_STALLED);
});

// ---- #6 + #7 --------------------------------------------------------------------------------------------------------------------
test('#6 a pause takes the lease: the runner mid-run no longer writes its cursor or progress; a same-job rescan waits for the lease', async () => {
  const id = await create(7, WOO);
  const before = structuredClone(job(id).cursor);
  // the admin pauses while the runner is in its run (right after its first write of items)
  let armed = true;
  db.faults.push((table, op) => {
    if (armed && table === 'site_import_items' && (op === 'upsert' || op === 'insert')) {
      armed = false;
      const j = job(id);
      Object.assign(j, { status: 'paused', lease_token: null, progress: { ...j.progress, pausedFrom: 'scanning', message: 'מושהה' } });
    }
    return null;
  });
  resetPoliteness();
  await runJob(db as any, id, { appOrigin: 'https://app.test', ms: 30_000 });
  assert.equal(armed, false);
  const j = job(id);
  assert.equal(j.status, 'paused');
  assert.equal(j.progress.message, 'מושהה', 'the pause\'s message is not overwritten');
  assert.deepEqual(j.cursor, before, 'the runner\'s later cursor was not saved over the pause');
  // R6: the old runner stopped between requests — none of its later items (categories, products) were written
  assert.deepEqual([...new Set(items(id).map((i) => i.kind))].sort(), ['form', 'setting'].filter((k) => items(id).some((i) => i.kind === k)).sort());
  assert.equal(items(id, 'product').length + items(id, 'collection').length, 0, 'no items of the old run after the pause');

  // the route: pause / cancel clear the token, keep the lease's end at most 60s; a rescan of the same job refuses while it lasts
  Object.assign(j, { status: 'scanning', next_run_at: new Date(0).toISOString(), lease_until: null });
  await db.rpc('site_import_claim', { p_job: id, p_token: 'runner-x', p_seconds: 300 });
  assert.equal(j.lease_token, 'runner-x');
  const leaseEnd = job(id).lease_until;
  assert.equal((await patch(id, { action: 'pause' })).status, 200);
  assert.equal(job(id).lease_token, null, 'R7: the token is cleared');
  assert.equal(job(id).lease_until, leaseEnd, 'R7: lease_until is not touched (never recomputed from a row read earlier)');
  // R7: a resume while that lease lasts: no runner takes it yet, and the screen says it is waiting (not stuck)
  assert.equal((await patch(id, { action: 'resume' })).status, 200);
  assert.equal((await runJob(db as any, id, { appOrigin: 'https://app.test', ms: 5_000 })).ran, false);
  resetRateLimits();
  const view = await (await one.GET(call('GET', `/api/admin/site-import/${id}`), ctx(id))).json() as any;
  assert.match(view.job.waiting ?? '', /ממתינים שהצעד הקודם יסתיים/);
  assert.equal(view.job.lease_until, undefined, 'the lease itself is never shown');
  assert.equal((await patch(id, { action: 'pause' })).status, 200);
  const busy = await patch(id, { action: 'rescan' });
  assert.equal(busy.status, 409);
  assert.equal(busy.body.code, 'busy');
  job(id).lease_until = new Date(Date.now() - 1000).toISOString();
  assert.equal((await patch(id, { action: 'rescan' })).status, 200, 'once the lease ended');
  assert.equal((await patch(id, { action: 'cancel' })).status, 200);
});

test('#7 a cancel stops a running import, and its message stays', async () => {
  const id = await scanned(8, WOO);
  assert.equal((await patch(id, { action: 'start', confirm: true })).status, 200);
  let armed = true;
  db.faults.push((table, op, raw) => {
    if (armed && table === 'catalog_items' && op === 'insert' && raw.business_id === B(8)) {
      armed = false;
      const j = job(id);
      Object.assign(j, { status: 'cancelled', lease_token: null, finished_at: new Date().toISOString(), progress: { ...j.progress, message: 'בוטל' } });
    }
    return null;
  });
  resetPoliteness();
  const r = await runJob(db as any, id, { appOrigin: 'https://app.test', ms: 30_000 });
  assert.equal(armed, false);
  assert.equal(r.done, false);
  const j = job(id);
  assert.equal(j.status, 'cancelled');
  assert.equal(j.progress.message, 'בוטל', 'the cancel\'s message is not overwritten');
  assert.equal(of('catalog_media', B(8)).length, 0, 'stopped: no pictures after the cancel');
  assert.equal(of('store_pages', B(8)).length, 0, 'stopped: no pages after the cancel');
  assert.equal(of('store_redirects', B(8)).length, 0);
});

// ---- #9 + #14 + #15 + #8 --------------------------------------------------------------------------------------------------------
test('#9 no picture without its time before the 60s end; #14 a variant that failed once is tried again; #15 a kept logo upload id is reused; #8 counts', async () => {
  const id = await scanned(9, WOO);
  const setting = items(id, 'setting')[0];
  const KEPT = 'dddddddd-0000-4000-8000-000000000015';
  setting.plan = { logoUpload: KEPT };   // as an earlier attempt left it
  assert.equal((await patch(id, { action: 'start', confirm: true, options: { applyLogo: true } })).status, 200);

  // #14: the first variant insert of this business fails once
  let armed = true;
  db.faults.push((table, op, raw) => (armed && table === 'catalog_variants' && op === 'insert' && raw.business_id === B(9)
    ? (armed = false, { code: '57P01', message: 'terminating connection' }) : null));

  // #9: 35s to the hard end (< imageMs 30s + 10s): products are written, no picture is started
  resetPoliteness();
  await runJob(db as any, id, { appOrigin: 'https://app.test', ms: 30_000, hardStop: Date.now() + 35_000 });
  assert.equal(armed, false, 'the variant fault fired');
  assert.ok(of('catalog_items', B(9)).length >= 4, 'the products are written');
  assert.equal(of('catalog_media', B(9)).length, 0, 'no picture started without its time');
  assert.equal(job(id).status, 'importing');
  assert.equal(job(id).cursor.step, 'images');
  // the variant that failed with its product was kept pending (not failed at once) and the variants step created it
  const failedOnce = items(id, 'variant').find((v) => v.attempts === 2);
  assert.ok(failedOnce, `tried twice: ${JSON.stringify(items(id, 'variant').map((v) => [v.state, v.attempts]))}`);
  assert.equal(failedOnce!.state, 'created');

  job(id).lease_until = null;
  const j = await drive(id, ['done', 'failed']);
  assert.equal(j.status, 'done', j.last_error);
  assert.ok(of('catalog_media', B(9)).length > 0, 'the pictures, in a call with the time for them');
  const v = items(id, 'variant').find((x) => x.id === failedOnce!.id)!;
  assert.deepEqual([v.state, v.attempts], ['created', 2], 'tried again and created');
  assert.ok(items(id, 'variant').every((x) => x.state !== 'failed'));
  const tee = of('catalog_items', B(9)).find((p) => p.sku === 'TEE')!;
  assert.equal(of('catalog_variants', B(9)).filter((x) => x.item_id === tee.id).length, items(id, 'variant').length);

  // #15: the upload id the setting's plan had is the logo's folder (a retry writes the same files — no orphans)
  assert.ok(tables.stores.find((s) => s.id === S(9))!.logo_url.includes(`/store/${KEPT}/`));

  // #8: counted by the database — no rows of the items are read for the counts
  db.reads.length = 0;
  const counts = await itemCounts(db as any, job(id));
  assert.ok(db.reads.filter((r) => r.table === 'site_import_items').every((r) => r.head && r.rows === 0));
  const manual: Record<string, Record<string, number>> = {};
  for (const i of items(id)) { manual[i.kind] ||= {}; manual[i.kind][i.state] = (manual[i.kind][i.state] ?? 0) + 1; }
  assert.deepEqual(counts, manual);
});

test('#8 the screen waits ~5s after a step that did not run (another runner holds the job), not at all after one that ran', () => {
  assert.equal(STEP_IDLE_MS, 5_000);
  assert.equal(stepPause({ ran: false }), 5_000);
  assert.equal(stepPause(null), 5_000);
  assert.equal(stepPause({ ran: true }), 0);
  const panel = readFileSync(path.join(__dirname, '../src/features/admin/SiteImportPanel.tsx'), 'utf8');
  assert.match(panel, /stepPause\(s\?\.run\)/, 'the step loop uses it');
});

// ---- #10, #13 -------------------------------------------------------------------------------------------------------------------
test('#10 the fixtures never in production (nor on Vercel)', () => {
  const env = process.env as Record<string, string | undefined>;
  const was = env.NODE_ENV;
  try {
    env.NODE_ENV = 'production';
    assert.equal(fixturesDir(), null);
    env.NODE_ENV = 'test';
    assert.equal(fixturesDir(), path.resolve(tmp));
    env.VERCEL = '1';
    assert.equal(fixturesDir(), null);
  } finally { if (was === undefined) delete env.NODE_ENV; else env.NODE_ENV = was; delete env.VERCEL; }
});

test('#13 a businessId that is not a uuid → 400 (not "run the migration")', async () => {
  resetRateLimits();
  const g = await list.GET(call('GET', '/api/admin/site-import?businessId=not-a-uuid'));
  assert.equal(g.status, 400);
  assert.doesNotMatch(JSON.stringify(await g.json()), /20261213007500/);
  resetRateLimits();
  const p = await list.POST(call('POST', '/api/admin/site-import', { businessId: "x' or 1=1", url: WOO, consent: true, consentNote: 'x' }));
  assert.equal(p.status, 400);
});

// ---- #2 -------------------------------------------------------------------------------------------------------------------------
test('#2 the undici requester streams the body: a gzip bomb is cut at maxBytes; it asks for no compression; 204 has no body', async () => {
  const bomb = zlib.gzipSync(Buffer.alloc(64 * 1024 * 1024));   // 64MB of zeros, ~64KB on the wire
  const seen: string[] = [];
  const server = http.createServer((req, res) => {
    seen.push(String(req.headers['accept-encoding'] ?? ''));
    if (req.url === '/empty') { res.writeHead(204); res.end(); return; }
    if (req.url === '/small') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('hello'); return; }
    res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' });   // compressed although asked not to
    res.end(bomb);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as any).port;
  const deps = (p: string) => ({ lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: (_u: URL, init: any) => undiciRequest(new URL(`http://127.0.0.1:${port}${p}`), init) });
  try {
    const mem = process.memoryUsage().rss;
    await assert.rejects(safeFetchPublic('https://bomb.example-shop.test/', { maxBytes: 1024 * 1024, timeoutMs: 10_000 }, deps('/bomb')),
      (e: any) => e instanceof BlockedUrlError && /too large/.test(e.message));
    assert.ok(process.memoryUsage().rss - mem < 48 * 1024 * 1024, 'the 64MB body was never held whole');
    assert.equal(seen[0], 'identity');
    const ok = await safeFetchPublic('https://bomb.example-shop.test/small', { maxBytes: 1024, timeoutMs: 5_000 }, deps('/small'));
    assert.equal(new TextDecoder().decode(ok.bytes), 'hello');
    const none = await safeFetchPublic('https://bomb.example-shop.test/empty', { maxBytes: 1024, timeoutMs: 5_000 }, deps('/empty'));
    assert.deepEqual([none.status, none.bytes.byteLength], [204, 0]);
  } finally { server.close(); }
});

// ---- second review ---------------------------------------------------------------------------------------------------------------
test('R1 a run that dies before the link\'s "done": the owner\'s product is still link-only, and the next run leaves it alone', async () => {
  const id = await scanned(10, WOO);
  assert.equal((await patch(id, { action: 'start', confirm: true })).status, 200);
  // every "done" of the link-only link of this job fails (the function is killed between the two writes) — the item ends failed
  const fault = (table: string, op: string, raw: any) => (table === 'site_import_links' && op === 'update' && raw.last_job_id === id && raw.applied?.[LINKED_ONLY]
    ? { code: '57P01', message: 'terminating connection' } : null);
  db.faults.push(fault);
  try { assert.equal((await drive(id, ['done', 'failed'])).status, 'done', job(id).last_error); }
  finally { db.faults.splice(db.faults.indexOf(fault), 1); }
  const own = items(id, 'product').find((i) => i.plan?.destId === OWN10)!;
  assert.equal(own.state, 'failed');
  const link = tables.site_import_links.find((l) => l.business_id === BX(10) && l.kind === 'product' && l.dest_id === OWN10)!;
  assert.equal(link.state, 'creating', 'never marked done');
  assert.deepEqual(link.applied, { [LINKED_ONLY]: true }, 'marked link-only from its first write');

  const id2 = (await patch(id, { action: 'rescan' })).body.job.id;
  assert.equal((await drive(id2, ['scanned', 'failed'])).status, 'scanned');
  assert.equal((await patch(id2, { action: 'start', confirm: true })).status, 200);
  assert.equal((await drive(id2, ['done', 'failed'])).status, 'done', job(id2).last_error);
  const p = of('catalog_items', BX(10)).find((x) => x.id === OWN10)!;
  for (const k of ['name', 'price', 'description', 'tags', 'sku']) assert.deepEqual(p[k], (owner as any)[k], `${k} unchanged`);
  assert.equal(of('catalog_variants', BX(10)).filter((v) => v.item_id === OWN10).length, 0);
  assert.equal(of('catalog_media', BX(10)).filter((m) => m.item_id === OWN10).length, 0);
  assert.equal(items(id2, 'product').find((i) => i.dest_id === OWN10)!.state, 'linked');
});

test('R3 + R4 an "update by SKU" run reports "updated" and keeps the product link-only: a later plain run does not sync the new price', async () => {
  const id = await scanned(11, SKU2);
  assert.equal((await patch(id, { action: 'start', confirm: true, options: { updateBySku: true } })).status, 200);
  assert.equal((await drive(id, ['done', 'failed'])).status, 'done', job(id).last_error);
  const own = () => of('catalog_items', BX(11)).find((x) => x.id === OWN11)!;
  assert.equal(Number(own().price), 29.9, 'updated by SKU: the source\'s price');
  const it = items(id, 'product').find((i) => i.dest_id === OWN11)!;
  assert.equal(it.state, 'updated', 'R4: an owner\'s product is never reported "created"');
  const link = tables.site_import_links.find((l) => l.business_id === BX(11) && l.kind === 'product' && l.dest_id === OWN11)!;
  assert.equal(link.applied[LINKED_ONLY], true, 'still link-only after the update');

  // the source's price changes; a run without the tick
  const file = path.join(tmp, 'skutwo/products-1.json');
  const prods = JSON.parse(readFileSync(file, 'utf8'));
  Object.assign(prods[0].prices, { price: '1990', regular_price: '1990', sale_price: '1990' });
  writeFileSync(file, JSON.stringify(prods));
  const id2 = (await patch(id, { action: 'rescan' })).body.job.id;
  assert.equal((await drive(id2, ['scanned', 'failed'])).status, 'scanned');
  assert.equal((await patch(id2, { action: 'start', confirm: true })).status, 200);
  assert.equal((await drive(id2, ['done', 'failed'])).status, 'done', job(id2).last_error);
  assert.equal(Number(own().price), 29.9, 'the price stays — the owner\'s product is not synced without the tick');
  assert.equal(items(id2, 'product').find((i) => i.dest_id === OWN11)!.state, 'linked');
});

test('R5 a cancel just before the settings step: no logo, contacts or colours are written', async () => {
  const id = await scanned(12, WOO);
  assert.equal((await patch(id, { action: 'start', confirm: true, options: { applyLogo: true, applyContact: true, applyColors: true } })).status, 200);
  const j = job(id);
  j.cursor = { stage: 'import', step: 'settings' };
  // the admin cancels right after the runner took the job (once it loaded it): the next step must not run
  let loaded = false;
  const racing = { ...db, from: (t: string) => {
    const q = db.from(t);
    if (t !== 'site_import_jobs' || loaded) return q;
    const then = q.then.bind(q);
    q.then = (res: any, rej: any) => then((r: any) => {
      if (r?.data?.id === id) { loaded = true; Object.assign(j, { status: 'cancelled', lease_token: null, progress: { ...j.progress, message: 'בוטל' } }); }
      return res(r);
    }, rej);
    return q;
  } };
  resetPoliteness();
  await runJob(racing as any, id, { appOrigin: 'https://app.test', ms: 30_000 });
  assert.equal(loaded, true);
  const st = tables.stores.find((x) => x.id === SX(12))!;
  assert.deepEqual([st.logo_url, st.phone, st.whatsapp, st.email], ['', '', '', ''], 'no store details written after the cancel');
  assert.deepEqual(tables.store_theme_versions.find((t) => t.id === 'tv12')!.settings, { colors: { primary: '#111111' } }, 'no colours');
  assert.equal(items(id, 'setting')[0].state, 'pending');
  assert.deepEqual([job(id).status, job(id).progress.message], ['cancelled', 'בוטל']);
});

test('R7 the "waiting" text: only for a running job whose lease has not ended', async () => {
  const { waitingText } = await import('../src/lib/server/site-import/api');
  const soon = new Date(Date.now() + 30_000).toISOString();
  assert.match(waitingText({ status: 'importing', lease_until: soon }) ?? '', /ממתינים.*30 שניות/);
  assert.equal(waitingText({ status: 'paused', lease_until: soon }), null);
  assert.match(waitingText({ status: 'importing', lease_until: new Date(Date.now() + 120_000).toISOString() }) ?? '', /תוך כשתי דקות/);
  assert.equal(waitingText({ status: 'scanning', lease_until: null }), null);
  assert.equal(waitingText({ status: 'scanning', lease_until: new Date(Date.now() - 1000).toISOString() }), null);
});

test('2.127.1: WordPress 400 past the last page ends a WooCommerce list (with a note); page 1, or Shopify, is still a problem', async () => {
  const { pageJson } = await import('../src/lib/server/site-import/scan');
  const { FetchProblem } = await import('../src/lib/server/site-import/fetch');
  const fetcher = { json: async () => { throw new FetchProblem(400, 'האתר החזיר שגיאה 400'); } } as any;
  const ctx = (platform: string, page: number) => ({ fetcher, cursor: { page } as any, job: { platform } as any });
  const woo2 = ctx('woocommerce', 2);
  assert.deepEqual(await pageJson(woo2, 'https://x.example-shop.test/wp-json/wp/v2/pages?page=2'), { status: 200, body: [] });
  assert.match(woo2.cursor.findings[0].text, /סוף הרשימה/);
  await assert.rejects(pageJson(ctx('woocommerce', 1), 'u'), /400/);
  await assert.rejects(pageJson(ctx('shopify', 2), 'u'), /400/);
});

test('2.127.2: products without SKUs, Hebrew slugs and a picture listed twice scan and import (one item per source id; SKU wc-<id>)', async () => {
  const id = await scanned(14, NOSKU);
  const keys = items(id).map((i) => `${i.kind}|${i.source_id}`);
  assert.equal(new Set(keys).size, keys.length, 'one item per (kind, source_id)');
  assert.equal((await patch(id, { action: 'start', confirm: true })).status, 200);
  assert.equal((await drive(id, ['done', 'failed'])).status, 'done', job(id).last_error);
  const made = of('catalog_items', BX(14));
  assert.ok(made.length >= 4, `products created (${made.length})`);
  for (const p of made) assert.match(String(p.sku ?? ''), /^wc-\d+(-\d+)?$/, `SKU of ${p.name}: ${p.sku}`);
  assert.equal(new Set(made.map((p) => p.slug)).size, made.length, 'unique slugs');
  const media = of('catalog_media', BX(14));
  for (const p of made) {
    const paths = media.filter((m) => m.item_id === p.id).map((m) => m.path);
    assert.equal(new Set(paths).size, paths.length, `no picture twice on ${p.name}`);
  }
});

test('2.127.2: two long page-picture addresses that differ only at the end keep two keys', async () => {
  const { pageImageSourceId } = await import('../src/features/site-import/plan');
  const base = 'https://x.example-shop.test/wp-content/uploads/' + '%d7%a9'.repeat(40);
  const a = pageImageSourceId('pg:1', `${base}-1.jpg`), b = pageImageSourceId('pg:1', `${base}-2.jpg`);
  assert.notEqual(a, b);
  assert.ok(a.length <= 200 && b.length <= 200);
  assert.equal(pageImageSourceId('pg:1', 'https://x.example-shop.test/a.jpg'), 'pg:1/https://x.example-shop.test/a.jpg', 'a short address keeps its key');
});
