/**
 * 2.166.0 — "⭐ בקשת ביקורת" (migration 20261230010100): after an appointment is marked "הגיע/ה", a button opens WhatsApp to the
 * client with the business's text and its Google review link — from the WhatsApp of the person who presses it (never Dream's
 * number). The link and the text — the business's, in its booking settings, set by the owner only (the database checks it too).
 */
import { formatIL } from '@/lib/il-time';

/** where the link goes in the text */
export const REVIEW_LINK_TOKEN = '{קישור}';
export const REVIEW_URL_MAX = 500;
export const REVIEW_MESSAGE_MAX = 1000;

/** the text a business starts with (Sagit's, 30.12.2026) — every business may change it */
export const DEFAULT_REVIEW_MESSAGE = [
  'אהובה, תודה שהגעת אליי ❤️',
  'אשמח שתקדישי לי שתי דקות מזמנך ותשתפי בחוויית השירות שלך, כדי שגם נשים נוספות יוכלו להכיר וליהנות מהשירות שלי.',
  REVIEW_LINK_TOKEN,
  'תודה על הפרגון! ❤️',
].join('\n');

/** the activity on the client card — and how a sent one is found again */
export const REVIEW_SENT = 'נשלחה בקשת ביקורת';

/** a review link: empty (no button), or one https address — the same rule as booking_settings_review_check */
export function reviewUrlProblem(raw: string): string | null {
  const u = raw.trim();
  if (!u) return null;
  if (u.length > REVIEW_URL_MAX) return `הקישור ארוך מדי (עד ${REVIEW_URL_MAX} תווים).`;
  if (!/^https:\/\/[^\s<>"]+$/.test(u)) return 'הקישור צריך להתחיל ב-https:// ובלי רווחים — העתיקו אותו מ"פרופיל העסק" בגוגל.';
  try { new URL(u); } catch { return 'הקישור לא תקין — העתיקו אותו שוב מגוגל.'; }
  return null;
}

export function reviewMessageProblem(raw: string): string | null {
  return raw.length > REVIEW_MESSAGE_MAX ? `ההודעה ארוכה מדי (עד ${REVIEW_MESSAGE_MAX} תווים).` : null;
}

/** the message the client gets: the link where {קישור} is (every place), else at the end; an empty text — the default one */
export function reviewText(message: string, url: string): string {
  const link = url.trim();
  const text = message.trim() || DEFAULT_REVIEW_MESSAGE;
  if (text.includes(REVIEW_LINK_TOKEN)) return text.split(REVIEW_LINK_TOKEN).join(link);
  return `${text}\n${link}`;
}

/** the button: an appointment the client came to ("הגיע/ה"), a link set by the business, and a phone to send to */
export function reviewButton(a: { status: string }, url: string | null | undefined, phoneOk: boolean): boolean {
  return a.status === 'done' && !!url && !reviewUrlProblem(url) && phoneOk;
}

/** the activity of one appointment's request: its service and its start (Israel time) — so another appointment's never counts */
export function reviewActivityBody(a: { serviceName: string; start: string }): string {
  return `${REVIEW_SENT}: ${a.serviceName || 'טיפול'} · ${formatIL(a.start)}`;
}

/** when the request for this appointment was sent: the latest activity of the client with this appointment's own line
 *  (also when the client came early — the time does not matter, only which appointment) */
export function reviewSentAt(acts: readonly { leadId: string; body: string; at: string }[], a: { leadId: string | null; serviceName: string; start: string }): string | null {
  if (!a.leadId) return null;
  const body = reviewActivityBody(a);
  let best: string | null = null;
  for (const x of acts) {
    if (x.leadId === a.leadId && x.body === body && (best === null || Date.parse(x.at) > Date.parse(best))) best = x.at;
  }
  return best;
}
