import { phoneDigits } from '@/features/crm/crm';

/**
 * Searching the appointments by customer (2.125.0, the owner's request 30.11.2026) — pure logic: what was typed becomes the
 * database's filters, and the same rule in TS (`apptMatches`) for the tests and the fake database. The query itself runs
 * through the browser's Supabase client (`BookingAPI.search`), so the RLS — the business, the locations of the person and the
 * one picked in the switch, "יומן בלבד" — decides what is found, exactly as in the calendar.
 *
 * A name: any part — the first name, the full name, a piece of one ("דנ", "דנה כ"); the words in any order (up to 3 words),
 * spaces, dashes and maqaf between them ignored, ' / ׳ / " / ״ any one of them, niqqud and direction marks dropped, and a word
 * of 3 letters or more that ends in כ / מ / נ / פ / צ (typed half-way) also finds the final form (ך / ם / ן / ף / ץ).
 * A phone: only digits count (spaces, dashes, brackets ignored), 0 / 972 / +972 / 00972 at the start are the same; 3 digits
 * at least.
 */
export const SEARCH_MIN = 2;
export const SEARCH_PAGE = 20;
const MAX_WORDS = 3;

export interface ApptSearch {
  /** ilike patterns for the name (any of them matches), e.g. "%דנה%כהן%" */
  names: string[];
  /** a POSIX regex for the phone column (`imatch`): the digits with anything but a digit between them; null — no phone search */
  phone: string | null;
  /** the phone's digits, as phoneDigits keeps them (for apptMatches) */
  digits: string;
}

const MARKS = /[֑-ֽֿ-ׇ‎‏‪-‮⁦-⁩]/g;   // niqqud / cantillation and direction marks (not the maqaf)
const SEPARATORS = /[\s\-־‐-―]+/;                                         // space, dash, maqaf, en / em dash
const QUOTES = /['"`׳״‘’“”]/g;                              // ' " ׳ ״ and the curly ones

/** the words of a name, cleaned: no character that means something to ilike or to PostgREST's or() (% * , . ( ) \ :) */
export function nameWords(raw: string): string[] {
  return raw.normalize('NFC').replace(MARKS, '').split(SEPARATORS)
    .map((w) => w.replace(/[%*,.()\\:]/g, '').replace(QUOTES, '_').replace(/^_+$/, ''))
    .filter(Boolean);
}

function permutations<T>(list: T[]): T[][] {
  if (list.length <= 1) return [list];
  return list.flatMap((x, i) => permutations([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [x, ...rest]));
}

/** the digits of a phone typed, without the country / trunk prefix: "+972 50-123" → "50123", "050-123" → "50123" */
export function phoneCore(raw: string): string {
  const d = phoneDigits(raw);
  return d.startsWith('972') && d.length > 3 ? d.slice(3) : d;
}

/** what is typed → the filters; null — not enough to search yet */
export function apptSearch(raw: string): ApptSearch | null {
  const text = (raw ?? '').normalize('NFC').replace(MARKS, '').trim();
  if (!text) return null;
  const letters = /\p{L}/u.test(text);
  if (!letters) {
    // a phone (or a piece of one)
    const core = phoneCore(text);
    if (text.replace(/\D/g, '').length < 3 || !core) return null;   // 3 digits typed ("050" — its core is "50")
    return { names: [], phone: core.split('').join('[^0-9]*'), digits: core };
  }
  // a word typed half-way ends in a regular letter that has a final form ("כהנ" of "כהן") — that letter may be either
  const words = nameWords(text).map((w) => (w.length >= 3 && /[כמנפצ]$/.test(w) ? `${w.slice(0, -1)}_` : w));
  if (words.join('').replace(/_/g, '').length < SEARCH_MIN) return null;
  const orders = words.length <= MAX_WORDS ? permutations(words) : [words];
  const names = [...new Set(orders.map((o) => `%${o.join('%')}%`))];
  return { names, phone: null, digits: '' };
}

/** the same rule in TS: does this name / phone match? (the tests and the fake database) */
export function apptMatches(s: ApptSearch, row: { name?: string | null; phone?: string | null }): boolean {
  if (s.phone) return phoneDigits(row.phone ?? '').includes(s.digits);
  const name = (row.name ?? '').normalize('NFC').replace(MARKS, '');
  return s.names.some((p) => likeRegex(p).test(name));
}

/** an ilike pattern as a regex (% any, _ one character, case-insensitive) */
export function likeRegex(pattern: string): RegExp {
  const body = pattern.split('').map((c) => (c === '%' ? '[\\s\\S]*' : c === '_' ? '[\\s\\S]' : c.replace(/[.+?^${}()|[\]\\*]/g, '\\$&'))).join('');
  return new RegExp(`^${body}$`, 'iu');
}

/** PostgREST's or() for the appointments: the name, the phone, and the customers (leads) found the same way */
export function apptOr(s: ApptSearch, leadIds: string[] = []): string {
  return [
    ...s.names.map((p) => `name.ilike.${p}`),
    ...(s.phone ? [`phone.imatch.${s.phone}`] : []),
    ...(leadIds.length ? [`lead_id.in.(${leadIds.join(',')})`] : []),
  ].join(',');
}

/** the leads' or(): the same name / phone rule */
export function leadOr(s: ApptSearch): string {
  return [...s.names.map((p) => `name.ilike.${p}`), ...(s.phone ? [`phone.imatch.${s.phone}`] : [])].join(',');
}
