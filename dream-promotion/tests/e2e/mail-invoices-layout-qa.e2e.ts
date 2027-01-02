/**
 * 2.171.0 QA — the new layout of "חשבוניות מהמייל", phone 390 and desktop 1280: the first connection's three steps (no address →
 * step 1; address → step 2 with Gmail's steps; Gmail's code arrived → step 3 with the filters), the connected one line (and the
 * Gmail code only for 48 hours), the help window (three tabs, keyboard, a new address), the summaries' tabs (the chosen one
 * survives a month and back), no sideways scroll, axe on the screen and on the open window. The harness of mail-invoices.e2e.ts
 * (`next dev`, the real routes in-process on the fake, the mails through receive()). Every value invented; months relative to today.
 *
 * Run: npx -y tsx tests/e2e/mail-invoices-layout-qa.e2e.ts   (port 3298; screenshots: E2E_SHOTS, mail-layout-*)
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';
import { mailServerDb, type Bucket } from '../mail-invoices-model';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_MAIL_LAYOUT_PORT ?? 3298);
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
const enc = (s: string) => new TextEncoder().encode(s);
/** the n-th month before this one */
const back = (n: number) => { const [y, m] = MONTH.split('-').map(Number); const t = y * 12 + (m - 1) - n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`; };
const MSG = 'e0000000-0000-4000-8000-000000000001';
let seq = 0;
function file(month: string, category: string, supplier: string, agorot: number) {
  const n = ++seq, id = `f0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  return { id, business_id: BIZ, message_id: MSG, storage_path: `${BIZ}/${month}/${id}.pdf`, filename: `demo-${n}.pdf`, content_type: 'application/pdf',
    size: 100, sha256: String(n).padStart(64, '0'), provider_attachment_id: `att_${n}`, month, category, supplier, doc_date: `${month}-01`, total_agorot: agorot, currency: 'ILS',
    ai_status: 'done', ai_at: `${month}-01T08:00:00Z`, ai_lease_until: null, ai_attempts: 1, ai_error: null, edited_by: OWNER, edited_at: `${month}-01T09:00:00Z`,
    edited_fields: ['category', 'supplier', 'doc_date', 'total_agorot', 'currency'], hidden: false, source: 'attachment', supplier_tax_id: null, invoice_number: null,
    doc_type: null, amount_before_vat_agorot: null, vat_agorot: null, duplicate_of: null, review_reason: null, created_at: `${month}-01T07:00:00Z` };
}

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
  server.mailInvoices9600 = true;
  const zipRoute = await import('../../src/app/api/mail-invoices/zip/route') as Record<string, any>;
  const { receive } = await import('../../src/lib/server/mail-invoices');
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
        if (current) await current.screenshot({ path: path.join(SHOTS, `mail-layout-fail-${results.length}.png`), timeout: 10_000 }).catch(() => null);
      } finally { clearTimeout(timer); }
    };
    /** on a phone: a tall window for the picture, so the fixed top and bottom bars do not cover the content */
    const tall = async (p: any, fn: () => Promise<void>) => {
      const vp = p.viewportSize();
      if (vp.width >= 600) return fn();
      await p.setViewportSize({ width: vp.width, height: 2400 });
      await p.evaluate(() => { window.scrollTo(0, 0); document.querySelectorAll('*').forEach((e) => { if (e.scrollTop) e.scrollTop = 0; }); });
      try { await fn(); } finally { await p.setViewportSize(vp); }
    };
    const shot = async (p: any, name: string, fullPage = false) => { await p.waitForTimeout(500); await p.screenshot({ path: path.join(SHOTS, `mail-layout-${name}.png`), fullPage }); };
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
    // every impact is listed; serious / critical fail
    const minor: string[] = [];
    const axe = async (p: any, selector: string, what: string) => {
      if (!(await p.evaluate('Boolean(window.axe)'))) await p.addScriptTag({ content: axeSrc });
      // the window's entry animation: a half-faded dialog is a false contrast finding
      await p.waitForTimeout(600);
      const found: { bad: boolean; text: string }[] = await p.evaluate(async (sel: string) => {
        const el = document.querySelector(sel);
        if (!el) throw new Error(`axe: nothing at ${sel}`);
        const r = await (window as any).axe.run(el, { resultTypes: ['violations'] });
        return r.violations.map((v: any) => ({ bad: v.impact === 'serious' || v.impact === 'critical', text: `${v.impact} ${v.id}: ${v.nodes.slice(0, 2).map((n: any) => n.html.slice(0, 90)).join(' | ')}` }));
      }, selector);
      for (const f of found) (f.bad ? axeFound : minor).push(`${what}: ${f.text}`);
    };
    const screen = async (p: any, to = '/invoices') => { await goto(p, to); await p.getByTestId('mail-archive-line').waitFor({ timeout: 120_000 }); };
    const files = new Map<string, Uint8Array>();
    const arrive = async (id: string, to: string, atts: { filename: string; content_type: string; bytes: Uint8Array }[], o: Record<string, unknown> = {}, text = '', headers: Record<string, string> | null = null) => {
      const get = async (u: string) => {
        if (!u.includes('/attachments')) return { status: 200, json: { subject: String(o.subject ?? ''), text, headers } };
        return { status: 200, json: { has_more: false, data: atts.map((a, i) => { const url = `https://files.resend.example/${id}/${i}`; files.set(url, a.bytes);
          return { id: `att_${i}`, filename: a.filename, content_type: a.content_type, size: a.bytes.length, content_disposition: 'attachment', download_url: url, expires_at: '2099-01-01T00:00:00Z' }; }) } };
      };
      const r = await receive({ type: 'email.received', data: { email_id: id, created_at: new Date().toISOString(), from: 'ספק דמו <billing@supplier.example.test>', to: [to], subject: 'חשבונית', ...o } },
        { db, env: { domain: DOMAIN, secret: 'x', apiKey: 'x', authservId: 'mx.example.test' }, get, download: async (u) => files.get(u)!, until: Date.now() + 30_000 });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    };
    const addressRe = new RegExp(`^[a-z0-9]{10}@${DOMAIN.replace(/\./g, '\\.')}$`);
    let address = '';
    const states = async (p: any) => Promise.all([1, 2, 3].map((n) => p.getByTestId(`mail-step-${n}`).getAttribute('data-state')));
    const tabOn = async (p: any, list: string) => p.getByRole('tablist', { name: list }).locator('[aria-selected="true"]').innerText();
    const dialogFits = async (p: any, what: string) => {
      const bad = await p.getByRole('dialog').evaluate((d: any) => {
        const out: string[] = [];
        if (d.scrollWidth > d.clientWidth + 1) out.push(`the window scrolls sideways: ${d.scrollWidth} > ${d.clientWidth}`);
        const c = d.getBoundingClientRect();
        if (c.left < -1 || c.right > window.innerWidth + 1) out.push('the window is off screen');
        for (const e of Array.from(d.querySelectorAll('button, a, bdi')) as HTMLElement[]) { const b = e.getBoundingClientRect(); if (b.width && (b.left < c.left - 1 || b.right > c.right + 1)) out.push(`sticks out: ${e.textContent?.slice(0, 30)}`); }
        return out.slice(0, 6);
      });
      assert.deepEqual(bad, [], `${what}: ${bad.join(' · ')}`);
    };

    await step('phone: a new business — three steps, step 1 now', async () => {
      const p = await open('owner', PHONE);
      await screen(p);
      await p.getByTestId('mail-step-1').waitFor();
      assert.equal(await p.getByTestId('mail-setup').getAttribute('data-state'), 'steps');
      assert.deepEqual(await states(p), ['now', 'later', 'later']);
      await p.getByRole('button', { name: 'יצירת כתובת' }).waitFor();
      assert.equal(await p.getByTestId('mail-help').count(), 0, 'no help before there is an address');
      await fits(p, 'step 1');
      await axe(p, 'main', 'step 1 (phone)');
      await shot(p, 'step1-phone', true);
      await p.getByRole('button', { name: 'יצירת כתובת' }).click();
      await p.getByTestId('mail-address').waitFor();
      address = (await p.getByTestId('mail-address').innerText()).trim();
      assert.match(address, addressRe);
    });

    await step('phone and desktop: address — step 2 now, Gmail\'s steps open, the filters closed', async () => {
      for (const [vp, size] of [[PHONE, 'phone'], [DESK, 'desktop']] as const) {
        const p = await open('owner', vp);
        await screen(p);
        await p.getByTestId('mail-step-2').waitFor();
        assert.deepEqual(await states(p), ['done', 'now', 'later']);
        assert.equal(await p.getByTestId('mail-step-2').locator('ol > li').count(), 3, 'Gmail\'s three steps');
        // 2.171.0 fix round — what to do when the code does not arrive (it arrives HERE, not in Gmail)
        assert.match(await p.getByTestId('mail-code-help').innerText(), /הקוד לא הגיע\?[\s\S]*בדיוק[\s\S]*2 דקות[\s\S]*הוספת כתובת להעברה/);
        assert.equal(await p.getByTestId('mail-step-3').locator('li').count(), 0, 'the filters are not open yet');
        assert.equal(await p.getByTestId('mail-help').count(), 1);
        await fits(p, `step 2 (${size})`);
        await axe(p, 'main', `step 2 (${size})`);
        await tall(p, () => shot(p, `step2-${size}`, true));
      }
    });

    await step('phone and desktop: Gmail\'s code arrived — step 2 done with the code, step 3 now with the filters', async () => {
      await arrive('em_gmail', address, [], { from: 'Gmail Team <forwarding-noreply@google.com>', subject: '(#000000018) Gmail Forwarding Confirmation' },
        'Confirmation code: 000000018\nhttps://mail-settings.google.com/mail/vf-demo', { 'Authentication-Results': 'mx.example.test; dkim=pass header.d=google.com header.s=20230601' });
      for (const [vp, size] of [[PHONE, 'phone'], [DESK, 'desktop']] as const) {
        const p = await open('owner', vp);
        await screen(p);
        await p.getByTestId('gmail-code').waitFor();
        assert.deepEqual(await states(p), ['done', 'done', 'now']);
        // 2.171.0 fix round — a screen reader hears "הקוד הגיע" (the code arrived), not "בוצע": it still has to be typed in Gmail
        assert.match(await p.getByTestId('mail-step-2').locator('.sr-only').first().innerText(), /הקוד הגיע/);
        assert.equal(await p.getByTestId('mail-code-help').count(), 0, 'the help for a code that did not arrive — only while step 2 is now');
        assert.equal((await p.getByTestId('mail-step-2').getByTestId('gmail-code').innerText()).trim(), '000000018');
        const three = await p.getByTestId('mail-step-3').innerText();
        assert.match(three, /המסנן הראשון|הראשון[\s\S]*המסנן השני/);
        assert.match(three, /יסומן ✓ כשתגיע החשבונית הראשונה/);
        assert.equal(await p.getByTestId('mail-step-3').locator('ol > li').count(), 4);
        await fits(p, `step 3 (${size})`);
        await axe(p, 'main', `step 3 (${size})`);
        await tall(p, () => shot(p, `step3-${size}`, true));
      }
    });

    await step('a mail arrived — connected: one line, and the Gmail code only within 48 hours', async () => {
      await arrive('em_1', address, [{ filename: 'invoice-1.pdf', content_type: 'application/pdf', bytes: enc('%PDF-1.4 one') }]);
      let p = await open('owner', PHONE);
      await screen(p);
      await p.getByTestId('mail-help').waitFor();
      assert.equal(await p.getByTestId('mail-setup').getAttribute('data-state'), 'connected');
      assert.equal(await p.getByTestId('mail-step-1').count(), 0);
      assert.equal((await p.getByTestId('gmail-code').innerText()).trim(), '000000018', 'a code of the last 48h shows in the line');
      await shot(p, 'connected-fresh-code-phone');
      // the code ages 49 hours
      const inbox = (tables.mail_invoice_inboxes as Record<string, any>[]).find((x) => x.gmail_confirm_at)!;
      assert.ok(inbox, 'the fake keeps gmail_confirm_at on the inbox');
      inbox.gmail_confirm_at = new Date(Date.now() - 49 * 3600_000).toISOString();
      // files of the months before, for the summaries
      (tables.mail_invoice_messages as Record<string, any>[]).push({ id: MSG, business_id: BIZ, inbox_id: null, provider_email_id: 'layout-demo', status: 'received', reason: null, received_at: `${back(1)}-01T07:00:00Z`,
        from_addr: 'billing@supplier.example.test', subject: 'חשבונית', files: 0, duplicate_file_ids: [], skipped: [], retry_attempts: 0, processing_until: null, created_at: `${back(1)}-01T07:00:00Z`, updated_at: `${back(1)}-01T07:00:00Z` });
      const f = tables.mail_invoice_files as Record<string, any>[];
      f.splice(0, f.length, file(MONTH, 'utilities', 'תאגיד מים (בדוי)', 52318));
      for (let n = 1; n <= 10; n++) f.push(file(back(n), 'advertising', 'רשת פרסום (בדוי)', 100000 + n * 137500), file(back(n), 'equipment', 'ציוד (בדוי)', n * 41050));
      f.push(file(back(1), 'private', 'קנייה פרטית (בדוי)', 70000));
      for (const [vp, size] of [[PHONE, 'phone'], [DESK, 'desktop']] as const) {
        p = await open('owner', vp);
        await screen(p);
        await p.getByTestId('mail-insights').waitFor();
        assert.equal(await p.getByTestId('gmail-code').count(), 0, 'an old code is not in the line');
        assert.equal((await p.getByTestId('mail-address').innerText()).trim(), address);
        await fits(p, `connected (${size})`);
        await axe(p, 'main', `connected, 12 months (${size})`);
        await shot(p, `connected-${size}`);
      }
    });

    // "one line": the label, the address, "העתקה" and "עזרה והגדרות" — one row on a desktop; on a phone at most two
    for (const [vp, size, max] of [[PHONE, 'phone', 2], [DESK, 'desktop', 1]] as const) {
      await step(`${size}: the connected address card takes at most ${max} row(s)`, async () => {
        const p = await open('owner', vp);
        await screen(p);
        await p.getByTestId('mail-help').waitFor();
        const m = await p.getByTestId('mail-setup').evaluate((e: any) => {
          const els = [e.querySelector('span.font-semibold'), e.querySelector('[data-testid="mail-address"]'), e.querySelector('[aria-label="העתקת הכתובת"]'), e.querySelector('[data-testid="mail-help"]')];
          const mids = els.map((x: any) => { const b = x.getBoundingClientRect(); return b.y + b.height / 2; }).sort((a: number, b: number) => a - b);
          return { rows: mids.filter((y: number, i: number) => !i || y - mids[i - 1] > 16).length, height: Math.round(e.getBoundingClientRect().height) };
        });
        assert.ok(m.rows <= max, `${m.rows} rows, the card is ${m.height}px high`);
      });
    }

    for (const [vp, size] of [[PHONE, 'phone'], [DESK, 'desktop']] as const) {
      await step(`${size}: the help window — by keyboard: Enter opens, the focus on the first tab, the arrows choose (RTL), Home / End, Escape closes`, async () => {
        const p = await open('owner', vp);
        await screen(p);
        await p.getByTestId('mail-help').focus();
        await p.keyboard.press('Enter');
        const d = p.getByRole('dialog', { name: 'עזרה והגדרות — המייל של העסק' });
        await d.waitFor();
        assert.deepEqual(await d.getByRole('tab').allInnerTexts(), ['חיבור Gmail', 'חשבוניות ישנות', 'כתובת חדשה']);
        assert.equal(await tabOn(p, 'עזרה'), 'חיבור Gmail');
        // 2.171.0 fix round — the ARIA tabs pattern: the focus moves into the window (its first tab), one Tab stop for the tabs
        // (roving tabIndex), the arrows choose (right to left: ArrowLeft = the next), Home / End; the panel is a Tab stop
        await p.waitForFunction(() => document.activeElement?.getAttribute('role') === 'tab');
        assert.equal(await p.evaluate(() => document.activeElement?.textContent), 'חיבור Gmail', 'the focus on the first tab when the window opens');
        assert.deepEqual(await d.getByRole('tab').evaluateAll((t: any[]) => t.map((e) => e.tabIndex)), [0, -1, -1], 'roving tabIndex');
        assert.equal(await d.getByRole('tabpanel').getAttribute('tabindex'), '0');
        const focused = () => p.evaluate(() => document.activeElement?.textContent);
        await p.keyboard.press('ArrowLeft');
        assert.equal(await focused(), 'חשבוניות ישנות');
        assert.equal(await tabOn(p, 'עזרה'), 'חשבוניות ישנות', 'ArrowLeft chooses the next tab');
        await d.getByTestId('mail-old-help').waitFor();
        assert.deepEqual(await d.getByRole('tab').evaluateAll((t: any[]) => t.map((e) => e.tabIndex)), [-1, 0, -1]);
        await p.keyboard.press('ArrowRight');
        assert.equal(await tabOn(p, 'עזרה'), 'חיבור Gmail', 'ArrowRight — the one before');
        await p.keyboard.press('ArrowRight');
        assert.equal(await tabOn(p, 'עזרה'), 'כתובת חדשה', 'ArrowRight from the first — wraps to the last');
        await p.keyboard.press('Home');
        assert.equal(await tabOn(p, 'עזרה'), 'חיבור Gmail', 'Home');
        await p.keyboard.press('End');
        assert.equal(await tabOn(p, 'עזרה'), 'כתובת חדשה', 'End');
        assert.equal(await focused(), 'כתובת חדשה');
        // Tab from the chosen tab — to the panel, not to another tab
        await p.keyboard.press('Tab');
        assert.equal(await p.evaluate(() => document.activeElement?.getAttribute('role')), 'tabpanel', 'Tab from the tabs — the panel');
        await d.getByRole('button', { name: 'כן, כתובת חדשה' }).waitFor();
        await p.keyboard.press('Escape');
        await d.waitFor({ state: 'detached' });
        assert.equal((await p.getByTestId('mail-address').innerText()).trim(), address, 'Escape replaced nothing');
        // and it opens again on the first tab
        await p.getByTestId('mail-help').click();
        assert.equal(await tabOn(p, 'עזרה'), 'חיבור Gmail');
      });

      await step(`${size}: the help window — each tab: right to left, no sideways scroll, axe, screenshot`, async () => {
        const p = await open('owner', vp);
        await screen(p);
        await p.getByTestId('mail-help').click();
        const d = p.getByRole('dialog');
        for (const [tab, key] of [['חיבור Gmail', 'gmail'], ['חשבוניות ישנות', 'old'], ['כתובת חדשה', 'new']] as const) {
          await d.getByRole('tab', { name: tab }).click();
          await dialogFits(p, `${size} help ${key}`);
          await fits(p, `${size} help ${key}`);
          await axe(p, '[role="dialog"]', `help ${key} (${size})`);
          await shot(p, `help-${key}-${size}`);
          // the whole window of the long tabs
          if (size === 'phone' && key !== 'new') {
            await p.setViewportSize({ width: 390, height: 2000 });
            await shot(p, `help-${key}-${size}-whole`);
            await p.setViewportSize(PHONE);
          }
        }
        const x: number[] = await d.getByRole('tab').evaluateAll((t: any[]) => t.map((e) => e.getBoundingClientRect().x));
        assert.ok(x[0] > x[1] && x[1] > x[2], `the tabs right to left: ${x}`);
        await d.getByRole('button', { name: 'סגירה' }).click();
        await d.waitFor({ state: 'detached' });
      });

      await step(`${size}: the summaries — three tabs, each chosen one survives a month and back; screenshots`, async () => {
        const p = await open('owner', vp);
        await screen(p);
        const card = p.getByTestId('mail-insights');
        await card.waitFor();
        assert.deepEqual(await card.getByRole('tab').allInnerTexts(), ['12 חודשים', 'חודש מול חודש', 'שנתי']);
        for (const [tab, key] of [['12 חודשים', 'months'], ['חודש מול חודש', 'compare'], ['שנתי', 'year']] as const) {
          await card.getByRole('tab', { name: tab }).focus();
          await p.keyboard.press('Enter');
          assert.equal(await tabOn(p, 'סיכומים'), tab);
          assert.equal(await p.getByTestId('mail-compare').count(), key === 'compare' ? 1 : 0);
          assert.equal(await p.getByTestId('mail-year').count(), key === 'year' ? 1 : 0);
          await fits(p, `${size} ${key}`);
          await axe(p, '[data-testid="mail-insights"]', `${key} (${size})`);
          await p.waitForTimeout(300);
          await tall(p, async () => { await p.waitForTimeout(400); await card.screenshot({ path: path.join(SHOTS, `mail-layout-summary-${key}-${size}.png`) }); });
          await p.getByRole('list', { name: 'חודשים' }).getByRole('button').nth(1).click();
          await p.getByRole('button', { name: 'כל החודשים' }).waitFor();
          assert.equal(await p.getByTestId('mail-setup').count(), 0, 'no address card inside a month');
          assert.equal(await p.getByTestId('mail-insights').count(), 0);
          await p.getByRole('button', { name: 'כל החודשים' }).click();
          await card.waitFor();
          assert.equal(await tabOn(p, 'סיכומים'), tab, 'the tab after "כל החודשים"');
          await p.getByRole('list', { name: 'חודשים' }).getByRole('button').nth(1).click();
          await p.getByRole('button', { name: 'כל החודשים' }).waitFor();
          await p.goBack();
          await card.waitFor();
          assert.equal(await tabOn(p, 'סיכומים'), tab, 'the tab after the browser\'s back');
        }
        // 2.171.0 fix round — the bars comparable: every row's track the same width (the amount's column shared), in the year
        // and in "12 חודשים"
        const tracks = async (sel: string) => p.locator(sel).evaluateAll((rows: any[]) => [...new Set(rows.map((r) => Math.round(r.children[1].getBoundingClientRect().width)))]);
        assert.equal((await tracks('[data-testid="mail-year-row"]')).length, 1, `the year's tracks: ${await tracks('[data-testid="mail-year-row"]')}`);
        await card.getByRole('tab', { name: '12 חודשים' }).click();
        assert.equal(await p.getByTestId('mail-bar').count(), 12);
        assert.equal((await tracks('[data-testid="mail-bar"]')).length, 1, `the 12 months' tracks: ${await tracks('[data-testid="mail-bar"]')}`);
        await card.getByRole('tab', { name: 'שנתי' }).click();
        // the year: the total on top, and 12 rows
        const total = (await p.getByTestId('mail-year-total').boundingBox())!, row = (await p.getByTestId('mail-year-row').first().boundingBox())!;
        assert.ok(total.y < row.y, 'the total is above the months');
        assert.equal(await p.getByTestId('mail-year-row').count(), 12);
        // "מה נספר?" — closed, then open
        const note = card.locator('details', { hasText: 'מה נספר?' });
        assert.equal(await note.evaluate((e: any) => e.open), false);
        await note.locator('summary').click();
        assert.equal(await note.evaluate((e: any) => e.open), true);
        await fits(p, `${size} the year with its note`);
      });
    }

    // 2.171.0 fix round — an INTENDED change: after "כתובת חדשה" the screen is no longer "connected" (Gmail still forwards to the
    // old address): the steps again — step 1 ✓ (the new address), step 2 now (add it in Gmail), until a mail reaches the new one
    await step('phone: "כתובת חדשה" → "כן, כתובת חדשה" replaces the address; the steps again — step 2 now; a mail to it — connected', async () => {
      const p = await open('owner', PHONE);
      await screen(p);
      await p.getByTestId('mail-help').click();
      const d = p.getByRole('dialog');
      await d.getByRole('tab', { name: 'כתובת חדשה' }).click();
      assert.equal((await d.getByTestId('mail-replace-old').innerText()).trim(), address, 'the address that stops working is written in the tab');
      // a danger look (the colour of "מחיקה"), not the primary one
      const look = await d.getByRole('button', { name: 'כן, כתובת חדשה' }).evaluate((e: any) => {
        const cs = getComputedStyle(e); const danger = getComputedStyle(document.documentElement).getPropertyValue('--danger').trim();
        const probe = document.createElement('i'); probe.style.color = danger; document.body.append(probe);
        const want = getComputedStyle(probe).color; probe.remove();
        return [e.className.includes('bg-primary'), cs.borderTopColor === want, cs.color === want];
      });
      assert.deepEqual(look, [false, true, true], 'the replace button: a danger border and text (computed, not the class name)');
      // a double click — one new address
      const before = (tables.mail_invoice_inboxes as Record<string, any>[]).length;
      await d.getByRole('button', { name: 'כן, כתובת חדשה' }).dblclick();
      await d.waitFor({ state: 'detached' });
      await p.getByText('נוצרה כתובת חדשה', { exact: false }).waitFor();
      const next = (await p.getByTestId('mail-address').innerText()).trim();
      assert.match(next, addressRe);
      assert.notEqual(next, address);
      assert.equal((tables.mail_invoice_inboxes as Record<string, any>[]).length, before + 1, 'a double click made one new address');
      assert.equal(await p.getByTestId('mail-setup').getAttribute('data-state'), 'steps');
      assert.deepEqual(await states(p), ['done', 'now', 'later'], 'right after the replace');
      await screen(p);
      await p.getByTestId('mail-address').waitFor();
      assert.equal((await p.getByTestId('mail-address').innerText()).trim(), next, 'after a reload');
      assert.equal(await p.getByTestId('mail-setup').getAttribute('data-state'), 'steps');
      assert.deepEqual(await states(p), ['done', 'now', 'later'], 'after a reload');
      // the summaries of the old address stay
      await p.getByTestId('mail-insights').waitFor();
      await shot(p, 'replaced-step2-phone', true);
      // a mail reaches the new address — connected again
      await arrive('em_new', next, [{ filename: 'invoice-new.pdf', content_type: 'application/pdf', bytes: enc('%PDF-1.4 new') }]);
      await screen(p);
      await p.getByTestId('mail-help').waitFor();
      assert.equal(await p.getByTestId('mail-setup').getAttribute('data-state'), 'connected');
      assert.equal((await p.getByTestId('mail-address').innerText()).trim(), next);
    });

    await step('axe: no serious or critical violation (screen and window)', async () => { assert.deepEqual(axeFound, []); });
    await step('no page errors', async () => { assert.deepEqual(errors, []); });
    console.log(`axe, minor / moderate: ${minor.length ? '\n  ' + [...new Set(minor)].join('\n  ') : 'none'}`);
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
