/**
 * 2.157.0 (security phase 4, migration 20261224009200) — the second factor of the sensitive links: /hc (a copy of a health
 * declaration), /f (form 101) and /join (an invite). Before anything personal is served the page asks for the last 4 digits of
 * the phone the link was sent to (no phone on the card: the staff are asked "to which number was it sent?" before they send it,
 * and the server records it — `link_factor_set`; there is no email factor). The database decides (`link_factor_check`,
 * one locked step): 5 wrong answers lock the link, /hc opens at most 10 times. This file holds only the words and the shapes
 * (the browser and the server share them); the check itself is the server's (`lib/server/link-factor.ts`).
 */
export type LinkKind = 'hc' | 'f101' | 'join';
export type FactorKind = 'phone4';
export type FactorResult = 'ask' | 'ok' | 'wrong' | 'locked' | 'bad_answer' | 'expired' | 'used' | 'revoked' | 'exhausted' | 'no_factor' | 'not_found';

/** what link_factor_check answers (the fields the app reads) */
export interface FactorAnswer {
  result: FactorResult;
  kind?: LinkKind;
  factor?: FactorKind | null;
  attempts_left?: number | null;
  opens_left?: number | null;
  id?: string;
  business_id?: string;
}

/** what the page gets (never the phone — only which kind of answer to give and how many tries are left) */
export interface FactorAsk { factor: FactorKind; attemptsLeft: number }

export const FACTOR_RESULTS: readonly FactorResult[] = ['ask', 'ok', 'wrong', 'locked', 'bad_answer', 'expired', 'used', 'revoked', 'exhausted', 'no_factor', 'not_found'];
export const isFactorAnswer = (x: unknown): x is FactorAnswer =>
  Boolean(x && typeof x === 'object' && FACTOR_RESULTS.includes((x as FactorAnswer).result));

/** the question on the screen */
export const FACTOR_PROMPT: Record<FactorKind, string> = {
  phone4: 'לאבטחת המידע, הקלידו את 4 הספרות האחרונות של מספר הטלפון שאליו נשלח הקישור',
};
export const FACTOR_LABEL: Record<FactorKind, string> = { phone4: '4 הספרות האחרונות' };
/** only the factor there is (a server's answer is never trusted to name another) */
export const isFactorKind = (x: unknown): x is FactorKind => x === 'phone4';

/** the text of a link that is not opened (or not yet): Hebrew, short, never what the link holds */
export function factorMessage(result: FactorResult, attemptsLeft?: number | null, _factor?: FactorKind | null): string {
  switch (result) {
    case 'wrong': {
      const n = Math.max(0, Number(attemptsLeft ?? 0));
      return n === 1 ? 'הספרות לא תואמות. נשאר ניסיון אחד, ואחריו הקישור יינעל.' : `הספרות לא תואמות. נשארו ${n} ניסיונות.`;
    }
    case 'bad_answer': return 'נא להקליד 4 ספרות.';
    case 'locked': return 'הקישור ננעל. בקשו מהעסק קישור חדש.';
    case 'expired': return 'הקישור פג. בקשו מהעסק קישור חדש.';
    case 'exhausted': return 'הקישור כבר נפתח מספר הפעמים המרבי. בקשו מהעסק קישור חדש.';
    case 'used': return 'הקישור כבר שימש. בקשו מהעסק קישור חדש.';
    case 'revoked': return 'הקישור בוטל. בקשו מהעסק קישור חדש.';
    case 'no_factor': return 'לא ניתן לאמת את הקישור הזה. פנו לעסק לקישור חדש.';
    case 'not_found': return 'הקישור לא נמצא.';
    default: return '';
  }
}

/** the HTTP status of a result that is not served */
export const factorStatus = (r: FactorResult): number =>
  r === 'not_found' ? 404 : r === 'wrong' || r === 'bad_answer' ? 403 : r === 'locked' ? 423 : r === 'no_factor' ? 403 : 410;

/** what the browser may send: digits (4 or the whole number) — trimmed, at most 320 characters; else null */
export function cleanAnswer(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s && s.length <= 320 ? s : null;
}

/** the page checks the shape before it sends (the database checks again — a bad shape is never counted) */
export const answerOk = (_factor: FactorKind, v: string) => v.replace(/\D/g, '').length >= 4;

/**
 * 2.157.0 — the number a link is sent to, when the card has none: the staff type it ("לאיזה מספר נשלח הקישור?"), and the server
 * keeps only the hash of its last 4 digits on the link (link_factor_set). A number to WhatsApp: 9 to 15 digits (an Israeli
 * 05X-XXXXXXX, or international). '' — not a number.
 */
export function sendPhone(v: unknown): string {
  if (typeof v !== 'string') return '';
  let d = v.replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0')) d = `972${d.slice(1)}`;
  d = d.replace(/\D/g, '');
  return /^[1-9]\d{8,14}$/.test(d) ? d : '';
}
/**
 * has the card a phone the database takes as the factor (link_factor_norm: 4 digits or more)? The server (link-phone.ts) and
 * every screen that decides "ask for the number first" use this one rule — "אין" or "12" on the card is no phone.
 */
export const cardPhoneOk = (phone: unknown) => String(phone ?? '').replace(/\D/g, '').length >= 4;
/** the code and the words when a link needs the number first (the screens open the question on this code) */
export const PHONE_NEEDED = { code: 'phone_needed', message: 'לאיזה מספר נשלח הקישור? אין טלפון בכרטיס.' } as const;
export const PHONE_QUESTION = 'לאיזה מספר נשלח הקישור?';
/** a factor that could not be recorded: the link is not handed out */
export const FACTOR_SET_FAILED = { code: 'factor_failed', message: 'לא הצלחנו לאבטח את הקישור, ולכן הוא לא נשלח. נסו שוב.' } as const;
