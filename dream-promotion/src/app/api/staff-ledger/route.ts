import { adminDb } from '@/lib/server/admin';
import { MINUTE, rateLimited } from '@/lib/server/rate-limit';
import { bad, json, ledgerDbRefusal, staffLedgerCaller } from '@/lib/server/staff-ledger';
import { isUuid } from '@/features/client-file/photos';
import {
  LEDGER_MAX_FEE, LEDGER_MAX_NAME, LEDGER_MAX_NOTE, LEDGER_MAX_STAFF, amountProblem, isDay, isLedgerMethod, isMonth, isReceiver, lineProblems, ownerLabelProblem, reasonProblem,
  toAgorot, toDay, toMe, toMonth, toShekels,
} from '@/features/staff-ledger/ledger';

export const runtime = 'nodejs';

/**
 * 2.159.0 — "סגירת יום" (migration 20261227009400): every read and write through the database's staff_ledger_*_as functions
 * (service role), with the session's user and the business of the server (lib/server/staff-ledger.ts). An internal record:
 * nothing here touches documents, payments, sales or any money of the business.
 *   GET  ?me=1                    → { enabled, isOwner, dayFee, staff }          (staff_ledger_me_as)
 *   GET  ?staff=<id>&day=<date>   → { day }                                       (staff_ledger_day_as)
 *   GET  ?staff=<id>&month=<YYYY-MM> → { month }                                  (staff_ledger_month_as)
 *   POST { action, … }: day.set { staff, day, worked, reason } · day.fee { staff, day, fee, reason } (owner) ·
 *        line.add { id, staff, day, appointmentId, leadId, client, amount, method, note, receivedBy: 'staff' | 'owner' (default staff) } (the id fixed on the device) ·
 *        line.cancel { id, reason } · month.approve { staff, month } · month.reopen { staff, month, reason } (owner) ·
 *        settings { dayFee, staffIds, ownerLabel? } (owner) · client.scrub { leadId } (owner — the client's name off the lines)
 */
const W = 'staff-ledger';

export async function GET(req: Request) {
  const limited = rateLimited(req, W, 240, MINUTE);
  if (limited) return limited;
  const caller = await staffLedgerCaller(req);
  if (!caller.ok) return json(caller.status, caller.body);
  const url = new URL(req.url), q = (k: string) => url.searchParams.get(k);
  const base = { p_user: caller.userId, p_business: caller.business };
  const db = adminDb();
  if (q('me')) {
    const { data, error } = await db.rpc('staff_ledger_me_as', base);
    if (error) return ledgerDbRefusal(W, error);
    return json(200, toMe(data));
  }
  const staff = q('staff');
  if (!isUuid(staff)) return bad('בחרו מטפלת.');
  if (q('day') != null) {
    const day = q('day');
    if (!isDay(day)) return bad('התאריך לא תקין.');
    const { data, error } = await db.rpc('staff_ledger_day_as', { ...base, p_staff: staff, p_day: day });
    if (error) return ledgerDbRefusal(W, error);
    return json(200, { day: toDay(data) });
  }
  if (q('month') != null) {
    const month = q('month');
    if (!isMonth(month)) return bad('החודש לא תקין.');
    const { data, error } = await db.rpc('staff_ledger_month_as', { ...base, p_staff: staff, p_month: `${month}-01` });
    if (error) return ledgerDbRefusal(W, error);
    return json(200, { month: toMonth(data) });
  }
  return bad('בקשה לא תקינה.');
}

const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);

export async function POST(req: Request) {
  const limited = rateLimited(req, W, 120, MINUTE);
  if (limited) return limited;
  let b: any;
  try { b = await req.json(); } catch { return bad('בקשה לא תקינה.'); }
  const caller = await staffLedgerCaller(req);
  if (!caller.ok) return json(caller.status, caller.body);
  const base = { p_user: caller.userId, p_business: caller.business };
  const db = adminDb();
  const action = String(b?.action ?? '');
  const reasonOf = (required: boolean): { reason: string } | { problem: string } => {
    const r = String(b?.reason ?? '');
    const p = reasonProblem(r, required);
    return p ? { problem: p } : { reason: r.trim() };
  };
  const staffDay = () => (!isUuid(b?.staff) ? 'בחרו מטפלת.' : !isDay(b?.day) ? 'התאריך לא תקין.' : null);
  const staffMonth = () => (!isUuid(b?.staff) ? 'בחרו מטפלת.' : !isMonth(b?.month) ? 'החודש לא תקין.' : null);
  const done = (error: { code?: string; message?: string } | null, body: Record<string, unknown> = { ok: true }) =>
    (error ? ledgerDbRefusal(W, error) : json(200, body));

  if (action === 'day.set') {
    const p = staffDay();
    if (p) return bad(p);
    if (typeof b?.worked !== 'boolean') return bad('בקשה לא תקינה.');
    const r = reasonOf(false);
    if ('problem' in r) return bad(r.problem);
    const { error } = await db.rpc('staff_ledger_day_set_as', { ...base, p_staff: b.staff, p_day: b.day, p_worked: b.worked, p_reason: r.reason || null });
    return done(error);
  }
  if (action === 'day.fee') {
    const p = staffDay() ?? amountProblem(String(b?.fee ?? ''), { zero: true, max: LEDGER_MAX_FEE });
    if (p) return bad(p);
    const r = reasonOf(false);
    if ('problem' in r) return bad(r.problem);
    const { error } = await db.rpc('staff_ledger_day_fee_as', { ...base, p_staff: b.staff, p_day: b.day, p_fee: toShekels(toAgorot(b.fee)!), p_reason: r.reason || null });
    return done(error);
  }
  if (action === 'line.add') {
    if (!isUuid(b?.id)) return bad('משהו השתבש בזיהוי השורה — סגרו ופתחו שוב.');
    const p = staffDay();
    if (p) return bad(p);
    const appointmentId = b?.appointmentId == null || b.appointmentId === '' ? null : b.appointmentId;
    const leadId = b?.leadId == null || b.leadId === '' ? null : b.leadId;
    if ((appointmentId !== null && !isUuid(appointmentId)) || (leadId !== null && !isUuid(leadId))) return bad('התור לא נמצא — רעננו ונסו שוב.');
    const draft = { appointmentId, client: String(b?.client ?? ''), amount: String(b?.amount ?? ''), method: String(b?.method ?? ''), note: String(b?.note ?? '') };
    const problems = lineProblems(draft);
    if (problems.length) return bad(problems[0]);
    // who received the money: the practitioner unless said otherwise — anything else is refused, never guessed
    const receivedBy = b?.receivedBy == null ? 'staff' : b.receivedBy;
    if (!isReceiver(receivedBy)) return bad('בחרו מי קיבל/ה את הכסף.');
    const { data, error } = await db.rpc('staff_ledger_line_add_as', {
      ...base, p_id: b.id, p_staff: b.staff, p_day: b.day, p_appointment: appointmentId, p_lead: leadId,
      p_client_name: text(draft.client, LEDGER_MAX_NAME) || null, p_amount: toShekels(toAgorot(draft.amount)!),
      p_method: isLedgerMethod(draft.method) ? draft.method : null, p_note: text(draft.note, LEDGER_MAX_NOTE),
      p_received_by: receivedBy,
    });
    return done(error, { id: String(data ?? b.id) });
  }
  if (action === 'line.cancel') {
    if (!isUuid(b?.id)) return bad('השורה לא נמצאה — רעננו ונסו שוב.', 'not_found', 404);
    const r = reasonOf(false);
    if ('problem' in r) return bad(r.problem);
    const { error } = await db.rpc('staff_ledger_line_cancel_as', { ...base, p_id: b.id, p_reason: r.reason || null });
    return done(error);
  }
  if (action === 'month.approve' || action === 'month.reopen') {
    const p = staffMonth();
    if (p) return bad(p);
    if (action === 'month.approve') {
      const { error } = await db.rpc('staff_ledger_month_approve_as', { ...base, p_staff: b.staff, p_month: `${b.month}-01` });
      return done(error);
    }
    const r = reasonOf(true);
    if ('problem' in r) return bad(r.problem);
    const { error } = await db.rpc('staff_ledger_month_reopen_as', { ...base, p_staff: b.staff, p_month: `${b.month}-01`, p_reason: r.reason });
    return done(error);
  }
  if (action === 'settings') {
    const p = amountProblem(String(b?.dayFee ?? ''), { zero: true, max: LEDGER_MAX_FEE });
    if (p) return bad(p);
    const ids = b?.staffIds;
    if (!Array.isArray(ids) || ids.length > LEDGER_MAX_STAFF || !ids.every(isUuid)) return bad('המטפלות לא תקינות — רעננו ובחרו שוב.');
    let ownerLabel: string | null = null;
    if (b?.ownerLabel != null) {
      if (typeof b.ownerLabel !== 'string') return bad(ownerLabelProblem('')!);
      const op = ownerLabelProblem(b.ownerLabel);
      if (op) return bad(op);
      ownerLabel = b.ownerLabel.trim();
    }
    const { error } = await db.rpc('staff_ledger_settings_as', {
      ...base, p_day_fee: toShekels(toAgorot(b.dayFee)!), p_staff_ids: [...new Set(ids as string[])], p_owner_label: ownerLabel,
    });
    return done(error);
  }
  if (action === 'client.scrub') {
    // "delete from everyone": the client's name off the staff's lines (also in approved months) — the owner only (the database
    // decides: 42501 for anyone else); called before the client is deleted, so a failure stops the deletion
    if (!isUuid(b?.leadId)) return bad('הלקוח/ה לא נמצא/ה — רעננו ונסו שוב.');
    const { data, error } = await db.rpc('staff_ledger_client_scrub_as', { ...base, p_lead: b.leadId });
    return done(error, { count: Number(data ?? 0) });
  }
  return bad('בקשה לא תקינה.');
}
