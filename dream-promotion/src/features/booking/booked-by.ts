/**
 * 2.148 — a shared device (the office's tablet, business_members.shared_desk, migration 9000): every new appointment
 * names who booked it. The same rule as the database (appointments_booked_by_name_check: 1–40 characters after trimming,
 * one line). The names typed on this tablet are offered again (this device only — localStorage, never sent anywhere else):
 * the last one first.
 */
export const BOOKED_BY_MAX = 40;
const KEEP = 8;

export const cleanBookedBy = (s: string) => s.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').replace(/\s+/g, ' ').trim();

export function bookedByProblem(s: string): string | null {
  const v = cleanBookedBy(s);
  if (!v) return 'כתבו מי קבע/ה את התור.';
  if (v.length > BOOKED_BY_MAX) return `השם ארוך מדי (עד ${BOOKED_BY_MAX} תווים).`;
  return null;
}

/** the names kept on this device for a business: newest first, no repeats (case-insensitive), at most KEEP */
export function rememberName(list: string[], name: string): string[] {
  const v = cleanBookedBy(name);
  if (!v || v.length > BOOKED_BY_MAX) return list.slice(0, KEEP);
  return [v, ...list.filter((x) => x.toLocaleLowerCase('he') !== v.toLocaleLowerCase('he'))].slice(0, KEEP);
}

const key = (business: string | null) => `dp:booked-by:${business ?? 'none'}`;
export function readNames(business: string | null): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key(business)) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !bookedByProblem(x)).slice(0, KEEP) : [];
  } catch { return []; }
}
export function saveNames(business: string | null, list: string[]) {
  try { localStorage.setItem(key(business), JSON.stringify(list.slice(0, KEEP))); } catch { /* private mode */ }
}

/** the history line's "who": "אופיס (דנה)" — the account, and who sat at it */
export const whoBooked = (actor: string, bookedBy: string | null | undefined) =>
  bookedBy ? (actor ? `${actor} (${bookedBy})` : bookedBy) : actor;
