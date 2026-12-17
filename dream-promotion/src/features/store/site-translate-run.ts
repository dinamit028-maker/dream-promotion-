/**
 * 2.140: "✨ תרגום כל האתר" — reading what to translate and saving what came back, in the browser, through the screens' own save
 * paths only: a product — itemColumns(..., { translations }) → updateItem; a page / policy / collection — its `translations` column
 * only (saveTranslations — never its default-language text, slug, publishing or products); a menu — saveMenu, read again just
 * before; the store's details — updateStore; the design — the DRAFT (savedSettings + syncI18n → saveDraftGuarded), never
 * published. Every save reads the thing again first and fills ONLY fields that are still empty (and whose default-language text
 * is still the one that was translated): nothing typed meanwhile is overwritten. The rules are in
 * site-translate.ts (pure, tested); this file only moves data.
 */
import { loadOnlineItems, updateItem } from '@/features/catalog/data';
import { draftOf as itemDraftOf, itemColumns, type CatalogItem } from '@/features/catalog/catalog';
import { loadStore, readCollection, readMenu, readPage, saveDraftGuarded, saveMenu, saveTranslations, updateStore, type StoreBundle } from './data';
import { cleanLinkTr, cleanText, cleanTr, linkTrProblem, trProblem, type Lang, type Tr, type TrEntity } from './i18n';
import { baseOf, DRAFT_CONFLICT_HE } from './draft-guard';
import { draftOf as themeDraftOf } from './theme-fields';
import { savedSettings, settingsSizeProblem } from './theme-i18n';
import { entityUnit, fillEntity, fillMenu, fillTheme, menuUnit, themeTexts, themeUnit, type Job, type Unit } from './site-translate';
import type { MenuLink, PageRow } from './store';

type Result<T> = { ok: true; data: T } | { ok: false; error: string };
const MENU_HE = { main: 'תפריט ראשי', footer: 'תפריט תחתון' } as const;
const CHANGED_HE = 'הטקסט בשפת ברירת המחדל השתנה בינתיים — לא נשמר';
const FILLED_HE = 'השדה מולא בינתיים — נשאר כמו שהוא';
const GONE_HE = 'כבר לא קיים — לא נשמר';

const itemBase = (i: CatalogItem) => ({ name: i.name, description: i.description, seo_title: i.seoTitle, seo_description: i.seoDescription });
const pageBase = (p: PageRow) => ({ title: p.title, body: p.body, seo_title: p.seoTitle, seo_description: p.seoDescription });
const collectionBase = (c: StoreBundle['collections'][number]) => ({ title: c.title, description: c.description, seo_title: c.seoTitle, seo_description: c.seoDescription });
const storeBase = (s: NonNullable<StoreBundle['store']>) => ({ name: s.name, description: s.description, seo_title: s.seoTitle ?? '', address: s.address });
/** the design the translations go into: the draft, else the version on the site, else the template's own */
function themeOf(b: StoreBundle) {
  const v = b.versions.find((x) => x.status === 'draft') ?? b.versions.find((x) => x.status === 'published');
  const template = v?.template ?? b.store!.template;
  return { template, draft: themeDraftOf(template, v?.settings ?? {}) };
}

/** what is on the site in the default language, and what of it is still empty in `lang` */
export async function loadSitePlan(lang: Lang): Promise<Result<{ units: Unit[]; storeId: string; own: Lang }>> {
  const [b, c] = await Promise.all([loadStore(), loadOnlineItems()]);
  if (!b.ok) return b;
  if (!c.ok) return { ok: false, error: c.error };
  const store = b.data.store;
  if (!store) return { ok: false, error: 'אין חנות.' };
  const units: Unit[] = [];
  for (const i of c.data.filter((x) => x.publishOnline)) units.push(entityUnit('item', 'item', `item:${i.id}`, i.name, itemBase(i), i.translations, lang));
  for (const p of b.data.pages.filter((x) => x.published)) units.push(entityUnit('page', p.kind === 'policy' ? 'policy' : 'page', `page:${p.id}`, p.title, pageBase(p), p.translations, lang));
  for (const k of b.data.collections.filter((x) => x.publishOnline)) units.push(entityUnit('collection', 'collection', `collection:${k.id}`, k.title, collectionBase(k), k.translations, lang));
  for (const m of ['main', 'footer'] as const) units.push(menuUnit(`menu:${m}`, MENU_HE[m], b.data.menus[m], lang));
  units.push(themeUnit('theme', themeTexts(themeOf(b.data).draft, lang)));
  units.push(entityUnit('store', 'store', 'store', 'פרטי החנות', storeBase(store), store.translations, lang));
  return { ok: true, data: { units, storeId: store.id, own: store.lang } };
}

/** the answers of one request saved, thing by thing; `got`: key → translation */
export async function saveSiteBatch(storeId: string, lang: Lang, batch: readonly Job[], got: Record<string, string>):
  Promise<{ saved: Record<string, string>; failed: Record<string, string>; skipped: string[] }> {
  const saved: Record<string, string> = {}, failed: Record<string, string> = {};
  // reasons that are not a failure to save (filled / changed / gone meanwhile, the design changed elsewhere, too big): they never
  // count toward "nothing could be saved three times in a row"
  const skipReasons = new Set([FILLED_HE, CHANGED_HE, GONE_HE, DRAFT_CONFLICT_HE]);
  const content = (why: string) => { skipReasons.add(why); return why; };
  const byUnit = new Map<string, Job[]>();
  for (const j of batch) if (j.key in got) byUnit.set(j.unit, [...(byUnit.get(j.unit) ?? []), j]);
  const failAll = (jobs: Job[], why: string) => { for (const j of jobs) failed[j.key] = why; };
  // the default-language text of each field must still be the one that was sent; then only the still-empty fields are filled
  const fresh = (jobs: Job[], base: Record<string, string>, text: (j: Job) => boolean) => {
    const values: Record<string, string> = {};
    for (const j of jobs) {
      if (cleanText(base[j.path], text(j)) !== j.source) { failed[j.key] = CHANGED_HE; continue; }
      values[j.path] = got[j.key];
    }
    return values;
  };
  const done = (filled: string[], jobs: Job[]) => {
    for (const j of jobs) if (!(j.key in failed)) { if (filled.includes(j.path)) saved[j.key] = got[j.key]; else failed[j.key] = FILLED_HE; }
  };

  // the store's details and the design, read once for this request (pages, collections and menus are read one by one below)
  let bundle: StoreBundle | null = null;
  const needsBundle = (u: string) => u === 'store' || u === 'theme';
  if ([...byUnit.keys()].some(needsBundle)) {
    const r = await loadStore();
    if (!r.ok || !r.data.store) { for (const [u, jobs] of byUnit) if (needsBundle(u)) failAll(jobs, r.ok ? GONE_HE : r.error); }
    else bundle = r.data;
  }

  for (const [unit, jobs] of byUnit) {
    const [kind, id] = unit.split(':') as [string, string | undefined];
    try {
      if (kind === 'item') {
        const now = await updateItem(id!, {});   // no columns: reads the product as it is now
        if (!now.ok) { failAll(jobs, now.error); continue; }
        const values = fresh(jobs, itemBase(now.data), (j) => j.text);
        const { tr, filled } = fillEntity('item', cleanTr('item', now.data.translations), lang, values);
        if (!filled.length) { done(filled, jobs); continue; }
        const problem = trProblem('item', tr);
        if (problem) { failAll(jobs.filter((j) => !(j.key in failed)), content(problem)); continue; }
        // through the editor's own columns (only the translations column changes)
        const cols = itemColumns({ ...itemDraftOf(now.data), translations: tr }, [], { translations: true });
        const r = await updateItem(id!, { translations: cols.translations });
        if (!r.ok) { failAll(jobs.filter((j) => !(j.key in failed)), r.error); continue; }
        done(filled, jobs);
        continue;
      }
      if (kind === 'page') {
        // read NOW (another tab may have changed it since the plan); its default-language text must still be what was sent
        const now = await readPage(id!);
        if (!now.ok) { failAll(jobs, now.error); continue; }
        const p = now.data;
        if (!p) { failAll(jobs, GONE_HE); continue; }
        const values = fresh(jobs, pageBase(p), (j) => j.text);
        // a page: published in the language only when it is published in the default one and the language had nothing when the
        // run was planned (publishIfEmpty — its title and body may come in different requests); a policy: never here
        const publish = p.kind === 'page' && p.published && jobs.some((j) => j.publishIfEmpty);
        const { tr, filled } = fillEntity('page', cleanTr('page', p.translations ?? {}), lang, values, publish);
        if (!filled.length) { done(filled, jobs); continue; }
        if (await entitySave('page', tr, jobs, failed, () => saveTranslations('store_pages', p.id, cleanTr('page', tr)), content)) done(filled, jobs);
        continue;
      }
      if (kind === 'collection') {
        // read NOW, and only its translations are written — its products are never touched here
        const now = await readCollection(id!);
        if (!now.ok) { failAll(jobs, now.error); continue; }
        const k = now.data;
        if (!k) { failAll(jobs, GONE_HE); continue; }
        const values = fresh(jobs, collectionBase(k), (j) => j.text);
        const { tr, filled } = fillEntity('collection', cleanTr('collection', k.translations ?? {}), lang, values);
        if (!filled.length) { done(filled, jobs); continue; }
        if (await entitySave('collection', tr, jobs, failed, () => saveTranslations('catalog_collections', k.id, cleanTr('collection', tr)), content)) done(filled, jobs);
        continue;
      }
      if (needsBundle(unit) && !bundle) continue;
      if (kind === 'store' && bundle) {
        const s = bundle.store!;
        const values = fresh(jobs, storeBase(s), (j) => j.text);
        const { tr, filled } = fillEntity('store', cleanTr('store', s.translations), lang, values);
        if (!filled.length) { done(filled, jobs); continue; }
        if (await entitySave('store', tr, jobs, failed, () => updateStore(s.id, { translations: cleanTr('store', tr) }), content)) done(filled, jobs);
        continue;
      }
      if (kind === 'menu') {
        const m = id as 'main' | 'footer';
        // read NOW: the whole menu is written back, so it must be the menu as it is — a link whose words or target changed
        // meanwhile is not filled (fillMenu), and the others are saved as they are now
        const now = await readMenu(storeId, m);
        if (!now.ok) { failAll(jobs, now.error); continue; }
        const links: MenuLink[] = now.data;
        const values: Record<string, string> = {}, sources: Record<string, string> = {}, hrefs: Record<string, string> = {};
        for (const j of jobs) { values[j.path] = got[j.key]; sources[j.path] = j.source; hrefs[j.path] = j.ref ?? ''; }
        const r0 = fillMenu(links, lang, values, sources, hrefs);
        const same = (j: Job) => { const l = links[Number(j.path)]; return Boolean(l) && cleanText(l.label) === j.source && l.href.trim() === (j.ref ?? ''); };
        for (const j of jobs) if (!r0.filled.includes(j.path)) failed[j.key] = same(j) ? FILLED_HE : CHANGED_HE;
        if (!r0.filled.length) continue;
        const items = r0.links.map((r) => { const t = cleanLinkTr(r.t); return { label: r.label.trim(), href: r.href.trim(), ...(t ? { t } : {}) }; });
        const problem = linkTrProblem(items);
        const r = problem ? { ok: false as const, error: content(problem) } : await saveMenu(storeId, m, items);
        for (const j of jobs) if (r0.filled.includes(j.path)) { if (r.ok) saved[j.key] = got[j.key]; else failed[j.key] = r.error; }
        continue;
      }
      if (kind === 'theme' && bundle) {
        const { template, draft } = themeOf(bundle);
        const values: Record<string, string> = {}, sources: Record<string, string> = {};
        for (const j of jobs) { values[j.path] = got[j.key]; sources[j.path] = j.source; }
        const t = fillTheme(draft, lang, values, sources);
        for (const j of jobs) if (!t.filled.includes(j.path)) failed[j.key] = t.stale.includes(j.path) ? CHANGED_HE : FILLED_HE;
        if (!t.filled.length) continue;
        const settings = savedSettings(t.draft);
        const big = settingsSizeProblem(settings);
        // the draft only — never published from here; it was read just now, so a change made elsewhere meanwhile is not overwritten
        const r = big ? { ok: false as const, error: content(big) } : await saveDraftGuarded(storeId, template, settings, baseOf(bundle.versions));
        for (const j of jobs) if (t.filled.includes(j.path)) { if (r.ok) saved[j.key] = got[j.key]; else failed[j.key] = r.error; }
        // the next thing of this request reads the draft as it is now
        if (r.ok) bundle = { ...bundle, versions: [r.data, ...bundle.versions.filter((v) => v.id !== r.data.id)] };
        continue;
      }
      failAll(jobs, GONE_HE);
    } catch (e: any) {
      failAll(jobs.filter((j) => !(j.key in failed) && !(j.key in saved)), String(e?.message ?? e) || 'לא נשמר');
    }
  }
  return { saved, failed, skipped: Object.keys(failed).filter((k) => skipReasons.has(failed[k])) };
}

/** a page / collection / the store's details: the size and lengths checked first (as the screens do), then the screen's saver */
async function entitySave(entity: TrEntity, tr: Tr, jobs: Job[], failed: Record<string, string>, run: () => Promise<{ ok: boolean; error?: string }>,
  skip?: (why: string) => void): Promise<boolean> {
  const left = jobs.filter((j) => !(j.key in failed));
  const problem = trProblem(entity, cleanTr(entity, tr));
  if (problem) { for (const j of left) failed[j.key] = problem; skip?.(problem); return false; }
  const r = await run();
  if (!r.ok) { for (const j of left) failed[j.key] = (r as { error?: string }).error ?? 'לא נשמר'; return false; }
  return true;
}
