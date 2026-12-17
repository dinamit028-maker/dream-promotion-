/**
 * Translating the store's content (2.137.0). The field rules of i18n.ts are the database's (migration 20261216007900 —
 * parsed here, so the two cannot drift); cleaning never sends an unknown key, an empty string or an empty language; the
 * checks before a save are the database's; how far a translation is follows the storefront's own rule; the menu keeps "t";
 * a product's translations are written only with the option (and never by an importer); a store without other languages
 * sees no tabs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  charLength, cleanGlossary, cleanLanguages, cleanLinkTr, cleanTr, countShown, GLOSSARY, jsonbBytes, LANG_DIR, LANG_LABEL, LANGS, languagesProblem,
  languagesForPick, languagesWithDefault, linkStatus, tabKey, linkTrProblem, MENU_TR_MAX, mergeTr, LANGUAGES_MAX, shownTranslated, TR_SPECS, trProblem, trStatus, withLang, type TrEntity,
} from '../src/features/store/i18n';
import { pageTrProblem, retargetLink, toCollection, toMenuLinks, toPage, toStore } from '../src/features/store/store';
import { storeError } from '../src/features/store/data';
import { changedColumns, draftOf, emptyDraft, itemColumns, itemColumnsOf, toCatalogItem, draftError } from '../src/features/catalog/catalog';

const root = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const SQL = readFileSync(root('supabase/migrations/20261216007900_store_languages.sql'), 'utf8');

// ---- the migration is the source: parse it --------------------------------------------------------------------------------
const TABLE: Record<TrEntity, string> = { store: 'stores', item: 'catalog_items', collection: 'catalog_collections', page: 'store_pages' };
function constraintOf(table: string): { bytes: number; spec: Record<string, number | string> } {
  const name = `${table}_translations_check`;
  const at = SQL.indexOf(`add constraint ${name} check (`);
  assert.ok(at > 0, `${name} in the migration`);
  const body = SQL.slice(at, SQL.indexOf('end if;', at));
  const bytes = Number(/octet_length\(translations::text\) <= (\d+)/.exec(body)?.[1]);
  const spec = JSON.parse(/i18n_ok\(translations, '([^']+)'\)/.exec(body)![1]);
  return { bytes, spec };
}

test('drift: every entity\'s fields, lengths and size cap are the migration\'s i18n_ok spec and octet_length', () => {
  for (const entity of Object.keys(TABLE) as TrEntity[]) {
    const { bytes, spec } = constraintOf(TABLE[entity]);
    const ts = TR_SPECS[entity];
    assert.equal(ts.bytes, bytes, `${entity}: bytes`);
    const strings = Object.fromEntries(Object.entries(spec).filter(([, v]) => typeof v === 'number'));
    assert.deepEqual(Object.fromEntries(ts.fields.map((f) => [f.key, f.max])), strings, `${entity}: string fields`);
    const bools = Object.entries(spec).filter(([, v]) => v === 'bool').map(([k]) => k);
    assert.deepEqual([...(ts.bools ?? [])], bools, `${entity}: bool fields`);
    const objects = Object.entries(spec).filter(([, v]) => v === 'object').map(([k]) => k);
    assert.deepEqual(objects, entity === 'store' ? ['glossary'] : [], `${entity}: object fields`);
  }
});

test('drift: glossary 300 × 1–60, menu words 1–40, languages ≤2 of he/en/ar — as the migration says', () => {
  assert.match(SQL, new RegExp(`if n > ${GLOSSARY.entries} or length\\(k\\) not between 1 and ${GLOSSARY.max}[^\\n]*length\\(f #>> '\\{\\}'\\) not between 1 and ${GLOSSARY.max}`));
  assert.match(SQL, new RegExp(`l not in \\('he', 'en', 'ar'\\)[^\\n]*not between 1 and ${MENU_TR_MAX}`));
  assert.match(SQL, new RegExp(`coalesce\\(cardinality\\(p\\), 0\\) <= ${LANGUAGES_MAX}`));
  assert.deepEqual([...LANGS], ['he', 'en', 'ar']);
  assert.match(SQL, /l not in \('he', 'en', 'ar'\)/);
});

test('languages: labels in their own script, direction per language', () => {
  assert.deepEqual(LANG_LABEL, { he: 'עברית', en: 'English', ar: 'العربية' });
  assert.deepEqual(LANG_DIR, { he: 'rtl', en: 'ltr', ar: 'rtl' });
});

// ---- cleaning ---------------------------------------------------------------------------------------------------------------
test('cleanTr: only known languages and fields, empty dropped, a language with nothing dropped, published only with text', () => {
  const v = {
    en: { name: '  Bag  one ', description: ' line 1\r\nline 2 ', seo_title: '', junk: 'x', glossary: { ' Color ': ' Red ' } },
    ar: { name: '   ' }, fr: { name: 'Sac' }, he: 'not an object',
  };
  assert.deepEqual(cleanTr('item', v), { en: { name: 'Bag one', description: 'line 1\nline 2' } });
  assert.deepEqual(cleanTr('store', v), { en: { name: 'Bag one', description: 'line 1\nline 2', glossary: { Color: 'Red' } } });
  assert.deepEqual(cleanTr('page', { en: { published: true } }), {}, 'published of nothing is nothing');
  assert.deepEqual(cleanTr('page', { en: { title: 'A', published: true } }), { en: { title: 'A', published: true } });
  assert.deepEqual(cleanTr('page', { en: { title: 'A', published: 'yes' } }), { en: { title: 'A' } });
  assert.deepEqual(cleanTr('collection', null), {});
  assert.deepEqual(cleanTr('store', { en: { glossary: { a: '' } } }), {});
  assert.deepEqual(cleanTr('store', { en: { glossary: { Size: 'Taille' } } }), { en: { glossary: { Size: 'Taille' } } }, 'a glossary alone is kept');
});

test('mergeTr / withLang: one language replaced, the others kept; withLang does not clean while typing', () => {
  const base = { en: { name: 'Bag' }, ar: { name: 'حقيبة' } };
  assert.deepEqual(mergeTr('item', base, 'en', { name: ' Tote ' }), { en: { name: 'Tote' }, ar: { name: 'حقيبة' } });
  assert.deepEqual(mergeTr('item', base, 'en', { name: '' }), { ar: { name: 'حقيبة' } });
  assert.deepEqual(withLang(base, 'en', { name: 'Tote ' }), { en: { name: 'Tote ' }, ar: { name: 'حقيبة' } });
  assert.deepEqual(cleanGlossary({ ' ': 'x', a: ' b ', c: 5 }), { a: 'b' });
});

test('jsonbBytes measures as Postgres octet_length(jsonb::text) does', () => {
  assert.equal(jsonbBytes({}), 2);
  assert.equal(jsonbBytes({ en: { name: 'A' } }), '{"en": {"name": "A"}}'.length);
  assert.equal(jsonbBytes({ ar: { name: 'ب' } }), new TextEncoder().encode('{"ar": {"name": "ب"}}').length);
  assert.equal(jsonbBytes({ a: 1, b: true }), '{"a": 1, "b": true}'.length);
});

// ---- checks before a save ---------------------------------------------------------------------------------------------------
test('trProblem: a field over its length (in characters, not bytes), the glossary, the byte cap', () => {
  assert.equal(trProblem('item', { en: { name: 'x'.repeat(80) } }), null);
  assert.match(trProblem('item', { en: { name: 'x'.repeat(81) } })!, /שם באנגלית ארוך מדי \(עד 80/);
  assert.equal(trProblem('item', { ar: { name: 'ب'.repeat(80) } }), null, 'Arabic letters count as characters');
  assert.equal(charLength('😀'.repeat(3)), 3);
  assert.match(trProblem('store', { en: { seo_title: 'x'.repeat(71) } })!, /עד 70/);
  const many = Object.fromEntries(Array.from({ length: 301 }, (_, i) => [`t${i}`, 'x']));
  assert.match(trProblem('store', { en: { glossary: many } })!, /מילון באנגלית: עד 300/);
  assert.match(trProblem('store', { en: { glossary: { ['x'.repeat(61)]: 'y' } } })!, /1 עד 60/);
  assert.match(trProblem('store', { en: { glossary: { a: 'y'.repeat(61) } } })!, /התרגום של "a"/);
  // the collection's cap (20000 bytes) is less than its fields' sum in Arabic (2 bytes a letter)
  const big = { en: { description: 'x'.repeat(2000) }, ar: { description: 'ب'.repeat(2000), title: 'ب'.repeat(80) }, he: { description: 'ש'.repeat(2000) } };
  assert.equal(trProblem('collection', big), null);
  const huge = { en: { description: '€'.repeat(2000) }, ar: { description: '€'.repeat(2000) }, he: { description: '€'.repeat(2000) }, };
  assert.equal(jsonbBytes(huge) > 18000, true);
  const page = { en: { body: '€'.repeat(30000) }, ar: { body: '€'.repeat(30000) }, he: { body: '€'.repeat(30000) } };
  assert.match(trProblem('page', page)!, /ארוכים מדי לשמירה אחת/);
});

test('languagesProblem = store_languages_ok; cleanLanguages keeps only what is allowed', () => {
  assert.equal(languagesProblem([], 'he'), null);
  assert.equal(languagesProblem(['en', 'ar'], 'he'), null);
  assert.match(languagesProblem(['en', 'ar', 'he'], 'fr' as never)!, /עד 2/);
  assert.match(languagesProblem(['fr'], 'he')!, /לא מוכרת/);
  assert.match(languagesProblem(['en', 'en'], 'he')!, /פעמיים/);
  assert.match(languagesProblem(['he'], 'he')!, /ברירת המחדל/);
  assert.deepEqual(cleanLanguages(['ar', 'en', 'he', 'fr'], 'he'), ['en', 'ar']);
  assert.deepEqual(cleanLanguages(null, 'he'), []);
  assert.deepEqual(languagesWithDefault(['en', 'ar'], 'en'), ['ar'], 'a new default language leaves the list');
});

test('menu links: "t" cleaned and kept, 1–40', () => {
  assert.deepEqual(cleanLinkTr({ en: ' Shop ', ar: '', fr: 'Boutique' }), { en: 'Shop' });
  assert.equal(cleanLinkTr({}), undefined);
  assert.equal(linkTrProblem([{ label: 'חנות', t: { en: 'x'.repeat(40) } }]), null);
  assert.match(linkTrProblem([{ label: 'a' }, { label: 'b', t: { ar: 'ب'.repeat(41) } }])!, /קישור 2 בערבית/);
  assert.deepEqual(toMenuLinks([{ label: 'חנות', href: '/shop', t: { en: ' Shop ', xx: 'y' } }, { label: 'בית', href: '/' }, null]),
    [{ label: 'חנות', href: '/shop', t: { en: 'Shop' } }, { label: 'בית', href: '/' }]);
  assert.equal(linkStatus({ en: 'Shop' }, 'en'), 'done');
  assert.equal(linkStatus(undefined, 'ar'), 'missing');
});

// ---- how far -------------------------------------------------------------------------------------------------------------------
test('trStatus: done / partial / missing against the default language\'s fields', () => {
  const base = { name: 'תיק', description: 'תיק עור', seo_title: '', seo_description: '' };
  assert.equal(trStatus('item', base, {}, 'en').status, 'missing');
  assert.deepEqual(trStatus('item', base, { en: { name: 'Bag' } }, 'en'), { status: 'partial', fields: ['תיאור'] });
  assert.equal(trStatus('item', base, { en: { name: 'Bag', description: 'Leather bag' } }, 'en').status, 'done');
  assert.equal(trStatus('item', base, { en: { description: 'Leather bag' } }, 'en').status, 'partial', 'the name is always needed');
  assert.equal(trStatus('page', { title: 'אודות', body: '' }, { en: { title: 'About' } }, 'en').status, 'partial', 'a page needs a text');
});

test('shownTranslated = the storefront\'s rule (content.ts); a page also needs its language\'s "published"', () => {
  assert.equal(shownTranslated('item', { en: { name: 'Bag' } }, 'en'), true);
  assert.equal(shownTranslated('item', { en: { description: 'x' } }, 'en'), false);
  assert.equal(shownTranslated('collection', { ar: { title: 'حقائب' } }, 'ar'), true);
  assert.equal(shownTranslated('page', { en: { title: 'About', body: 'Hi' } }, 'en'), false);
  assert.equal(shownTranslated('page', { en: { title: 'About', body: 'Hi', published: true } }, 'en'), true);
  assert.equal(shownTranslated('page', { en: { title: 'About', published: true } }, 'en'), false);
  assert.deepEqual(countShown([{ t: { en: { name: 'a' } } }, { t: {} }], 'item', (x) => x.t, 'en'), { done: 1, total: 2 });
  // the storefront's file says the same: a page is translated with a title, a body and "published"
  const content = readFileSync(root('../storefront/src/lib/i18n/content.ts'), 'utf8');
  assert.match(content, /published/);
});

test('pageTrProblem: the page rules per language — a title and a text, no [brackets] in a policy, the acknowledgement', () => {
  const tr = (en: Record<string, unknown>) => ({ en }) as never;
  assert.equal(pageTrProblem('page', tr({ title: 'About' }), 'en', false, false), null, 'not published there — nothing to check');
  assert.match(pageTrProblem('page', tr({ title: 'About', published: true }), 'en', false, false)!, /כותרת וטקסט/);
  assert.equal(pageTrProblem('page', tr({ title: 'About', body: 'Hi', published: true }), 'en', false, false), null);
  assert.match(pageTrProblem('policy', tr({ title: 'Returns', body: 'Within [days] days', published: true }), 'en', false, true)!, /סוגריים/);
  assert.match(pageTrProblem('policy', tr({ title: 'Returns', body: 'Within 14 days', published: true }), 'en', false, false)!, /קראתי ואני מאשר/);
  assert.equal(pageTrProblem('policy', tr({ title: 'Returns', body: 'Within 14 days', published: true }), 'en', true, false), null, 'already on the site there');
  assert.equal(pageTrProblem('policy', tr({ title: 'Returns', body: 'Within 14 days', published: true }), 'en', false, true), null);
});

// ---- rows -------------------------------------------------------------------------------------------------------------------------
test('toStore / toPage / toCollection read the columns; i18nReady only when the migration is in', () => {
  const s = toStore({ id: 's', lang: 'he', languages: ['ar', 'en', 'he'], translations: { en: { name: 'Shop', x: 1 } } });
  assert.deepEqual(s.languages, ['en', 'ar']);
  assert.deepEqual(s.translations, { en: { name: 'Shop' } });
  assert.equal(s.i18nReady, true);
  const old = toStore({ id: 's', lang: 'xx' });
  assert.equal(old.lang, 'he');
  assert.deepEqual(old.languages, []);
  assert.equal(old.i18nReady, false);
  assert.deepEqual(toPage({ id: 'p', kind: 'page', slug: 'a', title: 'A', translations: { en: { title: 'A', published: true } } }).translations, { en: { title: 'A', published: true } });
  assert.deepEqual(toCollection({ id: 'c', title: 'C', slug: 'c' }).translations, {});
});

test('storeError: the old default-language check says in Hebrew that nothing was saved', () => {
  const m = storeError({ message: 'new row for relation "stores" violates check constraint "stores_lang_check"' });
  assert.equal(m, 'ערבית כשפה הראשית של האתר עוד לא זמינה. שום דבר לא נשמר.');
  assert.doesNotMatch(m, /SQL|מיגרציה|20261216007900/);
  assert.match(storeError({ message: 'violates check constraint "catalog_items_translations_check"' }), /תרגומים לא נשמר/);
  assert.match(storeError({ message: 'violates check constraint "store_menus_tr_check"' }), /1–40/);
  assert.match(storeError({ message: 'violates check constraint "stores_languages_check"' }), /עד 2 שפות/);
});

// ---- products ---------------------------------------------------------------------------------------------------------------------
test('a product\'s translations: written only with the option, cleaned, kept as read, not rewritten when unchanged', () => {
  const d = emptyDraft({ name: 'תיק', translations: { en: { name: ' Bag ', junk: 'x' } } as never });
  assert.equal('translations' in itemColumns(d, []), false, 'without the option — no column (a store without languages, an importer)');
  assert.deepEqual(itemColumns(d, [], { translations: true }).translations, { en: { name: 'Bag' } });
  const item = toCatalogItem({ id: 'i', name: 'תיק', kind: 'product', price: 10, translations: { en: { name: 'Bag' }, ar: { name: 'حقيبة' } } });
  assert.deepEqual(item.translations, { en: { name: 'Bag' }, ar: { name: 'حقيبة' } });
  const before = itemColumnsOf(item, { translations: true });
  const same = { ...draftOf(item), translations: { ar: { name: 'حقيبة' }, en: { name: 'Bag' } } };
  const next = itemColumns(same, [], { translations: true });
  assert.equal('translations' in changedColumns(next, before), false, 'same translations in another order — not written');
  const edited = itemColumns({ ...same, translations: { ...same.translations, en: { name: 'Tote' } } }, [], { translations: true });
  assert.deepEqual(changedColumns(edited, before).translations, { en: { name: 'Tote' }, ar: { name: 'حقيبة' } }, 'the other language kept');
  assert.match(draftError(emptyDraft({ name: 'תיק', price: '10', translations: { en: { name: 'x'.repeat(81) } } } as never)) ?? '', /באנגלית ארוך מדי/);
});

test('the site importer and the file importer never write translations', () => {
  for (const f of ['src/lib/server/site-import/writer.ts', 'src/features/site-import/plan.ts', 'src/features/catalog/import.ts']) {
    const src = readFileSync(root(f), 'utf8');
    assert.equal(/translations/.test(src), false, `${f} mentions translations`);
    assert.equal(/itemColumns\([^)]*translations/.test(src), false, f);
  }
  // what the plan writes is itemColumns(draft, []) — no options — so no translations column
  const plan = readFileSync(root('src/features/site-import/plan.ts'), 'utf8');
  for (const m of plan.matchAll(/itemColumns\(([^;]*?)\)(?=[;,\s}])/g)) assert.match(m[1], /, \[\]$/);
});

// ---- no change for a store without languages ----------------------------------------------------------------------------------------
test('a store without other languages: no tabs, and the screens write no translations', () => {
  const tabs = readFileSync(root('src/features/store/LangTabs.tsx'), 'utf8');
  assert.match(tabs, /if \(!languages\.length\) return null;/);
  for (const f of ['StorePages.tsx', 'StoreCollections.tsx']) {
    const src = readFileSync(root(`src/features/store/${f}`), 'utf8');
    assert.match(src, /<LangTabs/, f);
    assert.match(src, /\.length \? cleanTr\(/, `${f}: translations only when the store has languages`);
  }
  const editor = readFileSync(root('src/features/catalog/ProductEditor.tsx'), 'utf8');
  assert.match(editor, /translations: trOk/);
  const nav = readFileSync(root('src/features/store/StoreNavigation.tsx'), 'utf8');
  assert.match(nav, /languages\.length > 0 &&/);
});

// ---- review fixes (2.137.0) -----------------------------------------------------------------------------------------------------------
test('a link moved to another destination: an automatic name drops the old translations; the owner\'s own name keeps them', () => {
  const targets = [{ href: '/pages/about', label: 'אודות' }, { href: '/collections/bags', label: 'תיקים' }];
  const auto = retargetLink({ label: 'אודות', href: '/pages/about', t: { en: 'About', ar: 'من نحن' } }, '/collections/bags', targets, '__other__');
  assert.deepEqual(auto, { label: 'תיקים', href: '/collections/bags' }, '"About" never points to the bags');
  const own = retargetLink({ label: 'הסיפור שלנו', href: '/pages/about', t: { en: 'Our story' } }, '/collections/bags', targets, '__other__');
  assert.deepEqual(own, { label: 'הסיפור שלנו', href: '/collections/bags', t: { en: 'Our story' } });
  assert.deepEqual(retargetLink({ label: 'אודות', href: '/pages/about', t: { en: 'About' } }, '__other__', targets, '__other__'), { label: '', href: 'https://' });
});

test('picking a default language and going back restores it as an extra language (before a save)', () => {
  const chosen = ['en', 'ar'] as const;
  assert.deepEqual(languagesForPick(chosen, 'en'), ['ar']);
  assert.deepEqual(languagesForPick(chosen, 'he'), ['en', 'ar'], 'back to Hebrew — English is there again');
  assert.deepEqual(languagesForPick(chosen, 'ar'), ['en']);
  // the screen keeps the list of the toggles and derives from it
  const src = readFileSync(root('src/features/store/StoreLanguages.tsx'), 'utf8');
  assert.match(src, /setLangs\(languagesForPick\(chosen, l\)\)/);
});

test('"published" in a language with no text is said — the page checks the draft as typed, not the cleaned one', () => {
  const typed = { en: { title: '  ', body: '', published: true } } as never;
  assert.deepEqual(cleanTr('page', typed), {}, 'cleaning alone would drop it silently');
  assert.match(pageTrProblem('page', typed, 'en', false, false)!, /צריך כותרת וטקסט/);
  const src = readFileSync(root('src/features/store/StorePages.tsx'), 'utf8');
  assert.match(src, /pageTrProblem\(d\.kind, d\.translations, l,/);
});

test('language tabs: arrows (right to left), Home and End', () => {
  const l = ['en', 'ar'] as const;
  assert.equal(tabKey(l, 'en', 'ArrowLeft'), 'ar');
  assert.equal(tabKey(l, 'ar', 'ArrowLeft'), 'en', 'wraps');
  assert.equal(tabKey(l, 'en', 'ArrowRight'), 'ar');
  assert.equal(tabKey(l, 'ar', 'Home'), 'en');
  assert.equal(tabKey(l, 'en', 'End'), 'ar');
  assert.equal(tabKey(l, 'en', 'Enter'), null);
  assert.equal(tabKey([], 'en', 'Home'), null);
});

test('a kit that would replace a translated page says the translations are of the old text', async () => {
  const { planKit, KITS, KIT_PAGE_TR_WARNING } = await import('../src/features/store/kits');
  const kit = KITS.find((k) => k.pages.length > 0)!;
  const p = kit.pages[0];
  const page = (tr: unknown) => ({ id: 'pg', kind: 'page' as const, policy: null, slug: p.slug, title: 'הטקסט שלי', body: 'משהו אחר', translations: tr as never });
  const state = (tr: unknown) => ({ versions: [], pages: [page(tr)], menus: { main: [], footer: [] }, collections: [] });
  const ctx = { name: 'חנות', booking: '', business: { name: 'חנות', phone: '', email: '', address: '' } } as never;
  assert.equal(planKit(kit, state({ en: { title: 'Mine', body: 'x' } }) as never, ctx).pageConflicts[0].translated, true);
  assert.equal(planKit(kit, state({}) as never, ctx).pageConflicts[0].translated, undefined);
  assert.match(KIT_PAGE_TR_WARNING, /תרגומים של הטקסט הקודם/);
  assert.match(readFileSync(root('src/features/store/StoreKits.tsx'), 'utf8'), /c\.translated \? .*KIT_PAGE_TR_WARNING/);
});
