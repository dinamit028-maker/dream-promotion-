import type { Lead, LeadStatus } from '@/types';
import { followupState } from './crm';

/**
 * The "לידים" screen (2.150): only real leads — a Meta lead form or a request from the site. People from appointments and
 * comments stay on "לקוחות". Pure: the counts and the lists are cut from the same rows, so they always agree.
 */
export const LEAD_SOURCES = ['meta_lead_ads', 'site'] as const;
/** a lead added by hand on this screen carries this tag (it has no external source) */
export const LEAD_TAG = 'ליד';
/**
 * A real lead: from a Meta form or the site, added here — or an existing contact (from the calendar, a comment) that just filled
 * a form: the server routed it by a rule (`routed_by` is the rule's reason; only the server writes it, and a move by the owner
 * leaves it empty), and its person got the WhatsApp — so it must be on this screen too.
 */
export const isRealLead = (l: Pick<Lead, 'externalSource' | 'tags' | 'routedAt' | 'routedBy'>) =>
  (LEAD_SOURCES as readonly string[]).includes(l.externalSource ?? '') || (l.tags ?? []).includes(LEAD_TAG)
  || Boolean(l.routedAt && l.routedBy);

export type StageId = 'waiting' | 'talked' | 'booked' | 'customers' | 'irrelevant';
export const STAGE_GROUPS: { id: StageId; label: string; statuses: LeadStatus[] }[] = [
  { id: 'waiting', label: 'ממתינים', statuses: ['חדש', 'פנייה'] },
  { id: 'talked', label: 'דיברנו', statuses: ['נוצר קשר', 'מעוניין'] },
  { id: 'booked', label: 'נקבע תור', statuses: ['נקבע תור'] },
  { id: 'customers', label: 'לקוחות', statuses: ['נסגר'] },
  { id: 'irrelevant', label: 'לא רלוונטי', statuses: ['לא רלוונטי'] },
];
export const stageGroupOf = (s: LeadStatus): StageId => STAGE_GROUPS.find((g) => g.statuses.includes(s))?.id ?? 'waiting';
export const isStageId = (v: unknown): v is StageId => STAGE_GROUPS.some((g) => g.id === v);

/** "none": no department, or one that is gone / turned off */
export const NONE = 'none';
export const deptKeyOf = (l: Pick<Lead, 'departmentId'>, activeIds: Set<string>) =>
  (l.departmentId && activeIds.has(l.departmentId) ? l.departmentId : NONE);

const DAY = 86_400_000;
export const FRESH_DAYS = 3;
/** when the lead came in: the row's creation time, else its date */
// 2.152: a known contact that filled a form again arrived when the server marked it (routed_at with a reason) — not when it
// was first added. A move by hand writes routed_at without a reason: that is not an arrival.
export const arrivedAt = (l: Pick<Lead, 'createdAt' | 'date'> & Partial<Pick<Lead, 'routedAt' | 'routedBy'>>) => {
  const t = Date.parse(l.createdAt || '') || Date.parse(l.date || '');
  const r = l.routedBy ? Date.parse(l.routedAt || '') : NaN;
  return Math.max(Number.isNaN(t) ? 0 : t, Number.isNaN(r) ? 0 : r);
};
export const isFresh = (l: Pick<Lead, 'createdAt' | 'date'> & Partial<Pick<Lead, 'routedAt' | 'routedBy'>>, now = Date.now()) => now - arrivedAt(l) <= FRESH_DAYS * DAY;

/** "מחכה 3 שעות" / "מחכה 5 ימים" */
export function waitingFor(l: Pick<Lead, 'createdAt' | 'date'> & Partial<Pick<Lead, 'routedAt' | 'routedBy'>>, now = Date.now()): string {
  const at = arrivedAt(l);
  if (!at) return '';
  const min = Math.max(0, Math.floor((now - at) / 60_000));
  if (min < 60) return min <= 1 ? 'עכשיו' : `${min} דק׳`;
  const h = Math.floor(min / 60);
  if (h < 24) return h === 1 ? 'שעה' : h === 2 ? 'שעתיים' : `${h} שעות`;
  const d = Math.floor(h / 24);
  return d === 1 ? 'יום' : d === 2 ? 'יומיים' : `${d} ימים`;
}

/** a reminder that is due (today or late) comes first everywhere */
const due = (l: Lead, now: number) => { const s = followupState(l, now); return s === 'overdue' || s === 'today'; };

export type Sections = { due: Lead[]; fresh: Lead[]; older: Lead[]; rest: Lead[] };
/**
 * The order of one column. "ממתינים": reminders that are due, then the new ones (up to 3 days, newest first), then the ones
 * waiting longer (the longest wait first). Any other stage: due reminders, then the newest.
 */
export function sections(list: Lead[], stage: StageId, now = Date.now()): Sections {
  const out: Sections = { due: [], fresh: [], older: [], rest: [] };
  for (const l of list) {
    if (due(l, now)) out.due.push(l);
    else if (stage !== 'waiting') out.rest.push(l);
    else if (isFresh(l, now)) out.fresh.push(l);
    else out.older.push(l);
  }
  const newest = (a: Lead, b: Lead) => arrivedAt(b) - arrivedAt(a);
  out.due.sort((a, b) => (Date.parse(a.nextFollowup ?? '') || 0) - (Date.parse(b.nextFollowup ?? '') || 0));
  out.fresh.sort(newest);
  out.older.sort((a, b) => arrivedAt(a) - arrivedAt(b));
  out.rest.sort(newest);
  return out;
}

export type Board = {
  leads: Lead[];
  /** per department key: the count in each stage */
  byDept: Map<string, Record<StageId, number>>;
  /** the stage counts of the chosen department ('all' = every one) */
  stageCounts: Record<StageId, number>;
  /** the rows of the chosen department and stage, by department key */
  columns: Map<string, Lead[]>;
};
const zero = (): Record<StageId, number> => ({ waiting: 0, talked: 0, booked: 0, customers: 0, irrelevant: 0 });

/** everything the screen shows, from one pass over the same rows */
export function buildBoard(all: Lead[], activeIds: Set<string>, dept: string, stage: StageId, match: (l: Lead) => boolean): Board {
  const leads = all.filter((l) => isRealLead(l) && match(l));
  const byDept = new Map<string, Record<StageId, number>>();
  const stageCounts = zero();
  const columns = new Map<string, Lead[]>();
  for (const l of leads) {
    const key = deptKeyOf(l, activeIds), st = stageGroupOf(l.status);
    const c = byDept.get(key) ?? zero(); c[st]++; byDept.set(key, c);
    if (dept !== 'all' && dept !== key) continue;
    stageCounts[st]++;
    if (st === stage) { const col = columns.get(key); if (col) col.push(l); else columns.set(key, [l]); }
  }
  return { leads, byDept, stageCounts, columns };
}
export const total = (c: Record<StageId, number> | undefined) => (c ? Object.values(c).reduce((a, b) => a + b, 0) : 0);

/** the main answers of the form, from the contact's notes ("שאלה: תשובה" a line) — the first few, short */
export function formAnswers(notes: string | undefined, max = 3): { q: string; a: string }[] {
  const out: { q: string; a: string }[] = [];
  for (const line of String(notes ?? '').split('\n')) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const q = line.slice(0, i).trim(), a = line.slice(i + 1).trim();
    if (!q || !a || q.length > 80) continue;
    out.push({ q: q.replace(/_/g, ' '), a: a.length > 80 ? `${a.slice(0, 79)}…` : a });
    if (out.length >= max) break;
  }
  return out;
}

/** the choice in the address: ?dept=<id|all|none>&stage=<id>&q=… — a refresh or "back" keeps it */
export function readQuery(search: string): { dept: string; stage: StageId; q: string } {
  const p = new URLSearchParams(search);
  const stage = p.get('stage');
  return { dept: p.get('dept') || 'all', stage: isStageId(stage) ? stage : 'waiting', q: (p.get('q') ?? '').slice(0, 80) };
}
export function writeQuery(v: { dept: string; stage: StageId; q: string }): string {
  const p = new URLSearchParams();
  if (v.dept !== 'all') p.set('dept', v.dept);
  if (v.stage !== 'waiting') p.set('stage', v.stage);
  if (v.q) p.set('q', v.q);
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** 2.151 — "מה קרה בשיחה" on the lead card: which stage each answer moves to (null = stays where it is, only logged) */
export const OUTCOMES: { id: 'talked' | 'no_answer' | 'booked' | 'irrelevant'; label: string; status: LeadStatus | null; kind: 'status' | 'note'; body: string }[] = [
  { id: 'talked', label: '✓ דיברנו', status: 'נוצר קשר', kind: 'status', body: 'דיברנו — עבר ל"נוצר קשר"' },
  // a note, not a call: nobody talked, so "קשר אחרון" does not move
  { id: 'no_answer', label: '📵 לא ענתה', status: null, kind: 'note', body: '📵 התקשרתי — לא ענתה' },
  { id: 'booked', label: '📅 נקבע תור', status: 'נקבע תור', kind: 'status', body: 'נקבע תור — עבר ל"נקבע תור"' },
  { id: 'irrelevant', label: '✕ לא רלוונטי', status: 'לא רלוונטי', kind: 'status', body: 'לא רלוונטי — עבר ל"לא רלוונטי"' },
];
/** the outcome that the lead is already at (a stage answer that changes nothing is not logged twice) */
/** the answer shown as chosen: the lead's own stage ("דיברנו" also for "מעוניין" — the same column) */
export const outcomeIsCurrent = (o: (typeof OUTCOMES)[number], status: LeadStatus) =>
  o.status !== null && (o.status === status || (o.id === 'talked' && status === 'מעוניין'));
/** "דיברנו" on a lead with an appointment (a call to confirm it): logged as a call, the lead stays in "נקבע תור" */
export const outcomeKeepsStage = (o: (typeof OUTCOMES)[number], status: LeadStatus) => o.id === 'talked' && status === 'נקבע תור';
export const KEPT_BOOKED_NOTE = '✓ דיברנו — התור נשאר';

/** money, treatments and photos on a lead's card: a customer, or something is already there */
/** a customer — or one that was, and filled an ad form again (2.153: the note BACK_TO_NEW_NOTE on its card) */
export const showClientFile = (l: Pick<Lead, 'status' | 'value'>, wasCustomer = false) => wasCustomer || l.status === 'נסגר' || Number(l.value) > 0;
