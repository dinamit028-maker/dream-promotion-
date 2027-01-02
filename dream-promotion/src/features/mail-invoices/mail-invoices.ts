import { israelParts, israelToIso } from '@/lib/il-time';
import { csvCell } from '@/lib/csv-safe';
import { ils } from '@/features/register/money';
import { ag } from '@/features/finance/vat';

/**
 * 2.161.0 — "חשבוניות מהמייל" (migration 20261228009600; the owner's decisions of 26.12.2026 are final). Every business gets its
 * own forwarding address on a subdomain of Dream (`<code>@<MAIL_INVOICES_DOMAIN>`); the business forwards its supplier invoices
 * there from Gmail. Only the attachments are kept (PDF / pictures), filed by month → category.
 * ARCHIVE ONLY: nothing here creates an expense, a document, a payment or anything in the books — phase 2 (later) feeds the
 * expense form. The AI's values (supplier, date, total, currency, a category) are an estimate ("הערכה") until a person edits.
 * Pure: the screen, the server, the ZIP and the tests use the same rules. Money in whole agorot (integers) only.
 */

export const MAIL_MIGRATION = 'צריך להריץ את מיגרציה 20261228009600 (חשבוניות מהמייל) ב-Supabase לפני שהמסך הזה עובד.';

/** the fixed list (id → label) — the same ids as the migration's check (tests/mail-invoices.test.ts compares) */
export const MAIL_CATEGORIES = [
  { id: 'business', label: 'קניות לעסק' },
  { id: 'cleaning', label: 'ניקיון' },
  { id: 'equipment', label: 'ציוד' },
  { id: 'renovation', label: 'שיפוץ' },
  // 2.162.0 (Aviv): electricity, water, gas, phone, internet, arnona — no longer "other"
  { id: 'utilities', label: 'חשבונות שוטפים' },
  // 2.170.0 (Aviv, 2.1.2027): paid advertising — Meta (Facebook / Instagram), Google Ads, TikTok … (migration 10400)
  { id: 'advertising', label: 'פרסום' },
  { id: 'private', label: 'קניות פרטיות' },
  { id: 'other', label: 'אחר' },
] as const;
export type MailCategory = (typeof MAIL_CATEGORIES)[number]['id'];
export const NO_CATEGORY_LABEL = 'ללא קטגוריה';
export const isMailCategory = (v: unknown): v is MailCategory => typeof v === 'string' && MAIL_CATEGORIES.some((c) => c.id === v);
export const mailCategoryLabel = (id: string | null | undefined) => MAIL_CATEGORIES.find((c) => c.id === id)?.label ?? NO_CATEGORY_LABEL;

/**
 * The expense categories (expenses.ts) that are obviously one of ours. Only the same thing under the same name — anything else
 * is left to the model's own pick from our list (asked in the same call, `mailCategory`), or to the person.
 */
export const OBVIOUS_FROM_EXPENSE: Readonly<Record<string, MailCategory>> = { equipment: 'equipment' };
/** the category the AI suggests: the obvious mapping of the expense category, else the model's pick of our ids, else none */
export function suggestedCategory(expenseCategory: unknown, modelPick: unknown): MailCategory | null {
  if (typeof expenseCategory === 'string' && OBVIOUS_FROM_EXPENSE[expenseCategory]) return OBVIOUS_FROM_EXPENSE[expenseCategory];
  return isMailCategory(modelPick) ? modelPick : null;
}

// ---- the address -------------------------------------------------------------------------------------------------------------
/** a code of an inbox: 10 lower-case letters / digits (the database makes it — random, unique) */
export const CODE_RE = /^[a-z0-9]{10}$/;
export const isInboxCode = (v: unknown): v is string => typeof v === 'string' && CODE_RE.test(v);
/** the subdomain from the environment: a host name only, lower case ('' when it is not one) */
export function cleanDomain(raw: string | undefined | null): string {
  const d = String(raw ?? '').trim().toLowerCase().replace(/^@/, '').replace(/\.$/, '');
  return /^(?=.{4,190}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d) ? d : '';
}
export const inboxAddress = (code: string, domain: string) => `${code}@${domain}`;
/** "Name <a@b.c>" / "a@b.c" → "a@b.c" in lower case ('' when it is not an address) */
export function bareAddress(raw: unknown): string {
  const s = String(raw ?? '').trim();
  const m = /<([^<>\s]+@[^<>\s]+)>/.exec(s);
  const a = (m ? m[1] : s).trim().toLowerCase();
  return /^[^\s@<>]+@[^\s@<>]+$/.test(a) ? a : '';
}
/** the codes of the recipients that are ours: to ∪ received_for, on our domain exactly, a valid code — each once */
export function codesFor(recipients: unknown[], domain: string): string[] {
  if (!domain) return [];
  const out = new Set<string>();
  for (const r of recipients) {
    const a = bareAddress(r);
    const at = a.lastIndexOf('@');
    if (at < 1 || a.slice(at + 1) !== domain) continue;
    const local = a.slice(0, at).split('+')[0];
    if (isInboxCode(local)) out.add(local);
  }
  return [...out];
}

// ---- Gmail's forwarding confirmation -----------------------------------------------------------------------------------------
export const GMAIL_FORWARDING_SENDER = 'forwarding-noreply@google.com';
export const isGmailConfirmation = (from: unknown) => bareAddress(from) === GMAIL_FORWARDING_SENDER;
/**
 * The only link of Gmail's confirmation that may be shown: https on mail.google.com or mail-settings.google.com with a path
 * /mail/vf-… — the same rule as the database (mail_invoice_gmail_confirm_save; mail-invoices.test.ts compares the two texts), and
 * only from a mail Google signed (gmailVerified).
 */
export const GMAIL_LINK_SQL = '^https://(mail|mail-settings)\\.google\\.com/mail/vf-[^[:space:]]*$';
export const GMAIL_LINK_RE = /^https:\/\/(mail|mail-settings)\.google\.com\/mail\/vf-\S*$/;
export function googleLink(raw: string): string | null {
  const t = String(raw ?? '').replace(/[).,;'"\]>]+$/, '');
  if (t.length > 2000 || !GMAIL_LINK_RE.test(t)) return null;
  try {
    const u = new URL(t);
    if (u.username || u.password || u.port) return null;
    return t;
  } catch { return null; }
}
/**
 * Gmail's confirmation mail is trusted (its link shown) only by an Authentication-Results header that OUR receiver stamped: its
 * authserv-id (the first token before the first ';' — RFC 8601 §2.2) equals `authservId` (MAIL_INVOICES_AUTHSERV_ID, set by Aviv
 * after looking at a real confirmation in Resend; exact, case-insensitive), with dkim=pass and header.d=google.com. Every
 * Authentication-Results value is checked (an array's element = one header; one string — split at new lines only, never a comma); one of another receiver (or a
 * sender's own) never counts. No authservId → never verified (the code only).
 */
export function gmailVerified(headers: unknown, authservId: string | null | undefined): boolean {
  const want = String(authservId ?? '').trim().toLowerCase();
  if (!want || !headers || typeof headers !== 'object') return false;
  const values: string[] = [];
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    if (k.toLowerCase() !== 'authentication-results') continue;
    // an array's element = exactly one header; one string = headers joined by new lines only (never split on a comma — a
    // foreign header's own text could then carry our authserv-id)
    if (Array.isArray(v)) values.push(...v.map((x) => String(x ?? '')));
    else values.push(...splitHeaders(String(v ?? '')));
  }
  return values.some((one) => {
    const parts = splitTop(one, (t, i) => t[i] === ';').map(stripCfws);
    const id = (parts[0] ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    return id === want && parts.slice(1).some((part) => /^\s*dkim\s*=\s*pass(?=\s|$)/i.test(part)
      && (/(?:^|\s)header\.d\s*=\s*google\.com(?=\s|$)/i.test(part) || /(?:^|\s)header\.i\s*=\s*[^\s@]*@google\.com(?=\s|$)/i.test(part)));
  });
}
/**
 * RFC 8601 / 5322 lexing, enough for the check: a ';' (a result's end), a new line or a comma between two headers — only outside
 * a quoted string ("…", with \-escapes) and a comment ((…), nested). Text a sender chose (a quoted smtp.mailfrom, a comment) can
 * never make a result or a header of its own.
 */
function splitTop(s: string, sep: (t: string, i: number) => boolean): string[] {
  const out: string[] = [];
  let cur = '', quote = false, depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if ((quote || depth) && c === '\\') { cur += c + (s[i + 1] ?? ''); i++; continue; }
    if (quote) { if (c === '"') quote = false; cur += c; continue; }
    if (c === '(') depth++;
    else if (c === ')' && depth) depth--;
    else if (c === '"' && !depth) quote = true;
    else if (!depth && sep(s, i)) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out;
}
/** several Authentication-Results joined into one value: only at a new line that does not fold (outside quotes / comments) */
const splitHeaders = (s: string) => splitTop(s, (t, i) => t[i] === '\n' && /\S/.test(t[i + 1] ?? ''));
/** a result without its comments and quoted strings (their text is never a property of the result) */
function stripCfws(s: string): string {
  let t = s.replace(/"(?:\\.|[^"\\])*"/g, '""');
  for (let k = 0; k < 10 && /\([^()]*\)/.test(t); k++) t = t.replace(/\((?:\\.|[^()\\])*\)/g, ' ');
  return t.replace(/\s+/g, ' ');
}
/**
 * The confirmation code (a run of digits — Gmail sends 9; 6–12 accepted) and the confirmation link (only https mail.google.com /
 * mail-settings.google.com with the path /mail/vf- — GMAIL_LINK_RE, the migration's rule) from the text of Gmail's mail. Either may be missing (null) — never guessed.
 */
export function parseGmailConfirmation(text: string): { code: string | null; url: string | null } {
  // the link — only of mail.google.com / mail-settings.google.com /mail/vf- (googleLink); shown only when the mail is verified
  const t = String(text ?? '').slice(0, 20000);
  const near = /(?:confirmation code|קוד\s+(?:ה)?אישור|code)[^0-9]{0,40}(\d{6,12})\b/i.exec(t);
  const code = near ? near[1] : /\(#(\d{6,12})\)/.exec(t)?.[1] ?? null;
  let url: string | null = null;
  for (const m of t.matchAll(/https:\/\/[^\s<>"']+/g)) { const ok = googleLink(m[0]); if (ok) { url = ok; break; } }
  return { code, url };
}

// ---- attachments -------------------------------------------------------------------------------------------------------------
export const KEEP_TYPES: Readonly<Record<string, string>> = {
  'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic',
};
export const MAX_FILE_BYTES = 15 * 1024 * 1024;
export const MAX_FILES_PER_MAIL = 20;
const typeOf = (v: unknown) => String(v ?? '').toLowerCase().split(';')[0].trim();
type AttLike = { content_type?: unknown; size?: unknown; content_disposition?: unknown; content_id?: unknown };
/** a picture shown inside the mail's text: inline with a content id (an inline PDF is not one) */
export const isInlinePicture = (a: AttLike) => String(a.content_disposition ?? '').toLowerCase().startsWith('inline') && Boolean(a.content_id)
  && typeOf(a.content_type).startsWith('image/');
/** an inline picture this small is a signature's logo / an icon — not kept (counted); a bigger one (a receipt's photo that a
 *  phone's mail app sent inline) is kept */
export const INLINE_LOGO_BYTES = 50 * 1024;
export const isInlineLogo = (a: AttLike, bytes?: number) => {
  if (!isInlinePicture(a)) return false;
  const n = bytes ?? (Number.isFinite(Number(a.size)) && a.size !== null && a.size !== undefined && a.size !== '' ? Number(a.size) : NaN);
  return Number.isFinite(n) && n < INLINE_LOGO_BYTES;
};
export interface AttachmentPlan<T> { keep: T[]; skipped: { tooMany: number; tooLarge: number; inline: number } }
/**
 * Which attachments of a mail are downloaded: not a small inline picture (told under 50 KB — a logo), not told to be over 15 MB,
 * at most 20. The TYPE is never
 * decided here — the bytes decide after the download (sniffType: a PDF labelled application/octet-stream is kept, an HTML page
 * labelled PDF is not). What is left out is counted (shown on the mail's row).
 */
export function planAttachments<T extends AttLike>(list: T[]): AttachmentPlan<T> {
  const docs = list.filter((a) => !isInlineLogo(a));
  const sized = docs.filter((a) => !(Number(a.size) > MAX_FILE_BYTES));
  return { keep: sized.slice(0, MAX_FILES_PER_MAIL),
    skipped: { tooLarge: docs.length - sized.length, tooMany: Math.max(0, sized.length - MAX_FILES_PER_MAIL), inline: list.length - docs.length } };
}
export const keptAttachments = <T extends AttLike>(list: T[]): T[] => planAttachments(list).keep;
/** "N קבצים לא נשמרו — …" on a mail's row (the database's skipped_files), or '' */
export function skippedNote(n: unknown): string {
  const k = Math.max(0, Math.trunc(Number(n) || 0));
  if (!k) return '';
  return `${k === 1 ? 'קובץ אחד לא נשמר' : `${k} קבצים לא נשמרו`} — לא PDF / תמונה, גדול מ-15MB, מעבר ל-20 קבצים במייל, תמונה קטנה בגוף המייל (לוגו), או שלא הצלחנו להוריד`;
}
/** the first bytes say what the file really is (a mail's content type is the sender's word) — null when not one of ours */
export function sniffType(b: Uint8Array): string | null {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  if (at(0, 0x25, 0x50, 0x44, 0x46, 0x2d)) return 'application/pdf';            // %PDF-
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp'; // RIFF....WEBP
  if (at(4, 0x66, 0x74, 0x79, 0x70)) {                                           // ....ftyp + a HEIF brand
    const brand = String.fromCharCode(...b.slice(8, 12));
    if (/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(brand)) return 'image/heic';
  }
  return null;
}
export const extOf = (contentType: string) => KEEP_TYPES[typeOf(contentType)] ?? 'bin';

// ---- months ------------------------------------------------------------------------------------------------------------------
export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const isMonth = (v: unknown): v is string => typeof v === 'string' && MONTH_RE.test(v);
/** the month of a file: its document's date when read, else the day it was received — in Israel (a mail at 01:30 on the 1st is of that month) */
export const monthOf = (docDate: string | null | undefined, receivedAt: string | Date | number) =>
  (docDate && /^\d{4}-\d{2}-\d{2}$/.test(docDate) ? docDate : israelParts(new Date(receivedAt)).date).slice(0, 7);
/** a month's first and next month's first moment, in Israel, as ISO (for "received in this month") */
export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return { from: israelToIso(`${month}-01`, '00:00'), to: israelToIso(`${next}-01`, '00:00') };
}
/**
 * 2.170.0 — a year of one category (or all, `null`; 'none' — no category): the 12 months January–December, each with its files
 * and its ILS total (duplicates and "לא חשבונית" are out, as in the summary), and the year's total. A month with no file of it:
 * count 0, has false ("—", never ₪0). Private purchases are in only when chosen (as a category), never in "all".
 */
export interface YearRow { month: string; count: number; totalAgorot: number; estimate: boolean; has: boolean;
  /** of the whole month (the summary does not split them by category): files not read yet / in another currency — not in a sum */
  pending: number; foreign: number }
export function yearTable(summaries: MonthSummary[], year: number, category: string | null): { rows: YearRow[]; count: number; totalAgorot: number; estimate: boolean } {
  const by = new Map(summaries.map((s) => [s.month, s]));
  const rows = Array.from({ length: 12 }, (_, i) => {
    const month = `${year}-${String(i + 1).padStart(2, '0')}`;
    const s = by.get(month);
    const cats = !s ? [] : category ? [s.byCategory[category]].filter(Boolean) : Object.entries(s.byCategory).filter(([k]) => k !== PRIVATE_CATEGORY).map(([, v]) => v);
    const count = cats.reduce((t, c) => t + (c?.count ?? 0), 0);
    const totalAgorot = cats.reduce((t, c) => t + (c?.totalAgorot ?? 0), 0);
    return { month, count, totalAgorot, estimate: cats.some((c) => (c?.estimates ?? 0) > 0), has: count > 0, pending: s?.pending ?? 0, foreign: s?.foreign ?? 0 };
  });
  return { rows, count: rows.reduce((t, r) => t + r.count, 0), totalAgorot: rows.reduce((t, r) => t + r.totalAgorot, 0), estimate: rows.some((r) => r.estimate) };
}
/** the newest year with a file of the category (all but private when null); this year when none */
export function latestYearOf(summaries: MonthSummary[], category: string | null, thisYear: number): number {
  const has = (s: MonthSummary) => (category ? (s.byCategory[category]?.count ?? 0) > 0 : Object.entries(s.byCategory).some(([k, v]) => k !== PRIVATE_CATEGORY && v.count > 0));
  const y = summaries.filter(has).map((s) => Number(s.month.slice(0, 4))).filter((v) => v <= thisYear).sort((a, b) => b - a)[0];
  return y ?? thisYear;
}
/** the years that have a month in the summary, newest first (this year always) */
export const summaryYears = (summaries: MonthSummary[], thisYear: number) =>
  [...new Set([thisYear, ...summaries.map((s) => Number(s.month.slice(0, 4)))])].filter((y) => y >= 2000 && y <= thisYear).sort((a, b) => b - a);
/** the 12 months that end with `last` (oldest first) */
export function last12(last: string): string[] {
  const [y, m] = last.split('-').map(Number);
  return Array.from({ length: 12 }, (_, i) => {
    const k = y * 12 + (m - 1) - (11 - i);
    return `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, '0')}`;
  });
}
const HE_MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
export const monthLabel = (month: string) => `${HE_MONTHS[Number(month.slice(5, 7)) - 1] ?? ''} ${month.slice(0, 4)}`;

// ---- a file ------------------------------------------------------------------------------------------------------------------
export type AiStatus = 'pending' | 'done' | 'failed' | 'skipped_quota';
export interface MailFile {
  id: string; messageId: string; filename: string; contentType: string; size: number; month: string; category: MailCategory | null;
  supplier: string | null; docDate: string | null; totalAgorot: number | null; currency: string; aiStatus: AiStatus; aiAt: string | null;
  editedAt: string | null; hidden: boolean; createdAt: string;
  /** what a person set (or confirmed) — the AI never writes over these (the database's edited_fields) */
  editedFields: string[];
  /** 2.163.0 (migration 9800): how it came ('attachment' / 'eml' / 'link' / 'raw'); the older file it is the same document as
   *  ("כפילות" — out of the sums and the ZIP); why a person should check it (review_reason) */
  source?: string; duplicateOf?: string | null; reviewReason?: string | null;
  invoiceNumber?: string | null; docType?: string | null;
}
const intOrNull = (v: unknown) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Math.trunc(Number(v)));
export const toMailFile = (r: any): MailFile => ({
  id: String(r.id), messageId: String(r.message_id ?? ''), filename: String(r.filename ?? ''), contentType: String(r.content_type ?? ''), size: Number(r.size ?? 0),
  month: String(r.month ?? ''), category: isMailCategory(r.category) ? r.category : null, supplier: r.supplier ?? null, docDate: r.doc_date ?? null,
  totalAgorot: intOrNull(r.total_agorot), currency: String(r.currency ?? 'ILS') || 'ILS',
  aiStatus: (['pending', 'done', 'failed', 'skipped_quota'].includes(r.ai_status) ? r.ai_status : 'pending') as AiStatus,
  aiAt: r.ai_at ?? null, editedAt: r.edited_at ?? null, hidden: r.hidden === true, createdAt: String(r.created_at ?? ''),
  editedFields: Array.isArray(r.edited_fields) ? r.edited_fields.map(String) : [],
  ...(r.source !== undefined ? { source: String(r.source ?? 'attachment'), duplicateOf: r.duplicate_of ?? null, reviewReason: r.review_reason ?? null,
    invoiceNumber: r.invoice_number ?? null, docType: r.doc_type ?? null } : {}),
});

// ---- 2.163.0: Gmail's two filters (the help on /invoices) ---------------------------------------------------------------------
/**
 * 1. the vendors that send an invoice as a LINK (no attachment — "להורדת המסמך"), by their sending domain, with invoice words and
 *    without their newsletters / webinars / surveys / quotes / payment requests. Login portals (Google, Meta, Apple, Amazon, …) are
 *    not here — never fetched anyway (mail-links.ts LOGIN_SITES); they may be added later.
 * 2. any mail with an attachment and invoice words (as before 2.163.0).
 * Never "all the mail". The help asks to paste each into Gmail's search first and look at what it finds.
 */
export const GMAIL_LINK_FILTER = 'from:(ezcount.co.il OR greeninvoice.co.il OR icount.co.il OR invoice4u.co.il OR rivhit.co.il OR cardcom.co.il OR cardcom.solutions OR payplus.co.il OR meshulam.co.il OR grow.business OR tranzila.com OR sumit.co.il OR officeguy.co.il OR stripe.com) (חשבונית OR קבלה OR invoice OR receipt) -(ניוזלטר OR newsletter OR וובינר OR webinar OR סקר OR survey OR "הצעת מחיר" OR quote OR "דרישת תשלום" OR "payment request")';
export const GMAIL_FILTER = 'has:attachment (חשבונית OR קבלה OR invoice OR receipt)';
/** the old invoices (the filters forward only new mail): each filter's search, the last 4 months */
export const GMAIL_OLD_LINK_SEARCH = `${GMAIL_LINK_FILTER} newer_than:4m`;
export const GMAIL_OLD_SEARCH = `${GMAIL_FILTER} newer_than:4m`;

// ---- 2.163.0: the status of each document, and the links (migration 9800) --------------------------------------------------
/** the one status a document shows (Aviv's list) */
/** 2.164.0 (migration 9900): 'deleted' — a link whose file the owner deleted ("נמחק": not tried again, not for a person) */
export type DocStatus = 'received' | 'waiting' | 'downloaded' | 'reading' | 'kept' | 'duplicate' | 'expired' | 'review' | 'deleted';
export const DOC_STATUS_LABEL: Record<DocStatus, string> = {
  received: 'התקבל', waiting: 'ממתין להורדה', downloaded: 'הורד בהצלחה', reading: 'בקריאה', kept: 'נקלט', duplicate: 'כפילות', expired: 'קישור פג תוקף', review: 'דרושה בדיקה ידנית',
  deleted: 'נמחק',
};
/** a file: a duplicate → "כפילות"; a reason to check → "דרושה בדיקה ידנית"; read → "נקלט"; reading → "בקריאה"; not read → "התקבל" */
/**
 * The 8 statuses, each where it can be seen:
 *  - a link (linkStatus): "ממתין להורדה" (pending), "קישור פג תוקף", "דרושה בדיקה ידנית" (needs_review / blocked / failed);
 *  - a file: "כפילות" (duplicate_of), "דרושה בדיקה ידנית" (a reason to check), "נקלט" (read), and before it is read — one that
 *    came from a link "הורד בהצלחה", any other "בקריאה" (waiting for the AI) or "התקבל" (not read — failed / over the cap).
 */
export function fileStatus(f: Pick<MailFile, 'aiStatus'> & { duplicateOf?: string | null; reviewReason?: string | null; source?: string | null }): DocStatus {
  if (f.duplicateOf) return 'duplicate';
  if (f.reviewReason) return 'review';
  if (f.aiStatus === 'done') return 'kept';
  if (f.source === 'link') return 'downloaded';
  return f.aiStatus === 'pending' ? 'reading' : 'received';
}
/** a host on a phone: its END is the real site ("…docs.files.ezcount.co.il") — never cut at the end, where the domain is */
export function shortHost(host: string, max = 30): string {
  if (host.length <= max) return host;
  const labels = host.split('.');
  let out = '';
  for (let i = labels.length - 1; i >= 0; i--) {
    const next = out ? `${labels[i]}.${out}` : labels[i];
    if (next.length + 1 > max) break;
    out = next;
  }
  return `…${out || host.slice(-(max - 1))}`;
}
/** a mail a person needs in "מיילים בלי קובץ חדש" — not one whose invoice is a link (it is in "חשבוניות בקישור"), unless it says more */
export const messageToList = (m: Pick<MailMessage, 'reason'> & { bulk?: unknown; skipped?: number }) => m.reason !== 'link' || Boolean(m.bulk) || (m.skipped ?? 0) > 0;
/** a link of a mail, as the server shows it — the host only, NEVER the address (it may carry a token) */
export interface MailLink { id: string; messageId: string; host: string; vendor: string; status: string; reason: string | null; attempts: number; fileId: string | null; createdAt: string;
  /** 2.165.0 — its host is a vendor's CONFIRMED one (the server's ADAPTERS; read by readLinks) */
  confirmedHost?: boolean;
  /** 2.167.0 — the forwarded mail it came from (".eml"): its sender and subject as written; '' — the mail's own (migration 10200) */
  originFrom?: string; originSubject?: string }
export const toMailLink = (r: any): MailLink => ({ id: String(r.id), messageId: String(r.message_id ?? ''), host: String(r.host ?? ''), vendor: String(r.vendor ?? 'generic'),
  status: String(r.status ?? 'pending'), reason: r.reason ?? null, attempts: Number(r.attempts ?? 0) || 0, fileId: r.file_id ?? null, createdAt: String(r.created_at ?? ''),
  originFrom: typeof r.origin_from === 'string' ? r.origin_from : '', originSubject: typeof r.origin_subject === 'string' ? r.origin_subject : '' });
export function linkStatus(l: Pick<MailLink, 'status'>): DocStatus {
  switch (l.status) {
    case 'pending': case 'downloading': return 'waiting';
    case 'downloaded': return 'downloaded';
    case 'duplicate': return 'duplicate';
    case 'expired': return 'expired';
    case 'deleted': return 'deleted';
    default: return 'review';
  }
}
/** 2.167.0 — a sender as people read it: the name of "Name <a@b>" (quotes off), else the address; '' — none */
export function senderLabel(from: string | null | undefined): string {
  const f = cleanHeaderText(from);
  if (!f) return '';
  const lt = f.lastIndexOf('<');
  const name = (lt > 0 ? f.slice(0, lt) : '').trim().replace(/^["'\s]+|["'\s]+$/g, '').replace(/\\(["\\])/g, '$1').trim();
  if (name) return name.slice(0, 120);
  return (lt >= 0 ? f.slice(lt + 1).replace(/>.*$/, '') : f).trim().slice(0, 120);
}
/** a sender's / subject's text for the screen: control and direction characters out (the sender wrote them), spaces squeezed */
export const cleanHeaderText = (v: string | null | undefined) =>
  String(v ?? '').replace(/[\u0000-\u001f\u007f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]+/g, ' ').replace(/\s+/g, ' ').trim();
/** 2.167.0 — the domain of a sender's address ("Name <a@shop.example>" → shop.example); '' — none. Shown beside the name:
 *  a display name is the sender's own word ("בזק" <x@evil.example>) */
export function senderDomain(from: string | null | undefined): string {
  const f = cleanHeaderText(from);
  const lt = f.lastIndexOf('<');
  const addr = (lt >= 0 ? f.slice(lt + 1).replace(/>.*$/, '') : f).trim();
  const at = addr.lastIndexOf('@');
  const d = at > 0 ? addr.slice(at + 1).toLowerCase() : '';
  return /^[a-z0-9.-]{1,253}$/.test(d) && d.includes('.') ? d : '';
}
/** 2.167.0 — what a link row says it came from: the forwarded mail's sender and subject when known, else the mail's subject */
export function linkOrigin(l: Pick<MailLink, 'originFrom' | 'originSubject'>, mailSubject: string | null | undefined): { sender: string; subject: string } {
  const name = senderLabel(l.originFrom), domain = senderDomain(l.originFrom);
  const sender = name && domain && name.toLowerCase() !== domain && !name.toLowerCase().endsWith(`@${domain}`) ? `${name} · ${domain}` : name;
  const subject = cleanHeaderText(l.originSubject) || (sender ? '' : cleanHeaderText(mailSubject));
  return { sender, subject };
}
/** the links a person sees in the list (a link with its file is the file — shown once) */
export const linksToShow = (links: MailLink[]) => links.filter((l) => l.status !== 'downloaded' && l.status !== 'duplicate');
/** "נסה שוב" (owner / write): a link that failed or expired — the same row again (mail_invoice_link_retry_as), never a new one */
export const linkCanRetry = (l: Pick<MailLink, 'status' | 'reason'>) => l.status === 'failed' || l.status === 'expired';
/** 2.165.0 — "הורדת החשבונית" (the OWNER): a link held only because its mail's sender is not its vendor (a Gmail "Forward" by
 *  hand). The server also checks the host is a vendor's CONFIRMED one; the timer checks everything again before downloading */
export const linkCanApprove = (l: Pick<MailLink, 'status' | 'reason'> & { confirmedHost?: boolean }) =>
  l.status === 'needs_review' && l.reason === 'sender' && l.confirmedHost !== false;
/** why — in words (with the host beside it; never the address) */
export const LINK_REASON_HE: Record<string, string> = {
  host: 'קישור לאתר שלא ברשימת הספקים המאומתים', unverified: 'קישור של ספק שעוד לא אומת — לא הורד', sender: 'הקישור של ספק אחר מזה ששלח את המייל (למשל מייל שהועבר ב-Forward)',
  not_https: 'קישור לא מאובטח (לא https)', text_mismatch: 'הטקסט של הקישור מראה אתר אחר מהיעד שלו — נחסם', credentials: 'קישור עם סיסמה — נחסם',
  private: 'הקישור מוביל לכתובת פנימית — נחסם', login: 'העמוד מבקש התחברות או סיסמה', consent: 'העמוד מבקש הסכמה לתנאים',
  no_document: 'בעמוד לא נמצא קישור למסמך', not_document: 'הקישור לא מוביל למסמך', too_large: 'הקובץ גדול מ-15MB', redirect: 'הקישור מפנה לאתר אחר',
  forbidden: 'האתר לא מאפשר להוריד בלי התחברות', expired: 'הקישור פג תוקף — אפשר לבקש מהספק לשלוח שוב', not_ready: 'הספק עוד לא הכין את המסמך — נסו שוב מאוחר יותר',
  download: 'ההורדה נכשלה', attempts: 'ההורדה נכשלה אחרי 3 ניסיונות', storage: 'השמירה נכשלה', limit: 'מעל המגבלה של החודש', no_mail: 'המייל לא נמצא',
  // 2.164.0 (9900): a link closed because its file was deleted by the owner before ('blocked' / 'deleted')
  deleted: 'החשבונית נמחקה בעבר — לא נקלטה',
};
export function linkNote(l: Pick<MailLink, 'status' | 'reason'>): string {
  // 9900: reason 'deleted' — the link brought a file the owner had deleted (not kept again); none — its kept file deleted since
  if (l.status === 'deleted') return l.reason === 'deleted' ? LINK_REASON_HE.deleted : 'החשבונית נמחקה';
  if (l.reason && LINK_REASON_HE[l.reason]) return LINK_REASON_HE[l.reason];
  if (l.status === 'blocked') return 'קישור חשוד — נחסם, לא הורד';
  if (l.status === 'needs_review') return 'קישור שלא הורד אוטומטית — בדקו אותו במייל המקורי';
  if (l.status === 'pending' || l.status === 'downloading') return 'ננסה להוריד אוטומטית בדקות הקרובות';
  return '';
}
/** why a FILE should be checked (review_reason) */
export const FILE_REVIEW_HE: Record<string, string> = {
  doc_date_out_of_range: 'התאריך שנקרא לא סביר — בדקו את תאריך המסמך', own_document: 'מסמך שהעסק הוציא — לבדיקה (לא נספר בסכומים)',
  // 2.164.0 (9900): the same supplier and total, a day apart at most — for a person (still in the sums until decided)
  possible_duplicate: 'ייתכן שזו כפילות — אותו ספק ואותו סכום, בהפרש של יום לכל היותר',
};
/** a copy of a document the business itself issued (the database: the tax id read = the business's own) */
export const isOwnDocument = (f: { reviewReason?: string | null }) => f.reviewReason === 'own_document';
export const fileReviewNote = (r: string | null | undefined) => (r ? FILE_REVIEW_HE[r] ?? 'דרושה בדיקה ידנית' : '');
// ---- 2.164.0: deleting a file, and the possible duplicates (migration 20261228009900) ----------------------------------------
export const MAIL_MIGRATION_9900 = 'צריך להריץ את מיגרציה 20261228009900 (מחיקה וכפילויות בחשבוניות מהמייל) ב-Supabase לפני שהפעולה הזו עובדת.';
/** a file the database marked "maybe the same invoice" (same supplier, same total, dates a day apart at most) */
export const isPossibleDuplicate = (f: { reviewReason?: string | null }) => f.reviewReason === 'possible_duplicate';
const supKey = (s: string | null | undefined) => String(s ?? '').toLowerCase().replace(/[^0-9a-zא-ת]+/g, '');
const dayNo = (d: string) => Math.round(Date.parse(`${d}T12:00:00Z`) / 864e5);
/**
 * The other file of a possible duplicate, found among the files loaded (the database — 9900's ai_finish — marks only the newer):
 * another visible original (not hidden, not a duplicate, not an own document, not kept apart by a person — 'duplicate_of' /
 * 'not_possible_duplicate' in its edited_fields) of the same supplier (letters and digits, case ignored), the same total (not 0)
 * in the same currency and a document date a day apart at most — the nearest date first, then the oldest. null when none is
 * loaded (e.g. it is in the month before).
 */
export function possibleDuplicateOf<T extends Pick<MailFile, 'id' | 'supplier' | 'totalAgorot' | 'docDate' | 'hidden' | 'createdAt'> & { currency?: string; editedFields?: readonly string[]; duplicateOf?: string | null; reviewReason?: string | null }>(
  f: T, files: readonly T[]): T | null {
  const sup = supKey(f.supplier);
  if (!sup || !f.totalAgorot || !f.docDate) return null;
  const day = dayNo(f.docDate), cur = (f.currency || 'ILS').toUpperCase();
  const apart = (o: T) => (o.editedFields ?? []).some((k) => k === 'duplicate_of' || k === NOT_POSSIBLE_DUPLICATE);
  const near = files.filter((o) => o.id !== f.id && !o.hidden && !o.duplicateOf && !isOwnDocument(o) && !apart(o) && o.totalAgorot === f.totalAgorot
    && (o.currency || 'ILS').toUpperCase() === cur && o.docDate && supKey(o.supplier) === sup && Math.abs(dayNo(o.docDate) - day) <= 1);
  near.sort((a, b) => Math.abs(dayNo(a.docDate!) - day) - Math.abs(dayNo(b.docDate!) - day) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return near[0] ?? null;
}
/**
 * 9900: a person's "זו חשבונית אחרת" on a possible duplicate — a MARKER in edited_fields, not a value: never a field of the form,
 * of "נבדק" / "הערכה" (those check the five values by name) or of a list of what a person set (editedValues).
 */
export const NOT_POSSIBLE_DUPLICATE = 'not_possible_duplicate';
/** edited_fields without its markers — the values a person set */
export const editedValues = (f: Pick<MailFile, 'editedFields'>) => f.editedFields.filter((k) => k !== NOT_POSSIBLE_DUPLICATE);
/** the five values a person checks (the database's edited_fields list) */
export const CHECKED_FIELDS = ['category', 'supplier', 'doc_date', 'total_agorot', 'currency'] as const;
/** "הערכה": the AI read the file and no person set or confirmed anything of it (as the database's summary — edited_fields empty) */
const CHECKED_ALL = ['category', 'supplier', 'doc_date', 'total_agorot', 'currency'];
/**
 * "הערכה": the AI read the file and a person did not set / confirm all of its values. A saved form (confirm) sets all five; a file
 * filled in part while "בקריאה…" (2.161.1 — only the fields typed) keeps the AI's other values as an estimate. (The database's
 * summary counts `estimates` by edited_fields empty — not shown on any screen.)
 */
export const isEstimate = (f: Pick<MailFile, 'editedFields' | 'aiStatus'>) => f.aiStatus === 'done' && !CHECKED_ALL.every((k) => f.editedFields.includes(k));
export const AI_STATUS_LABEL: Record<AiStatus, string> = {
  pending: 'בקריאה…', done: 'נקרא', failed: 'לא נקרא — אפשר למלא ביד', skipped_quota: 'לא נקרא — נגמרה מכסת ה-AI החודש',
};
/** "קריאה מחדש": a file the AI did not read (the database's mail_invoice_file_reread_as) */
/** what the automatic reading takes (the scan's SCAN_TYPES / SCAN_MAX_BYTES — lib/server/supplier-doc-reader.ts; a test compares) */
export const AI_READ_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'] as const;
export const AI_READ_MAX_BYTES = 8 * 1024 * 1024;
export const aiReadable = (f: Pick<MailFile, 'contentType' | 'size'>) => (AI_READ_TYPES as readonly string[]).includes(f.contentType) && f.size <= AI_READ_MAX_BYTES;
/** "קריאה מחדש": a file the AI did not read and CAN read (a HEIC, a file over 8 MB — never; fill by hand) */
export const canReread = (f: Pick<MailFile, 'aiStatus' | 'contentType' | 'size'>) => (f.aiStatus === 'failed' || f.aiStatus === 'skipped_quota') && aiReadable(f);
/** the line under a file the AI did not read */
export const aiStatusNote = (f: Pick<MailFile, 'aiStatus' | 'contentType' | 'size'>) =>
  f.aiStatus !== 'done' && !aiReadable(f) ? 'לא נקרא — אפשר למלא ביד' : AI_STATUS_LABEL[f.aiStatus];

export interface MailMessage { id: string; from: string; subject: string; receivedAt: string; filesCount: number; status: 'processing' | 'received' | 'no_file' | 'failed'; reason: string | null;
  /** the timer's tries of a mail that did not finish (up to 3 — mail_invoice_messages_claim) */
  retries: number;
  /** attachments not kept (not a PDF / picture by their bytes, over 15 MB, past 20) — the database's skipped_files */
  skipped: number;
  /** files of this mail the business already had from an earlier mail ("כפילות") */
  duplicates: number;
  /**
   * 2.162.0 — a bulk forward (Gmail's "העבר כקובץ מצורף"): the forwarded mails it read, the invoices it kept, and how many the
   * archive already had (not kept again) — the mail's columns (9700: bulk_done, bulk_files, bulk_duplicates)
   */
  bulk?: { mails: number; files: number; duplicates: number } }
/** "הועברו 12 חשבוניות מ-10 מיילים · עוד 2 כבר בארכיון או נמחקו בעבר" (bulk_duplicates — 9900: also files the owner deleted before) */
export const bulkNote = (b: { mails: number; files: number; duplicates?: number }) =>
  `הועברו ${b.files === 1 ? 'חשבונית אחת' : `${b.files} חשבוניות`} ${b.mails === 1 ? 'ממייל אחד' : `מ-${b.mails} מיילים`}`
  + (b.duplicates ? ` · עוד ${b.duplicates === 1 ? 'אחת כבר בארכיון או נמחקה בעבר' : `${b.duplicates} כבר בארכיון או נמחקו בעבר`}` : '');
export const toMailMessage = (r: any): MailMessage => ({
  id: String(r.id), from: String(r.from_addr ?? ''), subject: String(r.subject ?? ''), receivedAt: String(r.received_at ?? r.created_at ?? ''),
  filesCount: Number(r.files_count ?? 0), status: (['processing', 'received', 'no_file', 'failed'].includes(r.status) ? r.status : 'received') as MailMessage['status'],
  reason: r.reason ?? null, retries: Number(r.retry_attempts ?? 0) || 0, skipped: Math.max(0, Number(r.skipped_files ?? 0) || 0), duplicates: Array.isArray(r.duplicate_file_ids) ? r.duplicate_file_ids.length : 0,
  // 9700: a bulk forward — the forwarded mails finished, the invoices kept and the ones the archive had (the mail's columns, over all runs)
  ...(Number(r.bulk_done) > 0 ? { bulk: { mails: Number(r.bulk_done) || 0, files: Math.max(0, Number(r.bulk_files) || 0), duplicates: Math.max(0, Number(r.bulk_duplicates) || 0) } } : {}),
});
export const MESSAGE_REASON: Record<string, string> = {
  attempts: 'לא נקרא אחרי 3 ניסיונות',
  limit: 'מעל המגבלה (300 מיילים ביום / 3,000 קבצים בחודש) — לא נשמר', duplicate: 'הקובץ כבר נשמר ממייל קודם (כפילות)', gmail: 'אישור העברה מ-Gmail',
  timeout: 'לא הסתיים בזמן', download: 'הקובץ לא ירד', provider: 'שירות המיילים לא ענה', storage: 'השמירה נכשלה',
  // 2.163.0
  link: 'החשבונית בקישור במייל', body_invoice: 'חשבונית בגוף המייל — דרושה בדיקה ידנית',
  body_unread: 'לא הצלחנו לקרוא את גוף המייל — דרושה בדיקה ידנית',
  // 2.164.0 (9900): every file of the mail was deleted by the owner before — not kept again
  deleted: 'הקובץ נמחק בעבר מהארכיון — לא נשמר שוב',
};
/** the reasons the timer tries again (mail_invoice_messages_claim — up to 3 times) */
export const PASSING_REASONS = ['timeout', 'download', 'provider', 'storage'];
export const MAIL_RETRIES = 3;
export function messageNote(m: Pick<MailMessage, 'status' | 'reason'> & { retries?: number }): string {
  if (m.status === 'processing') return 'בטיפול — הקבצים נשמרים';
  const base = (m.reason && MESSAGE_REASON[m.reason]) || (m.status === 'no_file' ? 'אין קובץ' : m.status === 'failed' ? 'נכשל' : '');
  if (m.status === 'failed' && m.reason && PASSING_REASONS.includes(m.reason)) {
    return (m.retries ?? 0) >= MAIL_RETRIES ? `לא נשמר אחרי ${MAIL_RETRIES} ניסיונות — אפשר לשלוח את המייל שוב` : `${base} — ננסה שוב אוטומטית בדקות הקרובות`;
  }
  return base;
}

// ---- the person's edit -------------------------------------------------------------------------------------------------------
/** "1,234.50" / "1234,5" / "₪ 80" → whole agorot (string arithmetic — never a float); null when empty; NaN when not an amount */
export function parseAmount(raw: unknown): number | null {
  const s0 = String(raw ?? '').replace(/[₪\s\u200e\u200f]/g, '').replace(/\u2212/g, '-');
  if (!s0) return null;
  // one minus at the start — a credit note ("חשבונית זיכוי") is a negative amount
  const neg = s0.startsWith('-'), s = neg ? s0.slice(1) : s0;
  const m = /^(\d{1,3}(?:,\d{3})+|\d{1,10})(?:[.,](\d{1,2}))?$/.exec(s);
  if (!m) return NaN;
  const whole = Number(m[1].replace(/,/g, ''));
  const frac = Number((m[2] ?? '').padEnd(2, '0') || 0);
  const a = whole * 100 + frac;
  return Number.isSafeInteger(a) && a < 1e12 ? (neg && a ? -a : a) : NaN;
}
/** agorot → "1234.50" (for a field / the CSV) — integer arithmetic */
export function agorotText(a: number): string {
  const n = Math.trunc(a), sign = n < 0 ? '-' : '', x = Math.abs(n);
  return `${sign}${Math.floor(x / 100)}.${String(x % 100).padStart(2, '0')}`;
}
/** agorot → "₪1,234.5" as the money screens show it */
export const ilsAgorot = (a: number) => ils(a / 100);
export interface MailEdit { category: MailCategory | null; supplier: string | null; docDate: string | null; totalAgorot: number | null; currency: string }
export const CURRENCY_RE = /^[A-Z]{3}$/;
/** what is wrong with an edit (Hebrew), or null */
export function editProblem(e: MailEdit, today: string): string | null {
  if (e.category !== null && !isMailCategory(e.category)) return 'קטגוריה לא מוכרת';
  if (e.supplier !== null && e.supplier.length > 120) return 'שם הספק ארוך מדי (עד 120 תווים)';
  if (e.docDate !== null) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.docDate) || Number.isNaN(Date.parse(`${e.docDate}T12:00:00Z`))) return 'התאריך לא תקין';
    if (e.docDate > today) return 'תאריך המסמך לא יכול להיות בעתיד';
    if (e.docDate < '2000-01-01') return 'התאריך לא סביר';
  }
  if (e.totalAgorot !== null && (!Number.isSafeInteger(e.totalAgorot) || Math.abs(e.totalAgorot) > 10_000_000_000)) return 'הסכום לא תקין';
  if (!CURRENCY_RE.test(e.currency)) return 'מטבע לא תקין';
  return null;
}
export interface EditForm { category: string; supplier: string; docDate: string; total: string; currency: string }
/** the browser's form (strings as typed) → an edit; { problem } when it can not be read */
export function readEdit(f: EditForm, today: string): { edit: MailEdit } | { problem: string } {
  const total = parseAmount(f.total);
  if (Number.isNaN(total)) return { problem: 'הסכום לא תקין — ספרות, ועד 2 ספרות אחרי הנקודה' };
  const edit: MailEdit = {
    category: f.category ? (f.category as MailCategory) : null, supplier: f.supplier.trim() ? f.supplier.trim() : null,
    docDate: f.docDate || null, totalAgorot: total, currency: (f.currency || 'ILS').toUpperCase(),
  };
  const p = editProblem(edit, today);
  return p ? { problem: p } : { edit };
}
export const EDIT_FIELDS = ['category', 'supplier', 'docDate', 'total', 'currency'] as const;
export type EditField = (typeof EDIT_FIELDS)[number];
const PATCH_KEY: Record<EditField, string> = { category: 'category', supplier: 'supplier', docDate: 'doc_date', total: 'total_agorot', currency: 'currency' };
/** the fields a person changed in the form, against what the form showed when it opened (the same text, trimmed, is no change) */
export function changedFields(shown: EditForm, now: EditForm): EditField[] {
  return EDIT_FIELDS.filter((k) => String(now[k] ?? '').trim() !== String(shown[k] ?? '').trim());
}
/** a request's `fields`: only names of the five, each once; anything else — null (not a list of ours) */
export function readFields(v: unknown): EditField[] | null {
  if (!Array.isArray(v) || v.length > EDIT_FIELDS.length) return null;
  const out = EDIT_FIELDS.filter((k) => v.includes(k));
  return out.length === v.length ? out : null;
}
/**
 * The patch of mail_invoice_file_edit_as. Without `fields` (a file already read): the five values as the form shows them, and
 * `confirm` — saving means the person checked every value (no longer "הערכה"; the AI never writes over them). With `fields` (a file
 * still "בקריאה…" when the form opened): only what the person filled or changed, and no confirm — the rest the AI fills later (and it
 * is "הערכה"); a value the AI wrote meanwhile is never blanked by a field the person did not touch. Hiding is { hidden } alone.
 */
export function editPatch(e: MailEdit, fields?: readonly EditField[]): Record<string, unknown> {
  const all: Record<string, unknown> = { category: e.category, supplier: e.supplier, doc_date: e.docDate, total_agorot: e.totalAgorot, currency: e.currency };
  if (!fields) return { ...all, confirm: true };
  return Object.fromEntries(fields.map((k) => [PATCH_KEY[k], all[PATCH_KEY[k]]]));
}

// ---- what the AI read → the file's values ------------------------------------------------------------------------------------
/**
 * sanitizeExtraction's checked fields (expenses.ts — shekels, 2 decimals) + the two keys only the mail asks (currency, our category)
 * → the file's columns. Nothing the model did not read is filled; the total to whole agorot through vat.ts's ag (the value is
 * already rounded to the agora by sanitizeExtraction).
 */
/** the scan's document types (SUPPLIER_DOC_TYPES) → migration 9800's doc_type ("credit" is "credit_note" there) */
export const MAIL_DOC_TYPE: Record<string, string> = {
  tax_invoice: 'tax_invoice', tax_invoice_receipt: 'tax_invoice_receipt', receipt: 'receipt', invoice: 'invoice', credit: 'credit_note', other: 'other',
};
export function aiValues(fields: { supplierName?: string; docDate?: string; total?: number; category?: string; supplierDocType?: string;
  supplierDealer?: string; supplierDocNumber?: string; amountBeforeVat?: number; vatAmount?: number },
  extra: { currency?: unknown; mailCategory?: unknown }) {
  const cur = typeof extra.currency === 'string' ? extra.currency.trim().toUpperCase() : '';
  // a credit note (supplierDocType "credit" — the scan's own key) is money back: a negative total
  const credit = fields.supplierDocType === 'credit';
  const money = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n !== 0 ? ag(Math.abs(n)) : null);
  const signed = (n: unknown) => { const v = money(n); return v === null ? null : credit ? -v : v; };
  // before VAT and VAT: only as sanitizeExtraction kept them — both, and only when they add up to the total (its rule)
  const split = typeof fields.amountBeforeVat === 'number' && typeof fields.vatAmount === 'number';
  return {
    supplier: fields.supplierName ?? null,
    doc_date: fields.docDate ?? null,
    total_agorot: signed(fields.total),
    currency: CURRENCY_RE.test(cur) ? cur : 'ILS',
    // always one of ours (an estimate until a person checks): "other" when the model chose none (a utility bill is "utilities" from 2.162.0)
    category: suggestedCategory(fields.category, extra.mailCategory) ?? 'other',
    // 2.163.0 (migration 9800) — the document's identity: the supplier's tax id only as the scan kept it (9 digits, a valid check
    // digit), the number as read, the type in the migration's words; never guessed
    supplier_tax_id: typeof fields.supplierDealer === 'string' && /^\d{9}$/.test(fields.supplierDealer) ? fields.supplierDealer : null,
    invoice_number: fields.supplierDocNumber ? fields.supplierDocNumber : null,
    doc_type: fields.supplierDocType ? MAIL_DOC_TYPE[fields.supplierDocType] ?? null : null,
    before_vat_agorot: split ? (fields.amountBeforeVat === 0 ? 0 : signed(fields.amountBeforeVat)) : null,
    vat_agorot: split ? (fields.vatAmount === 0 ? 0 : signed(fields.vatAmount)) : null,
  };
}

// ---- folders, totals and the graph -------------------------------------------------------------------------------------------
export interface Folder { category: MailCategory | null; label: string; count: number; totalAgorot: number; otherCurrency: number; files: MailFile[] }
/** the files of a month by category (our order, "ללא קטגוריה" last); hidden files are not in any folder; totals ILS only */
export function foldersOf(files: MailFile[]): Folder[] {
  const keys: (MailCategory | null)[] = [...MAIL_CATEGORIES.map((c) => c.id), null];
  return keys.map((k) => {
    // 2.163.0: a duplicate (the same document as an older file) is not in a folder — the screen lists it under "כפילויות"
    // and the business's own document (9800 — its own tax id) is not in the sums until a person checked it
    const in_ = files.filter((f) => !f.hidden && !f.duplicateOf && !isOwnDocument(f) && f.category === k);
    return {
      category: k, label: mailCategoryLabel(k), count: in_.length, files: in_,
      totalAgorot: in_.reduce((s, f) => s + (f.currency === 'ILS' && f.totalAgorot ? f.totalAgorot : 0), 0),
      otherCurrency: in_.filter((f) => f.currency !== 'ILS' && f.totalAgorot).length,
    };
  }).filter((f) => f.count > 0);
}
export interface SummaryRow { month: string; category: string | null; total_agorot: number | string | null; currency: string | null; hidden: boolean | null }
export interface MonthSummary { month: string; count: number; totalAgorot: number;
  /** per category: files, the ILS total, and (from the database's summary) the files whose values are still the AI's ("הערכה") */
  byCategory: Record<string, { count: number; totalAgorot: number; estimates?: number }>;
  /** files no person checked yet ("הערכה"), files in another currency (not in the total), mails of the month with no usable file */
  estimates?: number; foreign?: number; noFile?: number;
  /** files marked "לא חשבונית" (not in the totals), mails of the month that did not finish */
  hidden?: number; failed?: number;
  /** files not read yet ("בקריאה…" — their month may still change when the AI reads the document's date) */
  pending?: number;
  /** 2.163.0 (9800): documents a person should check (files with a reason, links not downloaded), and duplicates (out of the sums) */
  review?: number; duplicates?: number }
/**
 * The database's summary (mail_invoice_summary_as — a row per month × category: files, total_agorot of ILS files, estimates,
 * foreign_files, no_file_messages — the same on every row of the month; a month of no-file mails only: category null, files 0)
 * → the months, newest first. Never a sum of currencies.
 */
export function summariesFromDb(rows: unknown): MonthSummary[] {
  const by = new Map<string, MonthSummary>();
  for (const r of (Array.isArray(rows) ? rows : []) as any[]) {
    if (!isMonth(r?.month)) continue;
    const m: MonthSummary = by.get(r.month) ?? { month: r.month, count: 0, totalAgorot: 0, byCategory: {}, estimates: 0, foreign: 0, noFile: 0, hidden: 0, failed: 0 };
    const files = Math.max(0, Number(r.files) || 0), total = intOrNull(r.total_agorot) ?? 0;
    // per month — the same on every row of the month
    m.noFile = Math.max(m.noFile ?? 0, Number(r.no_file_messages) || 0);
    m.failed = Math.max(m.failed ?? 0, Number(r.failed_messages) || 0);
    m.hidden = Math.max(m.hidden ?? 0, Number(r.hidden_files) || 0);
    if (r.review_files !== undefined) m.review = Math.max(m.review ?? 0, Number(r.review_files) || 0);
    if (r.duplicate_files !== undefined) m.duplicates = Math.max(m.duplicates ?? 0, Number(r.duplicate_files) || 0);
    if (files > 0) {
      const k: string = isMailCategory(r.category) ? r.category : 'none';
      m.count += files; m.totalAgorot += total;
      m.estimates = (m.estimates ?? 0) + (Number(r.estimates) || 0); m.foreign = (m.foreign ?? 0) + (Number(r.foreign_files) || 0);
      const c = (m.byCategory[k] ??= { count: 0, totalAgorot: 0 });
      c.count += files; c.totalAgorot += total; c.estimates = (c.estimates ?? 0) + (Number(r.estimates) || 0);
      // 9700: the files not read yet, from the database (before it — counted by the server)
      if (r.pending_files !== undefined) m.pending = (m.pending ?? 0) + (Number(r.pending_files) || 0);
    }
    by.set(r.month, m);
  }
  return [...by.values()].sort((a, b) => b.month.localeCompare(a.month));
}
/** per month (newest first): files, the ILS total and per category — hidden files left out */
export function monthSummaries(rows: SummaryRow[]): MonthSummary[] {
  const by = new Map<string, MonthSummary>();
  for (const r of rows) {
    if (r.hidden || !isMonth(r.month)) continue;
    const m = by.get(r.month) ?? { month: r.month, count: 0, totalAgorot: 0, byCategory: {} };
    const k = isMailCategory(r.category) ? r.category : 'none';
    const amount = (r.currency ?? 'ILS') === 'ILS' ? intOrNull(r.total_agorot) ?? 0 : 0;
    m.count += 1; m.totalAgorot += amount;
    const c = (m.byCategory[k] ??= { count: 0, totalAgorot: 0 });
    c.count += 1; c.totalAgorot += amount;
    by.set(r.month, m);
  }
  return [...by.values()].sort((a, b) => b.month.localeCompare(a.month));
}
export interface Bar { key: string; label: string; totalAgorot: number; pct: number }
/** the bars of one month: amount per category (only categories with an amount), the longest = 100% */
export function categoryBars(s: MonthSummary | undefined): Bar[] {
  if (!s) return [];
  const list = [...MAIL_CATEGORIES.map((c) => ({ key: c.id as string, label: c.label as string })), { key: 'none', label: NO_CATEGORY_LABEL }]
    .map((c) => ({ ...c, totalAgorot: s.byCategory[c.key]?.totalAgorot ?? 0 })).filter((c) => c.totalAgorot !== 0);
  // a credit note makes a total negative: the bar's length by the size (the screen colors it)
  const max = Math.max(0, ...list.map((c) => Math.abs(c.totalAgorot)));
  return list.map((c) => ({ ...c, pct: max ? Math.round((Math.abs(c.totalAgorot) / max) * 100) : 0 }));
}
/** the 12 months that end with `last`: the total of each (0 when none), the longest = 100% */
export function yearBars(summaries: MonthSummary[], last: string, category: string | null = null): Bar[] {
  const by = new Map(summaries.map((s) => [s.month, s]));
  const list = last12(last).map((m) => {
    const s = by.get(m);
    const total = !s ? 0 : category ? s.byCategory[category]?.totalAgorot ?? 0 : s.totalAgorot;
    return { key: m, label: `${m.slice(5)}/${m.slice(2, 4)}`, totalAgorot: total };
  });
  const max = Math.max(0, ...list.map((c) => Math.abs(c.totalAgorot)));
  return list.map((c) => ({ ...c, pct: max ? Math.round((Math.abs(c.totalAgorot) / max) * 100) : 0 }));
}

// ---- month vs month (2.162.0) -------------------------------------------------------------------------------------------------
/** the month before "YYYY-MM" */
export const prevMonth = (m: string) => { const [y, mo] = m.split('-').map(Number); return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`; };
const CATEGORY_KEYS = () => [...MAIL_CATEGORIES.map((c) => ({ key: c.id as string, label: c.label as string })), { key: 'none', label: NO_CATEGORY_LABEL }];
export interface CompareRow { key: string; label: string; cur: number; prev: number; diff: number; estimate: boolean }
/** the private purchases ("קניות פרטיות") — not a business expense: shown as their own line, never in the total */
export const PRIVATE_CATEGORY = 'private';
/** what a month's amounts leave out: files in another currency (never summed with shekels) and files not read yet */
export interface MonthLeftOut { foreign: number; pending: number }
const leftOut = (m?: MonthSummary): MonthLeftOut => ({ foreign: Math.max(0, m?.foreign ?? 0), pending: Math.max(0, m?.pending ?? 0) });
/** a file's date on its row: the document's date, or — none read — it is said that it stays in the month it was received */
export const fileDateText = (docDate: string | null, ddmmyyyy: (d: string) => string) => (docDate ? ddmmyyyy(docDate) : 'תאריך לא נקרא — בחודש הקבלה');
/** "2 במטבע אחר — לא בסכום · 3 עוד בקריאה", or '' */
export function leftOutText(l: MonthLeftOut): string {
  return [l.foreign ? `${l.foreign} במטבע אחר — לא בסכום` : '', l.pending ? `${l.pending} עוד בקריאה` : ''].filter(Boolean).join(' · ');
}
/**
 * A month against the one before, per category — only what was read with an amount (the database's ILS totals; a file not read
 * yet has none), a row only for a category with an amount in either; `estimate` — a file of it is still the AI's ("הערכה").
 * The total is the business's: the sum of the rows, without the private purchases (`private` — their own line, null when none);
 * `leftOut` — per month, the files in another currency and the ones still being read (not in any amount).
 */
export function compareMonths(summaries: MonthSummary[], month: string): { month: string; prev: string; rows: CompareRow[]; total: Omit<CompareRow, 'key' | 'label'>;
  private: Omit<CompareRow, 'key' | 'label'> | null; leftOut: { cur: MonthLeftOut; prev: MonthLeftOut };
  /** a month with no file at all — "אין נתונים", not ₪0 (and no change against it) */
  has: { cur: boolean; prev: boolean } } {
  const by = new Map(summaries.map((m) => [m.month, m])), p = prevMonth(month);
  const a = by.get(month), b = by.get(p);
  const all = CATEGORY_KEYS().map(({ key, label }) => {
    const cur = a?.byCategory[key]?.totalAgorot ?? 0, prev = b?.byCategory[key]?.totalAgorot ?? 0;
    const estimate = Boolean((a?.byCategory[key]?.estimates ?? 0) || (b?.byCategory[key]?.estimates ?? 0));
    return { key, label, cur, prev, diff: cur - prev, estimate };
  }).filter((r) => r.cur !== 0 || r.prev !== 0);
  const rows = all.filter((r) => r.key !== PRIVATE_CATEGORY);
  const priv = all.find((r) => r.key === PRIVATE_CATEGORY);
  const cur = rows.reduce((t, r) => t + r.cur, 0), prev = rows.reduce((t, r) => t + r.prev, 0);
  return { month, prev: p, rows, total: { cur, prev, diff: cur - prev, estimate: rows.some((r) => r.estimate) },
    private: priv ? { cur: priv.cur, prev: priv.prev, diff: priv.diff, estimate: priv.estimate } : null, leftOut: { cur: leftOut(a), prev: leftOut(b) },
    has: { cur: (a?.count ?? 0) > 0, prev: (b?.count ?? 0) > 0 } };
}
/**
 * The last `n` months up to `last` (oldest first), per category — a row only for a category with an amount in one of them; the
 * totals without the private purchases (`privateValues` — their own line, null when none), `leftOut` per month.
 */
export function lastMonths(summaries: MonthSummary[], last: string, n = 4): { months: string[]; rows: { key: string; label: string; values: number[]; estimate: boolean }[];
  totals: number[]; privateValues: number[] | null; leftOut: MonthLeftOut[];
  /** per month: a file at all (else "אין נתונים"); the total row's mark — a cell of it is an estimate */
  has: boolean[]; totalEstimate: boolean } {
  const months: string[] = [last];
  while (months.length < n) months.unshift(prevMonth(months[0]));
  const by = new Map(summaries.map((m) => [m.month, m]));
  const all = CATEGORY_KEYS().map(({ key, label }) => ({ key, label,
    values: months.map((m) => by.get(m)?.byCategory[key]?.totalAgorot ?? 0),
    estimate: months.some((m) => (by.get(m)?.byCategory[key]?.estimates ?? 0) > 0) })).filter((r) => r.values.some((v) => v !== 0));
  const rows = all.filter((r) => r.key !== PRIVATE_CATEGORY);
  return { months, rows, totals: months.map((_, i) => rows.reduce((t, r) => t + r.values[i], 0)),
    privateValues: all.find((r) => r.key === PRIVATE_CATEGORY)?.values ?? null, leftOut: months.map((m) => leftOut(by.get(m))),
    has: months.map((m) => (by.get(m)?.count ?? 0) > 0), totalEstimate: rows.some((r) => r.estimate) };
}
/** agorot → whole shekels for a narrow table ("₪1,235"; a credit below 0 — "‎-₪80") — display only, the sums stay in agorot */
export function shekelsShort(agorot: number): string {
  const n = Math.round(Math.abs(agorot) / 100);
  return `${agorot < 0 && n ? '\u200e-' : ''}₪${n.toLocaleString('en-US')}`;
}
/** the change: "▲ ₪120" / "▼ ₪80" / "ללא שינוי" (more spent — up) */
export const changeText = (diff: number) => (Math.round(diff / 100) === 0 ? 'ללא שינוי' : `${diff > 0 ? '▲' : '▼'} ${shekelsShort(Math.abs(diff))}`);

// ---- the ZIP of a month ------------------------------------------------------------------------------------------------------
/** a name a file system accepts (Windows, macOS, a phone): no path signs, control characters or trailing dots; at most 80 characters */
export function safeName(raw: string, fallback = 'קובץ'): string {
  const s = String(raw ?? '').normalize('NFC').replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 80).trim();
  return s && !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s) ? s : fallback;
}
export interface ZipEntry { file: MailFile; folder: string; name: string }
/** the files of the ZIP: folder = the category's Hebrew name, name = "<date> <supplier>.<ext>" — each name once in its folder */
export function zipPlan(files: MailFile[], receivedDay: (f: MailFile) => string): ZipEntry[] {
  const used = new Set<string>();
  const out: ZipEntry[] = [];
  for (const folder of foldersOf(files)) {
    for (const f of [...folder.files].sort((a, b) => (a.docDate ?? receivedDay(a)).localeCompare(b.docDate ?? receivedDay(b)) || a.id.localeCompare(b.id))) {
      const base = safeName(`${f.docDate ?? receivedDay(f)} ${f.supplier ?? 'ללא ספק'}`);
      const dir = safeName(folder.label);
      let name = `${base}.${extOf(f.contentType)}`;
      for (let i = 2; used.has(`${dir}/${name}`.toLowerCase()); i++) name = `${base} (${i}).${extOf(f.contentType)}`;
      used.add(`${dir}/${name}`.toLowerCase());
      out.push({ file: f, folder: dir, name });
    }
  }
  return out;
}
/** the CSV's state — the same rule as the screen (isEstimate): checked only when a person set or confirmed all five values */
export const csvState = (f: Pick<MailFile, 'editedFields' | 'aiStatus'>) => f.aiStatus === 'done' ? (isEstimate(f) ? 'הערכה' : 'נבדק')
  : CHECKED_ALL.every((k) => f.editedFields.includes(k)) ? 'נבדק' : AI_STATUS_LABEL[f.aiStatus];
export const SUMMARY_NAME = 'סיכום.csv';
/** the summary of the ZIP — with a BOM, so Excel reads the Hebrew */
export function summaryCsv(entries: ZipEntry[], receivedDay: (f: MailFile) => string): string {
  const head = ['תיקייה', 'קובץ', 'ספק', 'תאריך המסמך', 'התקבל', 'סכום', 'מטבע', 'מצב'];
  const rows = entries.map(({ file: f, folder, name }) => [folder, name, f.supplier ?? '', f.docDate ?? '', receivedDay(f),
    f.totalAgorot == null ? '' : agorotText(f.totalAgorot), f.currency, csvState(f)]);
  return `\uFEFF${[head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
export const zipFileName = (month: string, category?: string | null) =>
  `חשבוניות ${month}${category ? ` ${mailCategoryLabel(category === 'none' ? null : category)}` : ''}.zip`;
/** the ZIP of one request: more than this is refused (the screen offers a folder at a time) */
export const ZIP_MAX_FILES = 400;
export const ZIP_MAX_BYTES = 150 * 1024 * 1024;
