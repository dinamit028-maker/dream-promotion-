'use client';
import { authHeaders } from '@/lib/services/http';
import type { LedgerDay, LedgerMe, LedgerMonth } from './ledger';

/**
 * 2.159.0 — "סגירת יום" from the browser: only through /api/staff-ledger (the tables are the server's; the business is the
 * server's, never sent from here).
 */
export type Got<T> = { ok: true; data: T } | { ok: false; status: number; code: string; error: string };
const NO_LINE = 'אין חיבור כרגע — נסו שוב.';
const URL_ = '/api/staff-ledger';

async function call<T>(url: string, init: RequestInit = {}): Promise<Got<T>> {
  try {
    const r = await fetch(url, { ...init, headers: { ...(await authHeaders()), ...(init.headers ?? {}) } });
    const j = await r.json().catch(() => null);
    return r.ok ? { ok: true, data: j as T } : { ok: false, status: r.status, code: String(j?.code ?? ''), error: String(j?.message ?? 'הפעולה נכשלה. נסו שוב.') };
  } catch { return { ok: false, status: 0, code: 'offline', error: NO_LINE }; }
}
const post = (body: Record<string, unknown>) => call<{ ok?: boolean; id?: string; count?: number }>(URL_, { method: 'POST', body: JSON.stringify(body) });

export const loadLedgerMe = () => call<LedgerMe>(`${URL_}?me=1`);
export const loadLedgerDay = (staff: string, day: string) =>
  call<{ day: LedgerDay }>(`${URL_}?staff=${encodeURIComponent(staff)}&day=${encodeURIComponent(day)}`);
export const loadLedgerMonth = (staff: string, month: string) =>
  call<{ month: LedgerMonth }>(`${URL_}?staff=${encodeURIComponent(staff)}&month=${encodeURIComponent(month)}`);

export const setWorked = (staff: string, day: string, worked: boolean, reason = '') => post({ action: 'day.set', staff, day, worked, reason });
export const setDayFee = (staff: string, day: string, fee: string, reason = '') => post({ action: 'day.fee', staff, day, fee, reason });
export const addLine = (l: { id: string; staff: string; day: string; appointmentId: string | null; leadId: string | null; client: string; amount: string; method: string; note: string; receivedBy: 'staff' | 'owner' }) =>
  post({ action: 'line.add', ...l });
export const cancelLine = (id: string, reason: string) => post({ action: 'line.cancel', id, reason });
export const approveMonth = (staff: string, month: string) => post({ action: 'month.approve', staff, month });
export const reopenMonth = (staff: string, month: string, reason: string) => post({ action: 'month.reopen', staff, month, reason });
export const saveLedgerSettings = (dayFee: string, staffIds: string[], ownerLabel?: string) =>
  post({ action: 'settings', dayFee, staffIds, ...(ownerLabel === undefined ? {} : { ownerLabel }) });
/** "delete from everyone" (owner): the client's name off the staff's lines — called before the client is deleted */
export const scrubLedgerClient = (leadId: string) => post({ action: 'client.scrub', leadId });
