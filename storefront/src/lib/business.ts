/**
 * 2.133: a local business for Google — settings.business in the theme (store_theme_versions.settings, no migration):
 * { type, hours: [{ days, opens, closes }], area, mapUrl, priceRange }. The dashboard's copy of these lists and rules is
 * src/features/store/business.ts (tests/store-business.test.ts compares them). Every value is checked here: a type from the
 * list, hours "HH:MM" (closes before opens = the next day, past midnight; never the same time), days from the list, an https
 * map link — anything else is dropped. Absent (or nothing valid) = null, and the site is exactly as it was: the home page keeps
 * its Organization, the footer has no hours. Any one valid value (hours, a map link, an area…) is kept and shown.
 */
export const BUSINESS_TYPES = [
  'LocalBusiness', 'BeautySalon', 'HairSalon', 'NailSalon', 'DaySpa', 'HealthAndBeautyBusiness', 'Store', 'ProfessionalService',
] as const;
export type BusinessType = typeof BUSINESS_TYPES[number];
/** schema.org's days, in its order (Monday first) — how they are saved */
export const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'] as const;
export type Day = typeof DAYS[number];
export const DAY_NAMES: Record<Day, string> = { Mo: 'Monday', Tu: 'Tuesday', We: 'Wednesday', Th: 'Thursday', Fr: 'Friday', Sa: 'Saturday', Su: 'Sunday' };
/** the Hebrew names, in an Israeli week (Sunday first) — how the site shows them */
export const DAYS_HE: readonly Day[] = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
export const DAY_HE: Record<Day, string> = { Su: 'ראשון', Mo: 'שני', Tu: 'שלישי', We: 'רביעי', Th: 'חמישי', Fr: 'שישי', Sa: 'שבת' };
export const MAX_HOURS = 7;
export const AREA_MAX = 60;
export const PRICE_RANGE_MAX = 10;
export const MAP_URL_MAX = 300;
/** a time of day: 00:00–23:59 */
export const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface Hours { days: Day[]; opens: string; closes: string }
export interface Business { type: BusinessType | null; hours: Hours[]; area: string; mapUrl: string; priceRange: string }

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const line = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** a row of hours as the site accepts it — known days (once each, in order), "HH:MM", closes ≠ opens (closes earlier =
 *  past midnight, the next day — "20:00–02:00"); else null */
export function hoursOf(v: unknown): Hours | null {
  const o = obj(v);
  const days = Array.isArray(o.days) ? DAYS.filter((d) => (o.days as unknown[]).includes(d)) : [];
  const opens = typeof o.opens === 'string' ? o.opens.trim() : '', closes = typeof o.closes === 'string' ? o.closes.trim() : '';
  if (!days.length || !TIME.test(opens) || !TIME.test(closes) || closes === opens) return null;
  return { days, opens, closes };
}

/** an https address (a map) — nothing that could close an attribute or a script */
export function mapUrlOf(v: unknown): string {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  if (!s || s.length > MAP_URL_MAX || !/^https:\/\/[^\s<>"'\\]+$/.test(s)) return '';
  try { return new URL(s).protocol === 'https:' ? s : ''; } catch { return ''; }
}

/** settings.business, checked; null only when nothing at all is valid — a map link alone still shows in the footer */
export function businessOf(raw: unknown): Business | null {
  const o = obj(raw);
  const type = (BUSINESS_TYPES as readonly unknown[]).includes(o.type) ? o.type as BusinessType : null;
  const hours = (Array.isArray(o.hours) ? o.hours.slice(0, MAX_HOURS) : []).map(hoursOf).filter((h): h is Hours => h !== null);
  const b: Business = { type, hours, area: line(o.area, AREA_MAX), mapUrl: mapUrlOf(o.mapUrl), priceRange: line(o.priceRange, PRICE_RANGE_MAX) };
  return b.type || b.hours.length || b.area || b.mapUrl || b.priceRange ? b : null;
}

/** a row's days in Hebrew, Sunday first: three or more days in a row → "ראשון–חמישי", else "שני, רביעי" */
export function daysLabel(days: readonly Day[]): string {
  const idx = DAYS_HE.map((d, i) => (days.includes(d) ? i : -1)).filter((i) => i >= 0);
  const runs: number[][] = [];
  for (const i of idx) { const r = runs[runs.length - 1]; if (r && r[r.length - 1] === i - 1) r.push(i); else runs.push([i]); }
  return runs.map((r) => (r.length >= 3 ? `${DAY_HE[DAYS_HE[r[0]]]}–${DAY_HE[DAYS_HE[r[r.length - 1]]]}` : r.map((i) => DAY_HE[DAYS_HE[i]]).join(', '))).join(', ');
}

/** the rows the site shows (footer, contact): the days in Hebrew and the hours */
export const hoursRows = (b: Business | null): { days: string; time: string }[] =>
  (b?.hours ?? []).map((h) => ({ days: daysLabel(h.days), time: `${h.opens}–${h.closes}` }));
