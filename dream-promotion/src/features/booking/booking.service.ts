'use client';
import { supabase } from '@/lib/supabase/client';
import type { Hours } from './slots';
import type { ApptEvent, CalStaff } from './calendar';
import { SEARCH_LEADS, SEARCH_PAGE, apptOr, leadOr, type ApptSearch } from './appt-search';

/** Owner side of booking. Runs with the user's own session, so RLS keeps every business separate. */
export interface BookingSettings {
  slug: string | null; enabled: boolean; title: string; address: string; phone: string; message: string;
  slotMinutes: number; minNoticeMinutes: number; maxDaysAhead: number; hours: Hours; closedDates: string[];
  /** 2.166.0 (migration 20261230010100): "⭐ בקשת ביקורת" — undefined before it (nothing shown) */
  reviewUrl?: string; reviewMessage?: string;
}
export interface BookingServiceRow { id: string; name: string;
  /** the default length; null = "ללא משך" — chosen when the appointment is booked (2.160.0, migration 20261227009500) */
  minutes: number | null; price: number | null; active: boolean; sort: number;
  /** 2.88 (migration 4300): a deposit paid by link when the appointment is booked; offset from the final payment */
  deposit?: number | null }
export type ApptStatus = 'booked' | 'confirmed' | 'done' | 'no_show' | 'cancelled';
export interface Appointment {
  id: string; serviceId: string | null; serviceName: string; leadId: string | null; name: string; phone: string; email: string;
  note: string; start: string; end: string; status: ApptStatus; source: 'public' | 'manual';
  /** 2.91 (locations, migration 4600): where it is; none = the main location (a row from before it, or a business with one) */
  locationId?: string | null;
  /** 2.105 (migration 5700): the practitioner (a person of the team, lead_staff); none = waiting for one, or before the migration */
  staffId?: string | null;
  /** 2.148 (migration 9000): who booked it on a shared device (the office's tablet) — set once, by the database's rules */
  bookedByName?: string | null;
}

export const DEFAULT_SETTINGS: BookingSettings = {
  slug: null, enabled: false, title: '', address: '', phone: '', message: '', slotMinutes: 30, minNoticeMinutes: 120, maxDaysAhead: 30,
  hours: { 0: [['09:00', '19:00']], 1: [['09:00', '19:00']], 2: [['09:00', '19:00']], 3: [['09:00', '19:00']], 4: [['09:00', '19:00']] } as any,
  closedDates: [],
};

const fromRow = (r: any): Appointment => ({
  id: r.id, serviceId: r.service_id, serviceName: r.service_name ?? '', leadId: r.lead_id, name: r.name, phone: r.phone ?? '', email: r.email ?? '',
  note: r.note ?? '', start: r.start_at, end: r.end_at, status: r.status, source: r.source, locationId: r.location_id ?? null,
  staffId: r.staff_id ?? null, bookedByName: r.booked_by_name ?? null,
});

/** clear message for the errors a user can act on */
export const bookingError = (e: any): string => {
  const m = String(e?.message ?? e ?? '');
  // 2.105: one practitioner, one appointment at a time
  if (/appointments_staff_no_overlap/.test(m)) return 'כבר יש תור אצל המטפל/ת הזה/זו בשעה הזו. בחרו שעה אחרת או מטפל/ת אחר/ת.';
  if (/not an active practitioner/.test(m)) return 'המטפל/ת שנבחר/ה כבר לא ביומן. בחרו מטפל/ת אחר/ת.';
  if (e?.code === '23P01' || /no_overlap|exclusion/i.test(m)) return 'כבר יש תור בשעה הזו. בחרו שעה אחרת.';
  if (e?.code === '23505' || /duplicate key.*slug/i.test(m)) return 'הכתובת הזו כבר תפוסה. בחרו כתובת אחרת.';
  if (/slug_check|check constraint.*slug/i.test(m)) return 'כתובת הדף: אותיות באנגלית קטנות, ספרות ומקף, 3–40 תווים.';
  if (e?.code === '42501' || /not allowed/i.test(m)) return 'אין הרשאה לקבוע תור בסניף הזה.';
  // 2.148: the office's tablet — who booked it is required (migration 9000)
  if (/booked_by_name/.test(m)) return 'כתבו מי קבע/ה את התור (עד 40 תווים).';
  // 2.160.0: only the owner deletes a service (the RLS of 9500 deletes nothing for anyone else — deleteService says so)
  if (/service_gone/.test(m)) return 'השירות כבר לא קיים — רעננו את הדף.';
  // 2.166.0 (migration 20261230010100): the review request — the owner only; an https link; before the migration
  if (/review_owner_only/.test(m)) return 'רק בעלי העסק יכולים לשנות את בקשת הביקורת.';
  if (/booking_settings_review_check/.test(m)) return 'הקישור לביקורת צריך להתחיל ב-https:// (עד 500 תווים), וההודעה — עד 1000 תווים.';
  if (/review_(url|message)/.test(m) && /column|schema cache/i.test(m)) return 'צריך להריץ את מיגרציה 20261230010100 (בקשת ביקורת) ב-Supabase לפני ששומרים קישור לביקורת.';
  if (/service_not_deleted/.test(m)) return 'השירות לא נמחק — רק בעלי העסק יכולים למחוק שירות. אפשר להסתיר אותו.';
  // a service without a length before migration 9500 (minutes is still required there)
  if (/minutes/.test(m) && (e?.code === '23502' || /not-null|null value/i.test(m))) return 'צריך להריץ את מיגרציה 20261227009500 (שירות ללא משך) ב-Supabase לפני ששומרים שירות בלי משך. בינתיים — קבעו לו משך.';
  if (/service_no_length/.test(m)) return 'לשירות הזה אין משך — בחרו כמה זמן התור.';
  if (/booking_services_deposit_check/.test(m)) return 'המקדמה: סכום גדול מאפס, ולא יותר ממחיר השירות.';
  if (/deposit/.test(m) && /column|schema cache/i.test(m)) return 'צריך להריץ את מיגרציה 20261010004300 (לינק לתשלום ומקדמה) ב-Supabase לפני שמגדירים מקדמה.';
  if (/relation .* does not exist|schema cache/i.test(m)) return 'צריך להריץ את מיגרציית זימון התורים ב-Supabase (20261003001000).';
  return 'משהו השתבש. נסו שוב.';
};

let calendarProbe: Promise<boolean> | null = null;

export const BookingAPI = {
  async settings(userId: string): Promise<BookingSettings> {
    const { data, error } = await supabase().from('booking_settings').select('*').maybeSingle();
    if (error) throw error;
    if (!data) {
      // 2.166.0: a business with no row yet — the review request still shows once migration 20261230010100 is there
      const probe = await supabase().from('booking_settings').select('review_url').limit(1);
      return probe.error ? DEFAULT_SETTINGS : { ...DEFAULT_SETTINGS, reviewUrl: '', reviewMessage: '' };
    }
    return {
      slug: data.slug, enabled: data.enabled, title: data.title, address: data.address, phone: data.phone, message: data.message,
      slotMinutes: data.slot_minutes, minNoticeMinutes: data.min_notice_minutes, maxDaysAhead: data.max_days_ahead,
      hours: data.hours ?? {}, closedDates: (data.closed_dates ?? []).map(String),
      ...('review_url' in data ? { reviewUrl: String(data.review_url ?? ''), reviewMessage: String(data.review_message ?? '') } : {}),
    };
  },
  async saveSettings(userId: string, s: BookingSettings) {
    const { error } = await supabase().from('booking_settings').upsert({
      user_id: userId, slug: s.slug || null, enabled: s.enabled, title: s.title, address: s.address, phone: s.phone, message: s.message,
      slot_minutes: s.slotMinutes, min_notice_minutes: s.minNoticeMinutes, max_days_ahead: s.maxDaysAhead, hours: s.hours, closed_dates: s.closedDates,
    }, { onConflict: 'business_id' }); // one row per business (business_id is filled by the database)
    if (error) throw error;
  },
  /** 2.166.0: the review request — only these two columns (the owner only: the database refuses anyone else) */
  async saveReview(userId: string, reviewUrl: string, reviewMessage: string) {
    const { error } = await supabase().from('booking_settings').upsert({ user_id: userId, review_url: reviewUrl.trim(), review_message: reviewMessage },
      { onConflict: 'business_id' });
    if (error) throw error;
  },
  async services(userId: string): Promise<BookingServiceRow[]> {
    const { data, error } = await supabase().from('booking_services').select('*').order('sort').order('created_at');
    if (error) throw error;
    return (data ?? []).map((r: any) => ({ id: r.id, name: r.name, minutes: r.minutes == null ? null : Number(r.minutes), price: r.price == null ? null : Number(r.price), active: r.active, sort: r.sort,
      // before migration 4300 there is no such column: left out, so saving a service never names it
      deposit: !('deposit' in r) ? undefined : r.deposit == null ? null : Number(r.deposit) }));
  },
  /** the service's id (a new one's, from the database) */
  async saveService(userId: string, s: Omit<BookingServiceRow, 'id'> & { id?: string }): Promise<string | undefined> {
    const row: Record<string, unknown> = { user_id: userId, name: s.name.trim(), minutes: s.minutes, price: s.price, active: s.active, sort: s.sort };
    // the deposit column comes with migration 4300: sent only when there is one to set or to clear
    if (s.deposit !== undefined) row.deposit = s.deposit;
    if (s.id) {
      const { error } = await supabase().from('booking_services').update(row).eq('id', s.id);
      if (error) throw error;
      return s.id;
    }
    const { data, error } = await supabase().from('booking_services').insert(row).select('id').single();
    if (error) throw error;
    return (data as { id?: string } | null)?.id;
  },
  /**
   * 2.160.0: only the owner deletes (the screen shows it to the owner only; migration 9500's RLS deletes nothing for anyone
   * else — no error, no row). A delete that removed no row is said, never "done". The appointments keep the service's name.
   */
  async deleteService(id: string) {
    const { data, error } = await supabase().from('booking_services').delete().eq('id', id).select('id');
    if (error) throw error;
    if (!((data ?? []) as unknown[]).length) throw new Error('service_not_deleted');
  },
  async appointments(userId: string, fromIso: string, toIso: string): Promise<Appointment[]> {
    const { data, error } = await supabase().from('appointments').select('*')
      .gte('start_at', fromIso).lt('start_at', toIso).order('start_at');
    if (error) throw error;
    return (data ?? []).map(fromRow);
  },
  /**
   * 2.125: the customers (leads) whose name / phone match a search — their ids only, the newest SEARCH_LEADS (100); `capped` — there
   * may be more (the screen says so). The RLS decides which leads are seen; one that is not seen, or a refusal, is simply none —
   * the appointments' own name and phone are searched anyway
   */
  async searchLeads(s: ApptSearch): Promise<{ ids: string[]; capped: boolean }> {
    const or = leadOr(s);
    if (!or) return { ids: [], capped: false };
    const { data, error } = await supabase().from('leads').select('id').or(or).order('created_at', { ascending: false }).order('id').limit(SEARCH_LEADS);
    const ids = error ? [] : ((data ?? []) as { id: string }[]).map((r) => r.id);
    return { ids, capped: ids.length >= SEARCH_LEADS };
  },
  /**
   * 2.125: every appointment of the customers that match — past and future, any status, the RLS deciding what is seen (the
   * business, the locations). `upcoming` — from `now` on (searchSince: an hour ago — one that has just started is still upcoming),
   * nearest first; `past` — before it, latest first. One page of SEARCH_PAGE, whether there is more, and how many in all (asked
   * on the first page). `staffIds` — the practitioner filter of the calendar (null — all).
   */
  async search(s: ApptSearch, o: { when: 'upcoming' | 'past'; now: string; leadIds?: string[]; staffIds?: string[] | null;
    /** "עוד": from the start of the last one shown (not an offset — a moved or changed one never shifts a page); `skip` — the ones
     *  shown already at that very start */
    after?: { start: string; skip: string[] } }): Promise<{ list: Appointment[]; more: boolean; total: number | null }> {
    if (o.staffIds && !o.staffIds.length) return { list: [], more: false, total: 0 };
    const up = o.when === 'upcoming';
    let q = supabase().from('appointments').select('*', o.after ? undefined : { count: 'exact' }).or(apptOr(s, o.leadIds ?? []));
    q = up ? q.gte('start_at', o.now) : q.lt('start_at', o.now);
    if (o.after) { const at = new Date(o.after.start).toISOString(); q = up ? q.gte('start_at', at) : q.lte('start_at', at); }
    if (o.staffIds) q = q.in('staff_id', o.staffIds);
    const skip = new Set(o.after?.skip ?? []);
    const { data, error, count } = await q.order('start_at', { ascending: up }).order('id').range(0, SEARCH_PAGE + skip.size);
    if (error) throw error;
    const rows = (data ?? []).map(fromRow).filter((a) => !skip.has(a.id));
    return { list: rows.slice(0, SEARCH_PAGE), more: rows.length > SEARCH_PAGE, total: typeof count === 'number' ? count : null };
  },
  /** 2.105: is migration 5700 there (a practitioner for an appointment, its history)? Asked once a session */
  /** 2.115 (migration 6600): "יומן בלבד" — the lead of this business with this phone, which they do not see (its id only), or null */
  async findClient(phone: string): Promise<string | null> {
    const { data, error } = await supabase().rpc('calendar_find_client', { p_phone: phone });
    return error ? null : ((data as string | null) ?? null);
  },
  async calendarReady(): Promise<boolean> {
    calendarProbe ??= (async () => {
      const { error } = await supabase().from('appointments').select('staff_id').limit(1);
      return !error;
    })();
    return calendarProbe;
  },
  /** 2.105: the team for the calendar — names, colours, who is a practitioner (appointment_staff(): never a number) */
  async staff(): Promise<CalStaff[]> {
    const { data, error } = await supabase().rpc('appointment_staff');
    if (error) return [];
    return ((data ?? []) as any[]).map((r) => ({ id: r.id, name: r.name, color: r.color ?? '', practitioner: Boolean(r.practitioner),
      memberUserId: r.member_user_id ?? null, active: Boolean(r.active) }));
  },
  /** 2.105: another day, hour or practitioner — the same length; the database refuses a practitioner twice at once */
  async move(id: string, to: { start: string; end: string; staffId?: string | null }): Promise<Appointment> {
    const patch: Record<string, unknown> = { start_at: to.start, end_at: to.end };
    if (to.staffId !== undefined) patch.staff_id = to.staffId;
    const { data, error } = await supabase().from('appointments').update(patch).eq('id', id).select('*').single();
    if (error) throw error;
    return fromRow(data);
  },
  /** 2.105: what happened to an appointment — written by the database only (appointment_events), oldest first */
  async history(id: string): Promise<ApptEvent[]> {
    const { data, error } = await supabase().from('appointment_events').select('id, at, actor_name, kind, before, after')
      .eq('appointment_id', id).order('at');
    if (error) return [];
    return ((data ?? []) as any[]).map((r) => ({ id: r.id, at: r.at, actorName: r.actor_name ?? '', kind: r.kind, before: r.before ?? {}, after: r.after ?? {} }));
  },
  async create(userId: string, a: Omit<Appointment, 'id' | 'source'>) {
    const { data, error } = await supabase().from('appointments').insert({
      user_id: userId, service_id: a.serviceId, service_name: a.serviceName, lead_id: a.leadId, name: a.name, phone: a.phone, email: a.email,
      note: a.note, start_at: a.start, end_at: a.end, status: a.status, source: 'manual',
      // a location chosen in the form (several locations, "כל הסניפים" picked); else the database puts it where the user works
      ...(a.locationId ? { location_id: a.locationId } : {}),
      // 2.105: the practitioner — sent only when there is one (before migration 5700 there is no such column)
      ...(a.staffId ? { staff_id: a.staffId } : {}),
      // 2.148: only from a shared device (before migration 9000 there is no such column)
      ...(a.bookedByName ? { booked_by_name: a.bookedByName } : {}),
    }).select('*').single();
    if (error) throw error;
    return fromRow(data);
  },
  async setStatus(id: string, status: ApptStatus) {
    const { error } = await supabase().from('appointments').update({ status }).eq('id', id);
    if (error) throw error;
  },
};
