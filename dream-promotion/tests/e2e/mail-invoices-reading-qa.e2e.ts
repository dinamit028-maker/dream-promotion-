/**
 * 2.161.1 — QA: the "בקריאה…" state on a phone (390): what a month of unread files offers, and the 20-second refresh — it stops
 * after 15 asks, pauses in a hidden tab, "רענון" asks again, a read file leaves the box. Every value invented.
 *
 * Run: npx -y tsx tests/e2e/mail-invoices-reading-qa.e2e.ts   (starts `next dev` on port 3274; needs Chromium and axe-core)
 * Screenshots: E2E_SHOTS (default tests/e2e/shots, mailread-*).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';
import { mailServerDb, type Bucket } from '../mail-invoices-model';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_MAIL_READING_PORT ?? 3274);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.E2E_SHOTS ?? path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000000e9';
const OWNER = 'a0000000-0000-4000-8000-0000000000e1';
const EDITOR = 'a0000000-0000-4000-8000-0000000000e2';
const PEOPLE = { owner: [OWNER, 'owner', 'full'], viewer: [EDITOR, 'viewer', 'full'], cashier: ['a0000000-0000-4000-8000-0000000000e3', 'editor', 'register'],
  calendar: ['a0000000-0000-4000-8000-0000000000e4', 'editor', 'calendar'], agenda: ['a0000000-0000-4000-8000-0000000000e5', 'editor', 'agenda'] } as const;
const PHONE = { width: 390, height: 844 };
const DESK = { width: 1280, height: 900 };
const DOMAIN = 'invoices.example.test';
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
const MONTH = TODAY.slice(0, 7);
const enc = (s: string) => new TextEncoder().encode(s);

function seed(): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  return {
    businesses: [{ id: BIZ, name: 'סטודיו דמו', status: 'active', paid_until: null, grace_days: 0 }],
    brands: [{ ...base, name: 'סטודיו דמו', onboarded: true, industry: 'קוסמטיקה', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    register_settings: [],
    business_finance_profile: [],
    business_members: Object.values(PEOPLE).map(([user_id, role, access]) => ({ business_id: BIZ, user_id, role, access })),
    profiles: Object.entries(PEOPLE).map(([who, [id]]) => ({ id, full_name: 'אדם לבדיקה', email: `${who}@example.test`, current_business_id: BIZ })),
    business_locations: [{ id: BIZ, business_id: BIZ, name: 'ראשי', kind: 'clinic', address: '', phone: '', hours: '', active: true, sort: 0, created_at: '2026-01-01T00:00:00Z' }],
    registers: [{ id: BIZ, business_id: BIZ, location_id: BIZ, name: 'קופה 1', device: '', active: true, sort: 0, created_at: '2026-01-01T00:00:00Z' }],
    documents: [], payments: [], expenses: [], journal_entries: [], leads: [], catalog_items: [], catalog_variants: [], stock_levels: [],
    stores: [], store_domains: [], employees: [], sales: [], register_shifts: [], booking_services: [], appointments: [], content: [], media: [],
    push_subscriptions: [], quotes: [], document_drafts: [], finance_audit_log: [], finance_access_grants: [], payment_requests: [], payment_plans: [],
    payment_plan_items: [], client_packages: [], recurring_plans: [], recurring_charges: [], tax_allocations: [], document_cancellations: [],
    tax_allocation_rules: [{ version: 4, effective_from: '2026-06-01', threshold_before_vat: 5000, doc_types: [305, 320], requires_customer_dealer: true, verified: false, source_note: 'מקורות משניים' }],
  } as Tables;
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
  const axeFile = [path.join(ROOT, 'node_modules/axe-core/axe.min.js'), path.join(ROOT, '../storefront/node_modules/axe-core/axe.min.js')].find((f) => existsSync(f));
  assert.ok(axeFile, 'axe-core is missing');
  const axeSrc = readFileSync(axeFile!, 'utf8');
  process.env.MAIL_INVOICES_DOMAIN = DOMAIN;
  process.env.RESEND_INBOUND_WEBHOOK_SECRET = `whsec_${Buffer.from('e2e-made-up-key').toString('base64')}`;
  process.env.RESEND_API_KEY = 're_e2e_not_real';

  const tables = seed();
  const server = new FakeSupabase(tables, { businessId: BIZ, userId: OWNER, email: 'owner@example.test', today: TODAY });
  const bucket: Bucket = new Map();
  const db = mailServerDb(server as any, bucket);
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
  const route = await import('../../src/app/api/mail-invoices/route') as Record<string, any>;
  const zipRoute = await import('../../src/app/api/mail-invoices/zip/route') as Record<string, any>;
  const { receive, runAi } = await import('../../src/lib/server/mail-invoices');
  const routeLog: string[] = [];
  const zipDisposition: string[] = [];

  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'http://sb.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  const results: { name: string; ok: boolean; error?: string }[] = [];
  const errors: string[] = [];
  const axeFound: string[] = [];
  const contexts: any[] = [];
  let browser: any;
  let current: any = null;
  try {
    await waitForServer(dev);
    // a UTF-8 locale for the browser: without one Chromium names a download with a Hebrew name "download" (a phone does not)
    browser = await chromium.launch({ env: { ...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } });
    for (const p of ['/invoices']) for (let i = 0; i < 3; i++) { if (await fetch(`${BASE}${p}`).then((r) => r.ok, () => false)) break; }

    async function open(who: keyof typeof PEOPLE, viewport: { width: number; height: number }) {
      const [userId, role, access] = PEOPLE[who], email = `${who}@example.test`;
      const fake = new FakeSupabase(tables, { businessId: BIZ, userId, email, today: TODAY });
      fake.mailInvoices9600 = server.mailInvoices9600;
      const phone = viewport.width < 600;
      const ctx = await browser.newContext({ viewport, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', acceptDownloads: true,
        ...(phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
      contexts.push(ctx);
      await ctx.addInitScript(([k, v]: string[]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, ['sb-sb-auth-token', JSON.stringify(session(userId, email))]);
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
      await ctx.route('http://sb.test/**', async (r: any) => {
        const req = r.request();
        if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
        try {
          const x = fake.handle(req.method(), req.url(), await req.allHeaders(), req.postData());
          return r.fulfill({ status: x.status, body: x.body ?? '', headers: { ...(x.headers ?? {}), ...cors } });
        } catch (e: any) { return r.fulfill({ status: 500, json: { message: `fake: ${e?.message}` }, headers: cors }); }
      });
      const biz = { id: BIZ, name: 'סטודיו דמו', state: 'active' };
      await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: biz, businesses: [biz], superAdmin: false, access, role } }));
      await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: false } }));
      await ctx.route(`${BASE}/api/doc/sign-status`, (r: any) => r.fulfill({ json: { configured: false } }));
      await ctx.route(`${BASE}/api/notify/sale`, (r: any) => r.fulfill({ json: { sent: 0 } }));
      await ctx.route(`${BASE}/api/finance/tax/status`, (r: any) => r.fulfill({ json: { mode: 'unconfigured', configured: false, connection: null, message: 'החיבור לרשות המסים לא הוגדר.' } }));
      await ctx.route(`${BASE}/api/client-file/**`, (r: any) => r.fulfill({ status: 403, json: { code: 'no_access', message: 'אין גישה' } }));
      await ctx.route(`${BASE}/api/store/**`, (r: any) => r.fulfill({ json: { ok: true, domains: [], vercel: 'not_configured', connected: false } }));
      await ctx.route(`${BASE}/api/mail-invoices**`, async (r: any) => {
        const req = r.request();
        const h = await req.allHeaders();
        const zip = new URL(req.url()).pathname === '/api/mail-invoices/zip';
        (server as any).opts.businessId = BIZ;
        const res: Response = await (zip ? zipRoute : route)[req.method()](new Request(req.url(), { method: req.method(),
          headers: { authorization: h.authorization ?? '', 'content-type': 'application/json', 'x-forwarded-for': who === 'owner' ? '192.0.2.1' : '192.0.2.2' },
          body: req.method() === 'GET' ? undefined : req.postData() }));
        const body = Buffer.from(await res.arrayBuffer());
        routeLog.push(`${res.status} ${req.method()} ${req.url().replace(BASE, '')}`); routeLog.splice(0, routeLog.length - 8);
        const headers: Record<string, string> = {};
        res.headers.forEach((v, k) => { headers[k] = v; });
        // the route's Content-Disposition is checked here (Playwright would take a fulfilled "attachment" as a download of its own —
        // the screen downloads through a blob link)
        if (zip && res.status === 200) { zipDisposition.push(headers['content-disposition'] ?? ''); delete headers['content-disposition']; }
        return r.fulfill({ status: res.status, body, headers });
      });
      ctx.setDefaultTimeout(30_000); ctx.setDefaultNavigationTimeout(180_000);
      const page = await ctx.newPage();
      page.on('pageerror', (e: Error) => errors.push(e.message));
      page.on('dialog', (d: any) => d.accept());
      current = page;
      return page;
    }
    const goto = async (p: any, to: string) => {
      try { return await p.goto(`${BASE}${to}`, { waitUntil: 'domcontentloaded' }); }
      catch (e: any) { if (!/ERR_ABORTED/.test(String(e?.message))) throw e; return p.goto(`${BASE}${to}`, { waitUntil: 'domcontentloaded' }); }
    };
    const step = async (name: string, fn: () => Promise<void>) => {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('the step did not end in 180s')), 180_000); });
      try { await Promise.race([fn(), late]); results.push({ name, ok: true }); console.log(`ok - ${name}`); }
      catch (e: any) {
        results.push({ name, ok: false, error: e.message });
        console.log(`not ok - ${name}\n  ${String(e.message).split('\n').slice(0, 10).join('\n  ')}\n  routes:\n    ${routeLog.join('\n    ')}`);
        if (current) await current.screenshot({ path: path.join(SHOTS, `mailread-fail-${results.length}.png`), timeout: 10_000 }).catch(() => null);
      } finally { clearTimeout(timer); }
    };
    const shot = async (p: any, name: string) => { await p.waitForTimeout(400); await p.screenshot({ path: path.join(SHOTS, `mailread-${name}.png`), fullPage: true }); };
    const fits = async (p: any, what: string) => {
      await p.waitForTimeout(300);
      const bad: string[] = await p.evaluate(`(() => {
        const w = window.innerWidth, out = [];
        if (document.documentElement.scrollWidth > w + 1) out.push('the page scrolls sideways: ' + document.documentElement.scrollWidth);
        if (document.documentElement.dir !== 'rtl') out.push('not rtl');
        const shown = function (e) { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
        const inScroller = function (e) { for (let q = e.parentElement; q; q = q.parentElement) { const cs = getComputedStyle(q); if (/(auto|scroll)/.test(cs.overflowX) && q.scrollWidth > q.clientWidth + 1) return true; } return false; };
        Array.from(document.querySelectorAll('button, a, input, select, textarea')).filter(function (e) { return shown(e) && !inScroller(e); })
          .filter(function (e) { const b = e.getBoundingClientRect(); return b.left < -1 || b.right > w + 1; })
          .forEach(function (e) { out.push('off screen: "' + (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 30) + '"'); });
        return out.slice(0, 8);
      })()`);
      assert.deepEqual(bad, [], `${what}: ${bad.join(' · ')}`);
    };
    const axe = async (p: any, what: string) => {
      if (!(await p.evaluate('Boolean(window.axe)'))) await p.addScriptTag({ content: axeSrc });
      const found: string[] = await p.evaluate(async () => {
        const el = document.querySelector('main') ?? document.body;
        const r = await (window as any).axe.run(el, { resultTypes: ['violations'] });
        return r.violations.filter((v: any) => v.impact === 'serious' || v.impact === 'critical').map((v: any) => `${v.id}: ${v.nodes.slice(0, 2).map((n: any) => n.html.slice(0, 90)).join(' | ')}`);
      });
      axeFound.push(...found.map((f) => `${what}: ${f}`));
    };
    const screen = async (p: any, to = '/invoices') => { await goto(p, to); await p.getByTestId('mail-archive-line').waitFor({ timeout: 120_000 }); };
    server.mailInvoices9600 = true;
    const rows = (k: string) => ((tables as any)[k] ||= []) as Record<string, any>[];
    const at = new Date().toISOString();
    const file = (n: number, filename: string, content_type: string) => ({ id: `c0000000-0000-4000-8000-00000000000${n}`, business_id: BIZ, message_id: `d${n}`,
      storage_path: `${BIZ}/${MONTH}/c${n}`, filename, content_type, size: 1000, sha256: String(n).repeat(64), month: MONTH, category: null, supplier: null, doc_date: null,
      total_agorot: null, currency: 'ILS', ai_status: 'pending', ai_at: null, edited_at: null, edited_fields: [], hidden: false, created_at: at });
    rows('mail_invoice_files').push(file(1, 'חשבונית_גז_דוגמה.pdf', 'application/pdf'), file(2, `IMG_${'0'.repeat(80)}.heic`, 'image/heic'));
    let phone: any, asks = 0;
    const later = async (seconds: number) => { for (let i = 0; i < seconds / 20; i++) { await phone.clock.runFor(20_500); await phone.waitForTimeout(350); } };

    await step('phone: the months list and the month say "בקריאה…", never ₪0; nothing off the screen; axe', async () => {
      phone = await open('owner', PHONE);
      await phone.clock.install();
      phone.on('request', (r: any) => { if (r.url().includes('/api/mail-invoices?month=')) asks++; });
      await screen(phone);
      await phone.getByRole('list', { name: 'חודשים' }).waitFor();
      await fits(phone, 'months'); await shot(phone, 'months-phone');
      await screen(phone, `/invoices?month=${MONTH}`);
      await phone.getByTestId('mail-reading').waitFor();
      await phone.getByTestId('mail-reading').scrollIntoViewIfNeeded();
      await fits(phone, 'reading'); await axe(phone, 'reading');
      await phone.screenshot({ path: path.join(SHOTS, 'mailread-reading-viewport-phone.png') });
      await shot(phone, 'reading-phone');
    });

    await step('a file stuck pending: the screen asks 15 times and stops, with "רענון"', async () => {
      asks = 0;
      await later(20 * 24);
      assert.equal(asks, 15, `${asks} asks in 8 minutes`);
      await phone.getByRole('button', { name: 'רענון' }).waitFor();
      await shot(phone, 'stopped-phone');
    });

    await step('"רענון" asks at once and starts the count over', async () => {
      asks = 0;
      await phone.getByRole('button', { name: 'רענון' }).click();
      await phone.waitForTimeout(800);
      assert.equal(asks, 1);
      await later(40);
      assert.equal(asks, 3);
    });

    await step('a hidden tab does not ask; back in view it goes on', async () => {
      const set = async (hidden: boolean) => phone.evaluate(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => ${hidden} }); document.dispatchEvent(new Event('visibilitychange'));`);
      await set(true); asks = 0;
      await later(100);
      assert.equal(asks, 0, 'asked while hidden');
      await set(false);
      await later(40);
      assert.equal(asks, 2);
    });

    await step('read: the file leaves the box for its folder; when the last is read the asking ends', async () => {
      Object.assign(rows('mail_invoice_files')[0], { ai_status: 'done', category: 'other', supplier: 'גז דמו', total_agorot: 52318, doc_date: `${MONTH}-02`, ai_at: at });
      Object.assign(rows('mail_invoice_files')[1], { ai_status: 'failed' });
      await later(20);
      await phone.getByTestId('mail-reading').waitFor({ state: 'detached' });
      assert.equal(await phone.getByTestId('mail-file').count(), 2);
      asks = 0; await later(100);
      assert.equal(asks, 0);
    });

    await step('a file that will never be read (HEIC), while it waits for the timer, can already be filled by hand', async () => {
      Object.assign(rows('mail_invoice_files')[1], { ai_status: 'pending' });
      const p = await open('owner', PHONE);
      await screen(p, `/invoices?month=${MONTH}`);
      await p.getByTestId('mail-reading').waitFor();
      assert.equal(await p.getByTestId('mail-reading').getByRole('button', { name: 'עריכה' }).count(), 1,
        `the box says: ${(await p.getByTestId('mail-reading').innerText()).replace(/\n/g, ' | ')}`);
    });

    await step('a month where nothing is read yet (no AI key / no timer): its files can still be downloaded', async () => {
      Object.assign(rows('mail_invoice_files')[0], { ai_status: 'pending', category: null });
      const p = await open('owner', PHONE);
      await screen(p, `/invoices?month=${MONTH}`);
      await p.getByTestId('mail-reading').waitFor();
      assert.equal(await p.getByRole('button', { name: 'הורדת החודש' }).count(), 1, 'no "הורדת החודש" — only "פתיחה", one file at a time');
    });

    await step('axe: no serious or critical violation', async () => { assert.deepEqual(axeFound, []); });
    await step('no page errors', async () => { assert.deepEqual(errors, []); });
  } finally {
    for (const c of contexts) await c.close().catch(() => null);
    await browser?.close().catch(() => null);
    try { process.kill(-dev.pid!, 'SIGTERM'); } catch { dev.kill(); }
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
