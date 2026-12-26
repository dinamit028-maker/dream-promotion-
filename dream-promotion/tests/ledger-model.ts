/**
 * 2.159.0 — an in-memory stand-in for the "סגירת יום" functions of migration 20261227009400 (staff_ledger_*_as), as their SQL
 * reads — shared by tests/staff-ledger.test.ts and tests/e2e/fake-supabase.ts. The database's own rules are proven on Postgres
 * (tests/sql/staff-ledger.check.sql); this is only so that the routes and the screen are tried against the same answers.
 * Who: 'owner' = role owner + access full; 'self' = a non-viewer member linked to the staff (lead_staff.member_user_id); the
 * staff must be in the settings' staff_ids, the settings enabled. Anyone else: 42501 'not allowed'.
 */
type Row = Record<string, any>;
export type LedgerTables = Record<string, Row[]>;
export type Answer = { data: any; error: { code: string; message: string; hint?: string } | null };

const refuse: Answer = { data: null, error: { code: '42501', message: 'not allowed' } };
const no = (code: string, message: string): Answer => ({ data: null, error: { code, message } });
const ok = (data: any): Answer => ({ data, error: null });
const t = (tb: LedgerTables, k: string) => (tb[k] ||= []);
const ilDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date(iso));
const money = (n: number) => Math.round(n * 100) / 100;
// "to the agora" as numeric(…, 2) reads it: the number as written, at most 2 decimals — never float arithmetic (19.99 * 100 ≠ 1999)
const cents = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && /^-?\d+(\.\d{1,2})?$/.test(String(n));
let seq = 0;
const uid = () => `00000000-0000-4000-9000-${String(++seq).padStart(12, '0')}`;

export const LEDGER_FUNCTIONS = /^staff_ledger_(me|day|day_set|day_fee|line_add|line_cancel|month|month_approve|month_reopen|settings|client_scrub|client_scrub_lines)_as$/;

export function ledgerRpc(tb: LedgerTables, fn: string, a: Row, today: string, now = () => new Date().toISOString()): Answer {
  const settings = () => t(tb, 'staff_ledger_settings').find((g) => g.business_id === a.p_business);
  const member = () => t(tb, 'business_members').find((m) => m.business_id === a.p_business && m.user_id === a.p_user);
  const isOwner = () => { const g = settings(), m = member(); return Boolean(g?.enabled && m && m.role === 'owner' && (m.access ?? 'full') === 'full'); };
  const role = (staff: string): 'owner' | 'self' | null => {
    const g = settings();
    if (!g?.enabled || !g.staff_ids.includes(staff)) return null;
    const s = t(tb, 'lead_staff').find((x) => x.id === staff && x.business_id === a.p_business && x.active !== false);
    if (!s) return null;
    const m = member();
    if (!m) return null;
    if (m.role === 'owner' && (m.access ?? 'full') === 'full') return 'owner';
    return m.role !== 'viewer' && s.member_user_id === a.p_user ? 'self' : null;
  };
  const month0 = (d: string) => `${String(d).slice(0, 7)}-01`;
  const months = () => t(tb, 'staff_ledger_months');
  const locked = (staff: string, day: string) => {
    const m = months().find((x) => x.business_id === a.p_business && x.staff_id === staff && x.month === month0(day));
    return Boolean(m?.approved_at && !(m.reopened_at && m.reopened_at >= m.approved_at));
  };
  const lineJson = (l: Row) => ({ id: l.id, day: l.day, appointment_id: l.appointment_id, lead_id: l.lead_id, client_name: l.client_name,
    amount: l.amount, method: l.method, received_by: l.received_by ?? 'staff', note: l.note, created_by: l.created_by, created_at: l.created_at, cancelled: Boolean(l.cancelled_at),
    cancelled_at: l.cancelled_at ?? null, cancelled_by: l.cancelled_by ?? null, cancel_reason: l.cancel_reason ?? null });
  const dayRow = (staff: string, day: string) => t(tb, 'staff_ledger_days').find((d) => d.business_id === a.p_business && d.staff_id === staff && d.day === day);
  const dayJson = (staff: string, day: string) => {
    const d = dayRow(staff, day);
    return d ? { id: d.id, date: d.day, worked: !d.cancelled_at, day_fee: d.day_fee, note: d.note ?? '', cancelled_at: d.cancelled_at ?? null, cancel_reason: d.cancel_reason ?? null }
      : { id: null, date: day, worked: false, day_fee: null, note: '', cancelled_at: null, cancel_reason: null };
  };
  const totals = (lines: Row[]) => {
    const live = lines.filter((l) => !l.cancelled_at);
        const of = (ls: Row[]) => {
      const sum = (m?: string) => money(ls.filter((l) => !m || l.method === m).reduce((s, l) => s + Number(l.amount), 0));
      return { cash: sum('cash'), bit: sum('bit'), paybox: sum('paybox'), credit: sum('credit'), transfer: sum('transfer'), total: sum(), count: ls.length };
    };
    const by = (r: string) => live.filter((l) => (l.received_by ?? 'staff') === r);
    return { ...of(live), by_receiver: { staff: of(by('staff')), owner: of(by('owner')) } };
  };
  const label = () => settings()?.owner_label ?? 'בעלת העסק';
  const approval = (staff: string, m0: string) => {
    const m = months().find((x) => x.business_id === a.p_business && x.staff_id === staff && x.month === m0);
    return { month: m0, locked: locked(staff, m0), approved_at: m?.approved_at ?? null, reopened_at: m?.reopened_at ?? null, reopen_reason: m?.reopen_reason ?? null };
  };
  const leadName = (id: string | null) => (id ? t(tb, 'leads').find((l) => l.id === id && l.business_id === a.p_business)?.name ?? null : null);
  const cardOf = (appt: string) => {
    const u = t(tb, 'client_package_uses').filter((x) => x.appointment_id === appt && x.business_id === a.p_business && !x.returned_at)[0];
    const p = u ? t(tb, 'client_packages').find((x) => x.id === u.package_id) : null;
    return p ? { package_id: p.id, name: p.name } : null;
  };
  const apptsOf = (staff: string, from: string, to: string) => t(tb, 'appointments')
    .filter((x) => x.business_id === a.p_business && x.staff_id === staff && ilDay(x.start_at) >= from && ilDay(x.start_at) <= to)
    .sort((x, y) => String(x.start_at).localeCompare(String(y.start_at)));
  const linesOf = (staff: string, from: string, to: string) => t(tb, 'staff_ledger_lines')
    .filter((l) => l.business_id === a.p_business && l.staff_id === staff && l.day >= from && l.day <= to)
    .sort((x, y) => String(x.day).localeCompare(String(y.day)) || String(x.created_at).localeCompare(String(y.created_at)));
  const why = (s: unknown) => (String(s ?? '').trim() || null);

  if (fn === 'staff_ledger_me_as') {
    const g = settings();
    const off = { enabled: false, is_owner: false, day_fee: null, owner_label: null, staff: [] };
    if (!g?.enabled || !a.p_user) return ok(off);
    const staff = t(tb, 'lead_staff').filter((s) => s.business_id === a.p_business && s.active !== false && g.staff_ids.includes(s.id) && role(s.id))
      .map((s) => ({ id: s.id, name: s.name })).sort((x, y) => x.name.localeCompare(y.name));
    if (!isOwner() && !staff.length) return ok(off);
    return ok({ enabled: true, is_owner: isOwner(), day_fee: g.day_fee, owner_label: label(), staff });
  }
  if (fn === 'staff_ledger_day_as') {
    const who = role(a.p_staff);
    if (!who || !a.p_day) return refuse;
    const appointments = apptsOf(a.p_staff, a.p_day, a.p_day).map((x) => {
      const svc = t(tb, 'booking_services').find((s) => s.id === x.service_id);
      return { id: x.id, start_at: x.start_at, end_at: x.end_at, status: x.status, lead_id: x.lead_id ?? null,
        client_name: leadName(x.lead_id) || x.name, service_name: x.service_name || svc?.name || '', card: cardOf(x.id) };
    });
    const lines = linesOf(a.p_staff, a.p_day, a.p_day);
    // a line of an appointment no longer on this day / practitioner (moved after it was written): marked, kept on its day
    const here = new Set(appointments.map((x) => x.id));
    const dayLine = (l: Row) => ({ ...lineJson(l), moved: Boolean(l.appointment_id) && !here.has(l.appointment_id) });
    return ok({ staff_id: a.p_staff, staff_name: t(tb, 'lead_staff').find((s) => s.id === a.p_staff)?.name ?? null, date: a.p_day, role: who, owner_label: label(), locked: locked(a.p_staff, a.p_day), day: dayJson(a.p_staff, a.p_day),
      appointments, lines: lines.map(dayLine), totals: totals(lines) });
  }
  if (fn === 'staff_ledger_day_set_as') {
    const who = role(a.p_staff);
    if (!who || !a.p_day || typeof a.p_worked !== 'boolean') return refuse;
    if ((why(a.p_reason) ?? '').length > 300) return no('22023', 'ledger_reason: up to 300 characters');
    const d = dayRow(a.p_staff, a.p_day);
    const fee = settings()!.day_fee;
    if (locked(a.p_staff, a.p_day) && (a.p_worked ? !d || d.cancelled_at : d && !d.cancelled_at)) return no('55000', 'ledger_month_locked: the month was approved');
    if (a.p_worked) {
      if (!d || d.cancelled_at) {
        if (a.p_day > today) return no('22023', 'ledger_day_future: not a day after today');
        if (!d) t(tb, 'staff_ledger_days').push({ id: uid(), business_id: a.p_business, staff_id: a.p_staff, day: a.p_day, day_fee: fee, note: '', cancelled_at: null });
        else Object.assign(d, { cancelled_at: null, cancel_reason: null, day_fee: fee });
      }
    } else if (d && !d.cancelled_at) Object.assign(d, { cancelled_at: now(), cancel_reason: why(a.p_reason) });
    return ok(dayJson(a.p_staff, a.p_day));
  }
  if (fn === 'staff_ledger_day_fee_as') {
    if (role(a.p_staff) !== 'owner' || !a.p_day) return refuse;
    if (!cents(a.p_fee) || a.p_fee < 0 || a.p_fee > 100000) return no('22023', 'ledger_fee: 0 to 100000, to the agora');
    const d = dayRow(a.p_staff, a.p_day);
    if (!d || d.cancelled_at) return no('22023', 'ledger_day_not_worked: the day is not marked worked');
    // the same fee again changes nothing — an answer, even in a locked month (the SQL updates only a different fee; the lock is
    // the update's trigger)
    if (Number(d.day_fee) === a.p_fee) return ok(dayJson(a.p_staff, a.p_day));
    if (locked(a.p_staff, a.p_day)) return no('55000', 'ledger_month_locked: the month was approved');
    d.day_fee = a.p_fee;
    return ok(dayJson(a.p_staff, a.p_day));
  }
  if (fn === 'staff_ledger_line_add_as') {
    if (!role(a.p_staff) || !a.p_day) return refuse;
    if (!a.p_id) return no('22023', 'ledger_id: the line\'s id is fixed on the device');
    const got = t(tb, 'staff_ledger_lines').find((l) => l.id === a.p_id);
    if (got) return got.business_id === a.p_business && got.staff_id === a.p_staff ? ok(a.p_id) : refuse;
    if (a.p_day > today) return no('22023', 'ledger_day_future: not a day after today');
    if (!cents(a.p_amount) || a.p_amount <= 0 || a.p_amount > 1000000) return no('22023', 'ledger_amount: more than 0, up to 1,000,000, to the agora');
    if (!['cash', 'bit', 'paybox', 'credit', 'transfer'].includes(a.p_method)) return no('22023', 'ledger_method: cash, bit, paybox, credit or transfer');
    const rb = a.p_received_by ?? 'staff';
    if (rb !== 'staff' && rb !== 'owner') return no('22023', 'ledger_received_by: staff or owner');
    let lead = a.p_lead ?? null, aname: string | null = null;
    if (a.p_appointment) {
      const x = t(tb, 'appointments').find((y) => y.id === a.p_appointment && y.business_id === a.p_business && y.staff_id === a.p_staff && ilDay(y.start_at) === a.p_day);
      if (!x) return no('22023', 'ledger_appointment: an appointment of this practitioner on this day');
      if (!lead) lead = x.lead_id ?? null; else if (x.lead_id && x.lead_id !== lead) return no('22023', 'ledger_lead: not the appointment\'s client');
      aname = x.name ?? null;
    }
    const lname = lead ? leadName(lead) : null;
    if (lead && lname === null) return no('22023', 'ledger_lead: a client of the business');
    const cname = (lname || String(a.p_client_name ?? '').trim() || aname || '').slice(0, 120);
    if (!cname) return no('22023', 'ledger_client_name: the client\'s name (up to 120 characters)');
    if (locked(a.p_staff, a.p_day)) return no('55000', 'ledger_month_locked: the month was approved');
    t(tb, 'staff_ledger_lines').push({ id: a.p_id, business_id: a.p_business, staff_id: a.p_staff, day: a.p_day, appointment_id: a.p_appointment ?? null,
      lead_id: lead, client_name: cname, amount: a.p_amount, method: a.p_method, received_by: rb, note: String(a.p_note ?? '').trim(), created_by: a.p_user, created_at: now(), cancelled_at: null });
    return ok(a.p_id);
  }
  if (fn === 'staff_ledger_line_cancel_as') {
    const l = t(tb, 'staff_ledger_lines').find((x) => x.id === a.p_id && x.business_id === a.p_business);
    if (!l || !role(l.staff_id)) return refuse;
    if ((why(a.p_reason) ?? '').length > 300) return no('22023', 'ledger_reason: up to 300 characters');
    if (l.cancelled_at) return ok(null);
    if (locked(l.staff_id, l.day)) return no('55000', 'ledger_month_locked: the month was approved');
    Object.assign(l, { cancelled_at: now(), cancelled_by: a.p_user, cancel_reason: why(a.p_reason) });
    return ok(null);
  }
  if (fn === 'staff_ledger_month_as') {
    const who = role(a.p_staff);
    if (!who || !a.p_month) return refuse;
    const m0 = month0(a.p_month), m1 = `${m0.slice(0, 7)}-31`;
    const days = t(tb, 'staff_ledger_days').filter((d) => d.business_id === a.p_business && d.staff_id === a.p_staff && d.day >= m0 && d.day <= m1 && !d.cancelled_at)
      .sort((x, y) => x.day.localeCompare(y.day)).map((d) => ({ date: d.day, day_fee: d.day_fee, note: d.note ?? '' }));
    const lines = linesOf(a.p_staff, m0, m1);
    const punches = apptsOf(a.p_staff, m0, m1).flatMap((x) => {
      const c = cardOf(x.id);
      return c ? [{ date: ilDay(x.start_at), appointment_id: x.id, start_at: x.start_at, lead_id: x.lead_id, client_name: leadName(x.lead_id) || x.name,
        service_name: x.service_name ?? '', package_id: c.package_id, card_name: c.name }] : [];
    });
    return ok({ staff_id: a.p_staff, month: m0, role: who, owner_label: label(), days, days_count: days.length, day_fees_total: money(days.reduce((s, d) => s + Number(d.day_fee), 0)),
      totals: totals(lines), lines: lines.map(lineJson), punches, approval: approval(a.p_staff, m0) });
  }
  if (fn === 'staff_ledger_month_approve_as') {
    if (role(a.p_staff) !== 'owner' || !a.p_month) return refuse;
    const m0 = month0(a.p_month);
    if (m0 > month0(today)) return no('22023', 'ledger_month_future: not a month after this one');
    if (!locked(a.p_staff, m0)) {
      const m = months().find((x) => x.business_id === a.p_business && x.staff_id === a.p_staff && x.month === m0);
      if (m) m.approved_at = now(); else months().push({ business_id: a.p_business, staff_id: a.p_staff, month: m0, approved_at: now(), reopened_at: null });
    }
    return ok(approval(a.p_staff, m0));
  }
  if (fn === 'staff_ledger_month_reopen_as') {
    if (role(a.p_staff) !== 'owner' || !a.p_month) return refuse;
    const r = String(a.p_reason ?? '').trim();
    if (r.length < 2 || r.length > 300) return no('22023', 'ledger_reason: a reason is required (2–300 characters)');
    const m0 = month0(a.p_month);
    if (!locked(a.p_staff, m0)) return no('22023', 'ledger_not_approved: the month is not approved');
    Object.assign(months().find((x) => x.business_id === a.p_business && x.staff_id === a.p_staff && x.month === m0)!, { reopened_at: now(), reopen_reason: r });
    return ok(approval(a.p_staff, m0));
  }
  if (fn === 'staff_ledger_settings_as') {
    if (!isOwner()) return refuse;
    if (a.p_day_fee != null && (!cents(a.p_day_fee) || a.p_day_fee < 0 || a.p_day_fee > 100000)) return no('22023', 'ledger_fee: 0 to 100000, to the agora');
    const g = settings()!;
    if (a.p_staff_ids != null) {
      const fine = (a.p_staff_ids as string[]).every((id) => g.staff_ids.includes(id)
        || t(tb, 'lead_staff').some((s) => s.id === id && s.business_id === a.p_business && s.active !== false && s.practitioner));
      if (!fine || a.p_staff_ids.length > 50) return no('22023', 'ledger_staff: only an active practitioner of the business');
      g.staff_ids = [...new Set(a.p_staff_ids as string[])].sort();
    }
    let lbl: string | null = null;
    if (a.p_owner_label != null) {
      lbl = String(a.p_owner_label).trim();
      if (lbl.length < 1 || lbl.length > 40) return no('22023', 'ledger_owner_label: 1 to 40 characters');
    }
    if (a.p_day_fee != null) g.day_fee = a.p_day_fee;
    if (lbl !== null) g.owner_label = lbl;
    return ok({ enabled: g.enabled, day_fee: g.day_fee, owner_label: label(), staff_ids: g.staff_ids });
  }
  if (fn === 'staff_ledger_client_scrub_as' || fn === 'staff_ledger_client_scrub_lines_as') {
    // the owner (role owner + access full) only — also when the feature is off, and after the lead is gone; locked months too
    if (!isFullOwner(tb, a.p_user, a.p_business) || !a.p_lead) return refuse;
    return ok(scrub(tb, a.p_business, a.p_lead, fn === 'staff_ledger_client_scrub_as'));
  }
  return no('PGRST202', `Could not find the function public.${fn}`);
}

const DEL = 'לקוח/ה שנמחק/ה';
const isFullOwner = (tb: LedgerTables, user: string, business: string) => {
  const m = t(tb, 'business_members').find((x) => x.business_id === business && x.user_id === user);
  return Boolean(user && m && m.role === 'owner' && (m.access ?? 'full') === 'full');
};
/**
 * as the SQL: the card's appointments, the lines of the card or on those appointments; with `appointments` (the full scrub —
 * "from everyone") the appointments too (name, phone, email). Only what really changes is counted (again → 0).
 */
function scrub(tb: LedgerTables, business: string, lead: string, appointments: boolean): number {
  const appts = t(tb, 'appointments').filter((x) => x.business_id === business && x.lead_id === lead);
  const ids = new Set(appts.map((x) => x.id));
  const hit = t(tb, 'staff_ledger_lines').filter((l) => l.business_id === business && (l.lead_id === lead || ids.has(l.appointment_id))
    && (l.client_name !== DEL || l.lead_id !== null));
  for (const l of hit) Object.assign(l, { client_name: DEL, lead_id: null });
  if (!appointments) return hit.length;
  const changed = appts.filter((x) => x.name !== DEL || (x.phone ?? '') !== '' || (x.email ?? '') !== '');
  for (const x of changed) Object.assign(x, { name: DEL, phone: '', email: '' });
  return hit.length + changed.length;
}

/** the tables that keep a client card (a foreign key with no action) — and the journal (RESTRICT) */
const RECORD_TABLES = ['client_packages', 'client_declarations', 'client_photos', 'client_sessions', 'client_treatments', 'recurring_plans'];
/**
 * client_delete_as of migration 20261227009410 — the owner's removal of a client card in one go: with p_scrub the full scrub
 * first, then the card; a card that cannot go → nothing changed at all (the scrub included). `ledger`: is 9400 there.
 */
export function clientDeleteRpc(tb: LedgerTables, a: Row, ledger: boolean): Answer {
  if (!a.p_business || !isFullOwner(tb, a.p_user, a.p_business)) return refuse;
  const lead = t(tb, 'leads').find((l) => l.id === a.p_lead && l.business_id === a.p_business);
  if (!a.p_lead || !lead) return no('22023', 'client_not_found');
  if (a.p_scrub && !ledger) return no('22023', 'ledger_missing');
  if (t(tb, 'journal_entries').some((x) => x.lead_id === a.p_lead)) return no('22023', 'client_has_journal');
  const held = RECORD_TABLES.find((k) => t(tb, k).some((x) => x.lead_id === a.p_lead));
  // as the SQL: the table and the constraint in the hint (the route reads it; it never reaches the browser)
  if (held) return { data: null, error: { code: '22023', message: 'client_has_records', hint: `the client still has rows in ${held} (${held}_lead_id_fkey) — remove or move them first; nothing was changed` } };
  const n = a.p_scrub ? scrub(tb, a.p_business, a.p_lead, true) : 0;
  tb.leads = t(tb, 'leads').filter((l) => l !== lead);
  tb.lead_activities = t(tb, 'lead_activities').filter((x) => x.lead_id !== a.p_lead);
  for (const x of t(tb, 'appointments')) if (x.lead_id === a.p_lead) x.lead_id = null;   // on delete set null
  return ok({ deleted: true, scrubbed: n });
}
