import { israelParts, israelToIso } from '@/lib/il-time';
import { phoneDigits } from '@/features/crm/crm';

/**
 * Free appointment times for one day — pure logic, shared by the public booking page, the owner's
 * "new appointment" form and the server that validates every booking (tests/booking.test.ts).
 * All times are Israel time; DST is handled by israelToIso.
 */
export type Hours = Record<string, [string, string][]>; // "0" = Sunday … "6" = Saturday
export interface SlotRules {
  hours: Hours; slotMinutes: number; minNoticeMinutes: number; maxDaysAhead: number; closedDates: string[];
}
export interface Busy { start: string; end: string } // ISO

const toMin = (hm: string) => { const [h, m] = hm.split(':').map(Number); return h * 60 + (m || 0); };
const toHm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** Weekday (0 = Sunday) of a calendar date, independent of the device's time zone. */
export const weekdayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

export function freeSlots(date: string, durationMin: number, rules: SlotRules, busy: Busy[], now = Date.now()): { time: string; start: string; end: string }[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || durationMin <= 0) return [];
  if (rules.closedDates.includes(date)) return [];
  const todayIL = israelParts(now).date;
  if (date < todayIL) return [];
  const last = israelParts(now + rules.maxDaysAhead * 864e5).date;
  if (date > last) return [];

  const ranges = rules.hours[String(weekdayOf(date))] ?? [];
  const earliest = now + rules.minNoticeMinutes * 60_000;
  const taken = busy.map((b) => [new Date(b.start).getTime(), new Date(b.end).getTime()] as const);
  const out: { time: string; start: string; end: string }[] = [];

  for (const [from, to] of ranges) {
    const a = toMin(from), z = toMin(to);
    for (let m = a; m + durationMin <= z; m += rules.slotMinutes) {
      const start = israelToIso(date, toHm(m));
      const end = new Date(new Date(start).getTime() + durationMin * 60_000).toISOString();
      const s = new Date(start).getTime(), e = new Date(end).getTime();
      if (s < earliest) continue;
      if (taken.some(([bs, be]) => s < be && e > bs)) continue; // overlaps an active appointment
      out.push({ time: toHm(m), start, end });
    }
  }
  return out;
}

/** Is this exact start time bookable? (the server re-checks every booking with this) */
export function isFree(startIso: string, durationMin: number, rules: SlotRules, busy: Busy[], now = Date.now()) {
  const day = israelParts(new Date(startIso)).date;
  return freeSlots(day, durationMin, rules, busy, now).some((s) => s.start === new Date(startIso).toISOString());
}

/** The next N days that have any opening hours (for the date picker). */
export function openDays(rules: SlotRules, now = Date.now(), limit = rules.maxDaysAhead) {
  const out: string[] = [];
  for (let k = 0; k <= limit && out.length < 60; k++) {
    const d = israelParts(now + k * 864e5).date;
    if (!rules.closedDates.includes(d) && (rules.hours[String(weekdayOf(d))] ?? []).length) out.push(d);
  }
  return out;
}

const HE_WEEKDAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

/**
 * The customer's appointment reminder (the WhatsApp "💬 תזכורת" — sent from the staff's own WhatsApp). The owner's wording
 * (30.11.2026), line for line:
 *   היי {שם פרטי} ❤️
 *   תזכורת לתור שלך ל{טיפול} ביום {יום בשבוע}, {DD.MM}, בשעה {HH:MM} ב־{שם העסק}
 *   בכתובת {כתובת}
 *   אשר/י בבקשה
 * The day, date and hour — of `start` in Israel time, whatever the device's clock. No address — no "בכתובת" line; no name —
 * "היי ❤️" (one space); no treatment — "לתור שלך ביום …"; no business name — the line ends at the hour.
 * The only customer appointment reminder text in Dream (the server's alerts go to the staff, never to a customer).
 */
export function reminderText(p: { name: string; service: string; start: string; business: string; address?: string }): string {
  const clean = (v: string | undefined) => (v ?? '').replace(/\s+/g, ' ').trim();
  const first = clean(p.name).split(' ')[0];
  const { date, time, weekday } = israelParts(new Date(p.start));
  const service = clean(p.service), business = clean(p.business), address = clean(p.address);
  return [
    first ? `היי ${first} ❤️` : 'היי ❤️',
    `תזכורת לתור שלך${service ? ` ל${service}` : ''} ביום ${HE_WEEKDAYS[weekday]}, ${date.slice(8, 10)}.${date.slice(5, 7)}, בשעה ${time}${business ? ` ב־${business}` : ''}`,
    ...(address ? [`בכתובת ${address}`] : []),
    'אשר/י בבקשה',
  ].join('\n');
}

/**
 * The reminder of an appointment as the screen sends it: the business's name as saved for the booking page (else the brand's),
 * and the address — the booking page's, else the "עיר" field of the business details (which businesses fill with the full
 * address, e.g. "אמיר גלבוע 18 תל אביב" — the owner, 30.11.2026); both empty — no "בכתובת" line.
 */
export const reminderFor = (a: { name: string; serviceName: string; start: string }, saved: { title?: string; address?: string } | null,
  brand: { name: string; city?: string }) =>
  reminderText({ name: a.name, service: a.serviceName, start: a.start, business: saved?.title?.trim() || brand.name,
    address: saved?.address?.trim() || brand.city?.trim() || '' });

/**
 * 2.144.5: the phone to remind / call / charge an appointment with — its own (as booked), else its client's. An appointment keeps
 * the phone it was booked with, so a phone added to the client card afterwards (the owner, 20.12.2026: "there was no phone, she
 * added it later") gave no reminder button. Empty — none anywhere.
 */
export function apptPhone(a: { phone?: string | null; leadId?: string | null },
  leads: ReadonlyMap<string, string> | readonly { id: string; phone?: string | null }[]): string {
  const own = (a.phone ?? '').trim();
  // a usable number (the same 9 digits as waLink) — a short / mistyped one on the appointment gives way to the card's
  if (phoneDigits(own).length >= 9) return own;
  const card = !a.leadId ? '' : ('get' in leads ? leads.get(a.leadId) ?? '' : leads.find((l) => l.id === a.leadId)?.phone ?? '').trim();
  return phoneDigits(card).length >= 9 ? card : own || card;
}

/** A calendar file (.ics) for the customer's own calendar. */
export function icsFile(p: { uid: string; start: string; end: string; title: string; location?: string }) {
  const f = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Dream Promotion//Booking//HE', 'BEGIN:VEVENT',
    `UID:${p.uid}@dream-promotion`, `DTSTAMP:${f(new Date().toISOString())}`, `DTSTART:${f(p.start)}`, `DTEND:${f(p.end)}`,
    `SUMMARY:${p.title.replace(/[\n,;]/g, ' ')}`, ...(p.location ? [`LOCATION:${p.location.replace(/[\n,;]/g, ' ')}`] : []),
    'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
}
