/**
 * 2.157.0 — security phase 4, the sensitive links' second factor (migration 20261224009200, link_factor_check; the database side:
 * tests/sql/security-phase4.check.sql). On a fake of the function, the public routes of the three links:
 *   /api/hc/<token>      the copy of a signed declaration — GET asks (nothing personal), POST { answer } → the PDF only on 'ok';
 *                        wrong (attempts left), locked after 5, exhausted after 10 openings, expired, no_factor; the route no
 *                        longer writes open_count itself
 *   /api/f101/<token>    GET → the head and the question, never the prefilled form; POST /open { answer } → the form on 'ok';
 *                        the signature and the attachments refused without the answer
 *   /api/join/<token>    GET never returns the email; POST { answer } → the sign-in only on 'ok'; an invite with no phone — no_factor
 *                        (there is no email factor: an invite is made only with a phone — tests/member-invites.test.ts)
 *   before the migration (PGRST202, or 42883 naming link_factor_check itself) — as before (the existing tests); any other failure
 *   (a 42883 of another function too) — 503, never the data. /hc: a storage download that fails — a clear 502, never a crash
 * Demo data only.
 */
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync as readSrc } from 'node:fs';
import { fakeDb } from './fakedb';
import { resetRateLimits } from '../src/lib/server/rate-limit';
import { hashToken } from '../src/lib/server/declarations';
import { FACTOR_PROMPT, factorMessage, factorStatus, answerOk, FACTOR_RESULTS, sendPhone } from '../src/features/links/factor';
import { fnMissing } from '../src/lib/server/fn-missing';
import { LINK_DAYS } from '../src/features/attendance/form101';

const B1 = '00000000-0000-4000-8000-00000000c001';
const NOA = '00000000-0000-4000-8000-0000000000a1', DANA = '00000000-0000-4000-8000-0000000000a2';
const TPL = '00000000-0000-4000-8000-0000000000f1', D_NOA = '00000000-0000-4000-8000-000000000d01', D_DANA = '00000000-0000-4000-8000-000000000d02';
const EMP = '00000000-0000-4000-8000-0000000000e1';
const T_HC = 'a'.repeat(64), T_HC2 = 'b'.repeat(64), T_F = 'c'.repeat(64), T_J = 'd'.repeat(64), T_J2 = 'e'.repeat(64);

const tables: Record<string, any[]> = {};
const files = new Map<string, Uint8Array>();
const state = new Map<string, { wrong: number; opens: number }>();
const calls: { fn: string; args: any }[] = [];
const signIns: Record<string, string> = { karin: 'karin@x.test', lior: 'lior@x.test' };
const links: string[] = [];
let mode: 'on' | 'missing' | 'missing42883' | 'other42883' | 'broken' = 'on';
let downloadMode: 'ok' | 'error' | 'throw' = 'ok';
const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

function reset() {
  for (const k of Object.keys(tables)) delete tables[k];
  files.clear(); state.clear(); calls.length = 0; links.length = 0; mode = 'on'; downloadMode = 'ok'; resetRateLimits();
  Object.assign(tables, {
    profiles: [{ id: 'karin', is_super_admin: false }, { id: 'lior', is_super_admin: false }],
    businesses: [{ id: B1, name: 'קליניקת בדיקה', status: 'active', paid_until: null, grace_days: 0, modules: ['dream', 'attendance'] }],
    business_members: [{ business_id: B1, user_id: 'karin', role: 'editor', access: 'agenda' }, { business_id: B1, user_id: 'lior', role: 'editor', access: 'calendar' }],
    brands: [{ business_id: B1, name: 'קליניקת בדיקה' }],
    register_settings: [{ business_id: B1, legal_name: 'בדיקה בע"מ', street: 'הנמל', house_no: '1', city: 'חיפה' }],
    timeclock_settings: [],
    leads: [{ id: NOA, business_id: B1, name: 'נועה בדיקה', phone: '050-0000012' }, { id: DANA, business_id: B1, name: 'דנה בדיקה', phone: '' }],
    declaration_templates: [{ id: TPL, business_id: B1, title: 'הצהרת לייזר' }],
    declarations: [{ id: D_NOA, business_id: B1, lead_id: NOA, template_id: TPL, pdf_path: `${B1}/${NOA}/declarations/${D_NOA}.pdf` },
      { id: D_DANA, business_id: B1, lead_id: DANA, template_id: TPL, pdf_path: `${B1}/${DANA}/declarations/${D_DANA}.pdf` }],
    declaration_copy_links: [
      { id: 'l-noa', business_id: B1, lead_id: NOA, declaration_id: D_NOA, token_hash: hashToken(T_HC), expires_at: future(8), opened_at: null, open_count: 0 },
      { id: 'l-dana', business_id: B1, lead_id: DANA, declaration_id: D_DANA, token_hash: hashToken(T_HC2), expires_at: future(8), opened_at: null, open_count: 0 }],
    employees: [{ id: EMP, business_id: B1, name: 'דנה כהן', phone: '052-7654321', start_date: '2026-02-01', active: true }],
    employee_private: [{ employee_id: EMP, business_id: B1, id_number: '123456782' }],
    form101_requests: [{ id: 'r-1', business_id: B1, employee_id: EMP, tax_year: 2026, kind: 'year', status: 'sent', expires_at: future(7), token_hash: hashToken(T_F), sent_by: 'karin' }],
    form101_submissions: [],
    member_invites: [
      { id: 'i-1', business_id: B1, user_id: 'karin', access: 'agenda', phone: '053-1112222', token_hash: hashToken(T_J), expires_at: future(2), used_at: null, revoked_at: null },
      { id: 'i-2', business_id: B1, user_id: 'lior', access: 'calendar', phone: '', token_hash: hashToken(T_J2), expires_at: future(2), used_at: null, revoked_at: null }],
  });
  for (const d of tables.declarations) files.set(d.pdf_path, new TextEncoder().encode(`%PDF-test ${d.id}`));
}

/** link_factor_check, as migration 9200 describes it (in short) */
function factorCheck(a: { p_kind: string; p_token_hash: string; p_answer: string | null }) {
  const digits = (s: string) => String(s ?? '').replace(/\D/g, '');
  let row: any, factor: 'phone4' | null = null, secret = '';
  if (a.p_kind === 'hc') {
    row = tables.declaration_copy_links.find((x) => x.token_hash === a.p_token_hash);
    if (row && !(Date.parse(row.expires_at) > Date.now())) return { result: 'expired' };
    const p = digits(tables.leads.find((l) => l.id === row?.lead_id)?.phone ?? '');
    if (p.length >= 4) { factor = 'phone4'; secret = p.slice(-4); }
  } else if (a.p_kind === 'f101') {
    row = tables.form101_requests.find((x) => x.token_hash === a.p_token_hash);
    if (row?.status === 'submitted') return { result: 'used' };
    const p = digits(tables.employees.find((e) => e.id === row?.employee_id)?.phone ?? '');
    if (p.length >= 4) { factor = 'phone4'; secret = p.slice(-4); }
  } else {
    row = tables.member_invites.find((x) => x.token_hash === a.p_token_hash);
    if (row?.used_at) return { result: 'used' };
    const p = digits(row?.phone ?? '');
    if (p.length >= 4) { factor = 'phone4'; secret = p.slice(-4); }
  }
  if (!row) return { result: 'not_found' };
  if (!factor) return { result: 'no_factor', kind: a.p_kind };
  const s = state.get(a.p_token_hash) ?? { wrong: 0, opens: 0 };
  state.set(a.p_token_hash, s);
  const base = { kind: a.p_kind, factor, attempts_left: 5 - s.wrong, ...(a.p_kind === 'hc' ? { opens_left: 10 - s.opens } : {}) };
  if (s.wrong >= 5) return { ...base, result: 'locked', attempts_left: 0 };
  if (a.p_kind === 'hc' && s.opens >= 10) return { ...base, result: 'exhausted' };
  if (a.p_answer == null) return { ...base, result: 'ask' };
  const ans = digits(a.p_answer);
  if (ans.length < 4) return { ...base, result: 'bad_answer' };
  const ok = ans.slice(-4) === secret;
  if (!ok) {
    s.wrong++;
    return s.wrong >= 5 ? { ...base, result: 'locked', attempts_left: 0 } : { ...base, result: 'wrong', attempts_left: 5 - s.wrong };
  }
  s.opens++;
  if (a.p_kind === 'hc') { row.open_count = s.opens; row.opened_at ??= new Date().toISOString(); }
  if (a.p_kind === 'f101' && row.status === 'sent') row.status = 'opened';
  return { ...base, result: 'ok', id: row.id, business_id: row.business_id, open_count: s.opens, opens_left: a.p_kind === 'hc' ? 10 - s.opens : undefined };
}

before(() => {
  (globalThis as any).__DP_TEST_ADMIN_DB__ = {
    from: (t: string) => {
      const b: any = fakeDb(tables).from(t);
      if (t === 'declaration_copy_links') { const u = b.update.bind(b); b.update = (patch: any) => { calls.push({ fn: 'route wrote open_count', args: patch }); return u(patch); }; }
      return b;
    },
    auth: {
      getUser: async () => ({ data: { user: null } }),
      admin: {
        getUserById: async (id: string) => ({ data: { user: signIns[id] ? { id, email: signIns[id] } : null } }),
        generateLink: async (o: { type: string; email: string }) => { links.push(`${o.type}:${o.email}`); return { data: { properties: { hashed_token: `h-${o.email}` } }, error: null }; },
      },
    },
    rpc: async (fn: string, a: any) => {
      if (fn === 'link_factor_check') {
        calls.push({ fn, args: a });
        if (mode === 'missing') return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.link_factor_check' } };
        if (mode === 'missing42883') return { data: null, error: { code: '42883', message: 'function public.link_factor_check(text, text, text) does not exist' } };
        if (mode === 'other42883') return { data: null, error: { code: '42883', message: 'function public.link_factor_norm(text) does not exist' } };
        if (mode === 'broken') return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
        return { data: factorCheck(a), error: null };
      }
      return { data: null, error: null };
    },
    storage: { from: () => ({ download: async (p: string) => {
      if (downloadMode === 'throw') throw new TypeError('fetch failed');
      if (downloadMode === 'error') return { data: null, error: { message: 'storage down' } };
      const f = files.get(p); return f ? { data: new Blob([Buffer.from(f)]), error: null } : { data: null, error: { message: 'no' } }; } }) },
  };
});
beforeEach(reset);

const ctx = (token: string) => ({ params: Promise.resolve({ token }) });
const ip = () => ({ 'x-forwarded-for': `10.9.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}`, 'content-type': 'application/json' });
const read = async (r: Response) => ({ status: r.status, type: r.headers.get('content-type') ?? '', body: (r.headers.get('content-type') ?? '').includes('pdf') ? await r.text() : await r.json() as any });
const hcGet = async (t = T_HC) => read(await (await import('../src/app/api/hc/[token]/route')).GET(new Request(`http://x/api/hc/${t}`, { headers: ip() }), ctx(t)));
const hcPost = async (answer?: string, t = T_HC) => read(await (await import('../src/app/api/hc/[token]/route')).POST(
  new Request(`http://x/api/hc/${t}`, { method: 'POST', headers: ip(), body: answer === undefined ? '' : JSON.stringify({ answer }) }), ctx(t)));

test('the words and the codes: each result has its Hebrew text and status', () => {
  assert.equal(FACTOR_PROMPT.phone4, 'לאבטחת המידע, הקלידו את 4 הספרות האחרונות של מספר הטלפון שאליו נשלח הקישור');
  assert.deepEqual(Object.keys(FACTOR_PROMPT), ['phone4'], 'no email factor (2.157.0)');
  assert.equal(factorMessage('wrong', 3, 'phone4'), 'הספרות לא תואמות. נשארו 3 ניסיונות.');
  assert.match(factorMessage('wrong', 1, 'phone4'), /נשאר ניסיון אחד/);
  assert.equal(factorMessage('locked'), 'הקישור ננעל. בקשו מהעסק קישור חדש.');
  assert.match(factorMessage('expired'), /פג/);
  assert.match(factorMessage('exhausted'), /מספר הפעמים המרבי/);
  assert.match(factorMessage('no_factor'), /פנו לעסק לקישור חדש/);
  for (const r of FACTOR_RESULTS) if (r !== 'ask' && r !== 'ok') assert.ok(factorMessage(r), `a text for ${r}`);
  assert.deepEqual(['not_found', 'wrong', 'bad_answer', 'locked', 'no_factor', 'expired', 'exhausted', 'used', 'revoked'].map((r) => factorStatus(r as any)),
    [404, 403, 403, 423, 403, 410, 410, 410, 410]);
  assert.ok(answerOk('phone4', '1234') && !answerOk('phone4', '12') && !answerOk('phone4', 'a@b.c'));
  assert.deepEqual(['050-0000012', '+972 50 000 0012', '00972500000012', '12', '', 'abc'].map(sendPhone),
    ['972500000012', '972500000012', '972500000012', '', '', ''], 'the number a link is sent to (the "to which number?" question)');
  assert.equal(LINK_DAYS, 7, 'form 101 links last 7 days (the owner\'s decision)');
});

test('/hc: GET asks and shows nothing personal; POST without the answer / wrong → no PDF; right → the PDF; 5 wrong lock it', async () => {
  const g = await hcGet();
  assert.equal(g.status, 200);
  assert.deepEqual([g.body.factor, g.body.attemptsLeft, g.body.opensLeft], ['phone4', 5, 10]);
  assert.ok(!JSON.stringify(g.body).includes('נועה') && !JSON.stringify(g.body).includes('0012'), 'no name, no digits');
  assert.equal(calls.filter((c) => c.fn === 'link_factor_check')[0].args.p_answer, null, 'the first look sends no answer');

  const none = await hcPost();
  assert.deepEqual([none.status, none.body.code], [403, 'bad_answer'], 'no answer — refused, not counted');
  assert.equal(state.get(hashToken(T_HC))?.wrong, 0);
  const short = await hcPost('12');
  assert.equal(short.body.code, 'bad_answer');

  const w = await hcPost('9999');
  assert.deepEqual([w.status, w.body.code, w.body.attemptsLeft, w.body.message], [403, 'wrong', 4, 'הספרות לא תואמות. נשארו 4 ניסיונות.']);
  assert.ok(!w.type.includes('pdf'));

  const ok = await hcPost('0012');
  assert.equal(ok.status, 200); assert.match(ok.type, /pdf/); assert.equal(ok.body, `%PDF-test ${D_NOA}`);
  assert.equal(tables.declaration_copy_links[0].open_count, 1, 'counted by the database');
  assert.ok(!calls.some((c) => c.fn === 'route wrote open_count'), 'the route no longer writes open_count / opened_at');
  assert.ok(calls.filter((c) => c.fn === 'link_factor_check').every((c) => !String(c.args.p_token_hash).includes(T_HC)), 'only the hash goes to the database');

  for (let i = 0; i < 3; i++) await hcPost('0000');
  const fifth = await hcPost('0000');
  assert.deepEqual([fifth.status, fifth.body.code, fifth.body.message], [423, 'locked', 'הקישור ננעל. בקשו מהעסק קישור חדש.']);
  const after = await hcPost('0012');
  assert.equal(after.body.code, 'locked', 'locked even with the right digits');
  assert.equal((await hcGet()).body.code, 'locked', 'GET says so too');
});

test('/hc: at most 10 openings (exhausted), expired, no phone (no_factor), the answer never in the address', async () => {
  for (let i = 0; i < 10; i++) assert.equal((await hcPost('050-000-0012')).status, 200, `opening ${i + 1}`);
  const ex = await hcPost('0012');
  assert.deepEqual([ex.status, ex.body.code], [410, 'exhausted']);
  assert.match(ex.body.message, /מספר הפעמים המרבי/);

  const nf = await hcGet(T_HC2);
  assert.deepEqual([nf.status, nf.body.code], [403, 'no_factor']);
  assert.match(nf.body.message, /פנו לעסק לקישור חדש/);
  assert.equal((await hcPost('1234', T_HC2)).body.code, 'no_factor', 'a customer with no phone: never the PDF');

  tables.declaration_copy_links[0].expires_at = new Date(Date.now() - 1000).toISOString();
  const exp = await hcGet();
  assert.deepEqual([exp.status, exp.body.code], [410, 'expired']);

  const src = (await import('node:fs')).readFileSync(new URL('../src/app/hc/[token]/page.tsx', import.meta.url), 'utf8');
  assert.match(src, /body: JSON\.stringify\(info\.factor \? \{ answer \}/, 'the page posts the answer in the body');
  assert.doesNotMatch(src, /[?&]answer=/, 'never in the address');
});

test('/hc: the function failing (not missing) — 503, never the PDF; missing (PGRST202 or its own 42883) — as before', async () => {
  mode = 'broken';
  assert.equal((await hcGet()).status, 503);
  const p = await hcPost('0012');
  assert.equal(p.status, 503); assert.ok(!p.type.includes('pdf'));
  // 42883 of ANOTHER function (inside link_factor_check — a broken migration): not "before 9200" — 503, never the PDF
  mode = 'other42883';
  const o = await hcPost('0012');
  assert.equal(o.status, 503); assert.ok(!o.type.includes('pdf'));
  assert.equal(tables.declaration_copy_links[0].open_count, 0);
  mode = 'missing';
  const legacy = await hcPost();
  assert.equal(legacy.status, 200, 'before the migration: as before');
  assert.ok(calls.some((c) => c.fn === 'route wrote open_count'), 'before the migration the route still counts the opening itself');
  assert.equal((await hcGet()).body.factor, undefined);
  reset(); mode = 'missing42883';
  assert.equal((await hcPost()).status, 200, '42883 naming link_factor_check itself: before the migration');
});

test('fnMissing: only PGRST202, or a 42883 that names the function asked about', () => {
  assert.ok(fnMissing({ code: 'PGRST202', message: 'Could not find the function public.x' }, 'link_factor_check'));
  assert.ok(fnMissing({ code: '42883', message: 'function public.link_factor_check(text, text, text) does not exist' }, 'link_factor_check'));
  assert.ok(fnMissing({ code: '42883', message: 'function ai_spend_check(uuid, numeric) does not exist' }, 'ai_spend_check'));
  assert.ok(!fnMissing({ code: '42883', message: 'function public.link_factor_norm(text) does not exist' }, 'link_factor_check'), 'another function');
  assert.ok(!fnMissing({ code: '42883', message: 'operator does not exist: text = uuid' }, 'link_factor_check'));
  assert.ok(!fnMissing({ code: '42883', message: 'function public.link_factor_check_x(text) does not exist' }, 'link_factor_check'), 'a longer name');
  assert.ok(!fnMissing({ code: '57014', message: 'link_factor_check' }, 'link_factor_check'));
  assert.ok(!fnMissing(null, 'x'));
});

test('/hc: the opening is counted, then the download fails (an error or a throw) — a clear 502, never a crash, never the PDF', async () => {
  const err = console.error; console.error = () => {};
  try {
    for (const m of ['error', 'throw'] as const) {
      downloadMode = m;
      const r = await hcPost('0012');
      assert.deepEqual([r.status, r.body.code], [502, 'file_failed'], m);
      assert.match(r.body.message, /לא הצלחנו לפתוח את הקובץ/);
    }
  } finally { console.error = err; }
  downloadMode = 'ok';
  assert.equal((await hcPost('0012')).status, 200, 'the next try works');
});

// ---- form 101 ----------------------------------------------------------------------------------------------------------------
const f101 = async (method: 'GET' | 'POST', body?: unknown) => {
  const m = await import('../src/app/api/f101/[token]/route');
  const req = new Request(`http://x/api/f101/${T_F}`, method === 'GET' ? { headers: ip() } : { method, headers: ip(), body: JSON.stringify(body) });
  return read(await m[method](req, ctx(T_F)));
};
const f101Open = async (answer?: string) => read(await (await import('../src/app/api/f101/[token]/open/route')).POST(
  new Request(`http://x/api/f101/${T_F}/open`, { method: 'POST', headers: ip(), body: JSON.stringify(answer === undefined ? {} : { answer }) }), ctx(T_F)));

test('/f: GET — the employer, the year and the question, never the prefilled form; /open with the digits → the form', async () => {
  const g = await f101('GET');
  assert.equal(g.status, 200);
  assert.equal(g.body.factor, 'phone4'); assert.equal(g.body.data, undefined, 'no prefilled data before the answer');
  assert.ok(!JSON.stringify(g.body).includes('123456782') && !JSON.stringify(g.body).includes('דנה'), 'no id number, no name');
  assert.equal(tables.form101_requests[0].status, 'sent', 'not opened by a look');

  const w = await f101Open('0000');
  assert.deepEqual([w.status, w.body.code, w.body.attemptsLeft], [403, 'wrong', 4]);
  assert.equal(w.body.data, undefined);
  assert.equal((await f101Open()).body.code, 'bad_answer', 'no answer — refused');

  const ok = await f101Open('4321');
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.ok(ok.body.data, 'the prefilled form');
  assert.equal(tables.form101_requests[0].status, 'opened', 'opened by the database on ok');

  const sign = await f101('POST', { data: {}, signature: 'x' });
  assert.ok([403, 400].includes(sign.status) && sign.body.code === 'bad_answer', `the signature needs the answer too (${sign.status} ${sign.body.code})`);
  const file = await (await import('../src/app/api/f101/[token]/file/route')).POST(
    new Request(`http://x/api/f101/${T_F}/file`, { method: 'POST', body: (() => { const fd = new FormData(); fd.append('kind', 'id'); fd.append('file', new File([new Uint8Array([1])], 'a.jpg')); return fd; })() }), ctx(T_F));
  assert.equal((await file.json()).code, 'bad_answer', 'an attachment needs the answer too');

  for (let i = 0; i < 5; i++) await f101Open('0000');
  assert.equal((await f101Open('4321')).body.code, 'locked');
  assert.equal((await f101('GET')).status, 423);
});

test('/f: an employee with no phone — no_factor, never the form', async () => {
  tables.employees[0].phone = '';
  const g = await f101('GET');
  assert.deepEqual([g.status, g.body.code], [403, 'no_factor']);
  assert.equal((await f101Open('1234')).body.data, undefined);
});

// ---- join --------------------------------------------------------------------------------------------------------------------
const joinCall = async (t: string, method: 'GET' | 'POST', answer?: string) => {
  const m = await import('../src/app/api/join/[token]/route');
  const req = new Request(`http://x/api/join/${t}`, method === 'GET' ? { headers: ip() } : { method, headers: ip(), body: JSON.stringify(answer === undefined ? {} : { answer }) });
  return read(await m[method](req, ctx(t)));
};

test('/join: GET never returns the email; POST makes the sign-in only on the right digits; no phone — no_factor (no email factor)', async () => {
  const g = await joinCall(T_J, 'GET');
  assert.equal(g.status, 200);
  assert.equal(g.body.business, 'קליניקת בדיקה'); assert.equal(g.body.factor, 'phone4');
  assert.ok(!JSON.stringify(g.body).includes('karin@'), 'no email in GET');

  assert.equal((await joinCall(T_J, 'POST')).body.code, 'bad_answer');
  const w = await joinCall(T_J, 'POST', '0000');
  assert.deepEqual([w.status, w.body.code, w.body.attemptsLeft], [403, 'wrong', 4]);
  assert.equal(links.length, 0, 'no sign-in made');
  const ok = await joinCall(T_J, 'POST', '2222');
  assert.equal(ok.status, 200); assert.equal(ok.body.email, 'karin@x.test', 'the email only after the answer');
  assert.deepEqual(links, ['magiclink:karin@x.test']);
  assert.ok(tables.member_invites[0].used_at);

  const e = await joinCall(T_J2, 'GET');
  assert.deepEqual([e.status, e.body.code, e.body.factor ?? null], [403, 'no_factor', null]);
  assert.ok(!JSON.stringify(e.body).includes('lior@'));
  assert.equal((await joinCall(T_J2, 'POST', 'lior@x.test')).body.code, 'no_factor', 'the email is not an answer');
  assert.equal((await joinCall(T_J2, 'POST', '2222')).body.code, 'no_factor');
  assert.deepEqual(links, ['magiclink:karin@x.test'], 'no sign-in for an invite with no phone');
});

test('the screens: no email factor anywhere; JoinScreen tells a temporary failure from a link that is gone', () => {
  const fs = require('node:fs') as typeof import('node:fs');
  const read = (f: string) => fs.readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
  for (const f of ['features/links/factor.ts', 'features/links/FactorInput.tsx', 'features/admin/JoinScreen.tsx']) {
    assert.doesNotMatch(read(f), /'email'/, `${f}: no email factor`);
  }
  const join = read('features/admin/JoinScreen.tsx');
  assert.match(join, /JOIN_TEMPORARY = 'שגיאה זמנית, נסו שוב'/);
  assert.match(join, /!r\.ok && temporary\(r\.status\)\) \{ setWhy\(JOIN_TEMPORARY\); setStep\('retry'\)/, 'a 503 is "try again", not "not found"');
  assert.ok(join.indexOf("setStep('retry'); return; }") < join.indexOf('JOIN_GONE[j?.code]'), 'the temporary check comes first');
  const ask = read('features/links/PhoneAsk.tsx');
  assert.match(ask, /dir="rtl"/); assert.match(ask, /type="tel"/); assert.match(read('features/links/factor.ts'), /PHONE_QUESTION = 'לאיזה מספר נשלח הקישור\?'/);
  for (const f of ['features/attendance/EmployeeForm101.tsx', 'features/client-file/ClientDeclarations.tsx', 'features/admin/BusinessesPanel.tsx']) {
    assert.match(read(f), /<PhoneAsk /, `${f} asks for the number`);
  }
  for (const f of ['lib/server/link-phone.ts', 'app/api/client-file/declarations/route.ts', 'app/api/attendance/form101/route.ts', 'app/api/admin/businesses/route.ts']) {
    assert.doesNotMatch(read(f), /console\.(log|warn|error)\([^)]*(phone|typed|p_value)/i, `${f}: never logs the phone`);
  }
});

test('/join: 5 wrong lock it; the function failing — 503, no sign-in; missing — as before (still no email in GET)', async () => {
  for (let i = 0; i < 5; i++) await joinCall(T_J, 'POST', '0000');
  const l = await joinCall(T_J, 'POST', '2222');
  assert.deepEqual([l.status, l.body.code], [423, 'locked']);
  assert.equal(links.length, 0);
  mode = 'broken';
  assert.equal((await joinCall(T_J, 'POST', '2222')).status, 503);
  assert.equal(links.length, 0);
  mode = 'missing';
  const g = await joinCall(T_J2, 'GET');
  assert.equal(g.status, 200); assert.equal(g.body.email, undefined); assert.equal(g.body.factor, undefined);
  assert.equal((await joinCall(T_J2, 'POST')).status, 200, 'before the migration: as before');
});

test('I-1: every screen decides "ask for the number" by the server\'s rule (cardPhoneOk — 4 digits or more)', async () => {
  const { cardPhoneOk } = await import('../src/features/links/factor');
  const server = await import('../src/lib/server/link-phone');
  assert.equal(server.cardPhoneOk, cardPhoneOk, 'one rule, shared');
  for (const [v, ok] of [['אין', false], ['12', false], ['', false], [null, false], ['1234', true], ['050-0000031', true]] as const) assert.equal(cardPhoneOk(v), ok, String(v));
  for (const f of ['src/features/attendance/EmployeeForm101.tsx', 'src/features/attendance/form101-api.ts',
    'src/features/client-file/ClientDeclarations.tsx', 'src/features/admin/BusinessesPanel.tsx']) {
    assert.match(readSrc(f, "utf8"), /cardPhoneOk\(/, f);
  }
});
