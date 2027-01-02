/**
 * 2.161.0 — "חשבוניות מהמייל" end to end: `next dev` for the screens, and the real routes (/api/mail-invoices, its zip) run here,
 * in-process, on the same fake (globalThis.__DP_TEST_ADMIN_DB__ — tests/mail-invoices-model.ts, the bucket with its bytes); the
 * mails "arrive" through the webhook's own receive() with a fake Resend, and the AI reads through runAi() with a fake provider.
 * Clicked through: before migration 9600 (no menu entry, the note); the owner on a phone and a desktop — the address, Gmail's
 * code, the months and the graph, a month's folders, the edit (no longer "הערכה"), "לא חשבונית", the ZIP; an editor — no
 * address, edits; RTL, nothing off the screen, axe (serious / critical). A demo business; every value invented.
 *
 * Run: npx -y tsx tests/e2e/mail-invoices.e2e.ts   (starts `next dev` on port 3271; needs Chromium and axe-core)
 * Screenshots: E2E_SHOTS (default tests/e2e/shots, mail-*).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { FakeSupabase, session, type Tables } from './fake-supabase';
import { mailModel, mailServerDb, type Bucket } from '../mail-invoices-model';
import { PDF, message } from '../mail-eml-fixture';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_MAIL_PORT ?? 3271);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.E2E_SHOTS ?? path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000000e9';
const OWNER = 'a0000000-0000-4000-8000-0000000000e1';
const EDITOR = 'a0000000-0000-4000-8000-0000000000e2';
const PHONE = { width: 390, height: 844 };
const DESK = { width: 1280, height: 900 };
const DOMAIN = 'invoices.example.test';
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
const MONTH = TODAY.slice(0, 7);
const PREV = (([y, m]) => (m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`))(MONTH.split('-').map(Number));
const enc = (s: string) => new TextEncoder().encode(s);

function seed(): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  return {
    businesses: [{ id: BIZ, name: 'סטודיו דמו', status: 'active', paid_until: null, grace_days: 0 }],
    brands: [{ ...base, name: 'סטודיו דמו', onboarded: true, industry: 'קוסמטיקה', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    register_settings: [{ ...base, business_type: 'licensed', entity_type: 'company', vat_rate: 18, pay_link: '', dealer_number: '000000018', legal_name: 'סטודיו דמו',
      street: 'בדיקה', house_no: '1', city: 'עיר', zip: '' }],
    business_finance_profile: [],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }, { business_id: BIZ, user_id: EDITOR, role: 'editor', access: 'full' }],
    profiles: [{ id: OWNER, full_name: 'בעלת העסק', email: 'owner@example.test', current_business_id: BIZ }, { id: EDITOR, full_name: 'עורכת', email: 'editor@example.test', current_business_id: BIZ }],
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

    async function open(who: 'owner' | 'editor', viewport: { width: number; height: number }) {
      const userId = who === 'owner' ? OWNER : EDITOR, email = `${who}@example.test`;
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
      await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: biz, businesses: [biz], superAdmin: false, access: 'full', role: who === 'owner' ? 'owner' : 'editor' } }));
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
        if (current) await current.screenshot({ path: path.join(SHOTS, `mail-fail-${results.length}.png`), timeout: 10_000 }).catch(() => null);
      } finally { clearTimeout(timer); }
    };
    const shot = async (p: any, name: string) => { await p.waitForTimeout(400); await p.screenshot({ path: path.join(SHOTS, `mail-${name}.png`), fullPage: true }); };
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
    // the mails arrive through the webhook's own code, with a fake Resend
    const files = new Map<string, Uint8Array>();
    const arrive = async (id: string, to: string, atts: { filename: string; content_type: string; bytes: Uint8Array }[], o: Record<string, unknown> = {}, text = '', headers: Record<string, string> | null = null) => {
      const get = async (p: string) => {
        if (!p.includes('/attachments')) return { status: 200, json: { subject: String(o.subject ?? ''), text, headers } };
        return { status: 200, json: { has_more: false, data: atts.map((a, i) => { const url = `https://files.resend.example/${id}/${i}`; files.set(url, a.bytes);
          return { id: `att_${i}`, filename: a.filename, content_type: a.content_type, size: a.bytes.length, content_disposition: 'attachment', download_url: url, expires_at: '2099-01-01T00:00:00Z' }; }) } };
      };
      const r = await receive({ type: 'email.received', data: { email_id: id, created_at: new Date().toISOString(), from: 'ספק דמו <billing@supplier.example>', to: [to], subject: 'חשבונית', ...o } },
        { db, env: { domain: DOMAIN, secret: 'x', apiKey: 'x', authservId: 'mx.example.test' }, get, download: async (u) => files.get(u)!, until: Date.now() + 30_000 });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    };
    const aiSays = (o: Record<string, unknown>) => { (globalThis as any).__DP_TEST_AI_FETCH__ = async () => new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'claude-test',
      content: [{ type: 'text', text: JSON.stringify(o) }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } }), { status: 200, headers: { 'content-type': 'application/json' } }); };
    // 2.161.0 round 2: the app's own menu (not the money's) — "חשבוניות מהמייל" → /invoices
    const menuHas = async (p: any) => (await p.locator('a[href="/invoices"]').count()) > 0;
    let address = '';

    await step('before migration 9600: no "חשבוניות מהמייל" in the menu; the address says what to run', async () => {
      const p = await open('owner', DESK);
      await goto(p, '/invoices');
      await p.getByText('20261228009600').first().waitFor({ timeout: 120_000 });
      await p.waitForTimeout(1500);
      assert.equal(await menuHas(p), false);
      await shot(p, 'before-migration-desktop');
    });

    server.mailInvoices9600 = true;
    await step('the owner (phone): the entry in the menu, "יצירת כתובת", the address and Gmail\'s steps', async () => {
      const p = await open('owner', PHONE);
      await screen(p);
      await p.waitForTimeout(1000);
      // the phone's menu: the bottom bar's "עוד" / the drawer — the link is in the document either way
      assert.equal(await menuHas(p), true, 'the entry is in the app\'s menu');
      await p.getByText('עוד לא הגיעו חשבוניות').waitFor();
      await shot(p, 'owner-empty-phone');
      await p.getByRole('button', { name: 'יצירת כתובת' }).click();
      const a = p.getByTestId('mail-address');
      await a.waitFor();
      address = (await a.innerText()).trim();
      assert.match(address, new RegExp(`^[a-z0-9]{10}@${DOMAIN.replace(/\./g, '\\.')}$`));
      // 2.171.0 — the first connection's steps: the address ✓, Gmail now (its steps open), the filters later
      // 2.171.0 fix round — Gmail's steps (the list): the help under it ('הקוד לא הגיע?') names the same button
      await p.getByTestId('mail-step-2').locator('ol > li').getByText('הוספת כתובת להעברה', { exact: false }).waitFor();
      await p.getByTestId('mail-code-help').waitFor();
      assert.equal(await p.getByTestId('mail-step-1').getAttribute('data-state'), 'done');
      assert.equal(await p.getByTestId('mail-step-2').getAttribute('data-state'), 'now');
      assert.equal(await p.getByTestId('mail-step-3').getAttribute('data-state'), 'later');
      await fits(p, 'the address on a phone');
      await axe(p, 'address (phone)');
      await shot(p, 'owner-address-phone');
    });

    await step('Gmail\'s confirmation mail: the code; the link only of a mail Google signed (DKIM)', async () => {
      // not signed: the code, no link, a note
      await arrive('em_gmail_u', address, [], { from: 'Gmail Team <forwarding-noreply@google.com>', subject: '(#615243870) Gmail Forwarding Confirmation' },
        `Confirmation code: 615243870\nhttps://mail-settings.google.com/mail/vf-demo`, { 'Authentication-Results': 'mx.example.test; dkim=none' });
      let p = await open('owner', PHONE);
      await screen(p);
      assert.equal((await p.getByTestId('gmail-code').innerText()).trim(), '615243870');
      await p.getByTestId('gmail-unverified').waitFor();
      assert.equal(await p.getByRole('link', { name: 'אישור ההעברה באתר של Google' }).count(), 0, 'never a link of an unverified mail');
      await fits(p, 'Gmail unverified on a phone');
      await shot(p, 'owner-gmail-unverified-phone');
      // signed by Google: replaces the unverified one — the link
      await arrive('em_gmail', address, [], { from: 'Gmail Team <forwarding-noreply@google.com>', subject: '(#615243870) Gmail Forwarding Confirmation' },
        `Confirmation code: 615243870\nhttps://mail-settings.google.com/mail/vf-demo`, { 'Authentication-Results': 'mx.example.test; dkim=pass header.d=google.com header.s=20230601' });
      p = await open('owner', PHONE);
      await screen(p);
      assert.equal((await p.getByTestId('gmail-code').innerText()).trim(), '615243870');
      await p.getByRole('link', { name: 'אישור ההעברה באתר של Google' }).waitFor();
      assert.equal(await p.getByTestId('gmail-unverified').count(), 0);
      await shot(p, 'owner-gmail-code-phone');
    });

    await step('three invoices arrive and the AI reads them: months, the graph, "הערכה"', async () => {
      const pdf = (s: string) => enc(`%PDF-1.4 ${s}`);
      await arrive('em_1', address, [{ filename: 'invoice-1.pdf', content_type: 'application/pdf', bytes: pdf('clean') }]);
      {
        // the pilot: not read yet — "בקריאה…", never ₪0, no folder and no "הערכה"
        const p = await open('owner', PHONE);
        await screen(p);
        const months = p.getByRole('list', { name: 'חודשים' });
        await months.getByRole('button').first().waitFor();
        assert.match(await months.innerText(), /1 בקריאה…/);
        assert.doesNotMatch(await months.innerText(), /₪\s?0(\.00)?\b|0\.00\s?₪/, 'a month of unread files shows no ₪0');
        await months.getByRole('button').first().click();
        await p.getByTestId('mail-reading').waitFor();
        assert.match(await p.getByTestId('mail-reading').innerText(), /בקריאה… \(1\)[\s\S]*עובר לחודש של החשבונית/);
        // not in a folder before it is read — the one file is in "בקריאה…", and can already be opened, edited or hidden
        assert.equal(await p.getByTestId('mail-reading').getByTestId('mail-file').count(), 1);
        assert.equal(await p.getByTestId('mail-file').count(), 1, 'in no folder');
        assert.doesNotMatch(await p.getByTestId('mail-reading').innerText(), /₪/, 'no amount while reading');
        for (const b of ['פתיחה', 'עריכה', 'לא חשבונית']) assert.equal(await p.getByTestId('mail-reading').getByRole('button', { name: b }).count(), 1, b);
        assert.equal(await p.getByRole('button', { name: 'הורדת החודש' }).count(), 1, 'the month can be downloaded before the reading');
        assert.equal(await p.getByText('הערכה', { exact: true }).count(), 0);
        await fits(p, 'reading (phone)');
        await shot(p, 'owner-reading-phone');
      }
      aiSays({ supplierName: 'ניקיון הבית דמו', docDate: `${MONTH}-02`, total: 354, category: 'other', currency: 'ILS', mailCategory: 'cleaning' });
      await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 30_000 });
      await arrive('em_2', address, [{ filename: 'ציוד.pdf', content_type: 'application/pdf', bytes: pdf('equip') }, { filename: 'logo.gif', content_type: 'image/gif', bytes: enc('GIF89a') }]);
      aiSays({ supplierName: 'ציוד מקצועי דמו', docDate: `${MONTH}-05`, total: 1250.5, category: 'equipment', currency: 'ILS', mailCategory: 'business' });
      await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 30_000 });
      await arrive('em_3', address, [{ filename: 'renovation.pdf', content_type: 'application/pdf', bytes: pdf('reno') }]);
      aiSays({ supplierName: 'שיפוצים דמו', docDate: `${MONTH}-09`, total: 800, category: 'other', currency: 'ILS', mailCategory: 'renovation' });
      await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 30_000 });
      await arrive('em_4', address, [{ filename: 'again.pdf', content_type: 'application/pdf', bytes: pdf('clean') }]);
      const f = tables.mail_invoice_files as Record<string, any>[];
      assert.equal(f.length, 3, 'the same file twice is kept once');
      assert.deepEqual(f.map((x) => [x.category, x.total_agorot]), [['cleaning', 35400], ['equipment', 125050], ['renovation', 80000]]);
      for (const [vp, name] of [[PHONE, 'phone'], [DESK, 'desktop']] as const) {
        const p = await open('owner', vp);
        await screen(p);
        await p.getByRole('heading', { name: '12 החודשים האחרונים' }).waitFor();
        await p.getByRole('list', { name: 'חודשים' }).getByRole('button').first().waitFor();
        assert.match(await p.getByRole('list', { name: 'חודשים' }).innerText(), /3 קבצים[\s\S]*2,404\.50/);
        await fits(p, `the months (${name})`);
        await axe(p, `months (${name})`);
        await shot(p, `owner-months-${name}`);
      }
    });

    await step('a month: folders by category, "הערכה", the edit (saved — checked), "לא חשבונית", the duplicate mail', async () => {
      const p = await open('owner', PHONE);
      await screen(p);
      await p.getByRole('list', { name: 'חודשים' }).getByRole('button').first().click();
      await p.getByRole('heading', { name: 'לפי קטגוריה' }).waitFor();
      const items = p.getByTestId('mail-file');
      await items.first().waitFor();
      assert.equal(await items.count(), 3);
      assert.equal(await p.getByText('הערכה', { exact: true }).count(), 3);
      await p.getByText('כבר נשמר ממייל קודם').first().waitFor();
      // every line of the mails' list stays inside the screen (a long sender / subject is cut, never pushes the page)
      const wide = await p.evaluate(`Array.from(document.querySelectorAll('li')).filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.left < -1 || b.right > innerWidth + 1); }).length`);
      assert.equal(wide, 0, 'no list line off the screen');
      await shot(p, 'owner-month-phone');
      await items.filter({ hasText: 'ציוד מקצועי דמו' }).getByRole('button', { name: 'עריכה' }).click();
      const d = p.getByRole('dialog').last();
      await d.getByRole('heading', { name: 'עריכת חשבונית' }).waitFor();
      await d.getByLabel('קטגוריה').selectOption('equipment');
      await d.getByLabel('סכום כולל').fill('1,250.00');
      await fits(p, 'the edit on a phone');
      await shot(p, 'owner-edit-phone');
      await d.getByLabel('סכום כולל').fill('12.345');
      await d.getByRole('button', { name: 'שמירה' }).click();
      await d.getByRole('alert').waitFor();
      await d.getByLabel('סכום כולל').fill('1,250.00');
      await d.getByRole('button', { name: 'שמירה' }).click();
      await d.waitFor({ state: 'detached' });
      const eq = (tables.mail_invoice_files as Record<string, any>[]).find((x) => x.supplier === 'ציוד מקצועי דמו')!;
      // confirm locks the five (9600) — and from 9800 also the document's identity: ten
      assert.deepEqual([eq.category, eq.total_agorot, eq.edited_fields.length], ['equipment', 125000, mailModel.v9800 ? 10 : 5]);
      await p.getByText('📁 ציוד').waitFor();
      assert.equal(await p.getByText('הערכה', { exact: true }).count(), 2, 'checked — no longer an estimate');
      await items.filter({ hasText: 'שיפוצים דמו' }).getByRole('button', { name: 'לא חשבונית' }).click();
      const shown = p.getByText('הצגת מה שסומן "לא חשבונית" (1)');
      await shown.waitFor();
      assert.equal(await items.count(), 2);
      // restore, and mark again (the ZIP below leaves it out)
      await shown.click();
      await p.getByTestId('mail-hidden-file').getByRole('button', { name: 'החזרה לתיקיות' }).click();
      await p.getByText('📁 שיפוץ').waitFor();
      assert.equal(await items.count(), 3, 'restored');
      await items.filter({ hasText: 'שיפוצים דמו' }).getByRole('button', { name: 'לא חשבונית' }).click();
      await shown.waitFor();
      // the mail whose GIF was not kept: counted on its line
      await p.getByTestId('mail-skipped').first().waitFor();
      assert.match(await p.getByTestId('mail-skipped').first().innerText(), /קובץ אחד לא נשמר/);
      await fits(p, 'the month on a phone');
      await axe(p, 'month (phone)');
    });

    await step('the ZIP of the month (desktop): Hebrew folders + סיכום.csv, the hidden file left out', async () => {
      const p = await open('owner', DESK);
      await screen(p, `/invoices?month=${MONTH}`);
      await p.getByTestId('mail-file').first().waitFor();
      await shot(p, 'owner-month-desktop');
      const [dl] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'הורדת החודש' }).click()]);
      assert.equal(dl.suggestedFilename(), `חשבוניות ${MONTH}.zip`);
      assert.match(zipDisposition.at(-1) ?? '', /^attachment; filename="[^"]*"; filename\*=UTF-8''/);
      const file = await dl.path();
      const zip = await JSZip.loadAsync(readFileSync(file));
      const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort();
      assert.deepEqual(names, [`ניקיון/${MONTH}-02 ניקיון הבית דמו.pdf`, `ציוד/${MONTH}-05 ציוד מקצועי דמו.pdf`, 'סיכום.csv'].sort());
      const csv = await zip.file('סיכום.csv')!.async('string');
      assert.ok(csv.includes('"1250.00","ILS","נבדק"') && csv.includes('"354.00","ILS","הערכה"'), csv);
    });

    await step('an editor: no address card, edits', async () => {
      const p = await open('editor', DESK);
      await screen(p);
      assert.equal(await p.getByTestId('mail-address').count(), 0);
      assert.equal(await p.getByRole('button', { name: 'יצירת כתובת' }).count(), 0);
      await p.getByRole('list', { name: 'חודשים' }).getByRole('button').first().click();
      await p.getByTestId('mail-file').first().getByRole('button', { name: 'עריכה' }).waitFor();
      await shot(p, 'editor-month-desktop');
    });

    await step('2.162.0 — old invoices: the help; a bulk forward ("העבר כקובץ מצורף") — each invoice kept, "חשבונות שוטפים", month vs month', async () => {
      const eml = (name: string, s: string) => ({ filename: `${name}.eml`, content_type: 'message/rfc822',
        bytes: new Uint8Array(Buffer.from(message(name, [{ type: 'text/plain', text: 'מצורפת חשבונית' }, { type: 'application/pdf', disposition: `attachment; filename="${name}.pdf"`, bytes: PDF(s) }]), 'utf8')) });
      await arrive('em_bulk', address, [eml('חשמל', 'electric'), eml('מים', 'water')], { subject: 'Fwd: חשבוניות' });
      const kept = (tables.mail_invoice_files as Record<string, any>[]).filter((f) => String(f.provider_attachment_id ?? '').includes('#'));
      assert.equal(kept.length, 2, 'two invoices from two forwarded mails');
      aiSays({ supplierName: 'חברת החשמל דמו', docDate: `${PREV}-05`, total: 400, category: 'other', currency: 'ILS', mailCategory: 'utilities' });
      await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 30_000, limit: 1 });
      aiSays({ supplierName: 'תאגיד המים דמו', docDate: `${MONTH}-01`, total: 523.18, category: 'other', currency: 'ILS', mailCategory: 'utilities' });
      await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 30_000, limit: 1 });
      assert.deepEqual(kept.map((f) => [f.category, f.month]).sort(), [['utilities', MONTH], ['utilities', PREV]].sort());
      for (const [vp, name] of [[PHONE, 'phone'], [DESK, 'desktop']] as const) {
        const p = await open('owner', vp);
        await screen(p);
        // the help for old invoices (the owner's card): Gmail's steps
        // 2.171.0 — connected: the address in one line, the help in a window ("עזרה והגדרות" → "חשבוניות ישנות")
        assert.equal(await p.getByTestId('mail-setup').getAttribute('data-state'), 'connected');
        await p.getByTestId('mail-help').click();
        await p.getByRole('tab', { name: 'חשבוניות ישנות' }).click();
        assert.match(await p.getByTestId('mail-old-help').innerText(), /העבר כקובץ מצורף[\s\S]*הכתובת של העסק/);
        await p.getByRole('button', { name: 'סגירה' }).click();
        // month vs month: "חשבונות שוטפים" — this month against the one before, ▲ (more spent)
        await p.getByRole('tab', { name: 'חודש מול חודש' }).click();
        const cmp = p.getByTestId('mail-compare');
        await cmp.waitFor();
        await cmp.scrollIntoViewIfNeeded();
        const row = cmp.getByRole('row', { name: /חשבונות שוטפים/ });
        assert.match(await row.innerText(), /₪523[\s\S]*₪400[\s\S]*▲ ₪123/);
        await cmp.getByText('4 חודשים').click();
        const four = await cmp.getByRole('table', { name: '4 חודשים לפי קטגוריה' }).innerText();
        assert.match(four, /חשבונות שוטפים/);
        // the months before the archive: "—" (said "אין נתונים" to a screen reader) in the total, never ₪0 — and the total marked
        assert.match(four, /סה״כ\*\s+—\s*אין נתונים/);
        assert.ok(await cmp.getByRole('table', { name: '4 חודשים לפי קטגוריה' }).locator('[aria-hidden="true"]', { hasText: '—' }).first().isVisible());
        assert.match(await cmp.getByTestId('mail-compare-total').innerText(), /סה״כ\*/);
        assert.match(await cmp.textContent(), /במטבע אחר לא בסכום; קניות פרטיות לא בסה״כ/, "in \"מה נספר?\" (2.171.0)");
        await fits(p, `month vs month (${name})`);
        await axe(p, `month vs month (${name})`);
        await cmp.screenshot({ path: path.join(SHOTS, `mail-compare-${name}.png`) });
        await shot(p, `owner-help-compare-${name}`);
      }
      // the month of the forward: "הועברו 2 חשבוניות מ-2 מיילים"
      const p = await open('owner', PHONE);
      await screen(p, `/invoices?month=${MONTH}`);
      await p.getByTestId('mail-bulk').first().waitFor();
      assert.equal((await p.getByTestId('mail-bulk').first().innerText()).trim(), 'הועברו 2 חשבוניות מ-2 מיילים');
      await p.getByText('📁 חשבונות שוטפים').first().waitFor();
      await fits(p, 'the month of a bulk forward');
      await shot(p, 'owner-bulk-month-phone');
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
