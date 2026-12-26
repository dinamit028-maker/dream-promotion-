import { israelParts } from '@/lib/il-time';

/**
 * 2.158.0 — punch cards ("🎟️ כרטיסיות", migration 20261226009300). A series paid elsewhere is only RECORDED in Dream (no
 * document, no money; the price is optional and only members with money access type it); a punch comes off by itself
 * (the database, pg_cron — package_auto_punch) when an appointment of a covered booking service has ended, and goes back
 * by itself when it is cancelled / no-show / moved. Each punch is a row of the clinic's tracking form ("מעקב טיפולים"):
 * the areas, fluence (J/cm²), cumulative energy (kJ), frequency (Hz), notes and an optional signature on the screen.
 * Pure rules (no React, no network), shared by the card, the routes and the tests. The database checks every one again
 * (client_session_params_clean, client_packages_cards_check); here they are only so that the screen can say it first.
 */

export const CARD_MAX_SESSIONS = 500;
export const CARD_MAX_NAME = 120;
export const CARD_MAX_NOTES = 500;
export const CARD_MAX_SERVICES = 50;
export const ROW_MAX_AREAS = 200;
export const ROW_MAX_NOTES = 5000;
/** a signed link to a signature lives this long (seconds) — as a photo's */
export const SIGNATURE_LINK_SECONDS = 300;

export type CardState = 'active' | 'expired' | 'used_up' | 'cancelled';
export const CARD_STATE_HE: Record<Exclude<CardState, 'active'>, string> = { expired: 'פגה', used_up: 'נוצלה', cancelled: 'בוטלה' };

/** one card of the client (client_package_cards_as) — counts only, never price, document or payments */
export interface Card {
  id: string; name: string; kind: 'sale' | 'record'; sessionsTotal: number; used: number; remaining: number;
  validUntil: string | null; status: 'active' | 'cancelled'; state: CardState; serviceIds: string[];
  typeId: string | null; soldOn: string; createdAt: string;
}
const STATES: CardState[] = ['active', 'expired', 'used_up', 'cancelled'];
export const toCard = (r: any): Card => {
  const total = Number(r.sessions_total ?? 0), used = Number(r.used ?? 0);
  return {
    id: String(r.id), name: String(r.name ?? ''), kind: r.kind === 'record' ? 'record' : 'sale', sessionsTotal: total, used,
    remaining: r.remaining == null ? total - used : Number(r.remaining), validUntil: r.valid_until ?? null,
    status: r.status === 'cancelled' ? 'cancelled' : 'active', state: STATES.includes(r.state) ? r.state : 'active',
    serviceIds: Array.isArray(r.booking_service_ids) ? r.booking_service_ids.map(String) : [], typeId: r.treatment_type_id ?? null,
    soldOn: String(r.sold_on ?? ''), createdAt: String(r.created_at ?? ''),
  };
};

/** "נשארו 4 מתוך 6" (one left: "נשאר 1 מתוך 6") */
export const leftLine = (c: Pick<Card, 'remaining' | 'sessionsTotal'>) =>
  `${c.remaining === 1 ? 'נשאר' : 'נשארו'} ${Math.max(0, c.remaining)} מתוך ${c.sessionsTotal}`;
export const dmy = (d: string | null | undefined) => (d ? d.split('-').reverse().join('/') : '');

/**
 * The card an appointment of this service punches — the database's choice (package_auto_punch): an active card of the
 * client that covers the service, valid and sold on or before the day, with a treatment left; the oldest sold first.
 */
export function cardForService(cards: Card[], serviceId: string | null | undefined, day: string): Card | null {
  if (!serviceId) return null;
  return cards
    .filter((c) => c.status === 'active' && c.serviceIds.includes(serviceId) && c.remaining > 0
      && (!c.validUntil || c.validUntil >= day) && (!c.soldOn || c.soldOn <= day))
    .sort((a, b) => a.soldOn.localeCompare(b.soldOn) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0] ?? null;
}

/** the appointment's line: "🎟️ לייזר רגליים: נשארו 4 מתוך 6 · ינוקב אחרי התור" (or "· נוקב") */
export function appointmentCardLine(c: Pick<Card, 'name' | 'remaining' | 'sessionsTotal'>, o: { punched: boolean; ended: boolean; cancelled: boolean }): string {
  const tail = o.punched ? ' · נוקב' : !o.ended && !o.cancelled ? ' · ינוקב אחרי התור' : '';
  return `🎟️ ${c.name}: ${leftLine(c)}${tail}`;
}

// ---- a new card --------------------------------------------------------------------------------------------------------------
export interface CardDraft { name: string; sessions: string; serviceIds: string[]; validUntil: string; notes: string; price: string }
const okMoney = (s: string) => {
  const t = s.replace(/[₪,\s]/g, '');
  const n = Number(t);
  return t !== '' && Number.isFinite(n) && n >= 0 && n < 1e12 && Math.round(n * 100) === n * 100;
};
/** what is missing before a card is recorded, in Hebrew (the database checks the same again) */
export function cardProblems(d: CardDraft, today: string): string[] {
  const e: string[] = [];
  const name = d.name.trim();
  if (!name) e.push('תנו שם לכרטיסייה (למשל: לייזר רגליים).');
  else if (name.length > CARD_MAX_NAME) e.push(`שם הכרטיסייה עד ${CARD_MAX_NAME} תווים.`);
  const n = Number(d.sessions.trim());
  if (!(d.sessions.trim() && Number.isInteger(n) && n >= 1 && n <= CARD_MAX_SESSIONS)) e.push(`מספר הטיפולים: מספר שלם בין 1 ל-${CARD_MAX_SESSIONS}.`);
  if (!d.serviceIds.length) e.push('בחרו לפחות שירות אחד — תור של השירותים האלה יוריד ניקוב לבד אחרי שהסתיים.');
  else if (d.serviceIds.length > CARD_MAX_SERVICES) e.push(`עד ${CARD_MAX_SERVICES} שירותים בכרטיסייה.`);
  if (d.validUntil && !/^\d{4}-\d{2}-\d{2}$/.test(d.validUntil)) e.push('תאריך התוקף לא תקין.');
  else if (d.validUntil && d.validUntil < today) e.push('תאריך התוקף כבר עבר.');
  if (d.notes.trim().length > CARD_MAX_NOTES) e.push(`הערות עד ${CARD_MAX_NOTES} תווים.`);
  if (d.price.trim() && !okMoney(d.price)) e.push('המחיר: מספר, 0 או יותר (עד 2 ספרות אחרי הנקודה) — או ריק.');
  return e;
}
/** the price typed (null = none) — only a member with money access sends it */
export const cardPrice = (s: string): number | null => (s.trim() && okMoney(s) ? Number(s.replace(/[₪,\s]/g, '')) : null);

// ---- the tracking row ---------------------------------------------------------------------------------------------------------
/** what the clinic writes for one treatment (the four of the form; the signature is kept apart, on the server) */
export interface RowParams { areas?: string; fluence?: number; energy?: number; hz?: number }
export interface RowDraft { areas: string; fluence: string; energy: string; hz: string }
const RANGES = {
  fluence: { max: 1000, digits: 2, label: 'עוצמה (J/cm²)' },
  energy: { max: 100000, digits: 3, label: 'אנרגיה מצטברת (kJ)' },
  hz: { max: 100, digits: 2, label: 'תדירות (Hz)' },
} as const;
/** a number as typed on a phone: "12,5" = 12.5; empty = none; how many digits after the point */
const typed = (s: string): { n: number; digits: number } | null | 'bad' => {
  const t = s.trim().replace(',', '.');
  if (!t) return null;
  if (!/^\d+(\.\d+)?$/.test(t)) return 'bad';
  return { n: Number(t), digits: (t.split('.')[1] ?? '').length };
};
/** the row's fields from what was typed → the params the database keeps, or what is wrong (Hebrew) */
export function rowParams(d: RowDraft): { ok: true; params: RowParams } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  const params: RowParams = {};
  const areas = d.areas.trim();
  if (areas.length > ROW_MAX_AREAS) problems.push(`אזורי טיפול עד ${ROW_MAX_AREAS} תווים.`);
  else if (areas) params.areas = areas;
  for (const k of ['fluence', 'energy', 'hz'] as const) {
    const v = typed(d[k]);
    const r = RANGES[k];
    if (v === null) continue;
    if (v === 'bad' || v.n > r.max || v.digits > r.digits) {
      problems.push(`${r.label}: מספר בין 0 ל-${r.max.toLocaleString('en-US')}, עד ${r.digits} ספרות אחרי הנקודה.`);
    } else params[k] = v.n;
  }
  return problems.length ? { ok: false, problems } : { ok: true, params };
}
export const draftOf = (p: RowParams): RowDraft => ({
  areas: p.areas ?? '', fluence: p.fluence == null ? '' : String(p.fluence), energy: p.energy == null ? '' : String(p.energy), hz: p.hz == null ? '' : String(p.hz),
});

/** one row of the tracking table (client_package_sessions_as), as the browser gets it: the signature's path never leaves the server */
export interface CardRow {
  useId: string; sessionId: string | null; appointmentId: string | null; at: string; number: number | null;
  staffName: string; params: RowParams; signed: boolean; notes: string; returnedAt: string | null; returnReason: string;
  auto: boolean; editedAt: string | null;
}
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
/** the database's row → the browser's (the server runs this: the signature becomes `signed`) */
export function toCardRow(r: any): CardRow {
  const p = r.params && typeof r.params === 'object' ? r.params : {};
  const params: RowParams = {};
  if (typeof p.areas === 'string' && p.areas) params.areas = p.areas;
  for (const k of ['fluence', 'energy', 'hz'] as const) { const v = num(p[k]); if (v !== undefined) params[k] = v; }
  return {
    useId: String(r.use_id), sessionId: r.session_id ?? null, appointmentId: r.appointment_id ?? null, at: String(r.at ?? r.used_at ?? ''),
    number: r.number == null ? null : Number(r.number), staffName: String(r.staff_name ?? ''), params,
    signed: typeof p.signature === 'string' && p.signature !== '', notes: String(r.notes ?? ''), returnedAt: r.returned_at ?? null,
    returnReason: String(r.return_reason ?? ''), auto: Boolean(r.auto), editedAt: r.edited_at ?? null,
  };
}
/** the date of a row, in Israel: "26/12/2026" */
export const rowDay = (at: string) => (at ? dmy(israelParts(new Date(at)).date) : '');

/** where a signature of this session is kept (the database accepts a path of this client only: <business>/<lead>/…) */
export const signaturePath = (business: string, lead: string, session: string, id: string) => `${business}/${lead}/signatures/${session}-${id}.png`;

/** a refusal of the database (the cards' functions) → what to tell the user */
export function cardError(e: unknown): string {
  const m = `${(e as any)?.message ?? e ?? ''} ${(e as any)?.code ?? ''}`;
  if (/not allowed|42501/.test(m)) return 'אין הרשאה לכרטיסיות של הלקוח/ה הזה/ו.';
  if (/package_services_sale/.test(m)) return 'לחבילה שנמכרה אין שירותים — ניקוב לבד רק בכרטיסייה ברישום בלבד.';
  if (/package_services: up to/.test(m)) return `עד ${CARD_MAX_SERVICES} שירותים בכרטיסייה.`;
  if (/package_services/.test(m)) return 'אחד השירותים לא נמצא בעסק — רעננו ובחרו שוב.';
  if (/package_record_document/.test(m)) return 'כרטיסייה ברישום בלבד — אין לה מסמך.';
  if (/package_cancelled|cancelled package does not change/.test(m)) return 'הכרטיסייה בוטלה — אי אפשר לשנות אותה.';
  if (/package_id/.test(m)) return 'משהו השתבש בזיהוי הכרטיסייה — סגרו ופתחו שוב.';
  if (/package_price/.test(m)) return 'המחיר: 0 או יותר.';
  if (/session_params_key/.test(m)) return 'שדה לא מוכר בשורת המעקב.';
  if (/session_params_value: signature/.test(m)) return 'החתימה לא נשמרה — נסו שוב.';
  if (/session_params_value: areas/.test(m)) return `אזורי טיפול עד ${ROW_MAX_AREAS} תווים.`;
  if (/session_params_value: fluence/.test(m)) return 'עוצמה (J/cm²): מספר בין 0 ל-1,000, עד 2 ספרות אחרי הנקודה.';
  if (/session_params_value: energy/.test(m)) return 'אנרגיה מצטברת (kJ): מספר בין 0 ל-100,000, עד 3 ספרות אחרי הנקודה.';
  if (/session_params_value: hz/.test(m)) return 'תדירות (Hz): מספר בין 0 ל-100, עד 2 ספרות אחרי הנקודה.';
  if (/session_params/.test(m)) return 'הפרטים של שורת המעקב לא תקינים.';
  if (/session_cancelled|cancelled session does not change/.test(m)) return 'הניקוב הזה הוחזר — אי אפשר לשנות אותו.';
  if (/client_packages_valid_check/.test(m)) return 'תאריך התוקף לפני היום.';
  if (/sessions_total|client_packages_sessions/.test(m)) return `מספר הטיפולים: 1 עד ${CARD_MAX_SESSIONS}.`;
  if (/length\(btrim\(name\)\)|client_packages_name/.test(m)) return 'תנו שם לכרטיסייה.';
  return 'הפעולה נכשלה. נסו שוב.';
}

// ---- the manual double punch ------------------------------------------------------------------------------------------------
export interface DayAppointment { id: string; serviceId: string | null; start: string; status: string }
/**
 * A recorded card covering an appointment of this client TODAY (booked / confirmed / done): the database takes that punch by
 * itself after the appointment ends — a session taken from the card by hand too would punch it twice. A warning, not a block.
 */
export function autoPunchToday(pkg: { kind?: string; serviceIds?: string[]; status?: string } | null | undefined, appts: DayAppointment[], today: string): DayAppointment[] {
  // any card with services counts (the database keeps services on recorded cards only)
  if (!pkg || pkg.status === 'cancelled' || !pkg.serviceIds?.length) return [];
  return appts.filter((a) => a.serviceId && pkg.serviceIds!.includes(a.serviceId) && ['booked', 'confirmed', 'done'].includes(a.status)
    && israelParts(new Date(a.start)).date === today);
}
