'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/primitives';
import { Spinner } from '@/components/ui/feedback';
import { cx } from '@/lib/utils';
import { formatIL, israelParts } from '@/lib/il-time';
import { BookingAPI, bookingError, type Appointment, type ApptStatus } from './booking.service';
import { apptSearch, SEARCH_MIN } from './appt-search';
import { staffColor, type CalStaff } from './calendar';

type When = 'upcoming' | 'past';
/** one section's results — of the search `key` (results of another search are never shown as this one's) */
interface Part { key: string; list: Appointment[]; more: boolean; loading: boolean }
const EMPTY: Part = { key: '', list: [], more: false, loading: false };

/**
 * 2.125.0 (the owner's request, 30.11.2026): the appointments of a customer — typed by name (any part) or phone — past and future,
 * not only the days on the screen. Upcoming first (nearest first), then the past (latest first), SEARCH_PAGE at a time with "עוד".
 * The query is the database's (BookingAPI.search — the RLS of the business and the locations); the calendar's practitioner
 * filter ("רק שלי", one practitioner) applies here too. `patch` keeps a result in step after it is changed in its sheet.
 */
export function useAppointmentSearch(text: string, staffIds: string[] | null) {
  const [typed, setTyped] = useState(text);
  useEffect(() => { const t = setTimeout(() => setTyped(text), 300); return () => clearTimeout(t); }, [text]);
  const search = apptSearch(typed);
  const key = search ? JSON.stringify([search, staffIds]) : '';
  const [upState, setUp] = useState<Part>(EMPTY);
  const [pastState, setPast] = useState<Part>(EMPTY);
  // until the results of this search arrive — loading, never the previous search's
  const current = (p: Part): Part => (p.key === key ? p : { ...EMPTY, key, loading: Boolean(key) });
  const up = current(upState), past = current(pastState);
  const [error, setError] = useState<string | null>(null);
  const run = useRef({ key: '', leadIds: [] as string[], now: '' });

  const page = useCallback(async (when: When, offset: number) => {
    const s = apptSearch(typed);
    const r = run.current, k = r.key;
    if (!s || !k) return;
    const set = when === 'upcoming' ? setUp : setPast;
    set((x) => ({ ...x, loading: true }));
    try {
      const got = await BookingAPI.search(s, { when, offset, now: r.now, leadIds: r.leadIds, staffIds });
      if (run.current.key !== k) return;   // another search since
      set((x) => ({ key: k, list: offset && x.key === k ? [...x.list, ...got.list.filter((a) => !x.list.some((y) => y.id === a.id))] : got.list, more: got.more, loading: false }));
    } catch (e) {
      if (run.current.key !== k) return;
      setError(bookingError(e)); set((x) => ({ ...x, loading: false }));
    }
  }, [typed, staffIds]);

  useEffect(() => {
    setError(null); setUp(EMPTY); setPast(EMPTY);
    run.current = { key, leadIds: [], now: new Date().toISOString() };
    if (!key) return;
    const s = apptSearch(typed)!;
    setUp({ ...EMPTY, key, loading: true }); setPast({ ...EMPTY, key, loading: true });
    void BookingAPI.searchLeads(s).then((ids) => {
      if (run.current.key !== key) return;
      run.current.leadIds = ids;
      void page('upcoming', 0); void page('past', 0);
    });
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const patch = useCallback((a: Appointment) => {
    const fix = (x: Part) => ({ ...x, list: x.list.map((y) => (y.id === a.id ? a : y)) });
    setUp(fix); setPast(fix);
  }, []);
  const find = (id: string | null) => (id ? up.list.find((a) => a.id === id) ?? past.list.find((a) => a.id === id) ?? null : null);
  return {
    /** something typed (the calendar gives way to the results) */
    active: text.trim().length > 0,
    /** enough typed to search */
    ready: Boolean(search),
    waiting: text !== typed,
    /** what the results are of (after the pause in typing) */
    query: typed,
    up, past, error, patch, find, more: (when: When) => void page(when, (when === 'upcoming' ? up : past).list.length),
  };
}

export type AppointmentSearchState = ReturnType<typeof useAppointmentSearch>;

export function AppointmentSearchResults({ s, staff, status, where, filterNote, onOpen }: {
  s: AppointmentSearchState; staff: CalStaff[];
  status: Record<ApptStatus, { label: string; tone: string }>;
  where: (a: Appointment) => string;
  /** the practitioner filter that applies, as a sentence ("" — all) */
  filterNote: string;
  onOpen: (a: Appointment) => void;
}) {
  if (!s.ready) {
    return <p className="py-6 text-center text-sm text-muted" role="status">הקלידו לפחות {SEARCH_MIN} אותיות של שם, או 3 ספרות של טלפון.</p>;
  }
  const staffName = (id: string | null | undefined) => (id ? staff.find((x) => x.id === id)?.name ?? '' : '');
  const hm = (iso: string) => israelParts(new Date(iso)).time;
  const loading = s.waiting || ((s.up.loading || s.past.loading) && !s.up.list.length && !s.past.list.length);
  const none = !loading && !s.up.loading && !s.past.loading && !s.up.list.length && !s.past.list.length;
  const section = (when: When, title: string, part: Part) => part.list.length > 0 && (
    <section aria-label={title}>
      <h3 className="mb-2 px-1 text-sm font-bold text-ink-2">{title}</h3>
      <ul className="grid grid-cols-1 gap-2">
        {part.list.map((a) => {
          const who = staffName(a.staffId);
          return (
            <li key={a.id}>
              <button type="button" onClick={() => onOpen(a)} data-appt={a.id}
                className={cx('block w-full min-w-0 rounded-lg border border-line bg-surface p-3 text-start shadow-sm',
                  staff.length > 0 && a.staffId && `cal-${staffColor(staff, a.staffId)} border-s-4 border-s-[var(--cal-bar)]`)}>
                <span className="flex items-start justify-between gap-2">
                  <span className="min-w-0">
                    <span className="block font-bold">{formatIL(a.start, { weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric' })}
                      {' · '}<span className="tabular-nums" dir="ltr">{hm(a.start)}–{hm(a.end)}</span></span>
                    <span className="block truncate font-semibold">{a.name}</span>
                    <span className="block truncate text-xs text-muted">
                      {a.serviceName || 'טיפול'}{who ? ` · ${who}` : ''}{where(a) ? ` · ${where(a)}` : ''}
                    </span>
                  </span>
                  <span className={cx('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold', status[a.status].tone)}>{status[a.status].label}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {part.more && (
        <div className="mt-2 flex justify-center">
          <Button size="sm" variant="ghost" onClick={() => s.more(when)} disabled={part.loading}>
            {part.loading ? 'טוען…' : when === 'upcoming' ? 'עוד תורים קרובים' : 'עוד תורים קודמים'}
          </Button>
        </div>
      )}
    </section>
  );
  return (
    <div className="grid gap-5" aria-live="polite" data-search={s.query} aria-busy={loading || s.up.loading || s.past.loading}>
      {filterNote && <p className="rounded-xl bg-surface-2 px-3 py-2 text-xs text-ink-2">{filterNote}</p>}
      {s.error && <p className="rounded-2xl bg-warn/10 p-3 text-sm text-warn">{s.error}</p>}
      {loading && <div className="py-6 text-center"><Spinner /></div>}
      {none && !s.error && <p className="py-6 text-center text-sm text-muted">לא נמצאו תורים ללקוח/ה הזה/זו.</p>}
      {!loading && section('upcoming', 'תורים קרובים', s.up)}
      {!loading && section('past', 'תורים קודמים', s.past)}
    </div>
  );
}
