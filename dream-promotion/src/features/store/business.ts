/**
 * 2.133 — "עסק מקומי (לגוגל)": the editor's side of storefront/src/lib/business.ts (settings.business in the theme — no
 * migration). The same lists and limits, with Hebrew labels; tests/store-business.test.ts compares them with the storefront
 * and checks that what the editor saves comes back from the storefront as it was. The storefront checks every value again.
 *
 * Saved shape (only what is filled):
 *   business: { type?: BusinessType, hours?: [{ days: ('Mo'|'Tu'|'We'|'Th'|'Fr'|'Sa'|'Su')[], opens: 'HH:MM', closes: 'HH:MM' }],
 *               area?: string (≤60), mapUrl?: https (≤300), priceRange?: string (≤10) }
 * No type = no business for Google (the site keeps its Organization); hours alone still show in the site's footer.
 */
export const BUSINESS_TYPE_OPTIONS: { id: string; label: string }[] = [
  { id: 'LocalBusiness', label: 'עסק מקומי (כללי)' },
  { id: 'BeautySalon', label: 'מכון יופי / קוסמטיקה' },
  { id: 'HairSalon', label: 'מספרה' },
  { id: 'NailSalon', label: 'סלון ציפורניים' },
  { id: 'DaySpa', label: 'ספא' },
  { id: 'HealthAndBeautyBusiness', label: 'בריאות ויופי' },
  { id: 'Store', label: 'חנות' },
  { id: 'ProfessionalService', label: 'שירות מקצועי' },
];
/** schema.org's days in its order — how they are saved */
export const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'] as const;
export type Day = typeof DAYS[number];
/** the day picker: an Israeli week, Sunday first */
export const DAY_OPTIONS: { id: Day; label: string; short: string }[] = [
  { id: 'Su', label: 'ראשון', short: 'א׳' }, { id: 'Mo', label: 'שני', short: 'ב׳' }, { id: 'Tu', label: 'שלישי', short: 'ג׳' },
  { id: 'We', label: 'רביעי', short: 'ד׳' }, { id: 'Th', label: 'חמישי', short: 'ה׳' }, { id: 'Fr', label: 'שישי', short: 'ו׳' },
  { id: 'Sa', label: 'שבת', short: 'ש׳' },
];
/** the storefront's limits (lib/business.ts — a test compares) */
export const MAX_HOURS = 7;
export const AREA_MAX = 60;
export const PRICE_RANGE_MAX = 10;
export const MAP_URL_MAX = 300;
export const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface HoursDraft { days: Day[]; opens: string; closes: string }
/** the editor's state — as typed (checked by businessErrors before a save) */
export interface BusinessDraft { type: string; hours: HoursDraft[]; area: string; mapUrl: string; priceRange: string }
export const EMPTY_BUSINESS: BusinessDraft = { type: '', hours: [], area: '', mapUrl: '', priceRange: '' };
export const NEW_HOURS: HoursDraft = { days: ['Su', 'Mo', 'Tu', 'We', 'Th'], opens: '09:00', closes: '18:00' };

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === 'string' ? v : '');
/** days from the list, once each, in schema.org's order */
export const daysOf = (v: unknown): Day[] => (Array.isArray(v) ? DAYS.filter((d) => v.includes(d)) : []);

/** what was saved → the editor's state; undefined = nothing saved (the draft saves nothing, as before 2.133) */
export function businessDraftOf(raw: unknown): BusinessDraft | undefined {
  if (raw === undefined || raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o = obj(raw);
  const type = BUSINESS_TYPE_OPTIONS.some((t) => t.id === o.type) ? (o.type as string) : '';
  const hours = (Array.isArray(o.hours) ? o.hours.slice(0, MAX_HOURS) : []).map((r) => {
    const h = obj(r);
    return { days: daysOf(h.days), opens: str(h.opens).trim(), closes: str(h.closes).trim() };
  });
  const b: BusinessDraft = { type, hours, area: str(o.area), mapUrl: str(o.mapUrl), priceRange: str(o.priceRange) };
  return businessEmpty(b) ? undefined : b;
}

export const businessEmpty = (b: BusinessDraft | undefined): boolean =>
  !b || (!b.type && !b.hours.length && !b.area.trim() && !b.mapUrl.trim() && !b.priceRange.trim());

/** what is saved in settings.business — only what is filled; undefined = nothing (the key is left out) */
export function businessSettings(b: BusinessDraft | undefined): Record<string, unknown> | undefined {
  if (businessEmpty(b)) return undefined;
  const x = b!;
  const one = (s: string) => s.replace(/\s+/g, ' ').trim();
  return {
    ...(x.type ? { type: x.type } : {}),
    ...(x.hours.length ? { hours: x.hours.map((h) => ({ days: daysOf(h.days), opens: h.opens.trim(), closes: h.closes.trim() })) } : {}),
    ...(one(x.area) ? { area: one(x.area) } : {}),
    ...(x.mapUrl.trim() ? { mapUrl: x.mapUrl.trim() } : {}),
    ...(one(x.priceRange) ? { priceRange: one(x.priceRange) } : {}),
  };
}

/** an https address the storefront will accept as a map link */
export function mapUrlOk(v: string): boolean {
  const s = v.trim();
  if (!s) return true;
  if (s.length > MAP_URL_MAX || !/^https:\/\/[^\s<>"'\\]+$/.test(s)) return false;
  try { return new URL(s).protocol === 'https:'; } catch { return false; }
}

/** the problems that would make the storefront drop a value — each a sentence for the owner (the save is blocked) */
export function businessErrors(b: BusinessDraft | undefined): string[] {
  if (!b) return [];
  const out: string[] = [];
  if (b.type && !BUSINESS_TYPE_OPTIONS.some((t) => t.id === b.type)) out.push('סוג העסק לא מהרשימה.');
  if (b.hours.length > MAX_HOURS) out.push(`אפשר עד ${MAX_HOURS} שורות של שעות.`);
  b.hours.forEach((h, i) => {
    const n = `שעות פתיחה, שורה ${i + 1}`;
    if (!daysOf(h.days).length) out.push(`${n}: לבחור לפחות יום אחד.`);
    const okOpen = TIME.test(h.opens.trim()), okClose = TIME.test(h.closes.trim());
    if (!okOpen) out.push(`${n}: שעת הפתיחה צריכה להיות בצורה 09:00.`);
    if (!okClose) out.push(`${n}: שעת הסגירה צריכה להיות בצורה 18:00.`);
    // closes before opens = past midnight (the next day — "20:00–02:00"); the same time is not a range
    if (okOpen && okClose && h.closes.trim() === h.opens.trim()) out.push(`${n}: שעת הסגירה צריכה להיות שונה משעת הפתיחה (סגירה אחרי חצות — למשל 20:00 עד 02:00).`);
  });
  if (b.area.replace(/\s+/g, ' ').trim().length > AREA_MAX) out.push(`אזור: עד ${AREA_MAX} תווים.`);
  if (b.priceRange.replace(/\s+/g, ' ').trim().length > PRICE_RANGE_MAX) out.push(`רמת מחירים: עד ${PRICE_RANGE_MAX} תווים.`);
  if (!mapUrlOk(b.mapUrl)) out.push('קישור למפה: כתובת שמתחילה ב-https://');
  return out.map((e) => `עסק מקומי — ${e}`);
}
