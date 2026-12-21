/**
 * 2.145: "החשבון שלי" — a shopper sees the orders of their email on this store, after a 6-digit code sent to that email. No
 * password and no profile. The code and the session token are never stored as they are: only their sha256 (with the store and
 * the email in the code's hash). A session lives in an httpOnly cookie of this host only. The database decides everything
 * else (sf_account_*): who is sent a code (only an email that has orders here, and not too often — the answer is the same
 * either way, so the form does not tell whether an email bought here), how many tries, when it expires.
 */
import { createHash, randomBytes, randomInt } from 'node:crypto';

export const ACCOUNT_COOKIE = 'sf_acct';
export const ACCOUNT_DAYS = 30;
export const CODE_RE = /^\d{6}$/;
const EMAIL_RE = /^[^\s@<>"'\\]+@[^\s@<>"'\\]+\.[^\s@<>"'\\]{2,}$/;

/** the email as one key: trimmed, lower case; null when it is not an address */
export function normEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const e = raw.normalize('NFC').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().toLowerCase();
  return e.length <= 254 && EMAIL_RE.test(e) ? e : null;
}

export const newCode = (): string => String(randomInt(0, 1_000_000)).padStart(6, '0');
export const codeHash = (store: string, email: string, code: string) =>
  createHash('sha256').update(`acct-code:${store}:${email}:${code}`).digest('hex');

export const newSession = (): string => randomBytes(32).toString('base64url');
export const isSession = (t: unknown): t is string => typeof t === 'string' && /^[A-Za-z0-9_-]{43}$/.test(t);
export const sessionHash = (token: string) => createHash('sha256').update(`acct-session:${token}`).digest('hex');

export interface AccountOrder { id: string; number: number; created_at: string; status: string; total: number; currency: string; is_test: boolean; items: number }

/** the database's answer → the orders (anything malformed left out) */
export function cleanOrders(raw: unknown): AccountOrder[] {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { orders?: unknown }).orders) ? (raw as { orders: unknown[] }).orders : [];
  const out: AccountOrder[] = [];
  for (const x of list) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    if (typeof o.id !== 'string' || !Number.isFinite(Number(o.number)) || typeof o.created_at !== 'string') continue;
    out.push({
      id: o.id, number: Number(o.number), created_at: o.created_at, status: String(o.status ?? ''),
      total: Number(o.total ?? 0), currency: String(o.currency ?? 'ILS'), is_test: o.is_test === true, items: Number(o.items ?? 0),
    });
  }
  return out;
}
