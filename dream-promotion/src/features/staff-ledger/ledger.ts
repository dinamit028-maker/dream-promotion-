import { ils } from '@/features/register/money';

/**
 * 2.159.0 — "סגירת יום" of a practitioner (docs/IDEAS_HE.md §1, migration 20261227009400): an INTERNAL record only — never a
 * document, a receipt, a payment or anything of the business's money. A day she worked (with that day's "דמי יום", which go to
 * the owner), and the money she took herself: lines of a client, an amount, a method and a note — several to one appointment,
 * or of a client not in the calendar. The month: worked days × fee, the money by method, and the month's punches (the basis of
 * the manual reckoning); the owner approves it — then it is locked (reopened with a reason).
 * Who: the owner sees and decides everything; the practitioner linked to her member (lead_staff.member_user_id — e.g. a
 * "יומן ולידים" member) sees and writes her own only. The database decides every call again (staff_ledger_*_as).
 * Pure rules (no React, no network), shared by the screen, the route and the tests. Money in whole agorot.
 */

export type LedgerMethod = 'cash' | 'bit' | 'paybox' | 'credit' | 'transfer';
export const LEDGER_METHODS: { id: LedgerMethod; label: string }[] = [
  { id: 'cash', label: 'מזומן' }, { id: 'bit', label: 'ביט' }, { id: 'paybox', label: 'פייבוקס' },
  { id: 'credit', label: 'אשראי' }, { id: 'transfer', label: 'העברה' },
];
export const isLedgerMethod = (m: unknown): m is LedgerMethod => LEDGER_METHODS.some((x) => x.id === m);
export const methodHe = (m: string) => LEDGER_METHODS.find((x) => x.id === m)?.label ?? m;

export const LEDGER_MAX_NOTE = 200;
export const LEDGER_MAX_NAME = 120;
export const LEDGER_MAX_REASON = 300;
export const LEDGER_MAX_STAFF = 50;
/** as the database (agorot): a line more than 0 and up to ₪1,000,000; a day fee 0 to ₪100,000 */
export const LEDGER_MAX_AMOUNT = 100_000_000;
export const LEDGER_MAX_FEE = 10_000_000;

// ---- money ---------------------------------------------------------------------------------------------------------------
/**
 * An amount as typed on a phone → whole agorot, or null: digits, a dot OR a comma as the decimal point ("120,5" = 120.50),
 * at most 2 digits after it; "₪" and spaces are ignored. No thousands separator (is "1,200" 1.2 or 1200? — refused).
 */
export function toAgorot(s: unknown): number | null {
  const t = String(s ?? '').replace(/[₪\s]/g, '');
  const m = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(t);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || 0);
}
/** agorot → shekels for the database's numeric (exact: 12050 → 120.5) */
export const toShekels = (agorot: number) => Math.round(agorot) / 100;
/** a numeric of the database (shekels, a number or a string) → agorot */
export const agOf = (v: unknown) => Math.round((Number(v) || 0) * 100);
/** "₪1,200" / "₪120.50" — numbers stay left-to-right inside the Hebrew line (the screen puts them in a dir="ltr" span) */
export const ilsAg = (agorot: number) => ils(agorot / 100);

/** what is wrong with a typed amount (null = fine); zero only where allowed (a day fee) */
export function amountProblem(s: string, o: { zero?: boolean; max?: number } = {}): string | null {
  if (!String(s ?? '').trim()) return 'כתבו סכום.';
  const a = toAgorot(s);
  if (a === null) return 'הסכום: מספר, עם נקודה או פסיק לאגורות (עד 2 ספרות) — בלי פסיק של אלפים.';
  if (a === 0 && !o.zero) return 'הסכום צריך להיות יותר מ-0.';
  if (a > (o.max ?? LEDGER_MAX_AMOUNT)) return 'הסכום גדול מדי — בדקו אותו.';
  return null;
}

// ---- dates ---------------------------------------------------------------------------------------------------------------
export const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`))
  && new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) === s;
export const isMonth = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
export const monthOf = (day: string) => day.slice(0, 7);
const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
/** "דצמבר 2026" */
export const monthLabel = (month: string) => (isMonth(month) ? `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}` : month);
export function shiftMonth(month: string, n: number): string {
  const y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7)) - 1 + n;
  const yy = y + Math.floor(m / 12), mm = ((m % 12) + 12) % 12;
  return `${yy}-${String(mm + 1).padStart(2, '0')}`;
}
export function shiftDay(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const WEEKDAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
/** "יום שישי, 26.12.2026" */
export const dayLabel = (day: string) => (isDay(day) ? `יום ${WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()]}, ${dmy(day)}` : day);
/** "26.12.2026" */
export const dmy = (day: string) => (isDay(day) ? `${Number(day.slice(8, 10))}.${Number(day.slice(5, 7))}.${day.slice(0, 4)}` : day);
/** "26.12" */
export const dm = (day: string) => (isDay(day) ? `${Number(day.slice(8, 10))}.${Number(day.slice(5, 7))}` : day);

// ---- the shapes (what the database answers, read defensively) ---------------------------------------------------------------
export interface LedgerStaff { id: string; name: string }
export interface LedgerMe { enabled: boolean; isOwner: boolean; dayFee: number; staff: LedgerStaff[]; ownerLabel: string }
export interface LedgerAppt {
  id: string; start: string; end: string; status: string; leadId: string | null; client: string; service: string;
  /** the punch card this appointment was punched from ("סדרה") — empty: none */
  card: string;
}
export interface LedgerLine {
  id: string; appointmentId: string | null; leadId: string | null; client: string; amount: number; method: LedgerMethod | string;
  note: string; createdAt: string; cancelledAt: string | null; cancelReason: string;
  /** who received the money: the practitioner, or the business owner (2.159.0 — a client may pay part to each) */
  receivedBy: LedgerReceiver;
  /** the database says its appointment is no longer on this day / practitioner (moved after the line was written) */
  moved: boolean;
}
export interface LedgerDay {
  /** the fee kept on the day's row (null: no row yet — the settings' fee is the one a new day gets) */
  worked: boolean; dayFee: number | null; note: string; appointments: LedgerAppt[]; lines: LedgerLine[]; locked: boolean;
  ownerLabel: string;
}
export interface LedgerPunch { date: string; client: string; card: string }
export interface LedgerMonth {
  days: { date: string; fee: number }[]; count: number; fees: number; totals: Totals; lines: (LedgerLine & { date: string })[];
  punches: LedgerPunch[]; approved: boolean; approvedAt: string | null; locked: boolean; ownerLabel: string;
}
export type Sums = { byMethod: Record<LedgerMethod, number>; total: number; count: number };
export type Totals = Sums & { byReceiver: Record<LedgerReceiver, Sums> };

// ---- who received the money ------------------------------------------------------------------------------------------------
export type LedgerReceiver = 'staff' | 'owner';
export const LEDGER_RECEIVERS: LedgerReceiver[] = ['staff', 'owner'];
export const isReceiver = (v: unknown): v is LedgerReceiver => v === 'staff' || v === 'owner';
/** the owner's name in the record when she set none (staff_ledger_settings.owner_label) */
export const OWNER_LABEL_DEFAULT = 'בעלת העסק';
export const OWNER_LABEL_MAX = 40;
/** the name shown for a receiver: the practitioner's name, or the owner's label */
export const receiverName = (r: LedgerReceiver, staffName: string, ownerLabel: string) =>
  (r === 'owner' ? ownerLabel || OWNER_LABEL_DEFAULT : staffName || 'המטפלת');
export function ownerLabelProblem(s: string): string | null {
  const t = String(s ?? '').trim();
  if (!t || t.length > OWNER_LABEL_MAX) return `השם: 1 עד ${OWNER_LABEL_MAX} תווים.`;
  return null;
}
const labelOf = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : OWNER_LABEL_DEFAULT);

const str = (v: unknown) => (v == null ? '' : String(v));
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
/** a set-returning function answers rows; a jsonb one an object — the first row either way */
const one = (v: unknown): any => (Array.isArray(v) ? v[0] ?? {} : v && typeof v === 'object' ? v : {});

export function toMe(v: unknown): LedgerMe {
  const r = one(v);
  return {
    enabled: r.enabled === true, isOwner: r.is_owner === true, dayFee: agOf(r.day_fee),
    staff: arr(r.staff).map((s) => ({ id: str(s.id), name: str(s.name) })).filter((s) => s.id), ownerLabel: labelOf(r.owner_label),
  };
}
export function toLine(r: any): LedgerLine {
  return {
    id: str(r.id), appointmentId: r.appointment_id ? str(r.appointment_id) : null, leadId: r.lead_id ? str(r.lead_id) : null,
    client: str(r.client_name), amount: agOf(r.amount), method: str(r.method), note: str(r.note), createdAt: str(r.created_at),
    cancelledAt: r.cancelled_at ? str(r.cancelled_at) : null, cancelReason: str(r.cancel_reason),
    // a line from before the column: the practitioner's (as the database's default)
    receivedBy: r.received_by === 'owner' ? 'owner' : 'staff',
    moved: r.moved === true,
  };
}
export function toDay(v: unknown): LedgerDay {
  const r = one(v), d = r.day && typeof r.day === 'object' ? r.day : null;
  return {
    worked: d?.worked === true && !d?.cancelled_at, dayFee: d?.day_fee == null ? null : agOf(d.day_fee), note: str(d?.note),
    appointments: arr(r.appointments).map((a) => ({
      id: str(a.id), start: str(a.start_at), end: str(a.end_at), status: str(a.status), leadId: a.lead_id ? str(a.lead_id) : null,
      client: str(a.client_name ?? a.name), service: str(a.service_name),
      card: str(a.card && typeof a.card === 'object' ? a.card.name : a.card_name ?? a.card),
    })).sort((a, b) => a.start.localeCompare(b.start)),
    lines: arr(r.lines).map(toLine), locked: r.locked === true, ownerLabel: labelOf(r.owner_label),
  };
}
export function toMonth(v: unknown): LedgerMonth {
  const r = one(v);
  const days = arr(r.days).map((d) => ({ date: str(d.date ?? d.day), fee: agOf(d.day_fee ?? d.fee) })).sort((a, b) => a.date.localeCompare(b.date));
  const lines = arr(r.lines).map((l) => ({ ...toLine(l), date: str(l.day ?? l.date) }));
  // the approval: approved and not reopened since (staff_ledger_approval_json — its `locked` is the database's own answer)
  const ap = r.approval && typeof r.approval === 'object' ? r.approval : {};
  const approvedAt = ap.approved_at ? str(ap.approved_at) : null;
  const approved = typeof ap.locked === 'boolean' ? ap.locked : Boolean(approvedAt && !(ap.reopened_at && str(ap.reopened_at) >= approvedAt));
  return {
    days, count: days.length, fees: days.reduce((a, d) => a + d.fee, 0), totals: totalsOf(lines), lines: lines.sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt)),
    punches: arr(r.punches).map((p) => ({ date: str(p.date ?? p.day), client: str(p.client_name ?? p.client), card: str(p.card_name ?? p.card) }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    approved, approvedAt, locked: approved, ownerLabel: labelOf(r.owner_label),
  };
}

// ---- the sums ------------------------------------------------------------------------------------------------------------
const emptySums = (): Sums => ({ byMethod: Object.fromEntries(LEDGER_METHODS.map((m) => [m.id, 0])) as Record<LedgerMethod, number>, total: 0, count: 0 });
/** the active lines' money by method, and by who received it (cancelled lines never count) — agorot */
export function totalsOf(lines: (Pick<LedgerLine, 'amount' | 'method' | 'cancelledAt'> & { receivedBy?: LedgerReceiver })[]): Totals {
  const all = emptySums(), byReceiver = { staff: emptySums(), owner: emptySums() };
  for (const l of lines) {
    if (l.cancelledAt || !isLedgerMethod(l.method)) continue;
    for (const t of [all, byReceiver[l.receivedBy === 'owner' ? 'owner' : 'staff']]) { t.byMethod[l.method] += l.amount; t.total += l.amount; t.count++; }
  }
  return { ...all, byReceiver };
}
/** the methods to show in a summary: those with money (none at all → none) */
export const usedMethods = (t: Sums) => LEDGER_METHODS.filter((m) => t.byMethod[m.id] > 0);
/** an appointment's lines (active first, each kind by the time written) */
export const linesOf = (lines: LedgerLine[], appointmentId: string | null) =>
  lines.filter((l) => l.appointmentId === appointmentId).sort((a, b) => Number(Boolean(a.cancelledAt)) - Number(Boolean(b.cancelledAt)) || a.createdAt.localeCompare(b.createdAt));
/**
 * the lines of appointments that are not in the day's list any more (moved to another day or practitioner after the line was
 * written — the database's `moved`, or an appointment id the day does not show): kept on the line's day, never hidden
 */
export const movedLines = (lines: LedgerLine[], appts: { id: string }[]) => {
  const here = new Set(appts.map((a) => a.id));
  return lines.filter((l) => l.appointmentId !== null && (l.moved || !here.has(l.appointmentId)))
    .sort((a, b) => Number(Boolean(a.cancelledAt)) - Number(Boolean(b.cancelledAt)) || a.createdAt.localeCompare(b.createdAt));
};
/** an appointment that did not take place — shown greyed (lines may still be written: money taken for a late cancel) */
export const notHeld = (status: string) => status === 'cancelled' || status === 'no_show';
export const APPT_STATUS_HE: Record<string, string> = { cancelled: 'בוטל', no_show: 'לא הגיע/ה' };
/** "3 ימים" */
export const daysCount = (n: number) => (n === 1 ? 'יום אחד' : `${n} ימים`);

/** the entry "סגירת יום" in the appointments screen: only when the business has it on and this user may open a practitioner */
export const showLedger = (me: LedgerMe | null | undefined) => Boolean(me?.enabled && me.staff.length > 0);

// ---- a new line ------------------------------------------------------------------------------------------------------------
export interface LineDraft { appointmentId: string | null; client: string; amount: string; method: string; note: string; receivedBy?: string }
/** what is missing before a line is written, in Hebrew (the database checks again) */
export function lineProblems(d: LineDraft): string[] {
  const e: string[] = [];
  const a = amountProblem(d.amount);
  if (a) e.push(a);
  if (!isLedgerMethod(d.method)) e.push('בחרו איך שולם (מזומן / ביט / פייבוקס / אשראי / העברה).');
  if (d.receivedBy !== undefined && !isReceiver(d.receivedBy)) e.push('בחרו מי קיבל/ה את הכסף.');
  const name = d.client.trim();
  if (!d.appointmentId && !name) e.push('כתבו את שם הלקוח/ה.');
  if (name.length > LEDGER_MAX_NAME) e.push(`השם עד ${LEDGER_MAX_NAME} תווים.`);
  if (d.note.trim().length > LEDGER_MAX_NOTE) e.push(`הערה עד ${LEDGER_MAX_NOTE} תווים.`);
  return e;
}
/** a reason: required = at least 2 characters (as the database asks to reopen a month) */
export function reasonProblem(reason: string, required: boolean): string | null {
  const t = reason.trim();
  if (required && t.length < 2) return 'כתבו סיבה (לפחות 2 תווים).';
  if (t.length > LEDGER_MAX_REASON) return `הסיבה עד ${LEDGER_MAX_REASON} תווים.`;
  return null;
}

// ---- the database's refusals, in Hebrew -----------------------------------------------------------------------------------
export const LEDGER_NOT_ALLOWED = 'אין הרשאה — סגירת יום פתוחה רק לבעלי העסק ולמטפלת עצמה.';
const REFUSALS: [RegExp, string][] = [
  [/received_by/, 'בחרו מי קיבל/ה את הכסף.'],
  [/owner_label/, `השם: 1 עד ${OWNER_LABEL_MAX} תווים.`],
  [/not_approved/, 'החודש לא אושר — אין מה לפתוח.'],
  [/day_not_worked/, 'סמנו קודם "עבדתי היום" — דמי יום נרשמים רק ליום עבודה.'],
  [/month_future/, 'אי אפשר לאשר חודש שעוד לא הגיע.'],
  [/locked|approved|month_closed/, 'החודש אושר ונעול — אי אפשר לשנות. בעלי העסק יכולים לפתוח אותו מחדש.'],
  [/reason/, 'כתבו סיבה (2 עד 300 תווים).'],
  [/note/, 'ההערה ארוכה מדי.'],
  [/lead/, 'הלקוח/ה לא נמצא/ה בעסק או לא של התור — רעננו ונסו שוב.'],
  [/not_enabled|disabled|no_settings|settings/, 'סגירת יום לא הופעלה בעסק הזה.'],
  [/amount/, 'הסכום לא תקין — מספר חיובי, עד 2 ספרות אחרי הנקודה.'],
  [/fee/, 'דמי היום לא תקינים — מספר, 0 או יותר.'],
  [/method/, 'אמצעי התשלום לא תקין.'],
  [/client_name|name_required/, 'כתבו את שם הלקוח/ה.'],
  [/appointment/, 'התור לא נמצא אצל המטפלת ביום הזה — רעננו ונסו שוב.'],
  [/staff/, 'רק מטפלת פעילה של העסק (עד 50) — רעננו ונסו שוב.'],
  [/future/, 'אי אפשר לרשום יום שעוד לא הגיע.'],
  [/already_cancelled|cancelled line|line_cancelled/, 'השורה כבר בוטלה.'],
  [/line/, 'השורה לא נמצאה — רעננו ונסו שוב.'],
  [/\bday\b|day_/, 'התאריך לא תקין.'],
];
/** the Hebrew of a refusal the screen can explain — null: unknown (the route answers the generic message) */
export function ledgerRefusal(e: { code?: string; message?: string } | null | undefined): string | null {
  const m = String(e?.message ?? '');
  if (e?.code === '42501' || /not allowed/.test(m)) return LEDGER_NOT_ALLOWED;
  if (!/^staff_ledger|^ledger_/.test(m) && e?.code !== '22023' && e?.code !== '23514' && e?.code !== 'P0001') return null;
  // the code before the colon decides ("staff_ledger_locked: …"); the whole message only when the code says nothing
  const head = m.split(':')[0];
  for (const [re, he] of REFUSALS) if (re.test(head)) return he;
  for (const [re, he] of REFUSALS) if (re.test(m)) return he;
  return null;
}
