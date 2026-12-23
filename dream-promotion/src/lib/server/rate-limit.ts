import { createHash } from 'node:crypto';
import { adminDb } from './admin';

/**
 * A small rate limit for the public links (quote, booking, a document and its PDF): per client address and route, a fixed
 * window, in memory. Each server instance keeps its own count (Vercel may run several), so this slows down floods and
 * bots — it is not a quota and not a security boundary (the 64-hex tokens are). No dependency, nothing stored.
 */
type Bucket = { n: number; until: number };
const buckets = new Map<string, Bucket>();
const MAX_KEYS = 10_000;

/** the client's address as the platform reports it (Vercel sets x-forwarded-for / x-real-ip); 'unknown' locally */
export function clientAddress(req: Request): string {
  const first = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return (first || req.headers.get('x-real-ip')?.trim() || 'unknown').slice(0, 64);
}

/** null = go ahead; otherwise the 429 answer to return (in Hebrew, with Retry-After) */
export function rateLimited(req: Request, name: string, limit: number, windowMs: number, now = Date.now()): Response | null {
  const key = `${name}|${clientAddress(req)}`;
  let b = buckets.get(key);
  if (!b || b.until <= now) {
    if (buckets.size >= MAX_KEYS) for (const [k, v] of buckets) if (v.until <= now || buckets.size >= MAX_KEYS) buckets.delete(k);
    b = { n: 0, until: now + windowMs };
    buckets.set(key, b);
  }
  b.n += 1;
  if (b.n <= limit) return null;
  return tooMany(Math.max(1, Math.ceil((b.until - now) / 1000)));
}

const tooMany = (seconds: number) => Response.json({ code: 'rate_limited', message: 'נשלחו יותר מדי בקשות בזמן קצר. נסו שוב בעוד דקה.' },
  { status: 429, headers: { 'Retry-After': String(seconds), 'Cache-Control': 'no-store' } });

/**
 * 2.155.0 — the shared counter: one count for every server instance, in the database (`sf_rate_hit`, migration
 * 20261006003500 — the storefront's counter; service_role only; a fixed window of p_window seconds; old rows are removed
 * nightly by `dp-commerce-cleanup` in supabase/cron-commerce.sql). true = within the limit, false = over it, null = no
 * answer (the function failed, is missing, or the database is not configured) — the caller then keeps the memory limit.
 */
export async function sharedHit(key: string, windowSeconds: number, max: number): Promise<boolean | null> {
  try {
    // a stuck database never holds up a public link: after 1.5 seconds it is "no answer" (the memory limit stands)
    const call = Promise.resolve(adminDb().rpc('sf_rate_hit', { p_key: key.slice(0, 200), p_window: Math.max(1, Math.round(windowSeconds)), p_max: max }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((ok) => { timer = setTimeout(() => ok(null), 1500); });
    const r = await Promise.race([call, late]).finally(() => clearTimeout(timer));
    if (!r) return null;
    const { data, error } = r as { data: unknown; error: unknown };
    return error || typeof data !== 'boolean' ? null : data;
  } catch { return null; }
}

/** the counter's key: `name|<the address, hashed>` — no address is stored as is; at most 200 characters (the function's) */
export function sharedKey(name: string, address: string): string {
  return `${name}|${createHash('sha256').update(address).digest('hex').slice(0, 32)}`.slice(0, 200);
}

/**
 * The public links' limit (2.155.0): first this instance's memory (rateLimited), then the shared count in the database —
 * the same limit, per address and route, for all the instances together. The database not answering = the memory limit
 * alone (it was already counted): never unlimited, and a database hiccup never closes a public link.
 */
export async function sharedRateLimited(req: Request, name: string, limit: number, windowMs: number, now = Date.now()): Promise<Response | null> {
  const local = rateLimited(req, name, limit, windowMs, now);
  if (local) return local;
  const windowSeconds = Math.max(1, Math.round(windowMs / 1000));
  const ok = await sharedHit(sharedKey(name, clientAddress(req)), windowSeconds, limit);
  if (ok !== false) return null;
  return tooMany(windowLeft(windowSeconds, now));
}

/** the seconds until the database's fixed window ends (sf_rate_hit: floor(epoch / window) × window) — for Retry-After */
export const windowLeft = (windowSeconds: number, now = Date.now()) =>
  Math.max(1, windowSeconds - (Math.floor(now / 1000) % Math.max(1, windowSeconds)));

/**
 * A cap on what a whole business receives from its public pages (2.155.0), e.g. `book-biz:<business>` — 60 bookings an
 * hour: true = go ahead. The database not answering = go ahead (the per-address limits still hold).
 */
export async function capAllows(key: string, max: number, windowSeconds: number): Promise<boolean> {
  return (await sharedHit(key, windowSeconds, max)) !== false;
}

/** for tests: forget every count */
export function resetRateLimits() { buckets.clear(); }

/** the limits of the public links, per address per minute */
export const PUBLIC_LIMITS = {
  quoteRead: 60, quoteAnswer: 10, docRead: 60, docPdf: 20, bookRead: 120, bookPost: 10, declarationRead: 60, declarationSign: 10,
  payRead: 60, payStart: 10, payCheck: 30, form101Read: 60, form101File: 30, form101Sign: 10, joinRead: 30, joinUse: 10,
  copyRead: 60, copyFile: 20,
  // 2.154.0: the employee's clock (/api/clock/<token>) — per address, and a whole shift may clock in from the office's one Wi-Fi
  clockRead: 60, clockPunch: 10,
} as const;
/** 2.155.0: what one business receives from its public booking page — per hour, and per phone per day */
export const BUSINESS_CAPS = { bookingsPerHour: 60, bookingsPerPhoneDay: 5, siteLeadsPerHour: 60 } as const;
export const MINUTE = 60_000;
