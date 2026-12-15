/**
 * 2.133 — "עסק מקומי (לגוגל)" (settings.business): the editor's lists and limits are the storefront's (lib/business.ts), what
 * the editor saves comes back from the storefront as it was, the editor says every problem the storefront would drop, and a
 * draft that never touched it saves exactly what it saved before. A kit switch keeps the business's details.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  AREA_MAX, BUSINESS_TYPE_OPTIONS, businessDraftOf, businessErrors, businessSettings, DAY_OPTIONS, DAYS, EMPTY_BUSINESS, MAP_URL_MAX,
  MAX_HOURS, PRICE_RANGE_MAX, TIME, type BusinessDraft,
} from '../src/features/store/business';
import { draftErrors, draftOf, settingsOf } from '../src/features/store/theme-fields';
import { withBusiness } from '../src/features/store/StoreBusiness';
import { designSwitch, KITS, planKit, type KitContext } from '../src/features/store/kits';
import type { ThemeVersion } from '../src/features/store/store';

const STOREFRONT = fileURLToPath(new URL('../../storefront/', import.meta.url));
function inStorefront(code: string, input = ''): any {
  const tsx = `${STOREFRONT}node_modules/.bin/tsx`;
  assert.ok(existsSync(tsx), 'storefront/node_modules is missing — run `npm ci` in storefront/ first');
  const r = spawnSync(tsx, ['-e', code], { cwd: STOREFRONT, input, encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

const FULL: BusinessDraft = {
  type: 'BeautySalon', area: ' רמת אביב,  תל אביב ', mapUrl: ' https://maps.example.test/?q=studio ', priceRange: '₪₪',
  hours: [{ days: ['Th', 'Su', 'Mo'], opens: '09:00', closes: '19:00' }, { days: ['Fr'], opens: '08:30', closes: '13:00' }],
};

test('the same lists and limits as the storefront, with a Hebrew label for every type and day', () => {
  const sf = inStorefront(`import * as b from './src/lib/business.ts';
    console.log(JSON.stringify({ types: b.BUSINESS_TYPES, days: b.DAYS, daysHe: b.DAYS_HE, dayHe: b.DAY_HE, max: b.MAX_HOURS, area: b.AREA_MAX,
      price: b.PRICE_RANGE_MAX, map: b.MAP_URL_MAX, time: b.TIME.source }));`);
  assert.deepEqual(BUSINESS_TYPE_OPTIONS.map((t) => t.id), sf.types);
  assert.deepEqual([...DAYS], sf.days);
  assert.deepEqual(DAY_OPTIONS.map((d) => d.id), sf.daysHe, 'the picker: an Israeli week, as the site shows it');
  assert.deepEqual(Object.fromEntries(DAY_OPTIONS.map((d) => [d.id, d.label])), sf.dayHe);
  assert.deepEqual([MAX_HOURS, AREA_MAX, PRICE_RANGE_MAX, MAP_URL_MAX, TIME.source], [sf.max, sf.area, sf.price, sf.map, sf.time]);
  for (const t of BUSINESS_TYPE_OPTIONS) assert.match(t.label, /[א-ת]/, t.id);
});

test('a draft that never touched it saves no business at all — as before 2.133', () => {
  for (const tpl of ['kit', 'bags']) {
    const d = draftOf(tpl, {});
    assert.equal(d.business, undefined);
    assert.ok(!('business' in settingsOf(d)));
    assert.deepEqual(settingsOf(withBusiness(d, EMPTY_BUSINESS)), settingsOf(d), 'emptied again: nothing saved');
  }
  assert.equal(businessDraftOf({}), undefined);
  assert.equal(businessDraftOf('x'), undefined);
});

test('what the editor saves, the storefront reads back the same (days in order, one-line words, the trimmed map link)', () => {
  const d = withBusiness(draftOf('kit', {}), FULL);
  assert.deepEqual(draftErrors(d), []);
  const saved = settingsOf(d);
  assert.deepEqual(saved.business, {
    type: 'BeautySalon', area: 'רמת אביב, תל אביב', mapUrl: 'https://maps.example.test/?q=studio', priceRange: '₪₪',
    hours: [{ days: ['Mo', 'Th', 'Su'], opens: '09:00', closes: '19:00' }, { days: ['Fr'], opens: '08:30', closes: '13:00' }],
  });
  const back = inStorefront(`import { resolveTheme } from './src/lib/theme.ts'; import { readFileSync } from 'node:fs';
    console.log(JSON.stringify(resolveTheme('kit', JSON.parse(readFileSync(0, 'utf8'))).business));`, JSON.stringify(saved));
  assert.deepEqual(back, saved.business);
  // and the editor opens what it saved as it was
  assert.deepEqual(businessSettings(draftOf('kit', saved).business), saved.business);
});

test('every problem the storefront would drop is said, in Hebrew, and blocks the save', () => {
  const errs = (patch: Partial<BusinessDraft>) => businessErrors({ ...FULL, ...patch });
  assert.deepEqual(errs({}), []);
  const row = (h: Partial<BusinessDraft['hours'][number]>) => errs({ hours: [{ days: ['Mo'], opens: '09:00', closes: '18:00', ...h }] });
  assert.match(row({ days: [] })[0], /לפחות יום אחד/);
  assert.match(row({ opens: '9:00' })[0], /שעת הפתיחה.*09:00/);
  assert.match(row({ closes: '25:00' })[0], /שעת הסגירה/);
  // 2.133 (review): closes before opens = past midnight, allowed; the same time is still refused
  assert.deepEqual(row({ opens: '18:00', closes: '09:00' }), []);
  assert.match(row({ opens: '10:00', closes: '10:00' })[0], /שונה משעת הפתיחה/);
  assert.match(errs({ mapUrl: 'http://maps.example.test' })[0], /https/);
  assert.match(errs({ area: 'א'.repeat(61) })[0], /60/);
  assert.match(errs({ priceRange: '₪'.repeat(11) })[0], /10/);
  assert.match(errs({ type: 'Bakery' })[0], /סוג/);
  assert.match(errs({ hours: Array.from({ length: 8 }, () => ({ days: ['Mo' as const], opens: '09:00', closes: '10:00' })) })[0], /7/);
  for (const e of [...row({ days: [] }), ...errs({ mapUrl: 'x' })]) assert.match(e, /^עסק מקומי — /);
  const bad = withBusiness(draftOf('kit', {}), { ...FULL, hours: [{ days: ['Mo'], opens: '18:00', closes: '18:00' }] });
  assert.equal(draftErrors(bad).length, 1, 'the save is blocked (Editor.save stops on the first error)');
  // what the editor lets through, the storefront keeps — the same rules
  const okRows = [{ days: ['Mo'], opens: '00:00', closes: '23:59' }, { days: ['Sa', 'Su'], opens: '07:05', closes: '07:06' }, { days: ['Th'], opens: '20:00', closes: '02:00' }];
  const d = withBusiness(draftOf('kit', {}), { ...EMPTY_BUSINESS, type: 'Store', hours: okRows as BusinessDraft['hours'] });
  assert.deepEqual(draftErrors(d), []);
  const back = inStorefront(`import { businessOf } from './src/lib/business.ts'; import { readFileSync } from 'node:fs';
    console.log(JSON.stringify(businessOf(JSON.parse(readFileSync(0, 'utf8'))).hours.length));`, JSON.stringify(settingsOf(d).business));
  assert.equal(back, 3, 'the past-midnight row too');
});

test('hours with no type are kept (they show in the footer) — and "בלי" type saves no type', () => {
  const d = withBusiness(draftOf('kit', {}), { ...EMPTY_BUSINESS, hours: [{ days: ['Su'], opens: '10:00', closes: '14:00' }] });
  assert.deepEqual(settingsOf(d).business, { hours: [{ days: ['Su'], opens: '10:00', closes: '14:00' }] });
});

test('a kit — its look only, or the whole kit — keeps the business\'s details for Google; without them, nothing is added', () => {
  const settings = settingsOf(withBusiness(draftOf('kit', {}), FULL)) as Record<string, unknown>;
  const kit = KITS[0];
  assert.deepEqual(designSwitch(kit, 'kit', settings).business, settings.business);
  const ctx: KitContext = { name: 'סטודיו', booking: '', business: { name: 'סטודיו' } };
  const v = (s: Record<string, unknown>): ThemeVersion => ({ id: 'v1', version: 1, status: 'published', template: 'kit', settings: s, createdAt: '', publishedAt: null, note: '' });
  const state = (s: Record<string, unknown>) => ({ versions: [v(s)], pages: [], menus: { main: [], footer: [] }, collections: [] });
  assert.deepEqual(planKit(kit, state(settings), ctx, 'full').settings.business, settings.business);
  assert.deepEqual(planKit(kit, state(settings), ctx, 'design').settings.business, settings.business);
  assert.ok(!('business' in planKit(kit, state({}), ctx, 'full').settings), 'a store with no business details: the kit\'s settings as before');
});

test('the whole kit normalizes the business details as designSwitch does — invalid values are dropped, not copied raw', () => {
  const kit = KITS[0];
  const ctx: KitContext = { name: 'סטודיו', booking: '', business: { name: 'סטודיו' } };
  const v = (s: Record<string, unknown>): ThemeVersion => ({ id: 'v1', version: 1, status: 'published', template: 'kit', settings: s, createdAt: '', publishedAt: null, note: '' });
  const state = (s: Record<string, unknown>) => ({ versions: [v(s)], pages: [], menus: { main: [], footer: [] }, collections: [] });
  const raw = { type: 'Bakery', hours: [{ days: ['Mo', 'Zz'], opens: ' 09:00 ', closes: '18:00', extra: 1 }], area: '  צפון   הארץ ', mapUrl: 42, priceRange: { x: 1 }, junk: '<script>' };
  const full = planKit(kit, state({ business: raw }), ctx, 'full').settings.business;
  assert.deepEqual(full, { hours: [{ days: ['Mo'], opens: '09:00', closes: '18:00' }], area: 'צפון הארץ' });
  assert.deepEqual(full, planKit(kit, state({ business: raw }), ctx, 'design').settings.business, 'the same as "design"');
  for (const junk of ['x', 7, [], { type: 'Bakery', mapUrl: 3 }]) {
    assert.ok(!('business' in planKit(kit, state({ business: junk }), ctx, 'full').settings), JSON.stringify(junk));
  }
});
