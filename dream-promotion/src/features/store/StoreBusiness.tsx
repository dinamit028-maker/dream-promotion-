'use client';
import { Button, Select } from '@/components/ui/primitives';
import { cx } from '@/lib/utils';
import {
  AREA_MAX, BUSINESS_TYPE_OPTIONS, businessEmpty, businessErrors, DAY_OPTIONS, EMPTY_BUSINESS, MAX_HOURS, NEW_HOURS, PRICE_RANGE_MAX,
  type BusinessDraft, type Day, type HoursDraft,
} from './business';
import type { Draft } from './theme-fields';
import { Notice, TextRow } from './ui';

/** the draft with these business details — nothing at all when nothing is filled (the draft saves what it saved before) */
export function withBusiness(d: Draft, b: BusinessDraft): Draft {
  const next: Draft = { ...d, business: b };
  if (businessEmpty(b)) delete next.business;
  return next;
}

/**
 * 2.133 — "עסק מקומי (לגוגל)": the type of business, opening hours (a day picker and two times a row), the area, a map
 * link and a price range. Google reads them from the home page (the storefront's JSON-LD); the hours also show in the site's
 * footer. Every problem is said here, and the draft is not saved while there is one (draftErrors).
 */
export function BusinessEditor({ d, change, phone, address }: { d: Draft; change: (next: Draft) => void; phone?: string; address?: string }) {
  const b = d.business ?? EMPTY_BUSINESS;
  const set = (patch: Partial<BusinessDraft>) => change(withBusiness(d, { ...b, ...patch }));
  const setRow = (i: number, patch: Partial<HoursDraft>) => set({ hours: b.hours.map((h, j) => (j === i ? { ...h, ...patch } : h)) });
  const toggleDay = (i: number, day: Day) => {
    const days = b.hours[i].days;
    setRow(i, { days: days.includes(day) ? days.filter((x) => x !== day) : [...days, day] });
  };
  const errors = businessErrors(d.business);
  return (
    <div>
      <label className="mb-4 block max-w-sm">
        <span className="mb-2 block text-sm font-semibold text-ink-2">סוג העסק</span>
        <Select value={b.type} onChange={(e) => set({ type: e.target.value })}>
          <option value="">בלי — לא לשלוח לגוגל פרטי עסק מקומי</option>
          {BUSINESS_TYPE_OPTIONS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
        </Select>
      </label>
      {/* 2.133 (review): a local business without an address — whatever the phone — Google has no place to show it at */}
      {b.type && !address?.trim() && (
        <Notice tone="warn">אין לעסק כתובת בפרטי החנות — כדאי למלא אותה ב"הגדרות החנות", כדי שגוגל יוכל להציג את העסק במקום שלו.{!phone?.trim() && ' גם טלפון חסר שם.'}</Notice>
      )}

      <fieldset className="mb-4">
        <legend className="mb-2 text-sm font-semibold text-ink-2">שעות פתיחה (מופיעות גם בתחתית האתר)</legend>
        {b.hours.length === 0 && <p className="mb-2 text-sm text-muted">עוד לא נקבעו שעות.</p>}
        <ol className="stack-y-3">
          {b.hours.map((h, i) => (
            <li key={i} className="rounded-md border border-line p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-sm font-bold">שורה {i + 1}</span>
                <Button type="button" size="sm" variant="ghost" aria-label={`הסרת שורת שעות ${i + 1}`} onClick={() => set({ hours: b.hours.filter((_, j) => j !== i) })}>הסרה</Button>
              </div>
              <div role="group" aria-label={`ימים — שורה ${i + 1}`} className="mb-3 flex flex-wrap gap-2">
                {DAY_OPTIONS.map((day) => {
                  const on = h.days.includes(day.id);
                  return (
                    <label key={day.id} className={cx('flex min-h-11 cursor-pointer items-center gap-1.5 rounded-md border px-3 text-sm', on ? 'border-primary bg-primary/10 font-semibold' : 'border-line')}>
                      <input type="checkbox" checked={on} onChange={() => toggleDay(i, day.id)} className="h-4 w-4" />
                      {day.label}
                    </label>
                  );
                })}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <TextRow label="פתיחה" type="time" dir="ltr" value={h.opens} onChange={(v) => setRow(i, { opens: v })} placeholder="09:00" />
                <TextRow label="סגירה" type="time" dir="ltr" value={h.closes} onChange={(v) => setRow(i, { closes: v })} placeholder="18:00" />
              </div>
            </li>
          ))}
        </ol>
        {b.hours.length < MAX_HOURS && (
          <Button type="button" variant="soft" size="sm" className="mt-3" onClick={() => set({ hours: [...b.hours, { ...NEW_HOURS, days: [...NEW_HOURS.days] }] })}>+ שעות פתיחה</Button>
        )}
        <p className="mt-2 text-sm text-muted">יום עם הפסקה (למשל 09:00–13:00 ו-16:00–20:00) — שתי שורות לאותו יום.</p>
      </fieldset>

      <TextRow label="אזור (לא חובה)" value={b.area} max={AREA_MAX} onChange={(v) => set({ area: v })} placeholder="למשל: רמת אביב, תל אביב" hint="השכונה והעיר — גוגל משתמש בזה כאזור השירות." />
      <TextRow label="קישור למפה (לא חובה)" value={b.mapUrl} dir="ltr" onChange={(v) => set({ mapUrl: v.trim() })} placeholder="https://maps.google.com/..." hint="קישור https למיקום העסק במפות. יופיע גם בתחתית האתר כ'מפה והגעה'." />
      <TextRow label="רמת מחירים (לא חובה)" value={b.priceRange} max={PRICE_RANGE_MAX} onChange={(v) => set({ priceRange: v })} placeholder="₪₪" />

      {errors.length > 0 && (
        <div role="alert" className="mt-2 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
          <ul className="stack-y-1">{errors.map((e) => <li key={e}>{e}</li>)}</ul>
        </div>
      )}
    </div>
  );
}
