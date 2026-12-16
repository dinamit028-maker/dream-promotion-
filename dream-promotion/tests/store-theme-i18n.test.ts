/**
 * 2.136 (review): the theme's translations (settings.i18n — the storefront's lib/i18n/content.ts reads them) survive every
 * save of the design: draftOf / settingsOf keep them verbatim, undo / redo keep them (a step is a Draft), the design switch
 * keeps them, and applying a whole kit keeps only the business's details' translations (its texts replace all the others).
 * Only a plain object within the settings' 200000-byte cap is kept.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftOf, i18nOf, settingsOf, SETTINGS_MAX_BYTES } from '../src/features/store/theme-fields';
import { businessI18n, designSwitch, kitById, DEFAULT_KIT, planKit, type KitContext } from '../src/features/store/kits';
import { emptyHistory, record, redo, undo } from '../src/features/store/history';
import type { ThemeVersion } from '../src/features/store/store';

const I18N = {
  en: {
    announcement: { text: 'Free shipping over 200' }, ctaText: 'Ask us', business: { area: 'Jerusalem' },
    sections: { hero: { title: 'Dishes for the home', items: [{ title: 'One' }, {}] }, custom1: { blocks: { b1: { text: 'Hello' } } } },
  },
  ar: { sections: { hero: { title: 'أواني للبيت' } }, business: { area: 'القدس' } },
};
const SAVED = { colors: { primary: '#1f2a40' }, i18n: I18N };

test('a save of the design keeps settings.i18n verbatim — once, twice, after an edit', () => {
  for (const template of ['kit', 'bags']) {
    const once = settingsOf(draftOf(template, SAVED));
    assert.deepEqual(once.i18n, I18N, template);
    const twice = settingsOf(draftOf(template, JSON.parse(JSON.stringify(once))));
    assert.deepEqual(twice.i18n, I18N, `${template}: a round trip through the database's JSON`);
    const d = draftOf(template, SAVED);
    const edited = settingsOf({ ...d, colors: { ...d.colors, primary: '#222222' }, sections: d.sections.map((s) => ({ ...s, hidden: !s.hidden })) });
    assert.deepEqual(edited.i18n, I18N, `${template}: an edit of the design`);
  }
  // nothing saved: nothing added (the settings exactly as before 2.136)
  assert.equal('i18n' in settingsOf(draftOf('kit', { colors: {} })), false);
  assert.equal('i18n' in settingsOf(draftOf('kit', { i18n: {} })), false, 'an empty one is none');
});

test('undo / redo: a step is a Draft — the translations come back with it', () => {
  const d0 = draftOf('kit', SAVED);
  const d1 = { ...d0, font: d0.font === 'heebo' ? 'rubik' : 'heebo' } as typeof d0;
  const h = record(emptyHistory<typeof d0>(), d0);
  const back = undo(h, d1)!;
  assert.deepEqual(settingsOf(back.value).i18n, I18N);
  assert.deepEqual(settingsOf(redo(back.history, back.value)!.value).i18n, I18N);
});

test('kits: the design switch keeps every translation; a whole kit keeps only the business\'s details\' translations', () => {
  const kit = kitById(DEFAULT_KIT)!;
  assert.deepEqual(designSwitch(kit, 'kit', SAVED).i18n, I18N, 'the texts stay: so do their translations');
  const ctx: KitContext = { name: 'Shop', booking: '', business: { name: 'Shop', phone: '050-1234567', email: 'a@b.co' } };
  const v = (settings: Record<string, unknown>): ThemeVersion => ({ id: 'v1', version: 1, status: 'published', template: 'kit', settings, note: '', createdAt: '', publishedAt: '' });
  const withBusiness = { ...SAVED, business: { area: 'ירושלים' } };
  const full = planKit(kit, { versions: [v(withBusiness)], pages: [], menus: { main: [], footer: [] }, collections: [] }, ctx);
  assert.deepEqual(full.settings.i18n, { en: { business: { area: 'Jerusalem' } }, ar: { business: { area: 'القدس' } } });
  const noBusiness = planKit(kit, { versions: [v(SAVED)], pages: [], menus: { main: [], footer: [] }, collections: [] }, ctx);
  assert.equal('i18n' in noBusiness.settings, false, 'no business details kept: none of their translations');
  assert.equal(businessI18n({ i18n: { en: { sections: {} } } }), undefined);
});

test('only a plain object within the settings\' cap is kept', () => {
  for (const bad of [null, 'x', 1, true, [], [{ en: {} }], new Date(), new Map(), {}]) assert.equal(i18nOf(bad), undefined, String(bad));
  assert.deepEqual(i18nOf(I18N), I18N);
  assert.equal(JSON.stringify(i18nOf(Object.assign(Object.create(null), { en: { ctaText: 'x' } }))), '{"en":{"ctaText":"x"}}');
  // the cap counts bytes: Hebrew and Arabic are 2 bytes a letter
  const big = { en: { sections: { hero: { title: 'א'.repeat(SETTINGS_MAX_BYTES / 2) } } } };
  assert.equal(i18nOf(big), undefined, 'over 200000 bytes: never saved (the database refuses it too)');
  const fits = { en: { sections: { hero: { title: 'א'.repeat(SETTINGS_MAX_BYTES / 2 - 100) } } } };
  assert.ok(i18nOf(fits));
  assert.equal('i18n' in settingsOf(draftOf('kit', { i18n: [1, 2] })), false);
  assert.equal('i18n' in settingsOf(draftOf('kit', { i18n: 'en' })), false);
});
