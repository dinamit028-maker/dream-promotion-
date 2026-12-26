import { adminDb } from '@/lib/server/admin';
import { MINUTE, rateLimited } from '@/lib/server/rate-limit';
import { leadOpenTo, packageCardsCaller } from '@/lib/server/client-file';
import { bad, dbRefusal, json } from '@/lib/server/cards';
import { failed } from '@/lib/server/fail';
import { isUuid } from '@/features/client-file/photos';
import { CARD_MAX_NAME, CARD_MAX_NOTES, CARD_MAX_SERVICES, cardPrice, cardProblems, toCard } from '@/features/client-file/cards';
import { israelParts } from '@/lib/il-time';

export const runtime = 'nodejs';

/**
 * 2.158.0 — "🎟️ כרטיסיות" of the client card (migration 20261226009300), on the server: the business is the one the user works
 * in NOW (workBusiness), the member is the session's — the database's package_cards_allowed_for decides again in every _as
 * function. Counts only: never a price, a document or a payment (the price is typed only by a member with money access).
 *   GET   ?lead=<id>[&appointment=<id>] → { cards, services, money[, punched, punchedPackage, punchedNumber] } (punched: that appointment
 *         has a punch now — punchedPackage: the card it was taken from, punchedNumber: which treatment of it)
 *   POST  { id, leadId, name, sessions, serviceIds, validUntil, notes, price } → client_package_record_as → { id, cards }
 *         (the id is fixed on the device: a retry is the same card)
 *   PATCH { packageId, serviceIds }    → client_package_set_services_as → { serviceIds }
 */
const opened = async (caller: { business: string; agenda: boolean }, id: unknown) => {
  if (!isUuid(id)) return null;
  const { data } = await adminDb().from('leads').select('id').eq('id', id).eq('business_id', caller.business).maybeSingle();
  const lead = (data as { id: string } | null)?.id ?? null;
  // "יומן בלבד": a client in the calendar only (the same rule as every route of the client file)
  return lead && (await leadOpenTo(caller, lead)) ? lead : null;
};
const ids = (v: unknown): string[] | null => (Array.isArray(v) && v.length <= CARD_MAX_SERVICES && v.every(isUuid) ? [...new Set(v as string[])] : null);

async function cardsOf(userId: string, business: string, lead: string) {
  const { data, error } = await adminDb().rpc('client_package_cards_as', { p_user: userId, p_business: business, p_lead: lead });
  return { cards: error ? null : ((data ?? []) as any[]).map(toCard), error };
}

export async function GET(req: Request) {
  const limited = rateLimited(req, 'client-cards', 240, MINUTE);
  if (limited) return limited;
  const caller = await packageCardsCaller(req);
  if (!caller.ok) return json(caller.status, caller.body);
  const url = new URL(req.url);
  const lead = await opened(caller, url.searchParams.get('lead'));
  if (!lead) return bad('הלקוח לא נמצא בעסק הזה.', 'not_found', 404);
  const db = adminDb();
  const [c, s] = await Promise.all([
    cardsOf(caller.userId, caller.business, lead),
    db.from('booking_services').select('id, name, active, sort').eq('business_id', caller.business).order('sort', { ascending: true }),
  ]);
  if (!c.cards) return dbRefusal('client-cards', c.error);
  if (s.error) return failed('client-cards', s.error);
  const services = ((s.data ?? []) as any[]).map((r) => ({ id: String(r.id), name: String(r.name ?? ''), active: r.active !== false }));
  const body: Record<string, unknown> = { cards: c.cards, services, money: caller.money };
  // the appointment sheet: the card this appointment was punched from (appointment_card_as — the deduction remembers its
  // appointment, also after a client-file purge; active first). No answer → no "נוקב" (the cards are still shown).
  const appt = url.searchParams.get('appointment');
  if (isUuid(appt)) {
    const { data, error } = await db.rpc('appointment_card_as', { p_user: caller.userId, p_business: caller.business, p_appointment: appt });
    const first = !error ? ((data ?? []) as { package_id: string; number: number | null; returned_at: string | null }[])[0] : undefined;
    const live = Boolean(first && !first.returned_at);
    body.punched = live;
    body.punchedPackage = live ? first!.package_id : null;
    body.punchedNumber = live ? first!.number ?? null : null;
  }
  return json(200, body);
}

export async function POST(req: Request) {
  const limited = rateLimited(req, 'client-cards', 240, MINUTE);
  if (limited) return limited;
  let b: any;
  try { b = await req.json(); } catch { return bad('בקשה לא תקינה.'); }
  const caller = await packageCardsCaller(req, { write: true });
  if (!caller.ok) return json(caller.status, caller.body);
  const lead = await opened(caller, b?.leadId);
  if (!lead) return bad('הלקוח לא נמצא בעסק הזה.', 'not_found', 404);
  if (!isUuid(b?.id)) return bad('משהו השתבש בזיהוי הכרטיסייה — סגרו ופתחו שוב.');
  const serviceIds = ids(b?.serviceIds);
  if (!serviceIds) return bad('השירותים לא תקינים — רעננו ובחרו שוב.');
  // the price: only a member with money access (a calendar / agenda member's is never taken)
  const priceText = caller.money && b?.price != null ? String(b.price) : '';
  const today = israelParts(Date.now()).date;
  const draft = {
    name: String(b?.name ?? ''), sessions: String(b?.sessions ?? ''), serviceIds, validUntil: String(b?.validUntil ?? ''),
    notes: String(b?.notes ?? ''), price: priceText,
  };
  const problems = cardProblems(draft, today);
  if (problems.length) return bad(problems[0]);
  const { data, error } = await adminDb().rpc('client_package_record_as', {
    p_user: caller.userId, p_business: caller.business, p_id: b.id, p_lead: lead, p_name: draft.name.trim().slice(0, CARD_MAX_NAME),
    p_sessions: Number(draft.sessions), p_service_ids: serviceIds, p_valid_until: draft.validUntil || null,
    p_notes: draft.notes.trim().slice(0, CARD_MAX_NOTES), p_price: cardPrice(priceText),
  });
  if (error) return dbRefusal('client-cards', error);
  const c = await cardsOf(caller.userId, caller.business, lead);
  return json(200, { id: String(data ?? b.id), cards: c.cards ?? [] });
}

export async function PATCH(req: Request) {
  const limited = rateLimited(req, 'client-cards', 240, MINUTE);
  if (limited) return limited;
  let b: any;
  try { b = await req.json(); } catch { return bad('בקשה לא תקינה.'); }
  const caller = await packageCardsCaller(req, { write: true });
  if (!caller.ok) return json(caller.status, caller.body);
  if (!isUuid(b?.packageId)) return bad('הכרטיסייה לא נמצאה.', 'not_found', 404);
  const serviceIds = ids(b?.serviceIds);
  if (!serviceIds || !serviceIds.length) return bad('בחרו לפחות שירות אחד — תור של השירותים האלה יוריד ניקוב לבד אחרי שהסתיים.');
  const { data: p } = await adminDb().from('client_packages').select('lead_id').eq('id', b.packageId).eq('business_id', caller.business).maybeSingle();
  const lead = (p as { lead_id?: string } | null)?.lead_id;
  if (!lead || !(await leadOpenTo(caller, lead))) return bad('הכרטיסייה לא נמצאה.', 'not_found', 404);
  const { data, error } = await adminDb().rpc('client_package_set_services_as', {
    p_user: caller.userId, p_business: caller.business, p_package: b.packageId, p_service_ids: serviceIds,
  });
  if (error) return dbRefusal('client-cards', error);
  return json(200, { serviceIds: ((data ?? []) as unknown[]).map(String) });
}
