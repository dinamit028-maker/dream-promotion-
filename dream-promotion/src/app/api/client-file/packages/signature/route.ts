import { adminDb } from '@/lib/server/admin';
import { MINUTE, rateLimited } from '@/lib/server/rate-limit';
import { clientFileCaller, leadOpenTo } from '@/lib/server/client-file';
import { checkSignature } from '@/lib/server/declarations';
import { bad, dbRefusal, json } from '@/lib/server/cards';
import { failed } from '@/lib/server/fail';
import { CLIENT_BUCKET, inLead, isUuid } from '@/features/client-file/photos';
import { SIGNATURE_LINK_SECONDS, signaturePath } from '@/features/client-file/cards';

export const runtime = 'nodejs';

/**
 * 2.158.0 — the patient's signature on a tracking row (not mandatory). The private bucket client-files (no browser policy), at
 * <business>/<lead>/signatures/<session>-<id>.png — the only place client_session_params_clean accepts ("a file of this
 * client"). The path never reaches the browser.
 *   POST { action: 'save', sessionId, png }  → a real stroke (checkSignature, as a declaration's), kept, then the row's
 *        params with it (client_session_details_as — the rest unchanged) → { signed }
 *   POST { action: 'clear', sessionId }      → the row without a signature → { signed: false }
 *   A replaced or cleared signature's file is only unlinked from the row, never removed here (two saves at once can't leave
 *   a row pointing at a deleted file); the client file's purge removes the whole signatures/ folder. Only a file just uploaded
 *   whose row update failed (linked nowhere) is removed.
 *   POST { action: 'open', sessionId }       → the opening written in the log FIRST, then a signed link for 5 minutes → { url }
 */
export async function POST(req: Request) {
  const limited = rateLimited(req, 'client-cards', 240, MINUTE);
  if (limited) return limited;
  let b: any;
  try { b = await req.json(); } catch { return bad('בקשה לא תקינה.'); }
  const action = String(b?.action ?? '');
  if (!['save', 'clear', 'open'].includes(action)) return bad('פעולה לא מוכרת.');
  const caller = await clientFileCaller(req, { write: action !== 'open' });
  if (!caller.ok) return json(caller.status, caller.body);
  const { userId, business } = caller;
  if (!isUuid(b?.sessionId)) return bad('הטיפול לא נמצא.', 'not_found', 404);
  const db = adminDb();
  const storage = db.storage.from(CLIENT_BUCKET);
  const { data: s } = await db.from('client_sessions').select('id, lead_id, params, notes, cancelled_at').eq('id', b.sessionId).eq('business_id', business).maybeSingle();
  const row = s as { lead_id?: string; params?: Record<string, unknown> | null; cancelled_at?: string | null } | null;
  if (!row?.lead_id || !(await leadOpenTo(caller, row.lead_id))) return bad('הטיפול לא נמצא.', 'not_found', 404);
  const lead = row.lead_id;
  const params = { ...(row.params ?? {}) } as Record<string, unknown>;
  const kept = typeof params.signature === 'string' && inLead(params.signature, business, lead) ? params.signature : null;

  try {
    if (action === 'open') {
      if (!kept) return bad('אין חתימה בשורה הזו.', 'not_found', 404);
      // the log first: no link without a line in it
      const log = await db.rpc('client_file_log_lead', { p_user: userId, p_business: business, p_lead: lead });
      if (log.error) return dbRefusal('client-card-signature', log.error);
      const { data } = await storage.createSignedUrl(kept, SIGNATURE_LINK_SECONDS);
      if (!data?.signedUrl) return bad('לא הצלחנו לפתוח את החתימה — נסו שוב.', 'sign_failed', 502);
      return json(200, { url: data.signedUrl, expiresIn: SIGNATURE_LINK_SECONDS });
    }

    if (row.cancelled_at) return bad('הניקוב הזה הוחזר — אי אפשר לשנות אותו.', 'refused', 400);
    let path: string | null = null;
    if (action === 'save') {
      const sig = await checkSignature(b?.png);
      if (!sig.ok) return bad(sig.message);
      path = signaturePath(business, lead, b.sessionId, crypto.randomUUID());
      const up = await storage.upload(path, sig.png, { contentType: 'image/png', upsert: false, cacheControl: '0' });
      if (up.error) return failed('client-card-signature', up.error, 'store_failed', 502);
      params.signature = path;
    } else {
      delete params.signature;
    }
    const { error } = await db.rpc('client_session_details_as', { p_user: userId, p_business: business, p_session: b.sessionId, p_params: params, p_notes: null });
    if (error) {
      if (path) await storage.remove([path]);
      return dbRefusal('client-card-signature', error);
    }
    return json(200, { signed: Boolean(path) });
  } catch (e) {
    return failed('client-card-signature', e);
  }
}
