/**
 * 2.156.0 — two-step sign-in (TOTP). The server rule (the same as the database's is_super_admin()): a super admin counts
 * only with no verified factor, or an aal2 session. And the rules of the screens (features/auth/mfa.ts).
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fakeDb } from './fakedb';
import { bearerOf, forgetVerified, jwtClaims, rememberVerified, verifiedClaims } from '../src/lib/server/jwt-claims';
import { hasVerifiedFactor, resetMfaCaches, superAdminAllowed, superAdminSessionOk, tokenAal, userAal } from '../src/lib/server/mfa';
import { isSuperAdmin, superAdminFlag, canUseBusiness, memberRole } from '../src/lib/server/business';
import { adminFromRequest, superAdminOnly } from '../src/lib/server/admin-auth';
import { userFromRequest } from '../src/lib/server/admin';
import {
  AUTH_APPS_HE, NUDGE_TEXT, SECURITY_HREF, cleanCode, codeReady, explainMfaError, MFA_DISABLED_HE, needsCode, pendingTotp,
  secretGroups, showMfaNudge, verifiedTotp, WRONG_CODE_HE,
} from '../src/features/auth/mfa';

// ---- a fake JWT (Supabase signs the real one; here getUser stands in for the signature check) ----
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const future = Math.floor(Date.now() / 1000) + 3600;
const jwt = (sub: string, aal: 'aal1' | 'aal2', exp = future, sig = 'forged') => `${b64({ alg: 'HS256' })}.${b64({ sub, aal, exp })}.${sig}-${sub}-${aal}`;

const SA = 'sa-with-factor', SA0 = 'sa-no-factor', MEMBER = 'member', BROKEN = 'sa-broken-lookup';
const tables: Record<string, any[]> = {
  profiles: [
    { id: SA, is_super_admin: true }, { id: SA0, is_super_admin: true }, { id: BROKEN, is_super_admin: true },
    { id: MEMBER, is_super_admin: false },
  ],
  business_members: [{ business_id: 'b1', user_id: MEMBER, role: 'owner' }],
  businesses: [{ id: 'b1', status: 'active', paid_until: null, grace_days: 0 }, { id: 'b2', status: 'active', paid_until: null, grace_days: 0 }],
};
const factorsOf: Record<string, { id: string; factor_type: string; status: string }[]> = {
  [SA]: [{ id: 'f1', factor_type: 'totp', status: 'verified' }],
  [SA0]: [{ id: 'f0', factor_type: 'totp', status: 'unverified' }],   // started, never confirmed = no factor
  [MEMBER]: [{ id: 'f2', factor_type: 'totp', status: 'verified' }],
};
// tokens Supabase "accepts" — anything else (a forged token) is refused
const accepted = new Set<string>();
let n = 0;
const sign = (sub: string, aal: 'aal1' | 'aal2') => { const t = jwt(sub, aal, future, `ok${n++}`); accepted.add(t); return t; };
let listCalls = 0;
// business_for_user trusts the flag: a super admin's current_business_id even where they are no member (here: b2)
const current: Record<string, string> = { [SA]: 'b2', [SA0]: 'b2', [MEMBER]: 'b1' };
const db: any = {
  ...fakeDb(tables, { rpc: { business_for_user: (a: any) => current[a.uid] ?? null } }),
  auth: {
    getUser: async (t: string) => {
      if (!accepted.has(t)) return { data: { user: null }, error: { message: 'invalid' } };
      const c = jwtClaims(t)!;
      return { data: { user: { id: c.sub, email: `${c.sub}@x.com` } }, error: null };
    },
    admin: {
      mfa: {
        listFactors: async ({ userId }: { userId: string }) => {
          listCalls++;
          if (userId === BROKEN) return { data: null, error: { code: 'unexpected_failure', message: 'down' } };
          return { data: { factors: factorsOf[userId] ?? [] }, error: null };
        },
      },
    },
  },
};
(globalThis as any).__DP_TEST_ADMIN_DB__ = db;
beforeEach(() => { resetMfaCaches(); forgetVerified(); listCalls = 0; });
const reqWith = (token: string | null) => new Request('http://x/api/admin/me', { headers: token ? { authorization: `Bearer ${token}` } : {} });

test('jwt-claims: reads sub / aal / exp; an opaque secret is no JWT; trusted only after a verification, until it expires', () => {
  assert.equal(bearerOf('Bearer abc'), 'abc');
  assert.equal(bearerOf('bearer  abc '), 'abc');
  assert.equal(bearerOf(null), '');
  assert.deepEqual(jwtClaims(jwt('u', 'aal2', 100)), { sub: 'u', aal: 'aal2', exp: 100 });
  assert.equal(jwtClaims(jwt('u', 'aal1'))!.aal, 'aal1');
  assert.equal(jwtClaims(`${b64({})}.${b64({ sub: 'u', aal: 'aal3' })}.x`)!.aal, 'aal1', 'anything but aal2 is aal1');
  assert.equal(jwtClaims('cron-secret-value'), null);
  assert.equal(jwtClaims('a.b.c'), null);
  assert.equal(jwtClaims(`${b64({})}.${b64({ aal: 'aal2' })}.x`), null, 'no subject → no claims');

  const t = jwt('u', 'aal2');
  assert.equal(verifiedClaims(t), null, 'never seen → not trusted');
  rememberVerified(t, 'someone-else');
  assert.equal(verifiedClaims(t), null, 'a token is remembered only for its own subject');
  rememberVerified(t, 'u');
  assert.equal(verifiedClaims(t)!.aal, 'aal2');
  assert.equal(verifiedClaims(t, (future + 1) * 1000), null, 'expired → forgotten');
  const old = jwt('u', 'aal2', 10);
  rememberVerified(old, 'u');
  assert.equal(verifiedClaims(old), null, 'an expired token is never remembered');
});

test('the rule itself: aal2, or certainly no verified factor (unknown fails closed)', () => {
  assert.equal(superAdminAllowed({ aal: 'aal2', hasFactor: true }), true);
  assert.equal(superAdminAllowed({ aal: 'aal2', hasFactor: null }), true);
  assert.equal(superAdminAllowed({ aal: 'aal1', hasFactor: false }), true);
  assert.equal(superAdminAllowed({ aal: 'aal1', hasFactor: true }), false);
  assert.equal(superAdminAllowed({ aal: 'aal1', hasFactor: null }), false);
  assert.equal(superAdminAllowed({ aal: null, hasFactor: false }), true);
  assert.equal(superAdminAllowed({ aal: null, hasFactor: true }), false);
});

test('factors: only a verified one counts; a failed lookup is unknown (null); answers are kept 30 seconds', async () => {
  assert.equal(await hasVerifiedFactor(SA), true);
  assert.equal(await hasVerifiedFactor(SA0), false, 'an unverified (unfinished) factor is no factor');
  assert.equal(await hasVerifiedFactor(BROKEN), null);
  listCalls = 0;
  await hasVerifiedFactor(SA); await hasVerifiedFactor(SA);
  assert.equal(listCalls, 0, 'cached');
  assert.equal(await hasVerifiedFactor(SA, Date.now() + 31_000), true);
  assert.equal(listCalls, 1, 'asked again after 30 seconds');
  // an injected database without the MFA admin API (the older tests) — nobody has a factor
  const saved = db.auth.admin.mfa; delete db.auth.admin.mfa; resetMfaCaches();
  try { assert.equal(await hasVerifiedFactor(SA), false); } finally { db.auth.admin.mfa = saved; }
});

test('super admin WITH a factor: aal1 → not a super admin; aal2 → a super admin', async () => {
  assert.equal(await isSuperAdmin(SA, sign(SA, 'aal1')), false);
  assert.equal(await isSuperAdmin(SA, sign(SA, 'aal2')), true);
  assert.equal(await superAdminFlag(SA), true, 'the account is still a super admin');
});

test('super admin WITHOUT a factor: aal1 and aal2 → a super admin (nobody is locked out)', async () => {
  assert.equal(await isSuperAdmin(SA0, sign(SA0, 'aal1')), true);
  assert.equal(await isSuperAdmin(SA0, sign(SA0, 'aal2')), true);
});

test('not a super admin: never, whatever the session', async () => {
  assert.equal(await isSuperAdmin(MEMBER, sign(MEMBER, 'aal2')), false);
  assert.equal(await isSuperAdmin(MEMBER, sign(MEMBER, 'aal1')), false);
  assert.equal(await isSuperAdmin('nobody', null), false);
});

test('a forged aal2 token (Supabase does not accept it) is refused; a failed factor lookup fails closed', async () => {
  assert.equal(await isSuperAdmin(SA, jwt(SA, 'aal2')), false, 'not signed → refused');
  assert.equal(await isSuperAdmin(SA0, jwt(SA0, 'aal1')), false, 'claims to be them, but does not verify → refused');
  assert.equal(await isSuperAdmin(BROKEN, sign(BROKEN, 'aal1')), false);
  assert.equal(await isSuperAdmin(BROKEN, sign(BROKEN, 'aal2')), true, 'aal2 needs no lookup');
});

test('not the person\'s own session: the flag alone (a timer\'s secret, the Meta callback, a question about another account)', async () => {
  assert.equal(await superAdminSessionOk(SA, null), true, 'no bearer at all (the Meta callback)');
  assert.equal(await superAdminSessionOk(SA, 'cron-secret-value'), true, 'a timer');
  assert.equal(await superAdminSessionOk(SA, sign(MEMBER, 'aal1')), true, 'someone else asking about this account');
  // outside a request (a script, these tests without a token): only "no verified factor" passes
  assert.equal(await isSuperAdmin(SA), false);
  assert.equal(await isSuperAdmin(SA0), true);
});

test('the checks built on isSuperAdmin follow it: an aal1 super admin with a factor is an ordinary member', async () => {
  const aal1 = sign(SA, 'aal1');
  // canUseBusiness / memberRole read the token of the request; outside a request (here) a factor already refuses
  assert.equal(await canUseBusiness(SA, 'b2'), false, 'not a member of b2, and not a super admin without the code');
  assert.equal(await canUseBusiness(SA0, 'b2'), true);
  assert.equal(await memberRole(SA, 'b2'), 'viewer', '2.156.0: a missing membership row of a flagged super admin without the code writes nothing');
  assert.equal(await isSuperAdmin(SA, aal1), false);
});

test('userAal(req) / tokenAal: the verified session\'s level, null without a valid session', async () => {
  assert.equal(await userAal(reqWith(sign(SA, 'aal1'))), 'aal1');
  assert.equal(await userAal(reqWith(sign(SA, 'aal2'))), 'aal2');
  assert.equal(await userAal(reqWith(jwt(SA, 'aal2'))), null, 'forged');
  assert.equal(await userAal(reqWith(null)), null);
  assert.equal(await userAal(reqWith('opaque')), null);
  // userFromRequest remembers the token, so the level is read without asking Supabase again
  const t = sign(MEMBER, 'aal2');
  assert.equal(await userFromRequest(reqWith(t)), MEMBER);
  accepted.delete(t);   // Supabase would refuse it now — the remembered verification answers
  assert.deepEqual(await tokenAal(t), { userId: MEMBER, aal: 'aal2' });
});

test('admin routes: an aal1 super admin with a factor is refused; after the code (aal2) — in', async () => {
  assert.equal(await adminFromRequest(reqWith(sign(SA, 'aal1'))), null);
  assert.deepEqual(await adminFromRequest(reqWith(sign(SA, 'aal2'))), { id: SA, email: `${SA}@x.com` });
  const denied = await superAdminOnly(reqWith(sign(SA, 'aal1')));
  assert.ok(denied instanceof Response && denied.status === 403);
  assert.equal(await superAdminOnly(reqWith(sign(SA, 'aal2'))), SA);
  assert.equal(await superAdminOnly(reqWith(sign(SA0, 'aal1'))), SA0, 'no factor yet — not forced');
});

// ---- the screens' rules ----
test('needsCode: a verified factor and a session that did not enter the code', () => {
  assert.equal(needsCode({ currentLevel: 'aal1', nextLevel: 'aal2' }), true);
  assert.equal(needsCode({ currentLevel: 'aal2', nextLevel: 'aal2' }), false);
  assert.equal(needsCode({ currentLevel: 'aal1', nextLevel: 'aal1' }), false, 'no factor');
  assert.equal(needsCode(null), false);
});

test('the code field: digits only (also Arabic-Indic / Persian), at most 6; ready at exactly 6', () => {
  assert.equal(cleanCode('123 456'), '123456');
  assert.equal(cleanCode('12-34-56-78'), '123456');
  assert.equal(cleanCode('١٢٣٤٥٦'), '123456');
  assert.equal(cleanCode('۱۲۳۴۵۶'), '123456');
  assert.equal(cleanCode('abc'), '');
  assert.equal(codeReady('123456'), true);
  assert.equal(codeReady('12345'), false);
  assert.equal(codeReady('12345a'), false);
});

test('factors of the browser: verified TOTP only; unfinished ones are cleaned before a new start', () => {
  const list = { all: [
    { id: 'a', factor_type: 'totp', status: 'verified' }, { id: 'b', factor_type: 'totp', status: 'unverified' },
    { id: 'c', factor_type: 'phone', status: 'verified' },
  ] };
  assert.deepEqual(verifiedTotp(list).map((f) => f.id), ['a']);
  assert.deepEqual(pendingTotp(list).map((f) => f.id), ['b']);
  assert.deepEqual(verifiedTotp({ totp: [{ id: 'x', factor_type: 'totp', status: 'verified' }] }).map((f) => f.id), ['x']);
  assert.deepEqual(verifiedTotp(null), []);
  assert.equal(secretGroups('JBSWY3DPEHPK3PXP'), 'JBSW Y3DP EHPK 3PXP');
});

test('the nudge: super admin, certainly no factor, on the home screen and in /admin only', () => {
  assert.equal(showMfaNudge({ superAdmin: true, hasFactor: false, path: '/dashboard' }), true);
  assert.equal(showMfaNudge({ superAdmin: true, hasFactor: false, path: '/admin' }), true);
  assert.equal(showMfaNudge({ superAdmin: true, hasFactor: false, path: '/admin/x' }), true);
  assert.equal(showMfaNudge({ superAdmin: true, hasFactor: false, path: '/administrator' }), false);
  assert.equal(showMfaNudge({ superAdmin: true, hasFactor: false, path: '/leads' }), false);
  assert.equal(showMfaNudge({ superAdmin: true, hasFactor: true, path: '/dashboard' }), false);
  assert.equal(showMfaNudge({ superAdmin: true, hasFactor: null, path: '/dashboard' }), false, 'unknown → quiet');
  assert.equal(showMfaNudge({ superAdmin: false, hasFactor: false, path: '/dashboard' }), false);
  assert.equal(NUDGE_TEXT, 'מומלץ מאוד להפעיל אימות דו-שלבי — החשבון שלך רואה את כל העסקים');
  assert.equal(SECURITY_HREF, '/settings#account-security');
  assert.match(AUTH_APPS_HE, /Google Authenticator/);
  assert.match(AUTH_APPS_HE, /Microsoft Authenticator/);
});

test('errors → Hebrew: MFA turned off in Supabase, a wrong code, an expired challenge, too many tries', () => {
  const orig = console.error; console.error = () => {};
  try {
    assert.equal(explainMfaError({ code: 'mfa_totp_enroll_not_enabled', message: 'MFA enroll is disabled for TOTP' }), MFA_DISABLED_HE);
    assert.equal(explainMfaError({ code: 'mfa_totp_verify_not_enabled' }), MFA_DISABLED_HE);
    assert.equal(explainMfaError({ message: 'MFA enroll is disabled for TOTP' }), MFA_DISABLED_HE, 'an older server: the message only');
    assert.equal(explainMfaError({ code: 'mfa_verification_failed', message: 'Invalid TOTP code entered' }), WRONG_CODE_HE);
    assert.equal(explainMfaError({ message: 'Invalid TOTP code entered' }), WRONG_CODE_HE);
    assert.match(explainMfaError({ code: 'mfa_challenge_expired' }), /יותר מדי זמן/);
    assert.match(explainMfaError({ code: 'over_request_rate_limit' }), /המתינו/);
    assert.match(explainMfaError({ code: 'insufficient_aal' }), /קוד/);
    assert.match(explainMfaError({ message: 'Failed to fetch' }), /אין חיבור/);
    assert.match(explainMfaError({ message: 'something new' }), /משהו השתבש/);
    for (const e of [{ code: 'mfa_verification_failed' }, { message: 'x' }, null]) assert.doesNotMatch(explainMfaError(e as any), /[a-z]{3,}/i, 'no English on the screen');
  } finally { console.error = orig; }
});

// ---- the Meta connection: the session level goes into the signed state, and the callback applies the rule with it ----
test('Meta: connect signs the session level into the state; the callback refuses aal1 of a super admin with a factor', async () => {
  const env = { ...process.env };
  Object.assign(process.env, { META_APP_ID: 'app', META_APP_SECRET: 'secret', META_CONFIG_FULL: 'cfg', TOKEN_ENCRYPTION_KEY: 'k'.repeat(40) });
  const realFetch = globalThis.fetch;
  (globalThis as any).fetch = async () => { throw new Error('no network in tests'); };
  try {
    const { POST } = await import('../src/app/api/meta/connect/route');
    const { GET } = await import('../src/app/api/meta/callback/route');
    const { signState } = await import('../src/lib/server/secrets');
    const stateOf = (url: string) => new URL(url).searchParams.get('state')!;
    const claims = (state: string) => JSON.parse(Buffer.from(state.split('.')[0], 'base64url').toString('utf8'));

    // an aal1 super admin with a factor cannot even start
    assert.equal((await POST(new Request('http://x/api/meta/connect', { method: 'POST', headers: { authorization: `Bearer ${sign(SA, 'aal1')}` } }))).status, 403);
    const r = await POST(new Request('http://x/api/meta/connect', { method: 'POST', headers: { authorization: `Bearer ${sign(SA, 'aal2')}` } }));
    assert.equal(r.status, 200);
    const state = stateOf((await r.json()).url);
    assert.equal(claims(state).a, 'aal2');
    const once = claims(state).c;
    const back = async (s: string) => {
      const res = await GET(new Request(`http://x/api/meta/callback?code=abc&state=${encodeURIComponent(s)}`, { headers: { cookie: `dp_meta_oauth=${once}` } }));
      return new URL(res.headers.get('location')!).searchParams.get('reason');
    };
    assert.equal(await back(state), 'failed', 'aal2: past the rule (then the exchange with Facebook — no network here)');
    // a state with aal1 (or from before 2.156.0, with none) of a super admin with a factor: refused at the rule
    assert.equal(await back(signState({ u: SA, p: 'meta', m: 'full', c: once, a: 'aal1' })), 'admin_only');
    assert.equal(await back(signState({ u: SA, p: 'meta', m: 'full', c: once })), 'admin_only');
    assert.equal(await back(signState({ u: SA0, p: 'meta', m: 'full', c: once })), 'failed', 'no factor yet — as before');
    assert.equal(await back(signState({ u: MEMBER, p: 'meta', m: 'full', c: once, a: 'aal2' })), 'admin_only');
  } finally {
    globalThis.fetch = realFetch;
    for (const k of ['META_APP_ID', 'META_APP_SECRET', 'META_CONFIG_FULL', 'TOKEN_ENCRYPTION_KEY']) if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k];
  }
});

test('the secret: groups of 4, each whole; the card promises no more than the server does', async () => {
  const { secretChunks } = await import('../src/features/auth/mfa');
  assert.deepEqual(secretChunks('JBSW Y3DPEHPK3PXP12'), ['JBSW', 'Y3DP', 'EHPK', '3PXP', '12']);
  const src = readFileSync('src/features/auth/AccountSecurity.tsx', 'utf8');
  assert.match(src, /inline-block whitespace-nowrap/);
  assert.doesNotMatch(src, /לא יכול להיכנס/);
  assert.match(src, /מוסיף שכבת הגנה/);
});

test('behind the code screen nothing acts: AppShell waits for the code before the wizard, the admin and menu checks; /onboarding is gated', () => {
  const shell = readFileSync('src/components/shell/AppShell.tsx', 'utf8');
  assert.match(shell, /const ready = !checking && !needCode;/);
  assert.match(shell, /hydrated && ready && !onboarded/);
  assert.match(shell, /useMenuEntries\(\{ admin: isAdmin, enabled: ready \}\)/);
  assert.match(readFileSync('src/app/onboarding/page.tsx', 'utf8'), /<CodeGate><Onboarding \/><\/CodeGate>/);
});


// ---- the reviewer's path: business_for_user → a business they are no member of → "no row = full / owner" ----
test('an aal1 super admin with a factor does not work in a business they are no member of; with aal2 — they do', async () => {
  const { workBusiness, memberAccess, blockedFor, readBlockedFor, NO_BUSINESS } = await import('../src/lib/server/business');
  const g = globalThis as any;
  tables.business_members.push({ business_id: 'b1', user_id: SA, role: 'editor', access: 'full' });
  try {
    g.__DP_TEST_REQUEST_TOKEN__ = sign(SA, 'aal1');
    assert.equal(await workBusiness(SA), 'b1', 'their own membership, never b2');
    assert.equal(await memberAccess(SA, 'b2'), 'register');
    tables.business_members = tables.business_members.filter((m) => m.user_id !== SA);   // no membership at all
    resetMfaCaches();
    assert.equal(await workBusiness(SA), NO_BUSINESS);
    assert.equal((await blockedFor(SA))?.code, 'business_locked', 'no business — nothing to spend for');
    assert.ok(await readBlockedFor(SA));
    g.__DP_TEST_REQUEST_TOKEN__ = sign(SA, 'aal2');
    assert.equal(await workBusiness(SA), 'b2', 'after the code: the super admin works where they chose');
    assert.equal(await memberAccess(SA, 'b2'), 'full');
    assert.equal(await blockedFor(SA), null);
    g.__DP_TEST_REQUEST_TOKEN__ = sign(SA0, 'aal1');
    assert.equal(await workBusiness(SA0), 'b2', 'no factor yet — as before (not forced)');
    assert.equal(await blockedFor(SA0), null);
    g.__DP_TEST_REQUEST_TOKEN__ = sign(MEMBER, 'aal1');
    assert.equal(await workBusiness(MEMBER), 'b1', 'an ordinary member: as before');
  } finally { delete g.__DP_TEST_REQUEST_TOKEN__; tables.business_members = tables.business_members.filter((m) => m.user_id !== SA); }
});

test('hasVerifiedFactor: no MFA admin API on a real client — unknown (fails closed); an injected test client — no factor', async () => {
  const g = globalThis as any;
  const saved = g.__DP_TEST_ADMIN_DB__;
  g.__DP_TEST_ADMIN_DB__ = { ...fakeDb(tables), auth: {} };
  try { assert.equal(await hasVerifiedFactor('x'), false); } finally { g.__DP_TEST_ADMIN_DB__ = saved; }
  assert.match(readFileSync('src/lib/server/mfa.ts', 'utf8'), /__DP_TEST_ADMIN_DB__ \? false : null/);
});
