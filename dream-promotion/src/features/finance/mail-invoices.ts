import { israelParts, israelToIso } from '@/lib/il-time';
import { csvCell } from '@/lib/csv-safe';
import { ils } from '@/features/register/money';
import { ag } from './vat';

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
/** a link the owner may be shown: https, on google.com or a subdomain of it, no user / port tricks */
export function googleLink(raw: string): string | null {
  try {
    const u = new URL(raw.replace(/[).,;'"\]>]+$/, ''));
    const host = u.hostname.toLowerCase();
    if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return null;
    if (host !== 'google.com' && !host.endsWith('.google.com')) return null;
    return u.toString().slice(0, 1000);
  } catch { return null; }
}
/**
 * The confirmation code (a run of digits — Gmail sends 9; 6–12 accepted) and the confirmation link (only an https link on a google.com
 * host) from the text of Gmail's mail. Either may be missing (null) — never guessed.
 */
export function parseGmailConfirmation(text: string): { code: string | null; url: string | null } {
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
/** which attachments of a mail are kept: our types, up to 15 MB each (when the size is told), at most 20 */
export function keptAttachments<T extends { content_type?: unknown; size?: unknown }>(list: T[]): T[] {
  return list.filter((a) => KEEP_TYPES[typeOf(a.content_type)] && !(Number(a.size) > MAX_FILE_BYTES)).slice(0, MAX_FILES_PER_MAIL);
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
}
const intOrNull = (v: unknown) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Math.trunc(Number(v)));
export const toMailFile = (r: any): MailFile => ({
  id: String(r.id), messageId: String(r.message_id ?? ''), filename: String(r.filename ?? ''), contentType: String(r.content_type ?? ''), size: Number(r.size ?? 0),
  month: String(r.month ?? ''), category: isMailCategory(r.category) ? r.category : null, supplier: r.supplier ?? null, docDate: r.doc_date ?? null,
  totalAgorot: intOrNull(r.total_agorot), currency: String(r.currency ?? 'ILS') || 'ILS',
  aiStatus: (['pending', 'done', 'failed', 'skipped_quota'].includes(r.ai_status) ? r.ai_status : 'pending') as AiStatus,
  aiAt: r.ai_at ?? null, editedAt: r.edited_at ?? null, hidden: r.hidden === true, createdAt: String(r.created_at ?? ''),
  editedFields: Array.isArray(r.edited_fields) ? r.edited_fields.map(String) : [],
});
/** the five values a person checks (the database's edited_fields list) */
export const CHECKED_FIELDS = ['category', 'supplier', 'doc_date', 'total_agorot', 'currency'] as const;
/** "הערכה": the AI read the file, and a person did not yet check (edit / confirm) every value */
export const isEstimate = (f: Pick<MailFile, 'editedFields' | 'aiStatus'>) => f.aiStatus === 'done' && !CHECKED_FIELDS.every((k) => f.editedFields.includes(k));
export const AI_STATUS_LABEL: Record<AiStatus, string> = {
  pending: 'ממתין לקריאה', done: 'נקרא', failed: 'לא נקרא — אפשר למלא ידנית', skipped_quota: 'לא נקרא — נגמרה מכסת ה-AI החודש',
};
/** "קריאה מחדש": a file the AI did not read (the database's mail_invoice_file_reread_as) */
export const canReread = (f: Pick<MailFile, 'aiStatus'>) => f.aiStatus === 'failed' || f.aiStatus === 'skipped_quota';

export interface MailMessage { id: string; from: string; subject: string; receivedAt: string; filesCount: number; status: 'received' | 'no_file' | 'failed'; reason: string | null;
  /** files of this mail the business already had from an earlier mail ("כפילות") */
  duplicates: number }
export const toMailMessage = (r: any): MailMessage => ({
  id: String(r.id), from: String(r.from_addr ?? ''), subject: String(r.subject ?? ''), receivedAt: String(r.received_at ?? r.created_at ?? ''),
  filesCount: Number(r.files_count ?? 0), status: (['received', 'no_file', 'failed'].includes(r.status) ? r.status : 'received') as MailMessage['status'],
  reason: r.reason ?? null, duplicates: Array.isArray(r.duplicate_file_ids) ? r.duplicate_file_ids.length : 0,
});
export const MESSAGE_REASON: Record<string, string> = {
  attempts: 'לא נקרא אחרי 3 ניסיונות',
  limit: 'מעל המגבלה (300 מיילים ביום / 3,000 קבצים בחודש) — לא נשמר', duplicate: 'הקובץ כבר נשמר ממייל קודם (כפילות)', gmail: 'אישור העברה מ-Gmail',
  timeout: 'לא הסתיים בזמן — ננסה שוב', download: 'הקובץ לא ירד — ננסה שוב', provider: 'שירות המיילים לא ענה — ננסה שוב', storage: 'השמירה נכשלה — ננסה שוב',
};
export const messageNote = (m: Pick<MailMessage, 'status' | 'reason'>) =>
  (m.reason && MESSAGE_REASON[m.reason]) || (m.status === 'no_file' ? 'אין קובץ' : m.status === 'failed' ? 'נכשל' : '');

// ---- the person's edit -------------------------------------------------------------------------------------------------------
/** "1,234.50" / "1234,5" / "₪ 80" → whole agorot (string arithmetic — never a float); null when empty; NaN when not an amount */
export function parseAmount(raw: unknown): number | null {
  const s = String(raw ?? '').replace(/[₪\s]/g, '');
  if (!s) return null;
  const m = /^(\d{1,3}(?:,\d{3})+|\d{1,10})(?:[.,](\d{1,2}))?$/.exec(s);
  if (!m) return NaN;
  const whole = Number(m[1].replace(/,/g, ''));
  const frac = Number((m[2] ?? '').padEnd(2, '0') || 0);
  const a = whole * 100 + frac;
  return Number.isSafeInteger(a) && a < 1e12 ? a : NaN;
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
  if (e.totalAgorot !== null && (!Number.isSafeInteger(e.totalAgorot) || e.totalAgorot < 0 || e.totalAgorot > 10_000_000_000)) return 'הסכום לא תקין';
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
/**
 * The patch of mail_invoice_file_edit_as: only what changed, and `confirm` — saving the form means the person checked every value
 * (no longer "הערכה"). Hiding / bringing back ("לא חשבונית") is { hidden } alone.
 */
export function editPatch(before: Pick<MailFile, 'category' | 'supplier' | 'docDate' | 'totalAgorot' | 'currency'>, e: MailEdit): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  if (e.category !== before.category) p.category = e.category;
  if (e.supplier !== before.supplier) p.supplier = e.supplier;
  if (e.docDate !== before.docDate) p.doc_date = e.docDate;
  if (e.totalAgorot !== before.totalAgorot) p.total_agorot = e.totalAgorot;
  if (e.currency !== before.currency) p.currency = e.currency;
  p.confirm = true;
  return p;
}

// ---- what the AI read → the file's values ------------------------------------------------------------------------------------
/**
 * sanitizeExtraction's checked fields (expenses.ts — shekels, 2 decimals) + the two keys only the mail asks (currency, our category)
 * → the file's columns. Nothing the model did not read is filled; the total to whole agorot through vat.ts's ag (the value is
 * already rounded to the agora by sanitizeExtraction).
 */
export function aiValues(fields: { supplierName?: string; docDate?: string; total?: number; category?: string }, extra: { currency?: unknown; mailCategory?: unknown }) {
  const cur = typeof extra.currency === 'string' ? extra.currency.trim().toUpperCase() : '';
  return {
    supplier: fields.supplierName ?? null,
    doc_date: fields.docDate ?? null,
    total_agorot: typeof fields.total === 'number' && fields.total > 0 ? ag(fields.total) : null,
    currency: CURRENCY_RE.test(cur) ? cur : 'ILS',
    category: suggestedCategory(fields.category, extra.mailCategory),
  };
}

// ---- folders, totals and the graph -------------------------------------------------------------------------------------------
export interface Folder { category: MailCategory | null; label: string; count: number; totalAgorot: number; otherCurrency: number; files: MailFile[] }
/** the files of a month by category (our order, "ללא קטגוריה" last); hidden files are not in any folder; totals ILS only */
export function foldersOf(files: MailFile[]): Folder[] {
  const keys: (MailCategory | null)[] = [...MAIL_CATEGORIES.map((c) => c.id), null];
  return keys.map((k) => {
    const in_ = files.filter((f) => !f.hidden && f.category === k);
    return {
      category: k, label: mailCategoryLabel(k), count: in_.length, files: in_,
      totalAgorot: in_.reduce((s, f) => s + (f.currency === 'ILS' && f.totalAgorot ? f.totalAgorot : 0), 0),
      otherCurrency: in_.filter((f) => f.currency !== 'ILS' && f.totalAgorot).length,
    };
  }).filter((f) => f.count > 0);
}
export interface SummaryRow { month: string; category: string | null; total_agorot: number | string | null; currency: string | null; hidden: boolean | null }
export interface MonthSummary { month: string; count: number; totalAgorot: number; byCategory: Record<string, { count: number; totalAgorot: number }> }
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
    .map((c) => ({ ...c, totalAgorot: s.byCategory[c.key]?.totalAgorot ?? 0 })).filter((c) => c.totalAgorot > 0);
  const max = Math.max(0, ...list.map((c) => c.totalAgorot));
  return list.map((c) => ({ ...c, pct: max ? Math.round((c.totalAgorot / max) * 100) : 0 }));
}
/** the 12 months that end with `last`: the total of each (0 when none), the longest = 100% */
export function yearBars(summaries: MonthSummary[], last: string, category: string | null = null): Bar[] {
  const by = new Map(summaries.map((s) => [s.month, s]));
  const list = last12(last).map((m) => {
    const s = by.get(m);
    const total = !s ? 0 : category ? s.byCategory[category]?.totalAgorot ?? 0 : s.totalAgorot;
    return { key: m, label: `${m.slice(5)}/${m.slice(2, 4)}`, totalAgorot: total };
  });
  const max = Math.max(0, ...list.map((c) => c.totalAgorot));
  return list.map((c) => ({ ...c, pct: max ? Math.round((c.totalAgorot / max) * 100) : 0 }));
}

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
export const SUMMARY_NAME = 'סיכום.csv';
/** the summary of the ZIP — with a BOM, so Excel reads the Hebrew */
export function summaryCsv(entries: ZipEntry[], receivedDay: (f: MailFile) => string): string {
  const head = ['תיקייה', 'קובץ', 'ספק', 'תאריך המסמך', 'התקבל', 'סכום', 'מטבע', 'מצב'];
  const rows = entries.map(({ file: f, folder, name }) => [folder, name, f.supplier ?? '', f.docDate ?? '', receivedDay(f),
    f.totalAgorot == null ? '' : agorotText(f.totalAgorot), f.currency, !isEstimate(f) && f.editedFields.length ? 'נבדק' : f.aiStatus === 'done' ? 'הערכה' : AI_STATUS_LABEL[f.aiStatus]]);
  return `\uFEFF${[head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
export const zipFileName = (month: string, category?: string | null) =>
  `חשבוניות ${month}${category ? ` ${mailCategoryLabel(category === 'none' ? null : category)}` : ''}.zip`;
/** the ZIP of one request: more than this is refused (the screen offers a folder at a time) */
export const ZIP_MAX_FILES = 400;
export const ZIP_MAX_BYTES = 150 * 1024 * 1024;
