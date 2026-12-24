/**
 * 2.157.0 (security phase 4, migration 9200) in Chromium, against the in-memory Supabase of fake-supabase.ts. The server routes
 * are the real ones — /api/hc, /api/f101 (+ /open, /file), /api/join, /api/admin/ai-caps, /api/admin/backup-restore — run here
 * in the test's process; the 9200 database functions (link_factor_check, ai_spend_check, backup_restore_status, ai_cap_set) are
 * stood in for below (their own rules: tests/sql/security-phase4.check.sql). The AI's 429 is made by the real spendGate().
 * Phone (390) and computer (1280), no sideways scroll. All fictitious data (000000…, 050-00000NN, example.test).
 * Run: LC_ALL=C.UTF-8 npx -y tsx tests/e2e/security-phase4.e2e.ts   (starts `next dev` on port 3299)
 * Screenshots: SEC4_SHOTS=<dir> (default tests/e2e/shots)
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { FakeSupabase, session, type Tables } from './fake-supabase';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_SEC4_PORT ?? 3299);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.SEC4_SHOTS ?? path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000009a1';
const BIZ2 = 'b0000000-0000-4000-8000-0000000009a2';
const OWNER = 'a0000000-0000-4000-8000-0000000009a1';
const INVITED = 'a0000000-0000-4000-8000-0000000009a2';
const NOA = 'd0000000-0000-4000-8000-0000000009a1';
const EMP = 'e0000000-0000-4000-8000-0000000009a1';
const PHONE = { width: 390, height: 844 };
const DESK = { width: 1280, height: 900 };
const YEAR = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric' }).format(new Date()));
const FAR = new Date(Date.now() + 7 * 86_400_000).toISOString();
const sha = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');
const HC = '1'.repeat(64), HC2 = '2'.repeat(64), F101 = '3'.repeat(64), JOIN_P = '4'.repeat(64), JOIN_E = '5'.repeat(64), JOIN_NEW = '6'.repeat(64);
const INVITED_EMAIL = 'invited@example.test';

function seed(): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  const biz = (id: string, name: string, slug: string) => ({ id, name, slug, status: 'active', paid_until: null, grace_days: 0, modules: ['dream', 'attendance'] });
  const copy = (id: string, token: string) => ({ id, business_id: BIZ, lead_id: NOA, declaration_id: 'decl-1', token_hash: sha(token), expires_at: FAR, opened_at: null, open_count: 0 });
  const invite = (id: string, token: string, phone: string | null) => ({ id, business_id: BIZ, user_id: INVITED, access: 'calendar', phone, token_hash: sha(token), expires_at: FAR, used_at: null, revoked_at: null });
  return {
    businesses: [biz(BIZ, 'קליניקה לדוגמה', 'demo-clinic'), biz(BIZ2, 'סטודיו לדוגמה', 'demo-studio')],
    brands: [{ ...base, name: 'קליניקה לדוגמה', onboarded: true, industry: 'יופי', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    business_members: [
      { business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full', attendance_role: null },
      { business_id: BIZ, user_id: INVITED, role: 'editor', access: 'calendar', attendance_role: null },
    ],
    profiles: [{ id: OWNER, full_name: 'בעלים לדוגמה', email: 'owner@example.test', current_business_id: BIZ, is_super_admin: true }],
    register_settings: [{ ...base, legal_name: 'קליניקה לדוגמה', street: 'הדוגמה', house_no: '1', city: 'חיפה' }],
    timeclock_settings: [{ ...base, employer_deductions_file: '900000000', employer_phone: '03-0000001' }],
    leads: [{ ...base, id: NOA, name: 'נועה בדיקה', phone: '050-0000011', source: 'ידני', status: 'נסגר', date: '2026-01-01', tags: [], value: 0, notes: '' }],
    employees: [{ ...base, id: EMP, name: 'דנה כהן', phone: '050-0000012', token: 'tok-dana-AAAAAAAAAAAAAAAAAAAAAAAAAAA', active: true, employee_code: '100', title: '',
      department_id: null, track_id: null, start_date: `${YEAR}-02-01`, end_date: null, last_active_at: null, invited_at: null }],
    employee_private: [{ employee_id: EMP, business_id: BIZ, id_number: '000000018', national_id: '000000018' }],
    form101_requests: [{ id: 'f1010000-0000-4000-8000-0000000009a1', business_id: BIZ, employee_id: EMP, tax_year: YEAR, kind: 'new', status: 'sent', expires_at: FAR, sent_by: OWNER, token_hash: sha(F101), created_at: '2026-01-01T00:00:00Z' }],
    form101_submissions: [], push_subscriptions: [], attendance_approvers: [],
    declaration_templates: [{ ...base, id: 'tpl-1', title: 'הצהרת בריאות ללייזר' }],
    declarations: [{ ...base, id: 'decl-1', lead_id: NOA, template_id: 'tpl-1', pdf_path: `${BIZ}/${NOA}/decl.pdf` }],
    declaration_copy_links: [copy('copy-1', HC), copy('copy-2', HC2)],
    member_invites: [invite('inv-p', JOIN_P, '050-0000013'), invite('inv-e', JOIN_E, null)],
    sales: [], documents: [], content: [], media: [], ad_drafts: [], pronunciations: [], lead_activities: [], business_locations: [], registers: [],
  };
}

// ---- the 9200 functions, stood in for -------------------------------------------------------------------------------------------
// 2.157.0: the phone's last 4 digits are the only factor (no email); a link with no phone has none — no_factor, never opens
type Link = { kind: 'hc' | 'f101' | 'join'; factor: 'phone4' | null; value: string; failed: number; opens: number };
const links = new Map<string, Link>();
const resetLinks = () => {
  links.clear();
  const add = (t: string, kind: Link['kind'], value: string, factor: Link['factor'] = 'phone4') => links.set(sha(t), { kind, factor, value, failed: 0, opens: 0 });
  add(HC, 'hc', '0011'); add(HC2, 'hc', '0011'); add(F101, 'f101', '0012'); add(JOIN_P, 'join', '0013'); add(JOIN_E, 'join', '', null);
};
const asked: { kind: string; answer: string | null; result: string }[] = [];
function linkCheck(a: { p_kind: string; p_token_hash: string; p_answer: string | null }) {
  const l = links.get(a.p_token_hash);
  const done = (result: string, more: Record<string, unknown> = {}) => {
    asked.push({ kind: a.p_kind, answer: a.p_answer, result });
    return { result, kind: a.p_kind, ...(l ? { factor: l.factor, attempts_left: Math.max(0, 5 - l.failed), opens_left: l.kind === 'hc' ? 10 - l.opens : null } : {}), ...more };
  };
  if (!l || l.kind !== a.p_kind) return done('not_found');
  if (!l.factor) return done('no_factor');
  if (l.failed >= 5) return done('locked');
  if (a.p_answer === null) return done('ask');
  const norm = a.p_answer.replace(/\D/g, '').slice(-4);
  if (norm !== l.value) { l.failed++; return done(l.failed >= 5 ? 'locked' : 'wrong'); }
  l.opens++; return done('ok', { id: 'x', business_id: BIZ });
}
const spend: Record<string, { spent: number; cap: number; custom: boolean }> = {};
const resetSpend = () => { spend[BIZ] = { spent: 12.4, cap: 20, custom: false }; spend[BIZ2] = { spent: 35, cap: 35, custom: true }; };
function spendCheck(a: { p_business: string | null; p_estimate_usd: number }) {
  const platform = { spent: 47.4, cap: 150, pct: 31.6 };
  const s = a.p_business ? spend[a.p_business] : null;
  return { allowed: !s || s.spent + a.p_estimate_usd <= s.cap, reason: s && s.spent + a.p_estimate_usd > s.cap ? 'business_cap' : null, month: `${YEAR}-12`,
    business: s ? { id: a.p_business!, spent: s.spent, cap: s.cap, pct: (s.spent / s.cap) * 100, custom: s.custom } : null, platform, alerts_due: [] };
}
function spendOverview() {
  const platform = { spent: 47.4, held: 0, cap: 150, pct: 31.6 };
  return { month: `${YEAR}-12`, alert_pct: 80, default_cap: 20, platform,
    businesses: Object.entries(spend).map(([id, s]) => ({ id, name: id, spent: s.spent, held: 0, cap: s.cap, custom: s.custom, pct: (s.spent / s.cap) * 100 })) };
}
const dayAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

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
  resetLinks(); resetSpend();
  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'http://sb.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  const stopDev = () => { try { process.kill(-dev.pid!, 'SIGTERM'); } catch { /* gone */ } };
  process.on('exit', stopDev);
  await waitForServer(dev);
  const browser = await chromium.launch();

  const fake = new FakeSupabase(seed(), { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
  const pdfDoc = await PDFDocument.create(); pdfDoc.addPage();
  const pdfBytes = Buffer.from(await pdfDoc.save());
  let migrated = true;

  const bodyText = async (b: any): Promise<string | null> => {
    if (b == null) return null;
    if (typeof b === 'string') return b;
    if (b instanceof Uint8Array) return Buffer.from(b).toString('latin1');
    if (b instanceof ArrayBuffer) return Buffer.from(new Uint8Array(b)).toString('latin1');
    if (b instanceof Blob) return Buffer.from(await b.arrayBuffer()).toString('latin1');
    return '';
  };
  const J = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
  const fakeFetch = async (input: any, init: any = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const method = init.method ?? 'GET';
    const headers: Record<string, string> = {};
    new Headers(init.headers ?? {}).forEach((v, k) => { headers[k] = v; });
    const text = await bodyText(init.body);
    const rpc = /^\/rest\/v1\/rpc\/(\w+)$/.exec(url.pathname)?.[1];
    if (rpc && /^(link_factor_check|link_factor_set|ai_spend_check|ai_spend_release|ai_spend_overview|ai_cap_set|backup_restore_status|backup_files_pending)$/.test(rpc)) {
      if (!migrated) return J(404, { code: 'PGRST202', message: `Could not find the function public.${rpc}` });
      const a = text ? JSON.parse(Buffer.from(text, 'latin1').toString('utf8')) : {};
      if (rpc === 'link_factor_check') return J(200, linkCheck(a));
      if (rpc === 'ai_spend_check') return J(200, spendCheck(a));
      if (rpc === 'link_factor_set') return J(200, { ok: true, factor: 'phone4' });
      if (rpc === 'ai_spend_release') return J(200, { id: a.p_hold, released: true, found: true });
      if (rpc === 'ai_spend_overview') return J(200, spendOverview());
      if (rpc === 'backup_files_pending') return J(200, { business_id: null, pending: 2, oldest_pending_at: dayAgo(1), stale: 0, running: 0, failed_7d: 0 });
      if (rpc === 'ai_cap_set') { spend[a.p_business] = { ...spend[a.p_business], cap: a.p_cap_usd ?? 20, custom: a.p_cap_usd !== null }; return J(200, { cap: spend[a.p_business].cap }); }
      return J(200, { last_at: dayAgo(3), last_ok: true, last_ok_at: dayAgo(3), days_since_ok: 3, checks_365d: 12 });
    }
    if (url.pathname.startsWith('/storage/v1/object/client-files/') && method === 'GET') return new Response(new Uint8Array(pdfBytes), { status: 200, headers: { 'content-type': 'application/pdf' } });
    if (url.pathname === `/auth/v1/admin/users/${INVITED}`) return J(200, { id: INVITED, email: INVITED_EMAIL, aud: 'authenticated' });
    if (/^\/auth\/v1\/admin\/users\/[^/]+\/factors$/.test(url.pathname)) return J(200, []);   // no two-step factor on this account
    if (url.pathname === '/auth/v1/admin/generate_link') return J(200, { id: INVITED, email: INVITED_EMAIL, hashed_token: 'hashed-test', verification_type: 'magiclink', action_link: 'http://sb.test/x' });
    const r = fake.handle(method, url.href, headers, text);
    return new Response(r.status === 204 ? null : r.body ?? '', { status: r.status, headers: r.headers ?? {} });
  };
  (globalThis as any).__DP_TEST_ADMIN_DB__ = createClient('http://sb.test', 'service-role-test', { auth: { persistSession: false }, global: { fetch: fakeFetch as any } });
  const hc = await import('../../src/app/api/hc/[token]/route');
  const f101 = await import('../../src/app/api/f101/[token]/route');
  const f101open = await import('../../src/app/api/f101/[token]/open/route');
  const f101file = await import('../../src/app/api/f101/[token]/file/route');
  const join = await import('../../src/app/api/join/[token]/route');
  const caps = await import('../../src/app/api/admin/ai-caps/route');
  const restore = await import('../../src/app/api/admin/backup-restore/route');
  const businessesApi = await import('../../src/app/api/admin/businesses/route');
  const { spendGate } = await import('../../src/lib/server/ai/spend');

  /** what the public routes answered the browser (to check that nothing personal left before the answer) */
  const answers: { path: string; method: string; status: number; body: string }[] = [];
  const invites: any[] = [];
  const serve = async (route: any, handler: (req: Request, token: string) => Promise<Response>) => {
    const req = route.request();
    const u = new URL(req.url());
    const r = await handler(new Request(req.url(), { method: req.method(), headers: await req.allHeaders(), body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer() }), u.pathname.split('/')[3]);
    const body = Buffer.from(await r.arrayBuffer());
    answers.push({ path: u.pathname + u.search, method: req.method(), status: r.status, body: body.toString('utf8') });
    return route.fulfill({ status: r.status, body, headers: Object.fromEntries(r.headers) });
  };

  const errors: string[] = [];
  const results: { name: string; ok: boolean }[] = [];
  const step = async (name: string, fn: () => Promise<void>) => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('the step did not end in 300s')), 300_000); });
    try { await Promise.race([fn(), late]); results.push({ name, ok: true }); console.log(`ok - ${name}`); }
    catch (e: any) { results.push({ name, ok: false }); console.log(`not ok - ${name}\n  ${String(e.message).split('\n').slice(0, 10).join('\n  ')}`); }
    finally { clearTimeout(timer); }
  };

  async function open(viewport: { width: number; height: number }, url: string, o: { signedIn?: boolean; superAdmin?: boolean; ai?: any } = {}) {
    const phone = viewport.width < 600;
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', acceptDownloads: true, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
    if (o.signedIn) await ctx.addInitScript(([k, v]: string[]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); localStorage.setItem('dp-theme', 'light'); },
      ['sb-sb-auth-token', JSON.stringify(session(OWNER, 'owner@example.test'))]);
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    await ctx.route('http://sb.test/**', async (route: any) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const r = fake.handle(req.method(), req.url(), await req.allHeaders(), req.postData());
      return route.fulfill({ status: r.status, body: r.body ?? '', headers: { ...(r.headers ?? {}), ...cors } });
    });
    const sup = o.superAdmin ?? false;
    await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: { id: BIZ, name: 'קליניקה לדוגמה', state: 'active' }, businesses: [{ id: BIZ, name: 'קליניקה לדוגמה', state: 'active' }], superAdmin: sup, access: 'full' } }));
    await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: true, superAdmin: sup } }));
    const bizRow = (id: string, name: string) => ({ id, name, slug: id.slice(-4), status: 'active', paidUntil: null, graceDays: 0, lockReason: '', state: 'active', lastDay: null, daysLeft: null, endingSoon: false,
      members: [{ role: 'owner', access: 'full', email: 'owner@example.test', name: 'בעלים לדוגמה' }], assets: 0, missing: [], month: { posts: 2, leads: 5, costUsd: spend[id].spent } });
    await ctx.route(`${BASE}/api/admin/businesses`, (r: any) => {
      if (r.request().method() === 'PATCH') {
        // the invite: what the screen sent (the server's own side — 409 with no phone, link_factor_set — is checked in Node below)
        const b = JSON.parse(r.request().postData() ?? '{}');
        if (b.action === 'invite') invites.push(b);
        if (b.action !== 'invite') return r.fulfill({ json: { ok: true } });
        return r.fulfill({ json: { ok: true, email: b.email, link: `${BASE}/join/${JOIN_NEW}`, expiresAt: FAR, whatsapp: `https://wa.me/972500000014?text=x` } });
      }
      return r.fulfill({ json: { businesses: [bizRow(BIZ, 'קליניקה לדוגמה'), bizRow(BIZ2, 'סטודיו לדוגמה')], current: BIZ, unassignedAssets: 0 } });
    });
    await ctx.route(`${BASE}/api/admin/costs**`, (r: any) => r.fulfill({ status: 500, json: { message: 'לא נטען בבדיקה' } }));
    await ctx.route(`${BASE}/api/admin/ai-caps`, (r: any) => serve(r, (req) => (req.method === 'PATCH' ? caps.PATCH(req) : caps.GET(req))));
    await ctx.route(`${BASE}/api/admin/backup-restore`, (r: any) => serve(r, (req) => (req.method === 'POST' ? restore.POST(req) : restore.GET(req))));
    const p = (token: string) => ({ params: Promise.resolve({ token }) });
    await ctx.route(`${BASE}/api/hc/**`, (r: any) => serve(r, (req, t) => (req.method === 'GET' ? hc.GET : hc.POST)(req, p(t))));
    await ctx.route(`${BASE}/api/join/**`, (r: any) => serve(r, (req, t) => (req.method === 'GET' ? join.GET : join.POST)(req, p(t))));
    await ctx.route(`${BASE}/api/f101/**`, (r: any) => serve(r, (req, t) => {
      if (req.url.endsWith('/open')) return f101open.POST(req, p(t));
      if (req.url.endsWith('/file')) return f101file.POST(req, p(t));
      return req.method === 'GET' ? f101.GET(req, p(t)) : f101.POST(req, p(t));
    }));
    if (o.ai) await ctx.route(`${BASE}/api/ai`, o.ai);
    ctx.setDefaultTimeout(30_000); ctx.setDefaultNavigationTimeout(180_000);
    const page = await ctx.newPage();
    page.on('pageerror', (e: Error) => errors.push(e.message));
    page.on('dialog', (d: any) => d.accept(d.type() === 'prompt' ? '35.5' : undefined));
    await page.goto(`${BASE}${url}`, { waitUntil: 'domcontentloaded' });
    return { ctx, page };
  }
  const fits = async (p: any, what: string) => {
    const w = await p.evaluate(() => ({ doc: document.documentElement.scrollWidth, view: window.innerWidth }));
    assert.ok(w.doc <= w.view + 1, `${what}: no sideways scroll (${w.doc} > ${w.view})`);
  };
  const shot = async (p: any, name: string, full = true) => { await p.waitForTimeout(400); await fits(p, name); await p.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: full }); };
  const digits = (p: any) => p.getByLabel(/4 הספרות האחרונות/);
  const gatePrompt = async (p: any) => {
    await digits(p).waitFor({ timeout: 180_000 });
    assert.equal(await p.evaluate(() => document.documentElement.dir || getComputedStyle(document.body).direction), 'rtl');
    assert.deepEqual([await digits(p).getAttribute('inputmode'), await digits(p).getAttribute('maxlength'), await digits(p).getAttribute('dir')], ['numeric', '4', 'ltr']);
  };

  try {
    // ================================================== /hc ==================================================
    for (const [vp, w] of [[PHONE, 390], [DESK, 1280]] as const) {
      await step(`/hc at ${w}: it asks for the 4 digits (screenshot)`, async () => {
        const { ctx, page } = await open(vp, `/hc/${HC}`);
        await gatePrompt(page);
        await page.getByRole('heading', { name: 'העתק: הצהרת בריאות ללייזר' }).waitFor();
        await shot(page, `hc-ask-${w}`);
        await ctx.close();
      });
    }
    await step('/hc: a wrong answer says how many tries are left; the right one saves the PDF', async () => {
      resetLinks();
      const { ctx, page } = await open(PHONE, `/hc/${HC}`);
      await gatePrompt(page);
      const button = page.getByRole('button', { name: 'הורדת ההעתק (PDF)' });
      await button.click();
      await page.getByText('נא להקליד 4 ספרות.').waitFor();
      await digits(page).fill('9999'); await button.click();
      await page.getByText('הספרות לא תואמות. נשארו 4 ניסיונות.').waitFor();
      assert.equal(await digits(page).inputValue(), '', 'the wrong digits are cleared');
      await shot(page, 'hc-wrong-390');
      await digits(page).fill('0011');
      const [dl] = await Promise.all([page.waitForEvent('download'), button.click()]);
      assert.equal(readFileSync(await dl.path()).subarray(0, 5).toString(), '%PDF-');
      assert.ok(answers.every((a) => !/[?&](answer|d)=|0011|9999/.test(a.path)), 'the answer is never in the address');
      await ctx.close();
    });
    await step('/hc: the 5th wrong answer locks the link — also after a reload', async () => {
      resetLinks();
      const { ctx, page } = await open(PHONE, `/hc/${HC2}`);
      await gatePrompt(page);
      const button = page.getByRole('button', { name: 'הורדת ההעתק (PDF)' });
      for (let left = 4; left >= 1; left--) {
        await digits(page).fill('9999'); await button.click();
        await page.getByText(left === 1 ? 'נשאר ניסיון אחד, ואחריו הקישור יינעל.' : `נשארו ${left} ניסיונות.`).waitFor();
      }
      await digits(page).fill('9999'); await button.click();
      await page.getByText('הקישור ננעל. בקשו מהעסק קישור חדש.').waitFor();
      assert.equal(await digits(page).count(), 0); assert.equal(await button.count(), 0);
      await shot(page, 'hc-locked-390');
      await page.reload();
      await page.getByText('הקישור ננעל. בקשו מהעסק קישור חדש.').waitFor();
      assert.equal(await page.getByText('הצהרת בריאות ללייזר').count(), 0, 'a locked link says nothing about the declaration');
      await ctx.close();
    });

    // ================================================== /f (form 101) ==========================================
    const personal = /דנה|000000018|הרצל|0000012/;
    for (const [vp, w] of [[PHONE, 390], [DESK, 1280]] as const) {
      await step(`/f at ${w}: no form and nothing of the employee before the digits (screenshot)`, async () => {
        resetLinks(); answers.length = 0;
        const { ctx, page } = await open(vp, `/f/${F101}`);
        await gatePrompt(page);
        assert.equal(await page.getByLabel('שם פרטי').count(), 0);
        assert.doesNotMatch(await page.locator('body').innerText(), personal);
        const got = answers.filter((a) => a.path.startsWith('/api/f101/'));
        assert.ok(got.length && got.every((a) => !personal.test(a.body) && !/"data"/.test(a.body)), 'the first answer holds no data');
        await shot(page, `f101-ask-${w}`);
        await ctx.close();
      });
    }
    await step('/f: wrong → tries left; right → the prefilled form; the signature goes with the answer; nothing kept in the tab', async () => {
      resetLinks(); asked.length = 0;
      const { ctx, page } = await open(PHONE, `/f/${F101}`);
      await gatePrompt(page);
      await digits(page).fill('9999'); await page.getByRole('button', { name: 'המשך' }).click();
      await page.getByText('הספרות לא תואמות. נשארו 4 ניסיונות.').waitFor();
      assert.equal(await page.getByLabel('שם פרטי').count(), 0);
      await digits(page).fill('0012'); await page.getByRole('button', { name: 'המשך' }).click();
      await page.getByLabel('שם פרטי').waitFor();
      assert.equal(await page.getByLabel('שם פרטי').inputValue(), 'דנה');
      assert.equal(await page.getByLabel('מספר זהות (9 ספרות)').inputValue(), '000000018');
      await shot(page, 'f101-open-390');
      const next = () => page.getByRole('button', { name: 'הבא' }).click();
      await page.getByLabel('תאריך לידה').fill('1990-05-01');
      await page.getByLabel('רחוב/שכונה').fill('הדוגמה');
      await page.getByLabel('מספר', { exact: true }).fill('5');
      await page.getByLabel('עיר/ישוב').fill('חיפה');
      await page.getByRole('radio', { name: 'נקבה' }).check();
      await page.getByRole('radio', { name: 'רווק/ה' }).check();
      await page.getByRole('group', { name: 'תושב ישראל' }).getByRole('radio', { name: 'כן' }).check();
      await page.getByRole('group', { name: 'חבר קיבוץ/מושב שיתופי' }).getByRole('radio', { name: 'לא', exact: true }).check();
      await page.getByRole('group', { name: 'חבר בקופת חולים' }).getByRole('radio', { name: 'כן' }).check();
      await page.getByLabel('שם הקופה').fill('כללית');
      await next();
      await page.getByText('שלב 2 מתוך').waitFor();
      await next();
      await page.getByText('משכורת חודש', { exact: true }).click(); await next();
      await page.getByText(/^אין לי הכנסות אחרות ממשכורת/).click(); await next();
      await page.getByText('1. אני תושב/ת ישראל.').click(); await next();
      await next();
      const id = page.locator('li', { hasText: 'צילום תעודת זהות כולל ספח' });
      const photo = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#c8d2e0' } }).jpeg().toBuffer();
      await id.locator('input[type=file]').setInputFiles({ name: 'id.jpg', mimeType: 'image/jpeg', buffer: photo });
      await id.getByText('צורף ✓').waitFor();
      const c = page.getByRole('img', { name: /משטח חתימה/ });
      await c.scrollIntoViewIfNeeded();
      const b = await c.boundingBox();
      await page.mouse.move(b.x + 30, b.y + b.height * 0.7); await page.mouse.down();
      for (let i = 1; i <= 12; i++) await page.mouse.move(b.x + 30 + i * (b.width - 60) / 12, b.y + b.height * (0.7 - 0.4 * Math.sin(i / 2)), { steps: 2 });
      await page.mouse.up();
      await page.getByText('אני מאשר/ת את ההצהרה').click();
      const kept = await page.evaluate(() => JSON.stringify({ ...sessionStorage }) + JSON.stringify({ ...localStorage }));
      // (the employee's own phone number is part of the form's data and ends with the same digits — the answer itself is what must not be kept)
      assert.ok(!/\\?"answer\\?"/.test(kept) && !kept.replace(/050-?0000012/g, '').includes('0012'), 'the answer is not kept in the browser storage');
      await page.getByRole('button', { name: 'חתימה ושליחה' }).click();
      await page.getByText('תודה, הטופס נשלח ✓').waitFor({ timeout: 90_000 });
      assert.equal(fake.tables.form101_submissions.length, 1);
      assert.deepEqual(asked.filter((a) => a.answer !== null).map((a) => [a.answer, a.result]), [['9999', 'wrong'], ['0012', 'ok'], ['0012', 'ok'], ['0012', 'ok']],
        'open, the file and the signature each carried the answer');
      await ctx.close();
    });

    // ================================================== /join ==================================================
    for (const [vp, w] of [[PHONE, 390], [DESK, 1280]] as const) {
      await step(`/join at ${w}: the digits are asked; no email on the screen or in the answer before (screenshot)`, async () => {
        resetLinks(); answers.length = 0;
        const { ctx, page } = await open(vp, `/join/${JOIN_P}`);
        await gatePrompt(page);
        assert.doesNotMatch(await page.locator('body').innerText(), /invited@|0000013/);
        const got = answers.filter((a) => a.path.startsWith('/api/join/'));
        assert.ok(got.length && got.every((a) => !/invited@|0000013|"email"/.test(a.body)), 'GET holds no email and no phone');
        await shot(page, `join-ask-${w}`);
        await ctx.close();
      });
    }
    await step('/join: wrong → tries left, the link unused; right → signed in and the password step shows the email', async () => {
      resetLinks(); answers.length = 0;
      const { ctx, page } = await open(PHONE, `/join/${JOIN_P}`);
      await gatePrompt(page);
      await digits(page).fill('9999'); await page.getByRole('button', { name: 'כניסה' }).click();
      await page.getByText('הספרות לא תואמות. נשארו 4 ניסיונות.').waitFor();
      assert.equal(fake.tables.member_invites.find((i: any) => i.id === 'inv-p')!.used_at, null);
      assert.doesNotMatch(answers.at(-1)!.body, /invited@|hashed/);
      await digits(page).fill('0013'); await page.getByRole('button', { name: 'כניסה' }).click();
      await page.waitForFunction(() => document.querySelectorAll('input[type=password]').length > 0, null, { timeout: 30_000 });
      assert.ok(fake.tables.member_invites.find((i: any) => i.id === 'inv-p')!.used_at);
      await ctx.close();
    });
    await step('/join with no phone: no_factor — no field, no email, "ask the business for a new link" (no email factor)', async () => {
      resetLinks();
      const { ctx, page } = await open(PHONE, `/join/${JOIN_E}`);
      await page.getByText(/פנו לעסק לקישור חדש|הקישור לא תקין|לא ניתן לפתוח/).first().waitFor({ timeout: 120_000 });
      assert.equal(await digits(page).count(), 0);
      assert.equal(await page.locator('input[type=email]').count(), 0, 'no email field');
      assert.doesNotMatch(await page.locator('body').innerText(), /invited@/);
      assert.equal(await page.getByLabel(/כתובת המייל/).count(), 0, 'the email is not asked');
      await shot(page, 'join-no-factor-390');
      await ctx.close();
    });
    await step('/join: the server failing on the first look (503) — "שגיאה זמנית, נסו שוב", not "not found"', async () => {
      resetLinks(); migrated = true;
      const { ctx, page } = await open(PHONE, `/join/${JOIN_P}`);
      await ctx.route(`${BASE}/api/join/**`, (r: any) => r.fulfill({ status: 503, json: { code: 'unavailable', message: 'x' } }));
      await page.reload();
      await page.getByRole('heading', { name: 'שגיאה זמנית, נסו שוב' }).waitFor({ timeout: 120_000 });
      assert.equal(await page.getByText('הקישור לא נמצא').count(), 0);
      await page.getByRole('button', { name: 'נסו שוב' }).waitFor();
      await ctx.close();
    });
    await step('/join: 5 wrong answers lock the invite', async () => {
      resetLinks();
      fake.tables.member_invites.forEach((i: any) => { i.used_at = null; });
      const { ctx, page } = await open(PHONE, `/join/${JOIN_P}`);
      await gatePrompt(page);
      for (let left = 4; left >= 0; left--) {
        await digits(page).fill('9999'); await page.getByRole('button', { name: 'כניסה' }).click();
        await page.getByText(left === 0 ? 'הקישור ננעל. בקשו מהעסק קישור חדש.' : left === 1 ? 'נשאר ניסיון אחד' : `נשארו ${left} ניסיונות.`).waitFor();
      }
      assert.equal(await digits(page).count(), 0);
      await page.reload();
      await page.getByText('הקישור ננעל. בקשו מהעסק קישור חדש.').waitFor();
      await ctx.close();
    });

    // ================================================== no phone → "to which number?" (the invite) ===============
    await step('invite with no phone: the server answers 409 phone_needed; the screen asks "לאיזה מספר נשלח הקישור?" first', async () => {
      const auth = { authorization: `Bearer ${session(OWNER, 'owner@example.test').access_token}`, 'content-type': 'application/json' };
      const r = await businessesApi.PATCH(new Request(`${BASE}/api/admin/businesses`, { method: 'PATCH', headers: auth,
        body: JSON.stringify({ id: BIZ, action: 'invite', email: 'new@example.test', phone: '', access: 'calendar' }) }));
      const j = await r.json();
      assert.deepEqual([r.status, j.code], [409, 'phone_needed']);
      assert.equal(fake.tables.member_invites.length, 2, 'nothing made without the number');
      for (const [vp, w] of [[PHONE, 390], [DESK, 1280]] as const) {
        invites.length = 0;
        const { ctx, page } = await open(vp, '/admin', { signedIn: true, superAdmin: true });
        await page.getByRole('button', { name: '+ אדם' }).first().click({ timeout: 180_000 });
        await page.getByLabel('מייל').first().fill('new@example.test');
        await page.getByRole('button', { name: 'יצירת קישור' }).click();
        const ask = page.getByTestId('phone-ask');
        await ask.getByRole('heading', { name: 'לאיזה מספר נשלח הקישור?' }).waitFor();
        assert.equal(invites.length, 0, `no request before the number: ${JSON.stringify(invites)}`);
        assert.equal(await ask.evaluate((el: HTMLElement) => getComputedStyle(el).direction), 'rtl');
        assert.equal(await ask.getByLabel('מספר הטלפון').getAttribute('type'), 'tel');
        await ask.getByLabel('מספר הטלפון').fill('12');
        await ask.getByRole('button', { name: 'שליחת הקישור' }).click();
        await ask.getByText(/נא להקליד מספר טלפון מלא/).waitFor();
        await shot(page, `invite-ask-phone-${w}`, false);
        await ask.getByLabel('מספר הטלפון').fill('050-0000014');
        await ask.getByRole('button', { name: 'שליחת הקישור' }).click();
        await page.getByRole('group', { name: 'הקישור נוצר' }).waitFor();
        assert.equal(await ask.count(), 0, 'the question closes');
        assert.equal(invites.at(-1).phone, '972500000014', 'the number typed goes with the invite');
        await ctx.close();
      }
    });

    // ================================================== AI over the cap ========================================
    // the answer of /api/ai is the one the real gate builds (spendGate on the fake ai_spend_check)
    const CAP = 'נגמרה מכסת ה-AI של העסק לחודש הזה';
    await step('AI over the cap: the reels screen shows the Hebrew cap message', async () => {
      const gate = await spendGate((globalThis as any).__DP_TEST_ADMIN_DB__, BIZ2, 0.05);
      assert.ok(gate.denied, 'the gate refuses');
      const body = await gate.denied!.text();
      assert.equal(gate.denied!.status, 429); assert.equal(JSON.parse(body).message, CAP);
      const ai = (r: any) => (r.request().method() === 'GET' ? r.fulfill({ json: { available: true, model: 'test' } }) : r.fulfill({ status: 429, body, headers: { 'content-type': 'application/json' } }));
      const { ctx, page } = await open(PHONE, '/reels', { signedIn: true, ai });
      try {
        const [res] = await (async () => {
          const button = page.getByRole('button', { name: /קבלו 6 רעיונות/ });
          await button.waitFor({ timeout: 180_000 });
          await page.waitForTimeout(1000);
          return Promise.all([page.waitForResponse((x: any) => x.url().endsWith('/api/ai') && x.request().method() === 'POST'), button.click()]);
        })();
        assert.equal(res.status(), 429);
        await page.waitForTimeout(800);
        await page.getByRole('button', { name: /קבלו 6 רעיונות/ }).scrollIntoViewIfNeeded();
        await shot(page, 'ai-cap-reels-390', false);
        assert.ok(await page.getByText(CAP).count(), `the screen does not show "${CAP}"; it shows: ${await page.locator('p.text-warn').allInnerTexts()}`);
      } finally { await ctx.close(); }
    });

    // ================================================== admin ==================================================
    for (const [vp, w] of [[PHONE, 390], [DESK, 1280]] as const) {
      await step(`admin at ${w}, super admin: the AI cap line on each business (screenshot)`, async () => {
        resetSpend();
        const { ctx, page } = await open(vp, '/admin', { signedIn: true, superAdmin: true });
        await page.getByText('תקרת AI החודש:').first().waitFor({ timeout: 180_000 });
        const text = await page.locator('body').innerText();
        assert.match(text, /\$12\.40 מתוך \$20\.00 \(62%\)/);
        assert.match(text, /\$35\.00 מתוך \$35\.00 \(100%\) · תקרה מיוחדת/);
        const line = page.getByText('תקרת AI החודש:').first();
        await line.scrollIntoViewIfNeeded();
        await shot(page, `admin-caps-${w}`);
        await line.locator('..').screenshot({ path: path.join(SHOTS, `admin-cap-line-${w}.png`) });
        await ctx.close();
      });
      await step(`admin at ${w}, super admin: the backup card in "מצב הספקים" (screenshot)`, async () => {
        const { ctx, page } = await open(vp, '/admin', { signedIn: true, superAdmin: true });
        await page.getByRole('button', { name: 'מצב הספקים' }).click({ timeout: 180_000 });
        await page.getByText(/בדיקת השחזור האחרונה שעברה/).waitFor();
        await page.getByText('לפני 3 ימים', { exact: false }).waitFor();
        await page.getByRole('button', { name: /בדיקת שחזור/ }).waitFor();
        // 2.157.0: the files still waiting for their backup (backup_files_pending)
        await page.getByTestId('backup-files-line').getByText(/2 קבצים ממתינים לגיבוי/).waitFor();
        await shot(page, `admin-backup-${w}`);
        await ctx.close();
      });
    }
    await step('admin: the cap line reads right to left — "spent מתוך cap (pct)"', async () => {
      resetSpend();
      const { ctx, page } = await open(DESK, '/admin', { signedIn: true, superAdmin: true });
      const line = page.getByText('תקרת AI החודש:').first();
      await line.waitFor({ timeout: 180_000 });
      // where each part is drawn: in Hebrew the spent is read first (on the right of "מתוך"), the cap after it (on its left)
      // (no named functions inside evaluate: tsx would add a helper the page does not have)
      // 2.157.0: the amounts are isolated (<bdi dir="ltr">), the Hebrew line keeps its own direction (no dir="ltr" on it)
      const [spent, of, cap, ltr] = await line.locator('strong').evaluate((el: HTMLElement) => {
        const b = el.querySelectorAll('bdi'), between = b[0].nextSibling as Text, i = (between.textContent ?? '').indexOf('מתוך'), r = document.createRange();
        r.setStart(between, i); r.setEnd(between, i + 4);
        return [b[0].getBoundingClientRect().left, r.getBoundingClientRect().left, b[1].getBoundingClientRect().left,
          (el.closest('[dir="ltr"]') ? 'ltr' : '') + (b[0].textContent === '$12.40' && b[1].textContent === '$20.00' ? '' : 'wrong-parts')];
      });
      assert.equal(ltr, '', 'no dir="ltr" around the Hebrew line; the parts are the amounts');
      const x = { spent, of, cap };
      await ctx.close();
      assert.ok(x.spent > x.of && x.of > x.cap, `drawn left positions: spent ${Math.round(x.spent)}, "מתוך" ${Math.round(x.of)}, cap ${Math.round(x.cap)}`);
    });
    await step('admin: the super admin changes one business\'s cap', async () => {
      resetSpend();
      const { ctx, page } = await open(DESK, '/admin', { signedIn: true, superAdmin: true });
      await page.getByRole('button', { name: 'שינוי תקרה' }).first().click({ timeout: 180_000 });
      await page.getByText('תקרת ה-AI החודשית $35.50.', { exact: false }).waitFor();
      assert.equal(spend[BIZ].cap, 35.5);
      await ctx.close();
    });
    await step('admin, not the super admin: no health tab, no backup card, no cap line; the routes answer 403', async () => {
      const prof = fake.tables.profiles[0]; prof.is_super_admin = false; answers.length = 0;
      process.env.ADMIN_EMAILS = 'owner@example.test';
      try {
        const { ctx, page } = await open(DESK, '/admin', { signedIn: true, superAdmin: false });
        await page.getByText('סטודיו לדוגמה').first().waitFor({ timeout: 180_000 });
        await page.waitForTimeout(1500);
        assert.equal(await page.getByRole('button', { name: 'מצב הספקים' }).count(), 0);
        assert.equal(await page.getByText(/תקרת AI החודש|בדיקת השחזור|בדיקת שחזור/).count(), 0);
        assert.equal(answers.find((a) => a.path === '/api/admin/ai-caps')?.status, 403);
        const req = () => new Request(`${BASE}/api/admin/backup-restore`, { headers: { authorization: `Bearer ${session(OWNER, 'owner@example.test').access_token}` } });
        assert.equal((await restore.GET(req())).status, 403);
        await ctx.close();
      } finally { prof.is_super_admin = true; delete process.env.ADMIN_EMAILS; }
    });

    await step('no errors on the pages', async () => { assert.deepEqual(errors, []); });
  } finally {
    await browser.close();
    stopDev();
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
