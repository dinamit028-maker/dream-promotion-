import { phoneDigits } from '@/features/crm/crm';

/**
 * Searching the appointments by customer (2.125.0, the owner's request 30.11.2026) — pure logic: what was typed becomes the
 * database's filters, and the same rule in TS (`apptMatches`) for the tests and the fake database. The query itself runs
 * through the browser's Supabase client (`BookingAPI.search`), so the RLS — the business, the locations of the person and the
 * one picked in the switch, "יומן בלבד" — decides what is found, exactly as in the calendar.
 *
 * A name: any part — the first name, the full name, a piece of one ("דנ", "דנה כ"); the words in any order (up to 3 words),
 * spaces, dashes and maqaf between them ignored, ' / ׳ / " / ״ any one of them, niqqud and direction marks dropped, and a word
 * of 3 letters or more that ends in כ / מ / נ / פ / צ — the last word, the one being typed — finds that letter or its final form
 * (ך / ם / ן / ף / ץ), only those two.
 * A phone: only digits count (spaces, dashes, brackets ignored), 0 / 972 / +972 / 00972 at the start are the same; 3 digits
 * at least after that prefix. Typed with the prefix ("050-12") — the number starts with them; without ("1234567") — anywhere in it.
 */
export const SEARCH_MIN = 2;
export const SEARCH_PAGE = 20;
/** the customers (leads) looked up for a search — the newest ones; more — the screen asks to type more */
export const SEARCH_LEADS = 100;
/** an appointment that started up to this long ago is still "upcoming" (it is on now) */
export const UPCOMING_GRACE_MIN = 60;
/** the moment between "upcoming" and "past" */
export const searchSince = (now = Date.now()) => new Date(now - UPCOMING_GRACE_MIN * 60_000).toISOString();
/** which section an appointment belongs in */
export const searchWhen = (startIso: string, since: string): 'upcoming' | 'past' => (new Date(startIso).toISOString() >= since ? 'upcoming' : 'past');
const MAX_WORDS = 3;

export interface ApptSearch {
  /** ilike patterns for the name (any of them matches), e.g. "%דנה%כהן%" */
  names: string[];
  /** POSIX regexes for the phone column (`imatch`, any of them matches): the digits with anything but a digit between them —
   *  anchored to the number's start (after 0 / 972 / 00972) when a prefix was typed; [] — no phone search */
  phones: string[];
  /** the phone's digits without the prefix (for apptMatches) */
  digits: string;
  /** a prefix (0 / 972 / +972 / 00972) was typed: the number must start with these digits */
  anchored: boolean;
}

const MARKS = /[֑-ֽֿ-ׇ‎‏‪-‮⁦-⁩]/g;   // niqqud / cantillation and direction marks (not the maqaf)
const SEPARATORS = /[\s\-\u05BE\u2010-\u2015,.:]+/;                                      // space, dash, maqaf, en / em dash, comma, period, colon
const QUOTES = /['"`׳״‘’“”]/g;                              // ' " ׳ ״ and the curly ones

/** the words of a name, cleaned: comma, period and colon split words ("דנה,לוי" — two words); no character that means
 *  something to ilike or to PostgREST's or() is left (% * ( ) \ are dropped) */
export function nameWords(raw: string): string[] {
  return raw.normalize('NFC').replace(MARKS, '').split(SEPARATORS)
    .map((w) => w.replace(/[%*()\\]/g, '').replace(QUOTES, '_').replace(/^_+$/, ''))
    .filter(Boolean);
}

const FINAL: Record<string, string> = { 'כ': 'ך', 'מ': 'ם', 'נ': 'ן', 'פ': 'ף', 'צ': 'ץ' };
/** every way to spell the words, one form of each */
const spellings = (forms: string[][]): string[][] =>
  forms.reduce<string[][]>((acc, f) => acc.flatMap((a) => f.map((x) => [...a, x])), [[]]);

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
    const typed = text.replace(/\D/g, '');
    const anchored = /^(0|972)/.test(typed);
    const core = anchored ? typed.replace(/^(00972|972|0)/, '') : typed;
    if (core.length < 3) return null;   // 3 digits after the prefix ("050" — its core is "50": not yet; "972" alone — nothing yet)
    const seq = core.split('').join('[^0-9]*');
    // no brackets or "|" — PostgREST's or() would read them; one regex for each prefix instead
    const phones = anchored ? ['0', '972', '00[^0-9]*972'].map((p) => `^[^0-9]*${p}[^0-9]*${seq}`) : [seq];
    return { names: [], phones, digits: core, anchored };
  }
  // a word typed half-way ends in a regular letter that has a final form ("כהנ" of "כהן"): that letter — or its final form
  const words = nameWords(text);
  if (words.join('').replace(/_/g, '').length < SEARCH_MIN) return null;
  // only the last word is the one being typed — and the patterns stay few (the address of the query has a length)
  const forms = words.map((w, i) => (i === words.length - 1 && w.length >= 3 && FINAL[w.slice(-1)] ? [w, w.slice(0, -1) + FINAL[w.slice(-1)]] : [w]));
  const orders = forms.length <= MAX_WORDS ? permutations(forms) : [forms];
  const names = [...new Set(orders.flatMap((o) => spellings(o)).map((o) => `%${o.join('%')}%`))];
  return { names, phones: [], digits: '', anchored: false };
}

/** the same rule in TS: does this name / phone match? (the tests and the fake database) */
export function apptMatches(s: ApptSearch, row: { name?: string | null; phone?: string | null }): boolean {
  if (s.phones.length) {
    const d = phoneDigits(row.phone ?? '');
    return s.anchored ? d.startsWith(`972${s.digits}`) : d.includes(s.digits);
  }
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
    ...s.phones.map((r) => `phone.imatch.${r}`),
    ...(leadIds.length ? [`lead_id.in.(${leadIds.join(',')})`] : []),
  ].join(',');
}

/** the leads' or(): the same name / phone rule */
export function leadOr(s: ApptSearch): string {
  return [...s.names.map((p) => `name.ilike.${p}`), ...s.phones.map((r) => `phone.imatch.${r}`)].join(',');
}
