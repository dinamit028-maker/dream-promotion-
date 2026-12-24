/**
 * The super admin's view of one business (admin → "עסקים"). Pure — shared by the server and the screen.
 * Same rule as the database's business_is_active(): status 'active' AND (no paid_until OR today in
 * Israel <= paid_until + grace_days). Dates are calendar dates in Israel, YYYY-MM-DD.
 */
export type BizState = 'active' | 'locked' | 'expired';
export interface BizTerms { status: string; paid_until: string | null; grace_days: number | null }

/** today in Israel, YYYY-MM-DD */
export const todayIL = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(now);

const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10);
};
const daysBetween = (a: string, b: string) => Math.round((+new Date(`${b}T12:00:00Z`) - +new Date(`${a}T12:00:00Z`)) / 864e5);

/** one calendar month later; the 31st becomes the month's last day (31.1 → 28.2 / 29.2) */
export function addMonth(d: string): string {
  const [y, m, day] = d.split('-').map(Number);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); // last day of the next month
  const t = new Date(Date.UTC(y, m, Math.min(day, last), 12));
  return t.toISOString().slice(0, 10);
}

/**
 * "הארך חודש": a month from the later of today and the current paid_until — an expired business
 * opens at once (a month from today), a paid one keeps its remaining days. No limit (null) stays null.
 */
export function extendMonth(paidUntil: string | null, now = new Date()): string | null {
  if (!paidUntil) return null;
  const today = todayIL(now);
  return addMonth(paidUntil >= today ? paidUntil : today);
}

export interface BizView {
  state: BizState;
  /** last day it is open (paid_until + grace days), null = no limit */
  lastDay: string | null;
  /** days until lastDay (0 = today is the last day), null = no limit */
  daysLeft: number | null;
  /** active and ending within 7 days */
  endingSoon: boolean;
}

export function bizView(b: BizTerms, now = new Date()): BizView {
  const today = todayIL(now);
  const lastDay = b.paid_until ? addDays(b.paid_until, Math.max(0, b.grace_days ?? 0)) : null;
  const daysLeft = lastDay ? daysBetween(today, lastDay) : null;
  const state: BizState = b.status !== 'active' ? 'locked' : daysLeft != null && daysLeft < 0 ? 'expired' : 'active';
  return { state, lastDay, daysLeft, endingSoon: state === 'active' && daysLeft != null && daysLeft <= 7 };
}

export const STATE_HE: Record<BizState, string> = { active: 'פעיל', locked: 'נעול', expired: 'פג תוקף' };

/** a URL-safe id for a new business (latin letters, digits, dashes — same check as the database) */
export const validSlug = (s: string) => /^[a-z0-9][a-z0-9-]{1,40}$/.test(s);

/** 2.155.0: the rule, as the screens say it before the password is typed (AuthForm, JoinScreen) */
export const PASSWORD_RULE_HE = '8 תווים לפחות, אותיות וגם מספרים';

/** 2.109 (2.155.0: every password anyone sets — sign-up, reset, invite, super admin): long enough, and not only one kind of character */
export function passwordProblem(p: string): string | null {
  if (p.length < 8) return 'סיסמה של 8 תווים לפחות.';
  if (p.length > 72) return 'סיסמה של עד 72 תווים.';
  // 2.155.0: at least one letter of any script (Hebrew too) and at least one digit — not only "not one kind of character"
  if (!/\p{L}/u.test(p) || !/\d/.test(p)) return 'סיסמה עם אותיות וגם מספרים.';
  return null;
}

/**
 * 2.155.0: the sign-in service refused a password as known from leaks / too weak (Supabase: "Password is known to be weak
 * and easy to guess…", "pwned", or below its own length rule) — the Hebrew to show; null = some other error. One wording
 * for the sign-up form, the invite (JoinScreen) and the super admin's passwords.
 */
export function weakPasswordError(message: string | null | undefined): string | null {
  const m = String(message ?? '').toLowerCase();
  if (!m.includes('password')) return null;
  if (m.includes('weak') || m.includes('pwned') || m.includes('leak') || m.includes('guess')) return 'הסיסמה הזו מופיעה ברשימות של סיסמאות שדלפו. בחרו סיסמה אחרת.';
  if (m.includes('at least') || m.includes('characters') || m.includes('should contain') || m.includes('length')) return `הסיסמה צריכה להיות ${PASSWORD_RULE_HE}.`;
  return null;
}

/**
 * 2.112.3: an email typed on a phone — without the invisible marks a Hebrew keyboard adds (right-to-left marks, zero-width
 * characters, a no-break space) and without spaces; the sign-in server refuses such an address as "invalid format".
 */
export const cleanEmail = (v: unknown) =>
  String(v ?? '').replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u00a0\s]/g, '').toLowerCase();
export const emailOk = (e: string) => /^[^@]+@[^@]+\.[^@]+$/.test(e) && e.length <= 200;
