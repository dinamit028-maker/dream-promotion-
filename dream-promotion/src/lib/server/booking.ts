import { adminDb } from './admin';
import { businessOpen } from './business';
import type { Busy, SlotRules } from '@/features/booking/slots';
import { phoneDigits } from '@/features/crm/crm';

/** a length the public page can book: 5 to 480 whole minutes (a service with none — null — is not offered) */
export const hasLength = (m: unknown) => m != null && m !== '' && Number.isInteger(Number(m)) && Number(m) >= 5 && Number(m) <= 480;

/** Server side of the public booking page — only what a customer may see, nothing private.
 *  null = no such page; 'locked' = the business is locked (the page says the service is unavailable). */
export async function loadBusiness(slug: string) {
  if (!/^[a-z0-9][a-z0-9-]{2,40}$/.test(slug)) return null;
  const db = adminDb();
  const { data: s } = await db.from('booking_settings').select('*').eq('slug', slug).eq('enabled', true).maybeSingle();
  if (!s) return null;
  if (!(await businessOpen((s as any).business_id))) return 'locked' as const;
  const list = (cols: string) => db.from('booking_services').select(cols).eq('business_id', (s as any).business_id).eq('active', true).order('sort').order('created_at');
  // a service's deposit comes with migration 4300 — before it, the services read as they did
  let res = await list('id, name, minutes, price, deposit');
  if (res.error) res = await list('id, name, minutes, price');
  // 2.160.0 (migration 9500): a service without a length ("ללא משך") is booked only in the dashboard, where the length is
  // chosen — the page never offers it, and its times and booking refuse it (not found); the database refuses it too
  const noLength = ((res.data ?? []) as any[]).filter((x) => !hasLength(x.minutes)).map((x) => String(x.id));
  const services = ((res.data ?? []) as any[]).filter((x) => hasLength(x.minutes)).map((x) => ({ id: x.id as string, name: x.name as string, minutes: Number(x.minutes), price: x.price == null ? null : Number(x.price),
    deposit: x.deposit == null ? null : Number(x.deposit) }));
  return { settings: s as any, services, noLength };
}

/**
 * Does the business take a deposit by link now (migration 4300)? Its terminal is connected and checked ("בדיקת חיבור"), and a
 * live one only while the platform's switch of payment links is on. Before the migration: no.
 */
export async function depositsOpen(businessId: string): Promise<boolean> {
  const { data, error } = await adminDb().from('payment_accounts').select('mode, verified_at').eq('business_id', businessId).maybeSingle();
  if (error || !data || !(data as any).verified_at) return false;
  if ((data as any).mode !== 'live') return true;
  const live = await adminDb().rpc('payment_links_live');
  return live.data === true;
}

export const rulesOf = (s: any): SlotRules => ({
  hours: s.hours ?? {}, slotMinutes: s.slot_minutes ?? 30, minNoticeMinutes: s.min_notice_minutes ?? 120,
  maxDaysAhead: s.max_days_ahead ?? 30, closedDates: (s.closed_dates ?? []).map(String),
});

/**
 * Where a booking from the public page goes (locations, 2.91 — migration 4600): the main location while it is active, else the
 * first active one — the database's own choice (location_pick), the one its trigger makes for a row with no location.
 * null before the migration: the business is one place, as before.
 */
export async function bookingLocation(businessId: string): Promise<string | null> {
  const { data, error } = await adminDb().rpc('location_pick', { p_business: businessId }).then((r) => r, () => ({ data: null, error: true }));
  return error || !data ? null : String(data);
}

/** active appointments of a business between two moments (a day, with margin) — of one location when given: appointments
 *  overlap only within a location (a row with no location is the main one's, whose id is the business's) */
export async function busyBetween(businessId: string, fromIso: string, toIso: string, locationId?: string | null): Promise<Busy[]> {
  let q = adminDb().from('appointments').select('start_at, end_at')
    .eq('business_id', businessId).in('status', ['booked', 'confirmed']).lt('start_at', toIso).gt('end_at', fromIso);
  if (locationId) q = locationId === businessId ? q.or(`location_id.is.null,location_id.eq.${locationId}`) : q.eq('location_id', locationId);
  const { data } = await q;
  return (data ?? []).map((r: any) => ({ start: r.start_at, end: r.end_at }));
}

/**
 * 2.155.0 — a phone as a filter the database can run: the digits of its phone_key (crm.ts phoneDigits — the same rule as
 * public.phone_key) without a leading 972, joined by '%'. Every stored phone with the same key has these digits in this
 * order ("0521112233", "+972 52-111-2233", "00972521112233"), so the database returns a few candidates and phoneDigits
 * decides — no list of every contact of the business is read. '' = not a phone (fewer than 9 digits).
 */
export function phonePattern(phone: string): string {
  const key = phoneDigits(phone);
  if (key.length < 9) return '';
  const core = key.startsWith('972') ? key.slice(3) : key;
  return `%${core.split('').join('%')}%`;
}

/** the business's contact with this phone (the oldest one — the database's own choice in commerce_upsert_customer), or null */
export async function leadByPhone(businessId: string, phone: string): Promise<{ id: string } | null> {
  const pattern = phonePattern(phone), key = phoneDigits(phone);
  if (!pattern) return null;
  const { data } = await adminDb().from('leads').select('id, phone, created_at').eq('business_id', businessId)
    .like('phone', pattern).order('created_at').limit(50);
  const hit = ((data ?? []) as any[]).find((l) => phoneDigits(l.phone ?? '') === key);
  return hit ? { id: String(hit.id) } : null;
}

/** how many upcoming active appointments this phone has at the business (the page allows a few) */
export async function upcomingForPhone(businessId: string, phone: string, nowIso = new Date().toISOString()): Promise<number> {
  const pattern = phonePattern(phone), key = phoneDigits(phone);
  if (!pattern) return 0;
  const { data } = await adminDb().from('appointments').select('phone').eq('business_id', businessId)
    .in('status', ['booked', 'confirmed']).gt('start_at', nowIso).like('phone', pattern).limit(50);
  return ((data ?? []) as any[]).filter((r) => phoneDigits(r.phone ?? '') === key).length;
}

/** the fixed line on the card of a contact who already existed — never the visitor's own words (2.155.0) */
export const existingLeadNote = (serviceName: string) => `📅 נקבע תור אונליין · ${serviceName}`;

/**
 * The booking lands in the business's CRM. userId = the business owner (recorded as creator); businessId is explicit —
 * never the owner's "current" business.
 *  - A contact with the same phone (2.155.0): it is only linked. Its stage, name and notes stay as they are, and its
 *    timeline gets one fixed line (existingLeadNote) — anyone can type any phone on a public page, so nothing the visitor
 *    typed (name, note) is written to someone else's card. What they typed stays on the appointment itself.
 *  - A new phone: a new contact ("הזמנת תור אונליין", "נקבע תור") with the booking's summary, as before.
 */
export async function attachToCrm(userId: string, businessId: string,
  p: { name: string; phone: string; email: string; summary: string; serviceName: string }) {
  const db = adminDb();
  let lead: any = await leadByPhone(businessId, p.phone);
  const existing = Boolean(lead);
  if (!lead) {
    const ins = await db.from('leads').insert({
      user_id: userId, business_id: businessId, name: p.name, phone: p.phone, source: 'הזמנת תור אונליין', status: 'נקבע תור',
      ...(p.email ? { email: p.email } : {}),
    }).select('id').single();
    lead = ins.data;
    if (!lead && ins.error && /email/.test(ins.error.message)) { // CRM migration not run yet
      lead = (await db.from('leads').insert({ user_id: userId, business_id: businessId, name: p.name, phone: p.phone, source: 'הזמנת תור אונליין', status: 'נקבע תור' }).select('id').single()).data;
    }
  }
  let activityId: string | null = null;
  if (lead?.id) {
    activityId = await db.from('lead_activities').insert({ user_id: userId, business_id: businessId, lead_id: lead.id, kind: 'meeting',
      body: existing ? existingLeadNote(p.serviceName) : p.summary }).select('id').single()
      .then((r: any) => (r?.data?.id as string | undefined) ?? null, () => null);
  }
  return { id: lead?.id as string | undefined, created: !existing && Boolean(lead?.id), activityId };
}

/**
 * 2.160.0: the appointment was not written after all (taken a moment ago, the service lost its length, an error) — what
 * attachToCrm wrote for it is taken back: its line on the card, and the contact itself only when it was created for this booking
 * (an existing contact is never touched). Best effort: a failure here is logged, the visitor gets the booking's answer.
 */
export async function undoAttachToCrm(businessId: string, a: { id?: string; created: boolean; activityId: string | null }) {
  const db = adminDb();
  try {
    if (a.activityId) await db.from('lead_activities').delete().eq('id', a.activityId).eq('business_id', businessId);
    if (a.created && a.id) await db.from('leads').delete().eq('id', a.id).eq('business_id', businessId);
  } catch (e: any) { console.error('[book] undo crm', e?.message ?? e); }
}
