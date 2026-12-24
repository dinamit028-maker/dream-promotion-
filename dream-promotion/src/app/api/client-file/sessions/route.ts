import { adminDb } from '@/lib/server/admin';
import { MINUTE, rateLimited } from '@/lib/server/rate-limit';
import { clientFileCaller, leadOpenTo, notInstalled, NOT_READY } from '@/lib/server/client-file';
import { isUuid } from '@/features/client-file/photos';
import { MAX_SESSION_NOTES, SESSION_COLUMNS } from '@/features/client-file/sessions';
import { packageError } from '@/features/finance/packages';

export const runtime = 'nodejs';

/**
 * 2.156.0 — "טיפולים שבוצעו" of the client card, on the server. Migration 20261224009100 takes the browser's privileges on
 * client_treatments / client_sessions away, so the card reads and writes here (the same rule as the photos and declarations:
 * clientFileCaller — the owner and the practitioners the owner marked, in the business worked in NOW; "יומן בלבד" — a client
 * in the calendar only, leadOpenTo):
 *   GET  ?lead=<id>                  → { treatments, sessions } — the opening is written in the log FIRST
 *                                       (client_file_log_lead; before 9100: the same row, written here)
 *   POST { action: 'add', leadId, treatmentId, at, notes, packageId, id }  → client_session_add_as (the id is fixed on the
 *        device: a retry is the same session) → { id, packageId }
 *   POST { action: 'cancel', sessionId, reason }                          → client_session_cancel_as → { ok }
 * Before 9100 the two _as functions do not exist: 409 { code: 'legacy' } — the card then writes as before (its own session).
 */
const json = (status: number, body: unknown) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const bad = (message: string, code = 'bad_request', status = 400) => json(status, { code, message });
const TREATMENT_COLUMNS = 'id, lead_id, title, area, started_at, status, treatment_type_id';
const LEGACY = { code: 'legacy', message: 'migration 20261224009100 is not in the database yet' } as const;
const NOT_ALLOWED = 'אין הרשאה לשנות את תיק הלקוח הזה.';
/** a function that is not in the database yet (before 9100) */
const missingFn = (e: { code?: string } | null | undefined) => Boolean(e && (e.code === 'PGRST202' || e.code === '42883'));
const refused = (e: { code?: string } | null | undefined) => e?.code === '42501';

export async function GET(req: Request) {
  const limited = rateLimited(req, 'client-sessions', 240, MINUTE);
  if (limited) return limited;
  const caller = await clientFileCaller(req);
  if (!caller.ok) return json(caller.status, caller.body);
  const { userId, business } = caller;
  const db = adminDb();
  const asked = new URL(req.url).searchParams.get('lead');
  if (!isUuid(asked)) return bad('הלקוח לא נמצא בעסק הזה.', 'not_found', 404);
  const { data: row } = await db.from('leads').select('id').eq('id', asked).eq('business_id', business).maybeSingle();
  const lead = (row as { id: string } | null)?.id ?? null;
  if (!lead || !(await leadOpenTo(caller, lead))) return bad('הלקוח לא נמצא בעסק הזה.', 'not_found', 404);

  // the view is logged before anything is read — no log, no data
  const log = await db.rpc('client_file_log_lead', { p_user: userId, p_business: business, p_lead: lead });
  if (missingFn(log.error)) {
    const { error } = await db.from('client_file_views')
      .insert({ business_id: business, user_id: userId, lead_id: lead, object: 'client_file', object_id: lead, action: 'view' });
    if (notInstalled(error)) return json(404, NOT_READY);
    if (error) { console.error('[client-sessions] view log failed', error.code ?? ''); return bad('לא הצלחנו לטעון את התיק — נסו שוב.', 'load_failed', 500); }
  } else if (refused(log.error)) {
    return json(403, { code: 'no_access', message: 'תיק הלקוח פתוח רק לבעלי העסק ולמטפלים שהבעלים סימן.' });
  } else if (log.error) {
    console.error('[client-sessions] view log failed', log.error.code ?? '');
    return bad('לא הצלחנו לטעון את התיק — נסו שוב.', 'load_failed', 500);
  }

  const [t, s] = await Promise.all([
    db.from('client_treatments').select(TREATMENT_COLUMNS).eq('business_id', business).eq('lead_id', lead).order('started_at', { ascending: false }),
    db.from('client_sessions').select(SESSION_COLUMNS).eq('business_id', business).eq('lead_id', lead).order('at', { ascending: false }).limit(300),
  ]);
  const err = t.error ?? s.error;
  if (notInstalled(err) || (err && (err as { code?: string }).code === '42703')) return json(404, NOT_READY);
  if (err) return bad('לא הצלחנו לטעון את התיק — נסו שוב.', 'load_failed', 500);
  return json(200, { treatments: t.data ?? [], sessions: s.data ?? [] });
}

export async function POST(req: Request) {
  const limited = rateLimited(req, 'client-sessions', 240, MINUTE);
  if (limited) return limited;
  let body: any;
  try { body = await req.json(); } catch { return bad('בקשה לא תקינה.'); }
  const action = String(body?.action ?? '');
  if (action !== 'add' && action !== 'cancel') return bad('פעולה לא מוכרת.');
  const caller = await clientFileCaller(req, { write: true });
  if (!caller.ok) return json(caller.status, caller.body);
  const { userId, business } = caller;
  const db = adminDb();
  const openLead = async (id: unknown) => {
    if (!isUuid(id)) return null;
    const { data } = await db.from('leads').select('id').eq('id', id).eq('business_id', business).maybeSingle();
    const found = (data as { id: string } | null)?.id ?? null;
    return found && (await leadOpenTo(caller, found)) ? found : null;
  };

  if (action === 'add') {
    const lead = await openLead(body.leadId);
    if (!lead) return bad('הלקוח לא נמצא בעסק הזה.', 'not_found', 404);
    if (!isUuid(body.treatmentId)) return bad('הטיפול לא שייך ללקוח/ה הזה/ו.');
    const id = isUuid(body.id) ? body.id : null;
    const pkg = isUuid(body.packageId) ? body.packageId : null;
    const at = typeof body.at === 'string' && !Number.isNaN(Date.parse(body.at)) ? new Date(body.at).toISOString() : null;
    const { data, error } = await db.rpc('client_session_add_as', {
      p_user: userId, p_business: business, p_lead: lead, p_treatment: body.treatmentId, p_at: at,
      p_notes: String(body.notes ?? '').trim().slice(0, MAX_SESSION_NOTES), p_package: pkg, p_id: id,
    });
    if (missingFn(error)) return json(409, LEGACY);
    if (refused(error)) return bad(NOT_ALLOWED, 'not_allowed', 403);
    // a press that raced another one of the same dialog: the session with this id is already saved
    const raced = error && id && /client_sessions_pkey/.test(`${error.message} ${(error as { details?: string }).details ?? ''}`);
    if (error && !raced) return bad(packageError(error), 'refused', 400);
    const sid = String((data as string | null) ?? id ?? '');
    // what was saved, not what was asked (a retry of a saved session does not change it)
    const { data: use } = await db.from('client_package_uses').select('package_id').eq('business_id', business).eq('session_id', sid).is('returned_at', null).maybeSingle();
    return json(200, { id: sid, packageId: (use as { package_id?: string } | null)?.package_id ?? null });
  }

  // cancel
  if (!isUuid(body.sessionId)) return bad('הטיפול לא נמצא.', 'not_found', 404);
  const { data: s } = await db.from('client_sessions').select('lead_id').eq('id', body.sessionId).eq('business_id', business).maybeSingle();
  const lead = (s as { lead_id?: string } | null)?.lead_id;
  if (!lead || !(await leadOpenTo(caller, lead))) return bad('הטיפול כבר בוטל, או שאין הרשאה.', 'not_found', 404);
  const { data, error } = await db.rpc('client_session_cancel_as', {
    p_user: userId, p_business: business, p_session: body.sessionId, p_reason: String(body.reason ?? '').trim().slice(0, 300),
  });
  if (missingFn(error)) return json(409, LEGACY);
  if (refused(error)) return bad(NOT_ALLOWED, 'not_allowed', 403);
  if (error) return bad(packageError(error), 'refused', 400);
  if (data !== true) return bad('הטיפול כבר בוטל, או שאין הרשאה.', 'already', 409);
  return json(200, { ok: true });
}
