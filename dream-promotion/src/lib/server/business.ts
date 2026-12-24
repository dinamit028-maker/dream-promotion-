import { adminDb } from './admin';
import { requestToken, superAdminSessionOk } from './mfa';

/**
 * Multi-business access on the server (the service role bypasses RLS, so every route checks here).
 * Mirrors the SQL functions of stage 4: a super admin may use any business, locked or not; a member
 * only an active one (status 'active' and, when paid_until is set, today <= paid_until + grace_days).
 */
export interface BusinessRow { id: string; status: string; paid_until: string | null; grace_days: number | null }

/** today in Israel, YYYY-MM-DD — payment dates are calendar dates in Israel */
const todayIL = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(now);

export function businessIsActive(b: Pick<BusinessRow, 'status' | 'paid_until' | 'grace_days'>, now = new Date()) {
  if (b.status !== 'active') return false;
  if (!b.paid_until) return true;
  const last = new Date(`${b.paid_until}T12:00:00Z`);
  last.setUTCDate(last.getUTCDate() + Math.max(0, b.grace_days ?? 0));
  return todayIL(now) <= last.toISOString().slice(0, 10);
}

/** Is this ACCOUNT a super admin (profiles.is_super_admin)? — the account's standing, not the session: for questions about
 *  another person ("never invite a super admin"). Every permission check uses isSuperAdmin. */
export async function superAdminFlag(userId: string): Promise<boolean> {
  const { data } = await adminDb().from('profiles').select('is_super_admin').eq('id', userId).maybeSingle();
  return Boolean(data?.is_super_admin);
}

/**
 * May this user act as the super admin in this request?
 * 2.156.0 (two-step sign-in, the database's is_super_admin() rule): the flag, and — when the request is the person's own
 * session — no verified MFA factor, or a session that entered the code (aal2). An aal1 session of a super admin with a
 * factor is an ordinary member here, as in the database. `token` = the request's bearer token; omitted → read from the
 * request being served (next/headers). See lib/server/mfa.ts.
 */
export async function isSuperAdmin(userId: string, token?: string | null): Promise<boolean> {
  if (!(await superAdminFlag(userId))) return false;
  return superAdminSessionOk(userId, token === undefined ? await requestToken() : token);
}

export async function canUseBusiness(userId: string, businessId: string | null): Promise<boolean> {
  if (await isSuperAdmin(userId)) return true;
  if (!businessId) return false;
  const db = adminDb();
  const [{ data: m }, { data: b }] = await Promise.all([
    db.from('business_members').select('role').eq('business_id', businessId).eq('user_id', userId).maybeSingle(),
    db.from('businesses').select('status, paid_until, grace_days').eq('id', businessId).maybeSingle(),
  ]);
  return Boolean(m && b && businessIsActive(b));
}

/** Public pages (booking, a shared document, the employee clock) answer "השירות אינו זמין" for a locked business. */
export const UNAVAILABLE = { code: 'unavailable', message: 'השירות אינו זמין' } as const;

/** Is the business behind a public page open? business_id is NOT NULL on every business table since stage 2. */
export async function businessOpen(businessId: string | null | undefined): Promise<boolean> {
  if (!businessId) return true; // rows from before stage 2 (tests only — the column is required in the database)
  const { data } = await adminDb().from('businesses').select('status, paid_until, grace_days').eq('id', businessId).maybeSingle();
  return Boolean(data && businessIsActive(data as BusinessRow));
}

/** Server calls that cost money or publish (AI, rendering, posting) answer this for a locked business. */
export const LOCKED = { code: 'business_locked', message: 'העסק נעול. כדי לחדש את השירות פנו למנהל המערכת.' } as const;
/** Scheduled posts of a locked business are cancelled with this reason (they do not come back by themselves). */
export const LOCKED_REASON = 'העסק נעול';

/** Is this user shut out by a lock? The super admin never is; anyone else needs an active business. */
export async function userLocked(userId: string): Promise<boolean> {
  if (await isSuperAdmin(userId)) return false;
  const biz = await businessOf(userId);
  if (!biz) return true; // no business = nothing to spend for
  return !(await businessOpen(biz));
}

/** The business a signed-in user's request works in, or a uuid that matches nothing (no business = no rows). */
export const NO_BUSINESS = '00000000-0000-0000-0000-000000000000';
export async function workBusiness(userId: string): Promise<string> {
  return (await businessOf(userId)) ?? NO_BUSINESS;
}

/** the business this user is working in now (their choice, else their first membership) */
export async function businessOf(userId: string): Promise<string | null> {
  return (await businessLookup(userId)).business;
}

/**
 * businessOf, telling "no business" apart from "the lookup failed" (2.157.0 — the AI cap must not be skipped because the
 * database did not answer): { business: null, error: false } — the person has no business; error: true — unknown (refuse).
 */
export async function businessLookup(userId: string): Promise<{ business: string | null; error: boolean }> {
  const db = adminDb();
  const { data, error: rpcErr } = await db.rpc('business_for_user', { uid: userId });
  if (rpcErr) { console.error('[business] business_for_user failed', (rpcErr as { code?: string }).code ?? ''); return { business: null, error: true }; }
  const biz = (data as string | null) ?? null;
  if (!biz) return { business: null, error: false };
  // 2.156.0: business_for_user trusts profiles.is_super_admin and answers current_business_id even where the person is not a
  // member — that is taken only from a super admin who passes the two-step rule (isSuperAdmin). A flagged person who does
  // not (aal1 with a verified factor) works in a business of their own, as anyone else (whom the function answers only so)
  if (!(await superAdminFlag(userId)) || await isSuperAdmin(userId)) return { business: biz, error: false };
  const { data: row, error } = await db.from('business_members').select('business_id').eq('business_id', biz).eq('user_id', userId).maybeSingle();
  if (error) { console.error('[business] businessOf membership failed', (error as { code?: string }).code ?? ''); return { business: null, error: true }; }
  if (row) return { business: biz, error: false };
  const { data: first, error: e2 } = await db.from('business_members').select('business_id').eq('user_id', userId).limit(1);
  if (e2) return { business: null, error: true };
  return { business: ((first ?? []) as { business_id?: string }[])[0]?.business_id ?? null, error: false };
}

/**
 * Register-only members ("קופאי/ת", business_members.access = 'register') sell in the register and nothing
 * else: no AI, publishing, rendering or Meta. The database enforces the same (migration 20261004003000).
 * Calendar members ("יומן ולידים", access = 'calendar', 2.109) work in the appointments calendar and the leads only — every
 * refusal of a cashier is theirs too, as in the database (migration 20261028006000: my_access() answers 'register' for them).
 */
export const REGISTER_ONLY = { code: 'register_only', message: 'ההרשאה שלך היא לקופה בלבד.' } as const;
export const CALENDAR_ONLY = { code: 'calendar_only', message: 'ההרשאה שלך היא ליומן וללידים בלבד.' } as const;
/** 2.113 (migration 6400): "יומן בלבד" — the calendar only: no clients' screen, no card, no messages (never CALENDAR_ONLY's openings) */
export const AGENDA_ONLY = { code: 'agenda_only', message: 'ההרשאה שלך היא ליומן בלבד.' } as const;
export type Access = 'full' | 'register' | 'calendar' | 'agenda';
export const accessOf = (v: unknown): Access => (v === 'register' || v === 'calendar' || v === 'agenda' ? v : 'full');
/** the refusal for a member who is not 'full' */
export const limitedRefusal = (a: Access) => (a === 'calendar' ? CALENDAR_ONLY : a === 'agenda' ? AGENDA_ONLY : REGISTER_ONLY);

/** Postgres "undefined column": a database from before the migration that added the column (the legacy path) */
export const missingColumn = (e: { code?: string } | null | undefined) => e?.code === '42703';

/**
 * the access of a member in a business; the super admin, and rows from before 2.50, are 'full'.
 * 2.154.0: fails CLOSED — any database error but a missing column (42703, before the migration: nobody is register-only yet)
 * answers 'register', the narrowest access (every check that wants 'full' refuses it).
 */
export async function memberAccess(userId: string, businessId: string | null): Promise<Access> {
  return (await memberAccessRead(userId, businessId)) ?? 'register';
}
/** 2.154.0: the same, but null when the database failed — for a screen that would rather keep what it had than shrink */
export async function memberAccessRead(userId: string, businessId: string | null): Promise<Access | null> {
  if (!businessId || await isSuperAdmin(userId)) return 'full';
  const { data, error } = await adminDb().from('business_members').select('access').eq('business_id', businessId).eq('user_id', userId).maybeSingle();
  if (error) {
    if (missingColumn(error)) return 'full';
    console.error('[business] memberAccess failed', (error as { code?: string }).code ?? '');
    return null;
  }
  // 2.156.0: no row of a flagged super admin who did not pass the two-step rule (aal1 with a verified factor) — the
  // narrowest access, never the legacy "no row = full" (business_for_user answers anyone else's memberships only)
  if (!data && await superAdminFlag(userId)) return 'register';
  return accessOf((data as { access?: string } | null)?.access);
}
/** a cashier or a calendar member — everything a cashier may not do (the name is from before 2.109) */
export async function registerOnly(userId: string): Promise<boolean> {
  return (await memberAccess(userId, await businessOf(userId))) !== 'full';
}

/**
 * A member with role 'viewer' reads and never writes (the database enforces the same — migration 20261005003200).
 * The app creates no viewers today; the rule is here so that one added later can not spend, publish or issue.
 */
export const VIEW_ONLY = { code: 'view_only', message: 'הרשאת צפייה בלבד — אפשר לראות, לא לשנות או לפרסם.' } as const;
export type Role = 'owner' | 'editor' | 'viewer';
/**
 * the role of a member in a business; the super admin, and a missing row, count as 'owner' (the other checks refuse them) —
 * 2.156.0: but a missing row of a flagged super admin who did not pass the two-step rule is 'viewer'.
 * 2.154.0: a database error (but a missing column, 42703) fails CLOSED — 'viewer', which writes nothing.
 */
export async function memberRole(userId: string, businessId: string | null): Promise<Role> {
  if (!businessId || await isSuperAdmin(userId)) return 'owner';
  const { data, error } = await adminDb().from('business_members').select('role').eq('business_id', businessId).eq('user_id', userId).maybeSingle();
  if (error) {
    if (missingColumn(error)) return 'owner';
    console.error('[business] memberRole failed', (error as { code?: string }).code ?? '');
    return 'viewer';
  }
  if (!data && await superAdminFlag(userId)) return 'viewer';   // 2.156.0: as memberAccessRead — writes nothing
  const r = (data as { role?: string } | null)?.role;
  return r === 'viewer' ? 'viewer' : r === 'editor' ? 'editor' : 'owner';
}

/** one check for routes that spend or publish: a locked business, a cashier, a calendar member or a viewer → the refusal to send */
export async function blockedFor(userId: string): Promise<typeof LOCKED | typeof REGISTER_ONLY | typeof CALENDAR_ONLY | typeof AGENDA_ONLY | typeof VIEW_ONLY | null> {
  if (await userLocked(userId)) return LOCKED;
  const access = await memberAccess(userId, await businessOf(userId));
  if (access !== 'full') return limitedRefusal(access);
  if ((await memberRole(userId, await businessOf(userId))) === 'viewer') return VIEW_ONLY;
  return null;
}

/**
 * 2.154.0: the gate of routes that only READ (a viewer may read): a locked business, a cashier, a calendar or agenda member
 * → the refusal to send. Routes that change, spend or publish use blockedFor (which refuses a viewer too).
 */
export async function readBlockedFor(userId: string): Promise<typeof LOCKED | typeof REGISTER_ONLY | typeof CALENDAR_ONLY | typeof AGENDA_ONLY | null> {
  if (await userLocked(userId)) return LOCKED;
  const access = await memberAccess(userId, await businessOf(userId));
  return access !== 'full' ? limitedRefusal(access) : null;
}

/** who gets the business's notifications (a sale, low stock): its full-access members */
export async function businessManagers(businessId: string): Promise<string[]> {
  const db = adminDb();
  const { data, error } = await db.from('business_members').select('user_id, access').eq('business_id', businessId);
  if (error) { // before the migration: the owners
    const { data: owners } = await db.from('business_members').select('user_id').eq('business_id', businessId).eq('role', 'owner');
    return (owners ?? []).map((r: any) => r.user_id);
  }
  return ((data ?? []) as { user_id: string; access?: string }[]).filter((r) => accessOf(r.access) === 'full').map((r) => r.user_id);
}
