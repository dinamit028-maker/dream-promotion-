import { NextResponse } from 'next/server';
import { adminDb, userFromRequest } from '@/lib/server/admin';
import { blockedFor, workBusiness } from '@/lib/server/business';
import { failed } from '@/lib/server/fail';
import { MINUTE, rateLimited } from '@/lib/server/rate-limit';
import { isUuid } from '@/features/client-file/photos';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 2.159.0 (migration 20261227009410 — the owner's decision, 26.12.2026: only the business's owner deletes a client).
 *  GET            → { ready }: is client_delete_as in the database (before 9410 the screen deletes as before, with no
 *                   "delete from everyone" box)
 *  POST { id, scrubLedger } → client_delete_as(user, business, lead, scrub): the database checks the owner (role owner + full
 *                   access), takes the name off the staff's records and the calendar when asked, and deletes — in one go
 *                   (nothing half-done). The user is the session's, the business the one the user works in (never sent).
 */
const json = (status: number, body: unknown) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const bad = (message: string, code = 'bad_request', status = 400) => json(status, { code, message });
const W = 'leads-delete';
const missing = (e: { code?: string } | null | undefined) => Boolean(e && (e.code === 'PGRST202' || e.code === '42883'));
const NOT_READY = { code: 'not_ready', message: 'המחיקה דרך השרת עוד לא הופעלה.' } as const;
const DELETE_REFUSALS: Record<string, { status: number; message: string }> = {
  client_not_found: { status: 404, message: 'איש הקשר לא נמצא — רעננו את המסך.' },
  client_has_journal: { status: 409, message: 'יש פקודות יומן על הלקוח/ה — אי אפשר למחוק' },
  client_has_records: { status: 409, message: 'יש ללקוח/ה תיק (הצהרות, תמונות, טיפולים או כרטיסיות) — קודם מוחקים את התיק' },
};
/** no one but the business's owner (also the zero user of the readiness probe) */
const ZERO = '00000000-0000-0000-0000-000000000000';

async function caller(req: Request): Promise<{ res: Response } | { userId: string; business: string }> {
  const userId = await userFromRequest(req);
  if (!userId) return { res: bad('צריך להתחבר מחדש.', 'no_session', 401) };
  const blocked = await blockedFor(userId);
  if (blocked) return { res: json(403, blocked) };
  const business = await workBusiness(userId);
  if (!isUuid(business)) return { res: bad('החשבון לא משויך לעסק.', 'no_business', 403) };
  return { userId, business };
}

export async function GET(req: Request) {
  const limited = rateLimited(req, W, 60, MINUTE);
  if (limited) return limited;
  const c = await caller(req);
  if ('res' in c) return c.res;
  // is the function there? asked as a user who is nobody's owner — refused (42501) before it reads or changes anything
  const { error } = await adminDb().rpc('client_delete_as', { p_user: ZERO, p_business: c.business, p_lead: ZERO, p_scrub: false });
  return json(200, { ready: !missing(error) });
}

export async function POST(req: Request) {
  const limited = rateLimited(req, W, 30, MINUTE);
  if (limited) return limited;
  let b: any;
  try { b = await req.json(); } catch { return bad('בקשה לא תקינה.'); }
  const c = await caller(req);
  if ('res' in c) return c.res;
  if (!isUuid(b?.id)) return bad('איש הקשר לא נמצא — רעננו את המסך.', 'not_found', 404);
  if (b?.scrubLedger != null && typeof b.scrubLedger !== 'boolean') return bad('בקשה לא תקינה.');
  const { data, error } = await adminDb().rpc('client_delete_as', { p_user: c.userId, p_business: c.business, p_lead: b.id, p_scrub: b.scrubLedger === true });
  if (!error) return json(200, { ok: true, result: data ?? null });
  if (missing(error)) return json(404, NOT_READY);
  if (error.code === '42501') return bad('רק בעלי העסק מוחקים לקוח/ה.', 'owner_only', 403);
  const head = String(error.message ?? '').split(':')[0].trim();
  const known = error.code === '22023' ? DELETE_REFUSALS[head] : undefined;
  // a punch card or a recurring plan is not removed by the client file's purge — another message (the hint, with the table and
  // the constraint, never reaches the browser)
  if (known && head === 'client_has_records' && /client_packages|recurring_plans/.test(String((error as { hint?: string }).hint ?? ''))) {
    return bad('יש ללקוח/ה כרטיסייה או חיוב חוזר — אי אפשר למחוק את איש הקשר', head, known.status);
  }
  if (known) return bad(known.message, head, known.status);
  return failed(W, error, head === 'ledger_missing' ? 'ledger_missing' : 'error', 500);
}
