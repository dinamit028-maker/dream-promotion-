import { adminDb } from '@/lib/server/admin';
import { financeCaller } from '@/lib/server/finance';
import { paymentSealReady, sealPaymentKeys } from '@/lib/server/payment-seal';
import { MINUTE, rateLimited } from '@/lib/server/rate-limit';
import { checkTerminal, keyHint } from '@/features/store/checkout';
import { checkTerminalLink } from '@/lib/server/paylinks';
import type { PaylinkTerminal } from '@/features/finance/paylinks';

export const runtime = 'nodejs';

/**
 * The store's payment terminal (Dream Commerce stage 3–4): PayPlus. A live terminal only while the platform's switch is on
 * (commerce_live, migration 3600 — off until the owner's separate approval); otherwise its TEST environment.
 *   GET                       → connected or not, the provider, test / live, the last 4 characters of the API key
 *   POST {action: 'connect'}  → the keys are checked, sealed (PAYMENT_SEAL_KEY) and kept for the business worked in now;
 *                               they are never sent back to any browser
 *   POST {action: 'disconnect'} → selling on the site is switched off first, then the terminal is removed
 *   POST {action: 'check'}    → "בדיקת חיבור" (migration 4300): the storefront's server makes a page of ₪1 with these keys;
 *                               accepted → verified (a payment link is sent only on a verified terminal; new keys: again)
 * Money: financeCaller — a member who may write (not a cashier, not a viewer, not a locked business); the business is the
 * server's, never the browser's.
 * 2.128 (migration 20261214007700) — {env: 'live'}: the store's OWN production terminal (payment_accounts_live), beside the test one
 * (payment_accounts — unchanged, and payment links keep using it only):
 *   connect     the business's owner only (role owner, access full — never a super admin who is not the owner), and only for a
 *               store on the platform's allow-list (store_live_granted); sealed at once
 *   check       "בדיקת חיבור" on PayPlus's production address (the storefront's server marks it verified)
 *   disconnect  the owner only; store_live_disconnect_server — one transaction: real selling back to test, the row goes only when no real order
 *               on it can still be paid (24 hours)
 * The keys are never written to a log, never sent back (only "connected" and 4 characters), never put in an address.
 */
const json = (status: number, body: unknown) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const bad = (message: string, code = 'bad_request', status = 400) => json(status, { code, message });

type Db = ReturnType<typeof adminDb>;
const MIGRATION_7700 = 'צריך קודם להריץ את מיגרציה 20261214007700_external_invoices_live_store.sql.';
const missing = (e: { code?: string; message?: string } | null) => Boolean(e && /PGRST20[2-5]|42883|42P01|42703|does not exist|schema cache|Could not find/i.test(`${e.code ?? ''} ${e.message ?? ''}`));

/** the business's store is on the platform's allow-list — null: the migration is not in the database (or there is no store) */
async function liveGranted(db: Db, businessId: string): Promise<boolean | null> {
  const { data: st } = await db.from('stores').select('id').eq('business_id', businessId).limit(1);
  const store = Array.isArray(st) ? st[0]?.id : null;
  if (!store) return null;
  const r = await db.rpc('store_live_granted', { p_store: store });
  return r.error || typeof r.data !== 'boolean' ? null : r.data;
}
/** the production terminal as the screen may see it (never sealed) — undefined before the migration */
async function liveInfo(db: Db, businessId: string): Promise<PaylinkTerminal['live']> {
  if ((await liveGranted(db, businessId)) === null) return undefined;
  const { data, error } = await db.from('payment_accounts_live').select('hint, connected_at, verified_at').eq('business_id', businessId).maybeSingle();
  if (error) return undefined;
  const r = data as { hint?: string; connected_at?: string; verified_at?: string | null } | null;
  return { connected: Boolean(r), hint: r?.hint ?? '', connectedAt: r?.connected_at ?? null, verifiedAt: r?.verified_at ?? null };
}
/** the business's owner: role owner with full access, a member (a super admin with open finance access is not the owner) */
async function isOwner(db: Db, businessId: string, userId: string): Promise<boolean> {
  const { data } = await db.from('business_members').select('role, access').eq('business_id', businessId).eq('user_id', userId).maybeSingle();
  const m = data as { role?: string; access?: string } | null;
  return m?.role === 'owner' && (m.access ?? 'full') === 'full';
}

async function info(businessId: string): Promise<PaylinkTerminal> {
  // verified_at comes with migration 4300 — before it, the terminal reads as it did (and links are not offered)
  let res = await adminDb().from('payment_accounts').select('provider, mode, hint, connected_at, verified_at').eq('business_id', businessId).maybeSingle();
  const before4300 = Boolean(res.error && /verified_at|column|schema cache/i.test(res.error.message));
  if (before4300) res = await adminDb().from('payment_accounts').select('provider, mode, hint, connected_at').eq('business_id', businessId).maybeSingle() as typeof res;
  const r = res.data as { provider: 'payplus' | 'mock'; mode: 'test' | 'live'; hint: string; connected_at: string; verified_at?: string | null } | null;
  const [live, links] = await Promise.all([adminDb().rpc('commerce_live'), adminDb().rpc('payment_links_live')]);
  const prod = await liveInfo(adminDb(), businessId);
  return { connected: Boolean(r), provider: r?.provider ?? null, mode: r?.mode ?? null, hint: r?.hint ?? '', connectedAt: r?.connected_at ?? null, ready: paymentSealReady(),
    // before migration 4300 there is nothing to check (verifiedAt left out: the screen offers no "בדיקת חיבור")
    liveOpen: live.data === true, ...(before4300 ? {} : { verifiedAt: r?.verified_at ?? null }), linksLive: links.data === true,
    // 2.128: the store's own production terminal — only once migration 7700 is in the database
    ...(prod ? { live: prod } : {}) };
}

/** 2.128: the store's own production terminal (payment_accounts_live) — connect / check / disconnect */
async function liveAction(db: Db, c: { businessId: string; userId: string }, body: any): Promise<Response> {
  if (body?.action === 'connect') {
    if (!paymentSealReady()) return bad('השרת עוד לא מוכן לשמור מפתחות סליקה (חסר PAYMENT_SEAL_KEY ב-Vercel).', 'not_configured', 503);
    if (!(await isOwner(db, c.businessId, c.userId))) return bad('רק הבעלים של העסק (בעלות מלאה) מחברים מסוף אמיתי.', 'store_owner_only', 403);
    const t = checkTerminal({ apiKey: String(body.apiKey ?? ''), secretKey: String(body.secretKey ?? ''), pageUid: String(body.pageUid ?? '') });
    if (!t.ok) return bad(t.error);
    const { data: hasStore } = await db.from('stores').select('id').eq('business_id', c.businessId).limit(1);
    if (!Array.isArray(hasStore) || !hasStore.length) return bad('לעסק עוד אין חנות — קודם פותחים חנות, ואז מחברים מסוף.', 'store_missing', 409);
    const granted = await liveGranted(db, c.businessId);
    if (granted === null) return bad(MIGRATION_7700, 'not_ready', 503);
    // only a store on the platform's allow-list (commerce_live_stores — the platform's owner, in the SQL Editor)
    if (!granted) {
      return bad('מכירה אמיתית לחנות הזו עוד לא נפתחה על ידי מפעיל המערכת — אפשר לחבר רק את סביבת הבדיקה.', 'live_not_granted', 403);
    }
    // a new row or new keys start unverified (the database's b_payment_accounts_live_unverify) — "בדיקת חיבור" again
    const { error } = await db.from('payment_accounts_live').upsert({
      business_id: c.businessId, provider: 'payplus', sealed: sealPaymentKeys(t.keys), page_uid: t.pageUid, hint: keyHint(t.keys.api_key),
      connected_at: new Date().toISOString(), updated_by: c.userId,
    }, { onConflict: 'business_id' });
    if (error) return bad(missing(error) ? MIGRATION_7700 : 'המסוף האמיתי לא נשמר — נסו שוב.', 'save_failed', 500);
    return json(200, await info(c.businessId));
  }
  if (body?.action === 'check') {
    const { data: t, error } = await db.from('payment_accounts_live').select('business_id').eq('business_id', c.businessId).maybeSingle();
    if (error) return bad(missing(error) ? MIGRATION_7700 : 'הבדיקה לא הצליחה — נסו שוב.', 'check_failed', missing(error) ? 503 : 500);
    if (!t) return bad('לא מחובר מסוף אמיתי.', 'no_terminal', 404);
    const r = await checkTerminalLink(c.businessId, 'live');
    if (!r.ok) return bad(r.message, 'check_failed', 502);
    return json(200, await info(c.businessId));
  }
  if (body?.action === 'disconnect') {
    // the owner's decision (12.12.2026): only the business's owner switches real selling off / removes the production terminal
    if (!(await isOwner(db, c.businessId, c.userId))) return bad('רק הבעלים של העסק (בעלות מלאה) מסירים את המסוף האמיתי.', 'store_owner_only', 403);
    // one transaction in the database (store_live_disconnect_server): real selling back to test, then — only when no real order
    // made on this terminal can still be paid (pending in time, or a payment page that may still be paid, 24 hours) — the row goes
    const r = await db.rpc('store_live_disconnect_server', { p_business: c.businessId, p_user: c.userId });
    if (r.error) return bad(missing(r.error) ? MIGRATION_7700 : 'המסוף האמיתי לא הוסר — נסו שוב.', 'save_failed', missing(r.error) ? 503 : 500);
    const d = (r.data ?? {}) as { removed?: boolean; waiting?: number; orders?: number[] };
    if (!d.removed && Number(d.waiting ?? 0) > 0) {
      const list = (d.orders ?? []).slice(0, 5).map((n) => `#${n}`).join(', ');
      return bad(`המכירה האמיתית כובתה, אבל יש הזמנות אמיתיות שעוד יכולות להיות משולמות${list ? ` (${list})` : ''}. אפשר להסיר את המסוף אחרי שהן נסגרות (עד 24 שעות).`, 'live_pending_orders', 409);
    }
    return json(200, await info(c.businessId));
  }
  return bad('פעולה לא מוכרת.');
}

export async function GET(req: Request) {
  const c = await financeCaller(req);
  if (!c.ok) return json(c.status, c.body);
  return json(200, await info(c.businessId));
}

export async function POST(req: Request) {
  const limited = rateLimited(req, 'store-payments', 10, MINUTE);
  if (limited) return limited;
  const c = await financeCaller(req, { write: true });
  if (!c.ok) return json(c.status, c.body);
  let body: any;
  try { body = await req.json(); } catch { return bad('בקשה לא תקינה.'); }
  const db = adminDb();
  if (body?.env === 'live') return liveAction(db, c, body);

  if (body?.action === 'connect') {
    if (!paymentSealReady()) return bad('השרת עוד לא מוכן לשמור מפתחות סליקה (חסר PAYMENT_SEAL_KEY ב-Vercel).', 'not_configured', 503);
    const t = checkTerminal({ apiKey: String(body.apiKey ?? ''), secretKey: String(body.secretKey ?? ''), pageUid: String(body.pageUid ?? '') });
    if (!t.ok) return bad(t.error);
    let mode: 'test' | 'live' = 'test';
    if (body.mode === 'live') {
      const live = await db.rpc('commerce_live');
      if (live.data !== true) return bad('מכירה אמיתית עוד סגורה במערכת — אפשר לחבר רק את סביבת הבדיקה.', 'live_closed', 403);
      mode = 'live';
    }
    const { error } = await db.from('payment_accounts').upsert({
      business_id: c.businessId, provider: 'payplus', mode, sealed: sealPaymentKeys(t.keys), page_uid: t.pageUid,
      hint: keyHint(t.keys.api_key), connected_at: new Date().toISOString(), updated_by: c.userId,
    }, { onConflict: 'business_id' });
    if (error) return bad(/does not exist|schema cache/i.test(error.message) ? 'צריך קודם להריץ את מיגרציה 20261006003500_commerce_checkout.sql.' : 'המסוף לא נשמר — נסו שוב.', 'save_failed', 500);
    return json(200, await info(c.businessId));
  }

  if (body?.action === 'check') {
    const { data: t } = await db.from('payment_accounts').select('business_id').eq('business_id', c.businessId).maybeSingle();
    if (!t) return bad('לא מחובר מסוף.', 'no_terminal', 404);
    const r = await checkTerminalLink(c.businessId);
    if (!r.ok) return bad(r.message, 'check_failed', 502);
    return json(200, await info(c.businessId));
  }

  if (body?.action === 'disconnect') {
    const off = await db.from('stores').update({ checkout_enabled: false }).eq('business_id', c.businessId);
    if (off.error) return bad('לא הצלחנו לכבות את המכירה באתר — נסו שוב.', 'save_failed', 500);
    const { error } = await db.from('payment_accounts').delete().eq('business_id', c.businessId);
    if (error) return bad('המסוף לא הוסר — נסו שוב.', 'save_failed', 500);
    return json(200, await info(c.businessId));
  }
  return bad('פעולה לא מוכרת.');
}
