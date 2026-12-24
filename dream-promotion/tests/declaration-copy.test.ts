/**
 * 2.147 — the refusals of the customer's copy of a signed declaration (action "copy" and /api/hc/<token>): an agenda
 * member, a viewer, a file outside the business's / customer's folder, a locked business, a link that points at someone
 * else's row, what the GET may say, a missing migration, a missing file and the limit of requests.
 */
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './fakedb';
import { resetRateLimits, PUBLIC_LIMITS } from '../src/lib/server/rate-limit';
import { hashToken } from '../src/lib/server/declarations';

const OWN = 'user-own', AGENDA = 'user-agenda', VIEWER = 'user-viewer', OTHER = 'user-other';
const B1 = '00000000-0000-4000-8000-00000000e001', B2 = '00000000-0000-4000-8000-00000000e002';
const NOA = '00000000-0000-4000-8000-0000000000a1', DANA = '00000000-0000-4000-8000-0000000000a2', MICHAL = '00000000-0000-4000-8000-0000000000b1';
const TPL = '00000000-0000-4000-8000-0000000000f1';
const D_NOA = '00000000-0000-4000-8000-000000000d01', D_DANA = '00000000-0000-4000-8000-000000000d02', D_MICHAL = '00000000-0000-4000-8000-000000000d03';

const tables: Record<string, any[]> = {};
const files = new Map<string, Uint8Array>();
const downloads: string[] = [];
let missingTable = '';
// 2.157.0: link_factor_set — 'missing' (before migration 9200), 'ok', or 'fail' (the link must then not be handed out)
let factorSet: 'missing' | 'ok' | 'fail' = 'missing';
const factorCalls: any[] = [];
const current: Record<string, string> = { [OWN]: B1, [AGENDA]: B1, [VIEWER]: B1, [OTHER]: B2 };

const decl = (id: string, business: string, lead: string) => ({ id, business_id: business, lead_id: lead, template_id: TPL, pdf_path: `${business}/${lead}/declarations/${id}.pdf` });
function reset() {
  for (const k of Object.keys(tables)) delete tables[k];
  files.clear(); downloads.length = 0; missingTable = ''; resetRateLimits(); factorSet = 'missing'; factorCalls.length = 0;
  Object.assign(tables, {
    profiles: Object.keys(current).map((id) => ({ id, is_super_admin: false })),
    businesses: [{ id: B1, name: 'B1', status: 'active', paid_until: null, grace_days: 0 }, { id: B2, name: 'B2', status: 'active', paid_until: null, grace_days: 0 }],
    business_members: [
      { business_id: B1, user_id: OWN, role: 'owner', access: 'full' }, { business_id: B1, user_id: AGENDA, role: 'editor', access: 'agenda' },
      { business_id: B1, user_id: VIEWER, role: 'viewer', access: 'full' }, { business_id: B2, user_id: OTHER, role: 'owner', access: 'full' }],
    brands: [{ business_id: B1, name: 'קליניקת בדיקה' }],
    leads: [{ id: NOA, business_id: B1, name: 'נועה בדיקה', phone: '050-0000011' }, { id: DANA, business_id: B1, name: 'דנה בדיקה', phone: '' },
      { id: MICHAL, business_id: B2, name: 'מיכל בדיקה', phone: '050-0000012' }],
    appointments: [],
    declaration_templates: [{ id: TPL, business_id: B1, title: 'הצהרת לייזר' }],
    declarations: [decl(D_NOA, B1, NOA), decl(D_DANA, B1, DANA), decl(D_MICHAL, B2, MICHAL)],
    declaration_copy_links: [],
  });
  for (const d of tables.declarations) files.set(d.pdf_path, new TextEncoder().encode(`%PDF-test ${d.id}`));
}
before(() => {
  (globalThis as any).__DP_TEST_ADMIN_DB__ = {
    from: (t: string) => {
      if (t !== missingTable) return fakeDb(tables).from(t);
      const q: any = new Proxy({}, { get: (_, k) => (k === 'then' ? (ok: any) => ok({ data: null, error: { code: 'PGRST205', message: 'not found' } }) : () => q) });
      return q;
    },
    auth: { getUser: async (t: string) => ({ data: { user: current[t] ? { id: t } : null } }) },
    rpc: async (fn: string, a: any) => {
      if (fn === 'business_for_user') return { data: current[a.uid] ?? null, error: null };
      if (fn === 'client_files_allowed_for') return { data: current[a.p_user] === a.p_business, error: null };
      // before migration 9200 (2.157.0): no second factor — the routes as before (tests/security-phase4-links.test.ts: with it)
      if (fn === 'link_factor_set' && factorSet !== 'missing') {
        factorCalls.push(a);
        return { data: factorSet === 'ok' ? { ok: true, factor: 'phone4' } : null, error: factorSet === 'ok' ? null : { code: '57014', message: 'timeout' } };
      }
      if (fn.startsWith('link_factor')) return { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${fn}` } };
      return { data: null, error: null };
    },
    storage: { from: () => ({ download: async (p: string) => { downloads.push(p); const f = files.get(p); return f ? { data: new Blob([Buffer.from(f)]), error: null } : { data: null, error: { message: 'no' } }; } }) },
  };
});
beforeEach(reset);

const copy = async (user: string, declarationId: unknown, phone?: string) => {
  const { POST } = await import('../src/app/api/client-file/declarations/route');
  const r = await POST(new Request('http://x/api/client-file/declarations', { method: 'POST', headers: { authorization: `Bearer ${user}` }, body: JSON.stringify({ action: 'copy', declarationId, ...(phone ? { phone } : {}) }) }));
  return { status: r.status, body: await r.json() };
};
const open = async (token: string, method: 'GET' | 'POST' = 'GET') => {
  const m = await import('../src/app/api/hc/[token]/route');
  const r = await m[method](new Request(`http://x/api/hc/${token}`, { method }), { params: Promise.resolve({ token }) });
  const pdf = r.headers.get('content-type') === 'application/pdf';
  return { status: r.status, headers: r.headers, body: pdf ? await r.text() : await r.json() as any };
};
/** a link written straight into the table (also a wrong one, to see that the public route does not trust it) */
const link = (token: string, business: string, lead: string, declaration: string) => tables.declaration_copy_links.push({
  id: `l-${token.slice(0, 4)}`, business_id: business, lead_id: lead, declaration_id: declaration, token_hash: hashToken(token),
  expires_at: new Date(Date.now() + 86_400_000).toISOString(), opened_at: null, open_count: 0,
});
const T = 'a'.repeat(64);

test('an agenda member: a copy only for a customer who has an appointment in the calendar', async () => {
  const no = await copy(AGENDA, D_NOA);
  assert.equal(no.status, 404, JSON.stringify(no.body));
  assert.equal(tables.declaration_copy_links.length, 0, 'no link was made');
  tables.appointments.push({ id: 'ap1', business_id: B1, lead_id: NOA, status: 'cancelled' });
  assert.equal((await copy(AGENDA, D_NOA)).status, 200);
  assert.equal((await copy(AGENDA, D_DANA)).status, 404, 'another customer, still not in the calendar');
});

test('a viewer makes no link; nor does a locked business, or an id that is not a declaration of the business', async () => {
  assert.equal((await copy(VIEWER, D_NOA)).body.code, 'view_only');
  assert.equal((await copy(OWN, D_MICHAL)).status, 404, 'a declaration of another business');
  assert.equal((await copy(OWN, 'not-a-uuid')).status, 400);
  tables.businesses[0].status = 'locked';
  assert.equal((await copy(OWN, D_NOA)).body.code, 'business_locked');
  assert.equal(tables.declaration_copy_links.length, 0);
});

test('a file outside the business / customer folder: refused by "copy" and by /api/hc, and never downloaded', async () => {
  for (const path of [`${B2}/${MICHAL}/declarations/x.pdf`, `${B1}/${DANA}/declarations/x.pdf`, `${B1}/${NOA}-x/x.pdf`, 'x.pdf']) {
    reset();
    tables.declarations[0].pdf_path = path;
    files.set(path, new TextEncoder().encode('%PDF-not-yours'));
    assert.equal((await copy(OWN, D_NOA)).status, 404, path);
    assert.equal(tables.declaration_copy_links.length, 0);
    link(T, B1, NOA, D_NOA);
    assert.equal((await open(T)).status, 404, path);
    assert.equal((await open(T, 'POST')).status, 404, path);
    assert.deepEqual(downloads, []);
  }
});

test('a locked or unpaid business: /api/hc answers 403, nothing is read or counted', async () => {
  link(T, B1, NOA, D_NOA);
  for (const patch of [{ status: 'locked' }, { status: 'active', paid_until: '2020-01-01' }]) {
    Object.assign(tables.businesses[0], patch);
    for (const method of ['GET', 'POST'] as const) {
      const r = await open(T, method);
      assert.equal(r.status, 403);
      assert.equal(r.body.code, 'unavailable');
    }
  }
  assert.deepEqual([downloads.length, tables.declaration_copy_links[0].open_count], [0, 0]);
});

test('a link whose business, customer and declaration do not match shows nothing', async () => {
  const wrong: [string, string, string][] = [[B1, NOA, D_DANA], [B1, DANA, D_NOA], [B1, NOA, D_MICHAL], [B2, NOA, D_NOA]];
  for (const [i, [b, l, d]] of wrong.entries()) {
    const token = String(i + 1).repeat(64);
    link(token, b, l, d);
    assert.equal((await open(token)).status, 404, `${i}`);
    assert.equal((await open(token, 'POST')).status, 404, `${i}`);
  }
  assert.deepEqual(downloads, []);
});

test('each link gives only its own customer\'s file; a new link leaves the earlier one working', async () => {
  const a = (await copy(OWN, D_NOA)).body.token;
  // 2.157.0: Dana has no phone on the card — asked first (409 phone_needed), then sent with the number typed
  const asked = await copy(OWN, D_DANA);
  assert.deepEqual([asked.status, asked.body.code, asked.body.token], [409, 'phone_needed', undefined]);
  const b = (await copy(OWN, D_DANA, '050-0000013')).body.token;
  const again = (await copy(OWN, D_NOA)).body.token;
  assert.notEqual(a, again);
  assert.match(String((await open(a, 'POST')).body), new RegExp(D_NOA));
  assert.match(String((await open(b, 'POST')).body), new RegExp(D_DANA));
  assert.match(String((await open(again, 'POST')).body), new RegExp(D_NOA));
});

test('the GET says the business, the title and the expiry — no id, no customer name or phone, no path', async () => {
  const token = (await copy(OWN, D_NOA)).body.token;
  const g = await open(token);
  assert.deepEqual(Object.keys(g.body).sort(), ['business', 'expiresAt', 'title']);
  const text = JSON.stringify(g.body);
  assert.doesNotMatch(text, /[0-9a-f]{8}-[0-9a-f]{4}-/);
  for (const secret of ['נועה', '050-0000011', 'declarations/', token]) assert.ok(!text.includes(secret), secret);
  assert.equal(g.headers.get('cache-control'), 'no-store');
  assert.equal(g.headers.get('referrer-policy'), 'no-referrer');
});

test('before migration 8900: "copy" answers copy_not_ready (409) and gives no token', async () => {
  missingTable = 'declaration_copy_links';
  const r = await copy(OWN, D_NOA);
  assert.deepEqual([r.status, r.body.code, r.body.token], [409, 'copy_not_ready', undefined]);
  assert.match(r.body.message, /20261222008900/);
  assert.equal((await open(T)).status, 404);
});

test('a missing file: a Hebrew 502, and the opening is not counted; the download name is ASCII-safe', async () => {
  const token = (await copy(OWN, D_NOA)).body.token;
  const ok = await open(token, 'POST');
  assert.match(ok.headers.get('content-disposition')!, /^inline; filename="declaration\.pdf"; filename\*=UTF-8''[%A-Za-z0-9._-]+$/);
  files.clear();
  const r = await open(token, 'POST');
  assert.deepEqual([r.status, r.body.code], [502, 'file_failed']);
  assert.equal(tables.declaration_copy_links[0].open_count, 1);
});

test('the public copy has a limit of requests per address', async () => {
  link(T, B1, NOA, D_NOA);
  for (let i = 0; i < PUBLIC_LIMITS.copyFile; i++) assert.equal((await open(T, 'POST')).status, 200);
  assert.equal((await open(T, 'POST')).status, 429);
  assert.equal((await open(T)).status, 200, 'the reading has its own count');
});

test('2.157.0: a customer with no phone — asked first; the number typed is the link\'s factor (and its WhatsApp); a failure — no link', async () => {
  const asked = await copy(OWN, D_DANA);
  assert.deepEqual([asked.status, asked.body.code], [409, 'phone_needed']);
  assert.equal(tables.declaration_copy_links.length, 0, 'nothing made before the number');
  assert.equal((await copy(OWN, D_DANA, 'abc')).body.code, 'bad_phone');
  factorSet = 'ok';
  const ok = await copy(OWN, D_DANA, '050-0000031');
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.phone, '972500000031', 'the WhatsApp goes to the number typed');
  assert.deepEqual([factorCalls[0].p_kind, factorCalls[0].p_factor, factorCalls[0].p_value, factorCalls[0].p_token_hash],
    ['hc', 'phone4', '972500000031', hashToken(ok.body.token)]);
  factorSet = 'fail';
  const err = console.error; const logs: string[] = []; console.error = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
  let bad: Awaited<ReturnType<typeof copy>>;
  try { bad = await copy(OWN, D_DANA, '050-0000032'); } finally { console.error = err; }
  assert.deepEqual([bad.status, bad.body.code, bad.body.token], [500, 'factor_failed', undefined], 'not handed out');
  assert.match(bad.body.message, /לא נשלח/);
  const last = tables.declaration_copy_links.at(-1);
  assert.ok(Date.parse(last.expires_at) <= Date.now() + 5, 'the link that could not be secured stops at once');
  assert.ok(!logs.some((x) => /0000032/.test(x)), 'the phone is never logged');
  // a phone on the card: nothing asked, nothing typed used
  factorCalls.length = 0; factorSet = 'ok';
  const noa = await copy(OWN, D_NOA, '050-0000033');
  assert.equal(noa.status, 200); assert.equal(noa.body.phone, '050-0000011'); assert.equal(factorCalls.length, 0);
});
