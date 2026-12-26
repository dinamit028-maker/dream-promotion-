import { adminDb } from '@/lib/server/admin';
import { MINUTE, rateLimited } from '@/lib/server/rate-limit';
import { clientFileCaller, isClientFileOwner } from '@/lib/server/client-file';
import { logFail } from '@/lib/server/fail';
import { CLIENT_BUCKET, inLead, isUuid } from '@/features/client-file/photos';

export const runtime = 'nodejs';

/**
 * Deleting a customer's whole client file, on their request (docs/CLIENT FILE ENGINEERING HE.md §2): the owner only, after
 * typing the customer's name. The database deletes the rows (client_file_purge — treatments, sessions, photos, links,
 * signed declarations) and writes "purge" in the view log, without the content; then the files go from client-files —
 * the ones the database named and anything else left in the customer's folder (an upload that never finished).
 * A line on the customer's timeline says the file was deleted — never what was in it.
 * 2.158.0 (migration 9300): the punch cards' tracking-row signatures — the current ones and the previous ones kept in the
 * edits — are asked BEFORE the purge (client_file_signature_paths; the purge does not return them): if that fails nothing is
 * deleted. Right after the purge, client_session_edits_scrub empties the previous values of the gone sessions' edits — if
 * it fails the purge is still done (and answered as done): the automatic punch runs the same scrub every 5 minutes.
 * 2.159.0 (migration 9400): `scrubLedger: true` — after all the checks, before the purge, the client's name comes off the staff's
 * end-of-day lines only (staff_ledger_client_scrub_lines_as — the card and the calendar stay); a failure stops the purge.
 */
const json = (status: number, body: unknown) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const bad = (message: string, code = 'bad_request', status = 400) => json(status, { code, message });

export async function POST(req: Request) {
  const limited = rateLimited(req, 'client-file-purge', 10, MINUTE);
  if (limited) return limited;
  let body: any;
  try { body = await req.json(); } catch { return bad('בקשה לא תקינה.'); }
  const caller = await clientFileCaller(req, { write: true });
  if (!caller.ok) return json(caller.status, caller.body);
  const { userId, business } = caller;
  if (!(await isClientFileOwner(userId, business))) return bad('רק בעל/ת העסק מוחק/ת תיק לקוח.', 'owner_only', 403);
  const db = adminDb();
  if (!isUuid(body?.leadId)) return bad('הלקוח לא נמצא בעסק הזה.', 'not_found', 404);
  const { data: lead } = await db.from('leads').select('id, name').eq('id', body.leadId).eq('business_id', business).maybeSingle();
  const l = lead as { id: string; name: string } | null;
  if (!l) return bad('הלקוח לא נמצא בעסק הזה.', 'not_found', 404);
  if (String(body.confirmName ?? '').trim() !== l.name.trim()) return bad('כדי למחוק, הקלידו את שם הלקוח/ה בדיוק כמו בכרטיס.', 'confirm');

  // before 9300 the function is not there: no tracking rows, nothing to ask
  const sig = await db.rpc('client_file_signature_paths', { p_user: userId, p_business: business, p_lead: l.id });
  const sigMissing = sig.error && (sig.error.code === 'PGRST202' || sig.error.code === '42883');
  if (sig.error && !sigMissing) { logFail('client-file-purge', sig.error); return bad('המחיקה לא הצליחה — נסו שוב.', 'purge_failed', 500); }
  const signatures = sigMissing ? [] : ((sig.data ?? []) as string[]);

  // 2.159.0: "למחוק גם מהרישומים של הצוות" — the client's name off the staff's end-of-day lines (staff_ledger_client_scrub_as,
  // the owner only), only after every check above passed and before the purge: if it fails, nothing is purged
  // the card and its appointments stay: the staff's ledger lines only (staff_ledger_client_scrub_lines_as)
  let scrubbed = false;
  if (body?.scrubLedger === true) {
    const sc = await db.rpc('staff_ledger_client_scrub_lines_as', { p_user: userId, p_business: business, p_lead: l.id });
    if (sc.error) {
      logFail('client-file-purge-ledger', sc.error);
      return bad('לא הצלחנו להוריד את השם מהרישומים של הצוות (סגירת יום) — תיק הלקוח לא נמחק. נסו שוב.', 'ledger_scrub_failed', sc.error.code === '42501' ? 403 : 500);
    }
    scrubbed = true;
  }

  const { data, error } = await db.rpc('client_file_purge', { p_user: userId, p_business: business, p_lead: l.id });
  if (error || !data) {
    if (error) logFail('client-file-purge', error);
    return bad(scrubbed ? 'השם הוסר מהרישומים, אבל מחיקת התיק לא הצליחה — נסו שוב' : 'המחיקה לא הצליחה — נסו שוב.', 'purge_failed', 500);
  }
  const r = data as { paths: string[]; counts: { photos: number; declarations: number; treatments: number } };
  if (!sigMissing) {
    const scrub = await db.rpc('client_session_edits_scrub');
    if (scrub.error) logFail('client-file-purge-scrub', scrub.error);
  }

  // the files: what the database named, and whatever else is in the customer's folders (best effort — the rows are gone)
  const storage = db.storage.from(CLIENT_BUCKET);
  const folder = `${business}/${l.id}`;
  const names = new Set([...(r.paths ?? []), ...signatures].filter((p) => typeof p === 'string' && inLead(p, business, l.id)));
  // 2.158.0: and the signatures of the punch cards' tracking rows (kept in signatures/, never removed before)
  for (const sub of [folder, `${folder}/incoming`, `${folder}/declarations`, `${folder}/signatures`]) {
    const { data: listed } = await storage.list(sub, { limit: 1000 });
    for (const o of (listed ?? []) as { name: string; id?: string | null }[]) if (o.id !== null) names.add(`${sub}/${o.name}`);
  }
  const all = [...names].filter((p) => inLead(p, business, l.id));
  let removed = 0;
  for (let i = 0; i < all.length; i += 100) {
    const { data: gone } = await storage.remove(all.slice(i, i + 100));
    removed += ((gone ?? []) as unknown[]).length;
  }
  await db.from('lead_activities').insert({ user_id: userId, business_id: business, lead_id: l.id, kind: 'note', body: '🗑️ תיק הלקוח נמחק (צילומים, טיפולים והצהרות) לבקשת הלקוח/ה' });
  return json(200, { ok: true, counts: r.counts, files: { asked: all.length, removed } });
}
