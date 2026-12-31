/**
 * 2.167.0 — QA: the "חשבוניות בקישור" card with the forwarded mail's sender ("מאת:") and subject, on a phone and a desktop, and as
 * it is before migration 10200. The set-up of mail-invoices-links.e2e.ts (`next dev`, the real route on the model + the two
 * functions of tests/mail-link-origin-model.ts). A demo business; every value invented.
 * Run: npx -y tsx tests/e2e/mail-invoices-link-origin-qa.e2e.ts (port 3286). Screenshots: E2E_SHOTS (default docs/screenshots/2.167.0).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';
import { mailServerDb, type Bucket } from '../mail-invoices-model';
import { withLinkOrigin } from '../mail-link-origin-model';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_MAIL_ORIGIN_PORT ?? 3286);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.E2E_SHOTS ?? path.join(ROOT, 'docs/screenshots/2.167.0');
const BIZ = 'b0000000-0000-4000-8000-0000000000e9';
const OWNER = 'a0000000-0000-4000-8000-0000000000e1';
const EDITOR = 'a0000000-0000-4000-8000-0000000000e2';
const PHONE = { width: 390, height: 844 };
const DESK = { width: 1280, height: 900 };
const DOMAIN = 'invoices.example.test';
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
const MONTH = TODAY.slice(0, 7);   // the mail below arrives now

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
  const origin = withLinkOrigin(db, tables);
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
  const route = await import('../../src/app/api/mail-invoices/route') as Record<string, any>;
  const zipRoute = route;
  const { receive } = await import('../../src/lib/server/mail-invoices');
  const routeLog: string[] = [];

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
      const ctx = await browser.newContext({ viewport, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', acceptDownloads: false,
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
        if (current) await current.screenshot({ path: path.join(SHOTS, `mail-origin-fail-${results.length}.png`), timeout: 10_000 }).catch(() => null);
      } finally { clearTimeout(timer); }
    };
    const shot = async (p: any, name: string) => { await p.waitForTimeout(400); await p.screenshot({ path: path.join(SHOTS, `mail-origin-${name}.png`), fullPage: true }); };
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
    const word = (s: string) => `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`;
    const eml = (from: string, subject: string | null, n: number) => Buffer.from([`From: ${from}`, ...(subject === null ? [] : [`Subject: ${subject}`]), 'Content-Type: text/html; charset=utf-8', '',
      `<p>שלום</p><p><a href="https://docs.vendor${n}.example.test/d/secret-${n}">לחץ לצפייה במסמך</a></p>`, ''].join('\r\n'));
    const emls = [
      eml(`${word('ספק לדוגמה להובלות ושירותי ניקיון ואחזקה בע"מ')} <billing@vendor1.example.test>`, word('חשבונית מס קבלה 000123 מתאריך 15/12/2026 על סך ₪1,234.50 - הזמנה INV-000045 לשעות 09:00–17:00'), 1),
      eml('Demo Cloud Services Ltd <invoices@vendor2.example.test>', 'Your invoice INV-000077 for December 2026', 2),
      eml(`${word('ספקית דמו בע"מ')} <billing@vendor3.example.test>`, word('קבלה מספר 000456'), 3),
      eml('<noreply@vendor4.example.test>', null, 4),
    ];
    const files = new Map<string, Uint8Array>();
    const arrive = async () => {
      const code = (await db.rpc('mail_invoice_inbox_open_as', { p_user: OWNER, p_business: BIZ })).data as string;
      const get = async (p: string) => {
        if (!p.includes('/attachments')) return { status: 200, json: { html: null, text: 'forwarded', headers: { 'content-type': 'multipart/mixed' } } };
        return { status: 200, json: { has_more: false, data: emls.map((bytes, i) => { const url = `https://files.resend.example/e/${i}`; files.set(url, bytes);
          return { id: `att_${i}`, filename: `m${i}.eml`, content_type: 'message/rfc822', size: bytes.length, content_disposition: 'attachment', download_url: url }; }) } };
      };
      const r = await receive({ type: 'email.received', data: { email_id: 'fwd', created_at: new Date().toISOString(), from: 'owner@example.test', to: [`${code}@${DOMAIN}`], subject: '' } },
        { db, env: { domain: DOMAIN, secret: 'x', apiKey: 'x', authservId: 'mx.example.test' }, get, download: async (u) => files.get(u)!, until: Date.now() + 40_000,
          linkDeps: { lookup: async () => [{ address: '203.0.113.10', family: 4 }], request: async () => new Response('no', { status: 404 }) } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    };

    await step('four forwarded mails arrive (.eml), each with a link of an unknown vendor', async () => {
      await arrive();
      assert.equal(tables.mail_invoice_links.length, 4);
      assert.ok(tables.mail_invoice_links.every((l) => l.origin_from), 'each link with its sender');
    });

    for (const [vp, name] of [[PHONE, 'phone'], [DESK, 'desktop']] as const) {
      for (const present of [true, false]) {
        const label = `${present ? 'after' : 'before'} migration 10200 (${name})`;
        await step(`"חשבוניות בקישור" ${label}: sender and subject${present ? '' : ' not there — as before'}; RTL, nothing off the screen, axe`, async () => {
          origin.present = present;
          const p = await open('owner', vp);
          await screen(p, `/invoices?month=${MONTH}`);
          const links = p.getByTestId('mail-links');
          await links.waitFor();
          assert.equal(await links.getByTestId('mail-link').count(), 4);
          const senders = (await links.getByTestId('mail-link-sender').allInnerTexts()).sort();
          const subjects = await links.getByTestId('mail-link-subject').allInnerTexts();
          if (present) {
            assert.equal(senders.length, 4);
            for (const s of ['מאת: ספק לדוגמה להובלות', 'מאת: Demo Cloud Services Ltd', 'מאת: ספקית דמו בע', 'מאת: noreply@vendor4.example.test'])
              assert.ok(senders.some((x: string) => x.startsWith(s)), `${s} in ${JSON.stringify(senders)}`);
            assert.ok(subjects.includes('קבלה מספר 000456') && subjects.includes('Your invoice INV-000077 for December 2026') && subjects.includes('(בלי נושא)'), JSON.stringify(subjects));
          } else {
            assert.deepEqual(senders, []);
            assert.deepEqual(subjects, ['(בלי נושא)', '(בלי נושא)', '(בלי נושא)', '(בלי נושא)']);
          }
          assert.ok(!(await p.content()).includes('secret-'), 'never the address');
          await fits(p, label);
          await axe(p, label);
          if (present) {
            await shot(p, `month-${name}`);
            await links.screenshot({ path: path.join(SHOTS, `mail-origin-card-${name}.png`) });
          }
        });
      }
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
