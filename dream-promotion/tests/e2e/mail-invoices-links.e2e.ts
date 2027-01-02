/**
 * 2.163.0 — "חשבוניות מהמייל": invoices that come as a LINK, end to end on the screen. The same set-up as mail-invoices.e2e.ts
 * (`next dev` for the screens; the real routes in-process on the model of migration 9800; the mails through receive() with a
 * fake Resend; the links through a fake network — safeFetchPublic's lookup / request). Clicked through, on a phone and a
 * desktop: the help (two Gmail filters + the 4-month searches), a month with an EZcount invoice downloaded from its link
 * ("הורד מקישור במייל", "נקלט"), the links not downloaded (the host only — never the address; "קישור פג תוקף" with "נסה שוב",
 * "דרושה בדיקה ידנית"), a mail with the invoice only in its words, the duplicates apart ("לא כפילות"), and the business's own
 * document ("נבדק — זו הוצאה"); RTL, nothing off the screen, axe. A demo business; every value invented.
 *
 * Run: npx -y tsx tests/e2e/mail-invoices-links.e2e.ts   (starts `next dev` on port 3274; needs Chromium and axe-core)
 * Screenshots: E2E_SHOTS (default tests/e2e/shots, mail-links-*).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { FakeSupabase, session, type Tables } from './fake-supabase';
import { mailServerDb, type Bucket } from '../mail-invoices-model';
import { PDF, message } from '../mail-eml-fixture';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_MAIL_LINKS_PORT ?? 3274);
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
        if (current) await current.screenshot({ path: path.join(SHOTS, `mail-links-fail-${results.length}.png`), timeout: 10_000 }).catch(() => null);
      } finally { clearTimeout(timer); }
    };
    const shot = async (p: any, name: string) => { await p.waitForTimeout(400); await p.screenshot({ path: path.join(SHOTS, `mail-links-${name}.png`), fullPage: true }); };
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
    void address;
    server.mailInvoices9600 = true;
    tables.register_settings[0].dealer_number = '000000026';   // the business's own tax id (an own document below)
    const EZ_URL = 'https://files.ezcount.co.il/demo/doc?k=E2eDemo7&t=1';
    const EZ_OLD = 'https://files.ezcount.co.il/demo/doc?k=E2eGone3&t=1';
    const ezHtml = (url: string) => `<p>שלום, מצורפת חשבונית מס קבלה מאת קבוצת דמו בע"מ</p><p><a href="${url.replace(/&/g, '&amp;')}">להורדת המסמך</a></p>`;
    const linkRoutes: Record<string, { status: number; body?: Uint8Array }> = { [EZ_URL]: { status: 200, body: PDF('ezcount e2e demo') }, [EZ_OLD]: { status: 410 } };
    const asked: string[] = [];
    const linkDeps = {
      lookup: async () => [{ address: '203.0.113.10', family: 4 }],
      request: async (u: URL) => { asked.push(u.toString()); const a = linkRoutes[u.toString()]; return new Response((a?.body ?? null) as any, { status: a?.status ?? 404 }); },
    };
    /** a mail with a body (html / text) and attachments, from `from` */
    const mail = async (id: string, to: string, from: string, body: { html?: string; text?: string }, atts: { filename: string; content_type: string; bytes: Uint8Array }[] = []) => {
      const get = async (p: string) => {
        if (!p.includes('/attachments')) return { status: 200, json: { html: body.html ?? null, text: body.text ?? null, headers: { 'content-type': 'multipart/alternative' } } };
        return { status: 200, json: { has_more: false, data: atts.map((a, i) => { const url = `https://files.resend.example/${id}/${i}`; files.set(url, a.bytes);
          return { id: `att_${i}`, filename: a.filename, content_type: a.content_type, size: a.bytes.length, content_disposition: 'attachment', download_url: url }; }) } };
      };
      const r = await receive({ type: 'email.received', data: { email_id: id, created_at: new Date(Date.now() - 2 * 3_600_000).toISOString(), from, to: [to], subject: `חשבונית ${id}` } },
        { db, env: { domain: DOMAIN, secret: 'x', apiKey: 'x', authservId: 'mx.example.test' }, get, download: async (u) => files.get(u)!, until: Date.now() + 40_000, linkDeps });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    };

    await step('the owner opens the address; Gmail\'s help: two filters, each checked in the search first, and the 4-month searches', async () => {
      const p = await open('owner', PHONE);
      await screen(p);
      await p.getByRole('button', { name: 'יצירת כתובת' }).click();
      address = (await p.getByTestId('mail-address').innerText()).trim();
      // 2.171.0 — the whole of Gmail's help: the "חיבור Gmail" tab of "עזרה והגדרות" (the steps show one step at a time)
      await p.getByTestId('mail-help').click();
      const help = await p.getByRole('tabpanel').innerText();
      assert.match(help, /from:\(ezcount\.co\.il OR greeninvoice\.co\.il[\s\S]*stripe\.com\)/, 'the first filter — the link vendors');
      assert.match(help, /has:attachment \(חשבונית OR קבלה OR invoice OR receipt\)/, 'the second — attachments');
      assert.match(help, /מדביקים אותו קודם בשורת החיפוש[\s\S]*ובודקים/, 'checked in the search before the filter is made');
      assert.match(help, /מוחקים את המסנן הישן/);
      await p.getByRole('tab', { name: 'חשבוניות ישנות' }).click();
      const old = await p.getByTestId('mail-old-help').innerText();
      assert.match(old, /stripe\.com\)[\s\S]*newer_than:4m[\s\S]*העבר כקובץ מצורף[\s\S]*הכתובת של העסק[\s\S]*has:attachment[^\n]*newer_than:4m/);
      await fits(p, 'the help on a phone');
      await axe(p, 'help (phone)');
      await shot(p, 'help-phone');
    });

    await step('the mails arrive: a link-only EZcount invoice (downloaded), an expired one, a link of another site, an invoice in the words, and duplicates', async () => {
      const EZ = 'קבוצת דמו בע"מ <noreply@ezcount.co.il>';
      await mail('ez_ok', address, EZ, { html: ezHtml(EZ_URL) });
      await mail('ez_gone', address, EZ, { html: ezHtml(EZ_OLD) });
      await mail('other', address, 'ספק דמו <billing@supplier.example>', { html: '<a href="https://docs.supplier.example/inv/77">להורדת החשבונית</a>' });
      await mail('words', address, 'מכולת דמו <shop@shop.example>', { text: 'חשבונית מס 55\nסה"כ לתשלום 112.00 ₪' });
      await mail('scan', address, 'ספק דמו <billing@supplier.example>', {}, [{ filename: 'scan.pdf', content_type: 'application/pdf', bytes: PDF('a scan of the same invoice') }]);
      await mail('own', address, 'ספק דמו <billing@supplier.example>', {}, [{ filename: 'ours.pdf', content_type: 'application/pdf', bytes: PDF('our own invoice') }]);
      assert.deepEqual(asked.sort(), [EZ_OLD, EZ_URL].sort(), 'only the confirmed host was asked');
      // the AI reads: the EZcount one and the scan are the same document (the scan — a duplicate); "ours" — the business's own tax id
      const order = tables.mail_invoice_files.map((f) => f.filename);
      const said: Record<string, Record<string, unknown>> = {
        'invoice-ezcount.pdf': { supplierName: 'קבוצת דמו בע"מ', supplierDealer: '000000018', supplierDocType: 'tax_invoice_receipt', supplierDocNumber: '100001', docDate: `${MONTH}-01`, total: 117, mailCategory: 'business' },
        'scan.pdf': { supplierName: 'קבוצת דמו בע"מ', supplierDealer: '000000018', supplierDocType: 'tax_invoice_receipt', supplierDocNumber: '100001', docDate: `${MONTH}-01`, total: 117, mailCategory: 'business' },
        'ours.pdf': { supplierName: 'סטודיו דמו', supplierDealer: '000000026', supplierDocType: 'tax_invoice', supplierDocNumber: '12', docDate: `${MONTH}-01`, total: 300, mailCategory: 'business' },
      };
      let k = 0;
      (globalThis as any).__DP_TEST_AI_FETCH__ = async () => new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'claude-test',
        content: [{ type: 'text', text: JSON.stringify(said[order[k++]] ?? {}) }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } }), { status: 200, headers: { 'content-type': 'application/json' } });
      await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 60_000 });
      const by = (n: string) => tables.mail_invoice_files!.find((f: any) => f.filename === n)!;
      assert.equal(by('scan.pdf').duplicate_of, by('invoice-ezcount.pdf').id);
      assert.equal(by('ours.pdf').review_reason, 'own_document');
    });

    for (const [vp, name] of [[PHONE, 'phone'], [DESK, 'desktop']] as const) {
      await step(`the month (${name}): the link's invoice kept; the links by host; "נסה שוב"; the words; duplicates and the own document apart`, async () => {
        const p = await open('owner', vp);
        await screen(p, `/invoices?month=${MONTH}`);
        const file = p.getByTestId('mail-file').filter({ hasText: 'קבוצת דמו' });
        await file.first().waitFor();
        assert.match(await file.first().innerText(), /נקלט[\s\S]*הורד מקישור במייל/);
        assert.match(await p.getByText('📁').first().locator('xpath=ancestor::summary').innerText(), /₪117/, 'the folder\'s sum: the invoice once — not the duplicate, not our own');
        const links = p.getByTestId('mail-links');
        await links.waitFor();
        const text = await links.innerText();
        assert.match(text, /files\.ezcount\.co\.il[\s\S]*קישור פג תוקף/);
        assert.match(text, /docs\.supplier\.example[\s\S]*דרושה בדיקה ידנית/);
        assert.ok(!text.includes('E2eGone3') && !text.includes('/inv/77'), 'never the address');
        assert.ok(!(await p.content()).includes('E2eGone3'), 'not in the page at all');
        // 2.169.0 (10300): the invoice in the words is kept as a PDF of the body — "מתוך גוף המייל" (before 10300 — for a person)
        assert.ok(await p.getByTestId('mail-file-body').count() >= 1, 'the invoice in the words — kept as a PDF of the body');
        await p.getByText(/^כפילויות \(1\)/).click();
        await p.getByTestId('mail-duplicate-file').waitFor();
        assert.match(await p.getByTestId('mail-own').innerText(), /מסמכים שהעסק הוציא — לבדיקה \(1\)[\s\S]*נבדק — זו הוצאה/);
        await fits(p, `the month (${name})`);
        await axe(p, `the month (${name})`);
        await shot(p, `month-${name}`);
        if (name === 'desktop') {
          // "נסה שוב" on the expired link: the same row back to the queue
          const before = tables.mail_invoice_links.length;
          await links.getByRole('button', { name: 'נסה שוב' }).click();
          await p.getByText('נשלח להורדה שוב').waitFor();
          assert.equal(tables.mail_invoice_links.length, before, 'never a new row');
          assert.equal(tables.mail_invoice_links!.find((l: any) => l.url === EZ_OLD)!.status, 'pending');
          await links.getByText('ממתין להורדה').first().waitFor();
          // "לא כפילות": back to its folder
          await p.getByTestId('mail-duplicate-file').getByRole('button', { name: 'לא כפילות' }).click();
          await p.getByText('סומן "לא כפילות"').waitFor();
          assert.equal(tables.mail_invoice_files!.find((f: any) => f.filename === 'scan.pdf')!.duplicate_of, null);
          // "נבדק — זו הוצאה": our own document into the sums
          await p.getByRole('button', { name: 'נבדק — זו הוצאה' }).click();
          await p.getByText('סומן "נבדק"').waitFor();
          assert.equal(tables.mail_invoice_files!.find((f: any) => f.filename === 'ours.pdf')!.review_reason, null);
          await shot(p, 'month-after-desktop');
        }
      });
    }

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
