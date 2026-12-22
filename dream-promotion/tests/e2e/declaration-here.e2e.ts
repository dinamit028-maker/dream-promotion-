/**
 * 2.148 — the declaration on the clinic's tablet, at 390 and 1024: "סיום — חזרה לתוכנה" on the thank-you screen (only with
 * ?here=1; it closes the tab the card opened, a tab a script may not close goes to the calendar), and the box "ההצהרה נחתמה
 * עכשיו" on the card: a declaration signed in the last 30 minutes with no copy, gone once there is one, never for an older one.
 * The same harness as declaration-copy.e2e.ts (the real routes on the fake's tables).
 * Run: LC_ALL=C.UTF-8 npx -y tsx tests/e2e/declaration-here.e2e.ts  (next dev on port 3298; HERE_SHOTS=<dir>)
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';
import { fakeDb } from '../fakedb';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_HERE_PORT ?? 3298);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.HERE_SHOTS ?? path.join(ROOT, 'docs/screenshots/2.148.0');
const BIZ = 'b0000000-0000-4000-8000-0000000002c1';
const OWNER = 'a0000000-0000-4000-8000-0000000002c1';
const NOA = 'd0000000-0000-4000-8000-0000000002c1';
const DANA = 'd0000000-0000-4000-8000-0000000002c2';
const LASER = 'e0000000-0000-4000-8000-0000000002c1';
const TPL = 'f0000000-0000-4000-8000-0000000002c1';
const PHONE = { width: 390, height: 844 };
const TABLET = { width: 1024, height: 768 };

function seed(): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  const lead = (id: string, name: string, phone: string) => ({ ...base, id, name, phone, source: 'ידני', status: 'נסגר', date: '2026-01-01', tags: [], value: 0, notes: '' });
  return {
    brands: [{ ...base, name: 'קליניקת בדיקה', onboarded: true, industry: 'קוסמטיקה', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    businesses: [{ id: BIZ, name: 'קליניקת בדיקה', status: 'active', paid_until: null, grace_days: 0 }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }],
    profiles: [{ id: OWNER, is_super_admin: false }],
    leads: [lead(NOA, 'נועה בדיקה', '050-0000011'), lead(DANA, 'דנה בדיקה', '')],
    treatment_types: [{ id: LASER, business_id: BIZ, name: 'לייזר', active: true, sort: 0 }],
    client_treatments: [],
    declaration_templates: [{ id: TPL, family_id: TPL, business_id: BIZ, title: 'הצהרת בריאות ללייזר', treatment_type_ids: [LASER], version: 1, status: 'approved', valid_days: 365,
      fields: [{ key: 'chronic', type: 'yesno', label: 'האם את/ה סובל/ת ממחלה כרונית?', required: true }], acks: ['ידוע לי שהתוצאות אינן מובטחות'], created_at: '2026-01-01T00:00:00Z' }],
    declaration_requests: [], declarations: [], declaration_copy_links: [],
    lead_activities: [], appointments: [], booking_services: [], content: [], media: [], ad_drafts: [], pronunciations: [], push_subscriptions: [],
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
  const axePath = [path.join(ROOT, 'node_modules/axe-core/axe.min.js'), path.join(ROOT, '../storefront/node_modules/axe-core/axe.min.js')].find((f) => existsSync(f));
  assert.ok(axePath, 'axe-core is missing — run `npm ci` in storefront/');
  const axeSrc = readFileSync(axePath!, 'utf8');
  mkdirSync(SHOTS, { recursive: true });
  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  assert.ok(/utf-?8/i.test(process.env.LC_ALL || process.env.LANG || ''), 'run with LC_ALL=C.UTF-8 — Chromium needs it for Hebrew file names');
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'http://sb.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  const results: { name: string; ok: boolean }[] = [];
  const notes: string[] = [];
  let browser: any;
  try {
    await waitForServer(dev);
    browser = await chromium.launch();
    for (const p of ['/leads', '/h/x', '/hc/x']) for (let i = 0; i < 3; i++) if (await fetch(`${BASE}${p}`).then((r) => r.ok, () => false)) break;
    const fake = new FakeSupabase(seed(), { businessId: BIZ, userId: OWNER, email: 'owner@clinic.example.test' });

    // ---- the real routes, here, on a service-role client of the same tables ----
    const files = new Map<string, Buffer>();
    (globalThis as any).__DP_TEST_ADMIN_DB__ = {
      // signed_at / valid_until are set by the database's trigger (migration 4100) — stood in for here
      from: (t: string) => fakeDb(fake.tables, { onInsert: (table, row) => {
        if (table === 'declarations') { row.signed_at = new Date().toISOString(); row.valid_until = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10); }
        if (table === 'declaration_requests') row.sent_at ??= new Date().toISOString();   // the trigger's now() (migration 4100)
        return null;
      } }).from(t),
      auth: { getUser: async () => ({ data: { user: { id: OWNER } } }) },
      rpc: async (fn: string) => ({ data: fn === 'business_for_user' ? BIZ : fn === 'client_files_allowed_for' || fn === 'client_file_owner_for' ? true : null, error: null }),
      storage: { from: () => ({
        upload: async (p: string, b: Uint8Array) => { files.set(p, Buffer.from(b)); return { data: { path: p }, error: null }; },
        remove: async (ps: string[]) => { ps.forEach((p) => files.delete(p)); return { data: [], error: null }; },
        download: async (p: string) => { const f = files.get(p); return f ? { data: new Blob([new Uint8Array(f)]), error: null } : { data: null, error: { message: 'no' } }; },
      }) },
    };
    const card = await import('../../src/app/api/client-file/declarations/route');
    const pub = await import('../../src/app/api/h/[token]/route');
    const copy = await import('../../src/app/api/hc/[token]/route');
    const serve = async (route: any, handler: (req: Request, token: string) => Promise<Response>) => {
      const req = route.request();
      const r = await handler(new Request(req.url(), { method: req.method(), headers: await req.allHeaders(), body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer() }), new URL(req.url()).pathname.split('/')[3]);
      return route.fulfill({ status: r.status, body: Buffer.from(await r.arrayBuffer()), headers: Object.fromEntries(r.headers) });
    };

    const errors: string[] = [];
    const whatsapp: string[] = [];
    async function context(viewport: { width: number; height: number }, signedIn: boolean) {
      const phone = viewport.width < 1100;
      const ctx = await browser.newContext({ viewport, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', acceptDownloads: true, ...(phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
      if (signedIn) await ctx.addInitScript(([k, v]: string[]) => { try { if (!localStorage.getItem(k)) localStorage.setItem(k, v); } catch { /* about:blank / wa.me */ } }, ['sb-sb-auth-token', JSON.stringify(session(OWNER, 'owner@clinic.example.test'))]);
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
      await ctx.route('http://sb.test/**', async (route: any) => {
        const req = route.request();
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        const r = fake.handle(req.method(), req.url(), await req.allHeaders(), req.postData());
        return route.fulfill({ status: r.status, body: r.body ?? '', headers: { ...(r.headers ?? {}), ...cors } });
      });
      await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: { id: BIZ, name: 'קליניקת בדיקה', state: 'active' }, businesses: [{ id: BIZ, name: 'קליניקת בדיקה', state: 'active' }], superAdmin: false, access: 'full' } }));
      await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: false } }));
      await ctx.route(`${BASE}/api/client-file/**`, (r: any) => r.fulfill({ status: 403, json: { code: 'no_access', message: 'אין גישה (בדיקה)' } }));
      await ctx.route(`${BASE}/api/client-file/declarations`, (r: any) => serve(r, (req) => card.POST(req)));
      await ctx.route(`${BASE}/api/h/**`, (r: any) => serve(r, (req, token) => (req.method === 'GET' ? pub.GET : pub.POST)(req, { params: Promise.resolve({ token }) })));
      await ctx.route(`${BASE}/api/hc/**`, (r: any) => serve(r, (req, token) => (req.method === 'GET' ? copy.GET : copy.POST)(req, { params: Promise.resolve({ token }) })));
      await ctx.route('https://wa.me/**', (r: any) => { whatsapp.push(r.request().url()); return r.fulfill({ status: 200, body: 'wa', headers: { 'content-type': 'text/plain' } }); });
      ctx.setDefaultTimeout(40_000); ctx.setDefaultNavigationTimeout(180_000);
      ctx.on('page', (p: any) => { p.on('pageerror', (e: Error) => errors.push(e.message)); p.on('dialog', (d: any) => d.accept()); });
      return ctx;
    }

    const step = async (name: string, fn: () => Promise<void>) => {
      try { await fn(); results.push({ name, ok: true }); console.log(`ok - ${name}`); }
      catch (e: any) { results.push({ name, ok: false }); console.log(`not ok - ${name}\n  ${String(e.message).split('\n').slice(0, 10).join('\n  ')}`); }
    };
    const fits = async (p: any, what: string) => {
      const w = await p.evaluate(() => ({ doc: document.documentElement.scrollWidth, view: window.innerWidth }));
      assert.ok(w.doc <= w.view + 1, `${what}: sideways scroll ${w.doc} > ${w.view}`);
    };
    const shot = async (p: any, name: string, el?: any) => {
      await p.waitForTimeout(500); await fits(p, name);
      if (el) await el.screenshot({ path: path.join(SHOTS, `${name}.png`) });
      else await p.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
    };
    const axe = async (p: any, name: string) => {
      await p.evaluate(axeSrc);
      const v: string[] = await p.evaluate(`axe.run(document, { runOnly: ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa'] }).then(r => r.violations.map(v => v.id + ' (' + v.impact + '): ' + v.help + ' :: ' + v.nodes.slice(0,3).map(n => n.target.join(' ')).join(' | ')))`);
      console.log(`axe ${name}: ${v.length} violation(s) ${v.join(' ;; ')}`);
      assert.deepEqual(v, [], `axe ${name}`);
    };

    const section = (p: any) => p.locator('div.rounded-2xl', { hasText: '📝 הצהרות בריאות' }).last();
    const box = (p: any) => section(p).getByRole('status').filter({ hasText: 'ההצהרה נחתמה עכשיו' });
    const openCard = async (p: any, name: string) => {
      await p.goto(`${BASE}/leads`, { waitUntil: 'domcontentloaded' });
      await p.getByRole('button', { name: new RegExp(name) }).first().click({ timeout: 150_000 });
      await section(p).getByRole('button', { name: '📝 שלח הצהרת בריאות' }).waitFor();
    };
    const sign = async (tab: any, name: string) => {
      await tab.getByRole('radio', { name: 'לא' }).click({ timeout: 150_000 });
      await tab.getByRole('checkbox', { name: 'ידוע לי שהתוצאות אינן מובטחות' }).check();
      await tab.getByLabel('שם מלא').fill(name);
      const c = tab.getByRole('img', { name: /משטח חתימה/ });
      await c.scrollIntoViewIfNeeded();
      const b = await c.boundingBox();
      await tab.mouse.move(b.x + 30, b.y + b.height * 0.7); await tab.mouse.down();
      for (let i = 1; i <= 12; i++) await tab.mouse.move(b.x + 30 + i * (b.width - 60) / 12, b.y + b.height * (0.7 - 0.4 * Math.sin(i / 2)), { steps: 2 });
      await tab.mouse.up();
      await tab.getByRole('checkbox').last().check();
      await tab.getByRole('button', { name: 'חתום/י ושלח/י' }).click();
      await tab.getByText(/תודה, ההצהרה/).waitFor();
    };
    const openPicker = async (p: any) => {
      await section(p).getByRole('button', { name: '📝 שלח הצהרת בריאות' }).click();
      const chip = section(p).getByRole('button', { name: 'הצהרת בריאות ללייזר', exact: true });
      if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click();
    };
    const FINISH = 'לצוות: סיום וחזרה לתוכנה';

    for (const [vp, tag] of [[PHONE, '390'], [TABLET, '1024']] as const) {
      fake.tables.declarations.length = 0; fake.tables.declaration_requests.length = 0; fake.tables.declaration_copy_links.length = 0;
      const ctx = await context(vp, true);
      const page = await ctx.newPage();

      await step(`(${tag}) here: the thank-you screen has the button, and it closes the tab the card opened`, async () => {
        await openCard(page, 'נועה בדיקה');
        assert.equal(await box(page).count(), 0, 'nothing signed yet');
        await openPicker(page);
        const [tab] = await Promise.all([ctx.waitForEvent('page'), section(page).getByRole('button', { name: '📝 מילוי כאן, בטאבלט' }).click()]);
        await tab.waitForURL(/\?here=1$/);
        await sign(tab, 'נועה בדיקה');
        const btn = tab.getByRole('button', { name: FINISH });
        await btn.waitFor();
        await shot(tab, `h-here-finish-${tag}`);
        await axe(tab, `thank you ${tag}`);
        const closed = tab.waitForEvent('close', { timeout: 5000 });
        await btn.click();
        await closed;
      });

      await step(`(${tag}) back on the card: the box, one tap to the copy, and it goes once there is a copy`, async () => {
        await page.bringToFront();
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await box(page).waitFor();
        const send = box(page).getByRole('button', { name: '📲 שליחת העתק בוואטסאפ' });
        await send.scrollIntoViewIfNeeded();
        await shot(page, `card-fresh-signed-${tag}`);
        // axe on the box itself (the clients' screen around it has its own colour-contrast findings, not this change)
        const found: string[] = await box(page).evaluate((el: Element) => (window as any).axe
          ? (window as any).axe.run(el).then((r: any) => r.violations.map((v: any) => v.id)) : null)
          ?? (await page.evaluate(axeSrc), await box(page).evaluate((el: Element) => (window as any).axe.run(el).then((r: any) => r.violations.map((v: any) => v.id))));
        assert.deepEqual(found, [], `axe: the box ${tag}`);
        const before = whatsapp.length;
        const [tab] = await Promise.all([ctx.waitForEvent('page'), send.click()]);
        for (let i = 0; i < 40 && whatsapp.length === before; i++) await page.waitForTimeout(250);
        const u = new URL(whatsapp.at(-1)!);
        assert.equal(u.pathname, '/972500000011');
        assert.match(u.searchParams.get('text')!, /\/hc\/[0-9a-f]{64}/);
        await box(page).waitFor({ state: 'detached' });
        await tab.close();
        assert.equal(fake.tables.declaration_copy_links.length, 1);
        await page.reload();
        await openCard(page, 'נועה בדיקה');
        await section(page).getByRole('button', { name: 'צפה ב-PDF' }).waitFor();
        assert.equal(await box(page).count(), 0, 'still gone after a reload');
      });

      await step(`(${tag}) signed 29 minutes ago: offered; 31 minutes and a year ago: not`, async () => {
        fake.tables.declaration_copy_links.length = 0;
        for (const [minutes, shown] of [[29, 1], [31, 0], [365 * 24 * 60, 0]] as const) {
          fake.tables.declarations[0].signed_at = new Date(Date.now() - minutes * 60_000).toISOString();
          // the tablet link it was signed with — opened just before (a tablet link lives 2 hours)
          for (const r of fake.tables.declaration_requests) if (r.status === 'signed') {
            r.sent_at = new Date(Date.now() - (minutes + 1) * 60_000).toISOString();
            r.expires_at = new Date(Date.now() - (minutes + 1) * 60_000 + 2 * 3_600_000).toISOString();
          }
          await openCard(page, 'נועה בדיקה');
          await section(page).getByRole('button', { name: 'צפה ב-PDF' }).waitFor();
          assert.equal(await box(page).count(), shown, `${minutes} minutes`);
        }
      });

      await step(`(${tag}) two fresh ones: a button for each with its title; after one, the other stays`, async () => {
        const d = fake.tables.declarations[0];
        d.signed_at = new Date().toISOString();
        for (const r of fake.tables.declaration_requests) if (r.status === 'signed') {   // signed on a tablet link of now
          r.sent_at = new Date(Date.now() - 60_000).toISOString();
          r.expires_at = new Date(Date.now() - 60_000 + 2 * 3_600_000).toISOString();
        }
        fake.tables.declarations.push({ ...d, id: crypto.randomUUID() });
        await openCard(page, 'נועה בדיקה');
        await box(page).waitFor();
        assert.equal(await box(page).getByRole('button', { name: /📲 שליחת העתק: הצהרת בריאות ללייזר/ }).count(), 2);
        await box(page).scrollIntoViewIfNeeded();
        await shot(page, `card-fresh-two-${tag}`);
        const [tab] = await Promise.all([ctx.waitForEvent('page'), box(page).getByRole('button').first().click()]);
        await box(page).getByRole('button', { name: '📲 שליחת העתק בוואטסאפ' }).waitFor();
        assert.equal(await box(page).getByRole('button').count(), 1);
        await tab.close();
      });

      await step(`(${tag}) a tab a script may not close goes to the calendar; the normal link has no such button`, async () => {
        for (const here of [true, false]) {
          await openCard(page, 'נועה בדיקה');
          await openPicker(page);
          const [first] = await Promise.all([ctx.waitForEvent('page'), section(page).getByRole('button', { name: '📝 מילוי כאן, בטאבלט' }).click()]);
          await first.waitForURL(/\?here=1$/);
          const link = new URL(first.url()).pathname + (here ? '?here=1' : '');
          await first.close();
          const tab = await ctx.newPage();
          await tab.goto(`${BASE}/hc/${'0'.repeat(64)}`);   // a page before it in the tab's history
          await tab.goto(`${BASE}${link}`);
          await sign(tab, 'נועה בדיקה');
          if (here) {
            await tab.getByRole('button', { name: FINISH }).click();
            await tab.waitForURL(/\/appointments$/, { timeout: 150_000 });
          } else {
            assert.equal(await tab.getByRole('button', { name: FINISH }).count(), 0, 'not on the customer\'s own phone');
            await tab.getByRole('button', { name: /הורדת עותק/ }).waitFor();
          }
          await tab.close();
        }
      });
      await ctx.close();
    }

    if (errors.length) { results.push({ name: 'page errors', ok: false }); console.log(`page errors:\n${[...new Set(errors)].join('\n')}`); }
  } finally {
    await browser?.close();
    try { process.kill(-dev.pid!); } catch { /* gone */ }
  }
  console.log(notes.join('\n'));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
