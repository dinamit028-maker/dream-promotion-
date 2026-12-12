/**
 * "ייבוא אתר" (2.127.0, CLAUDE.md "ייבוא אתר") in a real browser (Chromium via Playwright). The server routes are the real ones —
 * /api/admin/site-import/** run here, in the test's process, with SITE_IMPORT_FIXTURES (the synthetic sites of
 * tests/fixtures/site-import — no network, no real site) on the in-memory database of tests/site-import-fake.ts (its storage keeps
 * the files' metadata, which registerPicture checks). The app shell runs on fake-supabase.ts as in the other e2e tests.
 * The path: before migration 7500 the tab says which migration → the platform owner picks a business, a WooCommerce address, the
 * consent and "מי אישר ואיך" → the scan (nothing written to Dream) → the preview → "ייבוא כטיוטות" → the progress → the report
 * and its CSV; a phone fits; a business whose store is live gets the warning.
 * Run: npx -y tsx tests/e2e/site-import.e2e.ts   (starts `next dev` on port 3257)   Screenshots: tests/e2e/shots/site-import-*.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';
import { siteImportDb } from '../site-import-fake';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_SITE_IMPORT_PORT ?? 3257);
const BASE = `http://localhost:${PORT}`;
const SHOTS = path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000002a1', BIZ2 = 'b0000000-0000-4000-8000-0000000002a2';
const STORE = 'c0000000-0000-4000-8000-0000000002a1', STORE2 = 'c0000000-0000-4000-8000-0000000002a2';
const AVIV = 'a0000000-0000-4000-8000-0000000002a1';
const DESK = { width: 1440, height: 900 };
const PHONE_VIEW = { width: 390, height: 844 };
const DREAM = ['catalog_items', 'catalog_options', 'catalog_variants', 'catalog_media', 'catalog_collections', 'catalog_collection_items', 'store_pages', 'stores', 'store_redirects', 'store_theme_versions'];

function shell(): Tables {
  const base = { user_id: AVIV, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  return {
    businesses: [{ id: BIZ, name: 'סבונים של שגית', slug: 'soaps', status: 'active', paid_until: null, grace_days: 0, modules: ['dream'] }],
    brands: [{ ...base, name: 'סבונים של שגית', onboarded: true, industry: 'חנות', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    business_members: [{ business_id: BIZ, user_id: AVIV, role: 'owner', access: 'full' }],
    profiles: [{ id: AVIV, full_name: 'אביב', email: 'aviv@dream.test', current_business_id: BIZ, is_super_admin: true }],
    business_locations: [{ id: BIZ, business_id: BIZ, name: 'ראשי', kind: 'clinic', address: '', phone: '', hours: '', active: true, sort: 0, created_at: '2026-01-01T00:00:00Z' }],
    registers: [{ id: BIZ, business_id: BIZ, location_id: BIZ, name: 'קופה 1', device: '', active: true, sort: 0, created_at: '2026-01-01T00:00:00Z' }],
  };
}

async function waitForServer(dev: ChildProcess) {
  let out = '';
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`next dev did not start:\n${out}`)), 120_000);
    const on = (b: Buffer) => { out += b.toString(); if (/Ready|ready on|started server/i.test(out)) { clearTimeout(t); resolve(); } };
    dev.stdout?.on('data', on); dev.stderr?.on('data', on);
    dev.on('exit', (c) => { clearTimeout(t); reject(new Error(`next dev exited ${c}\n${out}`)); });
  });
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  process.env.SITE_IMPORT_FIXTURES = path.join(ROOT, 'tests/fixtures/site-import');
  delete process.env.VERCEL;
  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'http://sb.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  const results: { name: string; ok: boolean; error?: string }[] = [];
  const browser = await (async () => { await waitForServer(dev); return chromium.launch(); })();
  for (let i = 0; i < 3; i++) { const ok = await fetch(`${BASE}/admin`).then((r) => r.ok, () => false); if (ok) break; }
  const fake = new FakeSupabase(shell(), { businessId: BIZ, userId: AVIV, email: 'aviv@dream.test' });

  // ---- the real site-import routes, here, on the in-memory database of the importer ----
  const tables: Record<string, any[]> = {
    profiles: [{ id: AVIV, is_super_admin: true }],
    businesses: [{ id: BIZ }, { id: BIZ2 }],
    stores: [
      { id: STORE, business_id: BIZ, status: 'draft', slug: 'soaps', currency: 'ILS', logo_url: '', phone: '', whatsapp: '', email: '' },
      { id: STORE2, business_id: BIZ2, status: 'published', slug: 'live', currency: 'ILS', logo_url: '', phone: '', whatsapp: '', email: '' },
    ],
    store_theme_versions: [{ id: 'tv-e2e', business_id: BIZ, store_id: STORE, status: 'draft', template: 'bags', settings: {} }],
  };
  const db = siteImportDb(tables);
  // the token of the browser's session: its subject is the user (the fake of the shell never checks it either)
  (db as any).auth = { getUser: async (t: string) => {
    try { const p = JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()); return { data: { user: { id: p.sub, email: p.email } } }; }
    catch { return { data: { user: null } }; }
  } };
  let migration = false;
  const before7500 = { ...db, from: (t: string) => (t === 'site_import_jobs' && !migration
    ? { select: () => ({ limit: async () => ({ data: null, error: { code: '42P01', message: 'relation "site_import_jobs" does not exist' } }), eq: () => ({ order: () => ({ limit: async () => ({ data: null, error: { code: '42P01', message: 'no' } }) }) }) }) }
    : db.from(t)) };
  (globalThis as any).__DP_TEST_ADMIN_DB__ = before7500;
  const list = await import('../../src/app/api/admin/site-import/route');
  const one = await import('../../src/app/api/admin/site-import/[id]/route');
  const step = await import('../../src/app/api/admin/site-import/[id]/step/route');
  const report = await import('../../src/app/api/admin/site-import/[id]/report/route');
  const serve = async (route: any) => {
    const req = route.request();
    const u = new URL(req.url());
    const r0 = new Request(req.url(), { method: req.method(), headers: await req.allHeaders(), body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer() });
    const parts = u.pathname.split('/').filter(Boolean); // api admin site-import [id] [step|report]
    const ctx = { params: Promise.resolve({ id: parts[3] ?? '' }) };
    const r = !parts[3] ? (r0.method === 'GET' ? await list.GET(r0) : await list.POST(r0))
      : parts[4] === 'step' ? await step.POST(r0, ctx)
      : parts[4] === 'report' ? await report.GET(r0, ctx)
      : r0.method === 'GET' ? await one.GET(r0, ctx) : await one.PATCH(r0, ctx);
    const headers: Record<string, string> = {};
    r.headers.forEach((v, k) => { headers[k] = v; });
    return route.fulfill({ status: r.status, body: Buffer.from(await r.arrayBuffer()), headers });
  };

  const errors: string[] = [];
  const calls: string[] = [];
  async function context(viewport: { width: number; height: number }) {
    const phone = viewport.width < 600;
    const ctx = await browser.newContext({ viewport, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', acceptDownloads: true,
      ...(phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
    await ctx.addInitScript(([k, v]: string[]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, ['sb-sb-auth-token', JSON.stringify(session(AVIV, 'aviv@dream.test'))]);
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    await ctx.route('http://sb.test/**', async (route: any) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const r = fake.handle(req.method(), req.url(), await req.allHeaders(), req.postData());
      calls.push(`${r.status} ${req.method()} ${req.url().replace('http://sb.test', '').slice(0, 120)}`); calls.splice(0, calls.length - 14);
      return route.fulfill({ status: r.status, body: r.body ?? '', headers: { ...(r.headers ?? {}), ...cors } });
    });
    await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: { id: BIZ, name: 'סבונים של שגית', state: 'active' },
      businesses: [{ id: BIZ, name: 'סבונים של שגית', state: 'active' }], superAdmin: true, access: 'full', modules: ['dream'] } }));
    await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: true, superAdmin: true } }));
    await ctx.route(`${BASE}/api/admin/costs**`, (r: any) => r.fulfill({ status: 404, json: { code: 'not_here' } }));
    // the shape of /api/admin/businesses (the "עסקים" tab reads it too)
    const biz = (id: string, name: string) => ({ id, name, slug: id.slice(-4), status: 'active', paidUntil: null, graceDays: 0, lockReason: '', state: 'active', daysLeft: null,
      endingSoon: false, modules: ['dream'], members: [], locations: [], assets: 0, missing: [], month: { posts: 0, leads: 0, costUsd: 0 }, milestones: {} });
    await ctx.route(`${BASE}/api/admin/businesses`, (r: any) => r.fulfill({ json: { current: BIZ, unassignedAssets: 0,
      businesses: [biz(BIZ, 'סבונים של שגית'), biz(BIZ2, 'חנות באוויר')] } }));
    await ctx.route(`${BASE}/api/admin/site-import**`, (r: any) => serve(r));
    ctx.setDefaultTimeout(30_000); ctx.setDefaultNavigationTimeout(180_000);
    const page = await ctx.newPage();
    page.on('pageerror', (e: Error) => errors.push(e.message));
    if (process.env.SITE_IMPORT_DEBUG) page.on('console', (m: any) => { if (m.type() === 'error') console.log(`console: ${m.text().slice(0, 600)}`); });
    return { ctx, page };
  }
  const { ctx: deskCtx, page } = await context(DESK);
  const goto = async (to: string, p: any = page) => {
    try { return await p.goto(`${BASE}${to}`, { waitUntil: 'domcontentloaded' }); }
    catch (e: any) { if (!/ERR_ABORTED/.test(String(e?.message))) throw e; return p.goto(`${BASE}${to}`, { waitUntil: 'domcontentloaded' }); }
  };
  const run = async (name: string, fn: () => Promise<void>) => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('the step did not end in 180s')), 180_000); });
    try { await Promise.race([fn(), late]); results.push({ name, ok: true }); console.log(`ok - ${name}`); }
    catch (e: any) { results.push({ name, ok: false, error: e.message }); console.log(`not ok - ${name}\n  ${String(e.message).split('\n').slice(0, 8).join('\n  ')}\n  last requests:\n    ${calls.join('\n    ')}`);
      await page.screenshot({ path: path.join(SHOTS, `site-import-fail-${results.length}.png`), timeout: 10_000 }).catch(() => null); }
    finally { clearTimeout(timer); }
  };
  const shot = async (name: string, p: any = page) => { await p.waitForTimeout(400); await p.screenshot({ path: path.join(SHOTS, name), fullPage: true }); };
  const fits = async (p: any, what: string) => {
    const w = await p.evaluate(() => ({ doc: document.documentElement.scrollWidth, view: window.innerWidth }));
    assert.ok(w.doc <= w.view + 1, `${what}: no sideways scroll (${w.doc} > ${w.view})`);
  };
  const openTab = async (p: any = page) => {
    await goto('/admin?tab=site-import', p);
    await p.getByRole('button', { name: 'ייבוא אתר' }).waitFor({ timeout: 120_000 });
    await p.getByRole('button', { name: 'ייבוא אתר' }).click();
  };
  const pick = async (id: string, p: any = page) => {
    const select = p.locator('select[aria-label="עסק"]');
    await select.waitFor({ timeout: 60_000 });
    await select.locator('option', { hasText: 'סבונים' }).waitFor({ state: 'attached' });
    await select.selectOption(id);
  };

  try {
    await run('before migration 7500: the tab says which migration', async () => {
      await openTab();
      await page.getByText(/20261213007500/).waitFor({ timeout: 60_000 });
      await shot('site-import-0-migration.png');
    });

    await run('scan: a WooCommerce address with consent → the preview, nothing written to Dream', async () => {
      migration = true;
      (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
      await openTab();
      await pick(BIZ);
      await page.getByLabel('כתובת האתר').fill('https://woo.example-shop.test/');
      const scanButton = page.getByRole('button', { name: 'סריקה' });
      assert.equal(await scanButton.isDisabled(), true, 'no scan without the consent');
      await page.getByText('בעל/ת האתר אישר/ה').click();
      await page.getByLabel('מי אישר ואיך').fill('שגית, בוואטסאפ, 12.12');
      await scanButton.click();
      await page.getByText('תצוגה מקדימה — שום דבר לא נכתב עדיין.').waitFor({ timeout: 120_000 });
      assert.deepEqual(db.log.filter((w) => DREAM.includes(w.table)), [], 'the scan wrote nothing to Dream');
      await page.getByText(/עמודים שנראים כמו מדיניות/).waitFor();
      await page.getByRole('cell', { name: /סבון זית/ }).first().waitFor();
      await shot('site-import-1-preview.png');
    });

    await run('import as drafts → progress → the report and its CSV', async () => {
      await page.getByText('להעתיק טלפון, וואטסאפ ומייל').click();
      const go = page.getByRole('button', { name: 'ייבוא כטיוטות' });
      assert.equal(await go.isDisabled(), true, 'no import without the confirmation');
      await page.getByText('בדקתי את התצוגה המקדימה').click();
      await go.click();
      await page.getByTestId('site-import-report').waitFor({ timeout: 150_000 });
      const items = tables.catalog_items.filter((r) => r.business_id === BIZ);
      assert.equal(items.length, 4);
      assert.ok(items.every((r) => r.publish_online === false), 'nothing on the site');
      assert.ok(db.log.filter((w) => DREAM.includes(w.table)).every((w) => w.row.business_id === BIZ), 'the business of the job only');
      assert.equal(tables.stores.find((s) => s.id === STORE)!.phone, '03-555-0100');
      assert.equal(tables.stores.find((s) => s.id === STORE)!.status, 'draft');
      await page.locator('[data-status="done"]').waitFor();
      await page.getByText('מחיר מבצע יובא כמחיר קבוע').first().waitFor();
      await shot('site-import-2-report.png');
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'הורדת הדוח (CSV)' }).click()]);
      const bytes = readFileSync(await download.path());
      assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'a BOM for Excel');
      assert.match(bytes.toString('utf8'), /סבון/);
      await page.getByRole('button', { name: 'עמודים', exact: true }).click();
      await page.getByText(/ייתכן שזו מדיניות/).first().waitFor();
    });

    await run('a phone: the report fits', async () => {
      const { ctx, page: phone } = await context(PHONE_VIEW);
      await openTab(phone);
      await pick(BIZ, phone);
      await phone.getByText('היסטוריה').waitFor({ timeout: 60_000 });
      await phone.locator('button', { hasText: 'woo.example-shop.test' }).first().click();
      await phone.getByTestId('site-import-report').waitFor({ timeout: 60_000 });
      await fits(phone, 'the report on a phone');
      await shot('site-import-3-phone.png', phone);
      await ctx.close();
    });

    await run('a business whose store is live: the warning', async () => {
      await openTab();
      await pick(BIZ2);
      await page.getByText(/החנות של העסק כבר באוויר/).waitFor({ timeout: 60_000 });
      await shot('site-import-4-live-store.png');
    });

    assert.deepEqual(errors, [], `page errors: ${errors.join(' · ')}`);
  } finally {
    await deskCtx.close().catch(() => null);
    await browser.close().catch(() => null);
    try { process.kill(-dev.pid!, 'SIGTERM'); } catch { /* gone */ }
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (errors.length) console.log(`page errors: ${errors.join(' · ')}`);
  process.exit(failed.length || errors.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
