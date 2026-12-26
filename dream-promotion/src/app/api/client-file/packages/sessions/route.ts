import { adminDb } from '@/lib/server/admin';
import { MINUTE, rateLimited } from '@/lib/server/rate-limit';
import { clientFileCaller, leadOpenTo } from '@/lib/server/client-file';
import { bad, dbRefusal, json } from '@/lib/server/cards';
import { isUuid } from '@/features/client-file/photos';
import { ROW_MAX_NOTES, toCardRow } from '@/features/client-file/cards';

export const runtime = 'nodejs';

/**
 * 2.158.0 — the tracking table of a card ("מעקב טיפולים", migration 20261226009300). Health data: the client file's people
 * only (clientFileCaller — as /api/client-file/sessions; migration 9100 took the browser's access to these tables away), and
 * the opening is written in the log by the database before anything is read (client_package_sessions_as → client_file_log_lead).
 *   GET  ?package=<id>                                   → { rows } (a signature is only `signed`: its path stays here)
 *   POST { sessionId, params: { areas, fluence, energy, hz }, notes } → client_session_details_as → { params }
 *        The signature is kept as it is (it is set and opened only by ../signature).
 */
const FIELDS = ['areas', 'fluence', 'energy', 'hz'] as const;

export async function GET(req: Request) {
  const limited = rateLimited(req, 'client-cards', 240, MINUTE);
  if (limited) return limited;
  const caller = await clientFileCaller(req);
  if (!caller.ok) return json(caller.status, caller.body);
  const pkg = new URL(req.url).searchParams.get('package');
  if (!isUuid(pkg)) return bad('הכרטיסייה לא נמצאה.', 'not_found', 404);
  const { data: p } = await adminDb().from('client_packages').select('lead_id').eq('id', pkg).eq('business_id', caller.business).maybeSingle();
  const lead = (p as { lead_id?: string } | null)?.lead_id;
  if (!lead || !(await leadOpenTo(caller, lead))) return bad('הכרטיסייה לא נמצאה.', 'not_found', 404);
  const { data, error } = await adminDb().rpc('client_package_sessions_as', { p_user: caller.userId, p_business: caller.business, p_package: pkg });
  if (error) return dbRefusal('client-card-rows', error);
  return json(200, { rows: ((data ?? []) as any[]).map(toCardRow) });
}

export async function POST(req: Request) {
  const limited = rateLimited(req, 'client-cards', 240, MINUTE);
  if (limited) return limited;
  let b: any;
  try { b = await req.json(); } catch { return bad('בקשה לא תקינה.'); }
  const caller = await clientFileCaller(req, { write: true });
  if (!caller.ok) return json(caller.status, caller.body);
  if (!isUuid(b?.sessionId)) return bad('הטיפול לא נמצא.', 'not_found', 404);
  const db = adminDb();
  const { data: s } = await db.from('client_sessions').select('lead_id, params').eq('id', b.sessionId).eq('business_id', caller.business).maybeSingle();
  const row = s as { lead_id?: string; params?: Record<string, unknown> | null } | null;
  if (!row?.lead_id || !(await leadOpenTo(caller, row.lead_id))) return bad('הטיפול לא נמצא.', 'not_found', 404);
  // only the four fields of the form come from the browser; the signature already kept stays (never a path from the browser)
  const asked = b?.params && typeof b.params === 'object' ? b.params : {};
  const params: Record<string, unknown> = {};
  for (const k of FIELDS) if (asked[k] !== undefined && asked[k] !== '') params[k] = asked[k];
  const kept = row.params?.signature;
  if (typeof kept === 'string' && kept) params.signature = kept;
  const notes = b?.notes == null ? null : String(b.notes).slice(0, ROW_MAX_NOTES);
  const { data, error } = await db.rpc('client_session_details_as', {
    p_user: caller.userId, p_business: caller.business, p_session: b.sessionId, p_params: params, p_notes: notes,
  });
  if (error) return dbRefusal('client-card-rows', error);
  const saved = (data ?? {}) as Record<string, unknown>;
  const { signature, ...rest } = saved;
  return json(200, { params: rest, signed: typeof signature === 'string' && signature !== '' });
}
