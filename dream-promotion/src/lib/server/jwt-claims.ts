/**
 * 2.156.0 (MFA): reading the claims of a Supabase access token on the server. Pure — no imports, so admin.ts and mfa.ts both
 * use it without importing each other.
 *
 * The claims are read only from a token that Supabase Auth already accepted (auth.getUser) — `rememberVerified` is called
 * after that check, and `verifiedClaims` answers only for such tokens. A token nobody verified is never trusted for its aal.
 */
export type Aal = 'aal1' | 'aal2';
export interface Claims { sub: string; aal: Aal; exp: number | null }

/** the token of an Authorization header ("Bearer …"), or '' */
export const bearerOf = (header: string | null | undefined) => (header || '').replace(/^Bearer\s+/i, '').trim();

/** the payload of a JWT, unverified — null when it is not a JWT with a subject (an opaque secret, a timer's key) */
export function jwtClaims(token: string | null | undefined): Claims | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const p = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { sub?: unknown; aal?: unknown; exp?: unknown };
    if (typeof p?.sub !== 'string' || !p.sub) return null;
    return { sub: p.sub, aal: p.aal === 'aal2' ? 'aal2' : 'aal1', exp: typeof p.exp === 'number' ? p.exp : null };
  } catch { return null; }
}

// tokens Supabase Auth accepted in this server process, until they expire (a short list — the oldest goes first)
const MAX = 500;
const verified = new Map<string, Claims & { until: number }>();

/** after auth.getUser(token) answered this user: its claims may be trusted until the token expires */
export function rememberVerified(token: string, userId: string, now = Date.now()) {
  const c = jwtClaims(token);
  if (!c || c.sub !== userId) return;
  const until = c.exp ? c.exp * 1000 : now + 60_000;
  if (until <= now) return;
  verified.delete(token);
  verified.set(token, { ...c, until });
  while (verified.size > MAX) verified.delete(verified.keys().next().value as string);
}

/** the claims of a token verified earlier (and not expired), else null */
export function verifiedClaims(token: string, now = Date.now()): Claims | null {
  const v = verified.get(token);
  if (!v) return null;
  if (v.until <= now) { verified.delete(token); return null; }
  return { sub: v.sub, aal: v.aal, exp: v.exp };
}

/** tests only */
export function forgetVerified() { verified.clear(); }
