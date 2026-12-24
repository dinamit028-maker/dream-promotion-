import { headers } from 'next/headers';
import { adminDb } from './admin';
import { bearerOf, jwtClaims, rememberVerified, verifiedClaims, type Aal } from './jwt-claims';

/**
 * 2.156.0 — two-step sign-in (TOTP) on the server, the same rule as the database's `is_super_admin()`:
 * a super admin counts as one only when they have NO verified MFA factor, or the session is aal2 (the code was entered).
 *
 * The rule applies to the person's OWN session: a request that carries their access token. A request that does not
 * (a timer with CRON_SECRET, the Meta callback's signed state, a question about another account) reads the flag alone,
 * as before — none of those can be made with a stolen password. A token that claims to be the person but does not
 * verify is refused.
 */
export type { Aal } from './jwt-claims';

const FACTOR_TTL_MS = 30_000;
const factors = new Map<string, { has: boolean; at: number }>();
/** tests only */
export function resetMfaCaches() { factors.clear(); }

/**
 * Does this person have a verified MFA factor? (the admin API — auth.admin.mfa.listFactors). Kept 30 seconds.
 * null = could not tell (the caller fails closed). An injected test database without the MFA admin API has no factors —
 * the real client always has it.
 */
export async function hasVerifiedFactor(userId: string, now = Date.now()): Promise<boolean | null> {
  const hit = factors.get(userId);
  if (hit && now - hit.at < FACTOR_TTL_MS) return hit.has;
  const api = (adminDb() as any)?.auth?.admin?.mfa;
  // no MFA admin API: an injected test client (the fakes that predate 2.156.0) — no factor; a real client — unknown (fails closed)
  if (!api || typeof api.listFactors !== 'function') return (globalThis as any).__DP_TEST_ADMIN_DB__ ? false : null;
  try {
    const { data, error } = await api.listFactors({ userId });
    if (error) { console.error('[mfa] listFactors failed', (error as { code?: string }).code ?? ''); return null; }
    const has = ((data?.factors ?? []) as { status?: string }[]).some((f) => f.status === 'verified');
    factors.set(userId, { has, at: now });
    return has;
  } catch {
    console.error('[mfa] listFactors failed');
    return null;
  }
}

/** a token Supabase Auth accepts → its person and assurance level; null = not a valid session token */
export async function tokenAal(token: string | null | undefined): Promise<{ userId: string; aal: Aal } | null> {
  if (!token) return null;
  const known = verifiedClaims(token);
  if (known) return { userId: known.sub, aal: known.aal };
  const claims = jwtClaims(token);
  if (!claims) return null;
  try {
    const { data } = await adminDb().auth.getUser(token);
    const id = data.user?.id;
    if (!id || id !== claims.sub) return null;
    rememberVerified(token, id);
    return { userId: id, aal: claims.aal };
  } catch { return null; }
}

/** the assurance level of the request's session ('aal2' = the code was entered), or null without a valid session */
export async function userAal(req: Request): Promise<Aal | null> {
  return (await tokenAal(bearerOf(req.headers.get('authorization'))))?.aal ?? null;
}

/** the bearer token of the request being served; null = none; undefined = not inside a request (a script, a test) */
export async function requestToken(): Promise<string | null | undefined> {
  // tests only (with an injected database): the bearer token of the request being simulated
  const g = globalThis as any;
  if (g.__DP_TEST_ADMIN_DB__ && g.__DP_TEST_REQUEST_TOKEN__ !== undefined) return g.__DP_TEST_REQUEST_TOKEN__;
  try { return bearerOf((await headers()).get('authorization')) || null; } catch { return undefined; }
}

/** the rule itself (pure): aal2, or certainly no verified factor. An unknown factor state fails closed. */
export function superAdminAllowed(s: { aal: Aal | null; hasFactor: boolean | null }): boolean {
  return s.aal === 'aal2' || s.hasFactor === false;
}

/**
 * May this super admin (the flag is already true) act as one in this request? `token` — the request's bearer token
 * (null = none); undefined = outside a request, where only "no verified factor" passes.
 */
export async function superAdminSessionOk(userId: string, token: string | null | undefined): Promise<boolean> {
  if (token === undefined) return superAdminAllowed({ aal: null, hasFactor: await hasVerifiedFactor(userId) });
  const claims = jwtClaims(token);
  if (!claims || claims.sub !== userId) return true;   // not this person's session — the flag alone (see above)
  const v = await tokenAal(token);
  if (!v) return false;                                  // claims to be them, but Supabase does not accept it
  if (v.aal === 'aal2') return true;
  return superAdminAllowed({ aal: v.aal, hasFactor: await hasVerifiedFactor(userId) });
}
