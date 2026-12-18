/**
 * 2.136: the business's content in the page's language — the translations migration 7900 adds to what sf_* returns (stores,
 * products, collections, pages, menus, the theme's settings.i18n, the store's glossary for option names and values). An
 * overlay only: the store's own language is the data as it is (the same object), and a word with no translation stays the
 * store's own — marked with its language (`lang`), so the page gives that run its own lang / dir. Every key is optional: before
 * the migration (or with no translation) nothing changes. Pure, no import of the server (tests/unit/i18n-content.test.ts).
 */
import { BLOCKS, cleanField } from '../builder-registry';
import { AREA_MAX } from '../business';
import { SCHEMA, STICKY_CTA_MAX, type Section, type Theme } from '../theme';
import { isFullStore, type Card, type CollectionCard, type Link, type Page, type Product, type ProductList, type StoreAny, type Tr } from '../types';
import { isLang, langOf, type Lang } from './langs';

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** a translated line: text, one line, cut to its length (the database checks the lengths too) */
const line = (v: unknown, max = 300): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
/** a translated text of more lines (a description, a page's body) */
const block = (v: unknown, max = 30000): string => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim().slice(0, max) : '');

/** a text and the language it is in (the page's when translated, else the store's own) */
export interface Localized { text: string; lang: Lang }

/**
 * One field of a translation: tr = {"en":"Shop"} (the words themselves — the main field only) or {"en":{"title":"Shop"}}.
 * '' when there is none.
 */
export function trText(tr: Tr | undefined | null, lang: Lang, field: string, main = true, max = 300): string {
  const v = tr ? tr[lang] : undefined;
  if (typeof v === 'string') return main ? line(v, max) : '';
  const o = obj(v);
  return field === 'body' || field === 'description' ? block(o[field], max === 300 ? 30000 : max) : line(o[field], max);
}

/** the languages a translation has its main field in (e.g. a product's name) */
export function trLangs(tr: Tr | undefined | null, field: string): Lang[] {
  return Object.keys(obj(tr)).filter(isLang).filter((l) => trText(tr, l, field) !== '');
}

/** a field in the page's language, else the store's own (with that language) */
export function pick(base: string, tr: Tr | undefined | null, lang: Lang, own: Lang, field: string, main = true): Localized {
  if (lang === own) return { text: base, lang: own };
  const t = trText(tr, lang, field, main);
  return t ? { text: t, lang } : { text: base, lang: own };
}

// ---- the store: its name, description, address, menus, policies' and collections' names -----------------------------------
/** a menu link in the page's language — its words from t, else the store's own (marked) */
export function localizeLink(l: Link, lang: Lang, own: Lang): Link {
  if (lang === own) return l;
  const t = trText(l.t, lang, 'label', true, 40);
  return t ? { ...l, label: t } : { ...l, lang: own };
}

/**
 * The store as the page in `lang` shows it: lang is the page's (the site's words follow it), the name, description, SEO title
 * and address translated when they are, the menus, the policies' and collections' names. The store's own language: the same
 * object.
 */
export function localizeStore<S extends StoreAny>(store: S, lang: Lang): S {
  const own = langOf(store.lang);
  if (lang === own) return store;
  const o = obj(obj(store.translations)[lang]);
  const name = line(o.name, 80);
  const out = { ...store, lang, name: name || store.name } as S;
  if (!isFullStore(store) || !isFullStore(out)) return out;
  const seo = line(o.seo_title, 70);
  out.description = block(o.description, 320) || store.description;
  // the home page's title: its own SEO title, else its translated name — never the store's own language's SEO title beside a
  // translated name
  if (seo || name || store.seo_title !== undefined) out.seo_title = seo || (name ? '' : store.seo_title ?? '');
  const addr = line(o.address, 200);
  out.contact = { ...store.contact, address: addr || store.contact.address };
  // the legal line's address: when it is the store's address (the same words), its translation; another one stays as it is
  if (addr && store.legal.address && norm(store.legal.address) === norm(store.contact.address ?? '')) out.legal = { ...store.legal, address: addr };
  out.menus = { main: store.menus.main.map((l) => localizeLink(l, lang, own)), footer: store.menus.footer.map((l) => localizeLink(l, lang, own)) };
  out.policies = store.policies.map((p) => {
    const t = trText(p.tr, lang, 'title', true, 120);
    return t ? { ...p, title: t } : p.title ? { ...p, lang: own } : p;
  });
  out.collections = store.collections.map((c) => {
    const t = trText(c.tr, lang, 'title', true, 80);
    return t ? { ...c, title: t } : { ...c, lang: own };
  });
  return out;
}

/**
 * The store's glossary — the words of option names and values ("צבע" → "Color"): migration 7900 keeps it per language,
 * stores.translations.<lang>.glossary = {"צבע":"Color"}; a glossary of all of them (translations.glossary, by language
 * {"en":{…}} or by word {"צבע":{"en":…}}) is read too. A word not in it stays as it is.
 */
export function glossOf(store: StoreAny, lang: Lang, own: Lang): (word: string) => string {
  if (lang === own) return (w) => w;
  const t = obj(store.translations);
  const mine = obj(obj(t[lang]).glossary);
  return glossary({ ...obj(t.glossary), [lang]: { ...obj(obj(t.glossary)[lang]), ...mine } }, lang);
}
export function glossary(g: Record<string, unknown>, lang: Lang): (word: string) => string {
  const byLang = obj(g[lang]);
  const map = new Map<string, string>();
  for (const [k, v] of Object.entries(byLang)) { const t = line(v, 60); if (t) map.set(k.trim(), t); }
  for (const [k, v] of Object.entries(g)) {
    if (isLang(k)) continue;
    const t = line(obj(v)[lang], 60);
    if (t && !map.has(k.trim())) map.set(k.trim(), t);
  }
  if (!map.size) return (w) => w;
  return (w) => map.get(String(w).trim()) ?? w;
}

// ---- the catalog ----------------------------------------------------------------------------------------------------------
/** a product's card: its name in the page's language, else the store's own (lang set) */
export function localizeCard<C extends Card>(c: C, lang: Lang, own: Lang): C & { lang?: Lang } {
  if (lang === own) return c;
  const t = trText(c.tr, lang, 'name', true, 200);
  // a translated card: its image's alt (in the store's own language) gives way to the translated name; untranslated, as is
  return t ? { ...c, name: t, image: c.image ? { ...c.image, alt: '' } : c.image } : { ...c, lang: own };
}

/** a collection's own fields */
function collectionFields<C extends { title: string; tr?: Tr }>(c: C, lang: Lang): Partial<Record<'title' | 'description' | 'seo_title' | 'seo_description', string>> {
  const out: Record<string, string> = {};
  for (const f of ['title', 'description', 'seo_title', 'seo_description'] as const) {
    const t = f === 'description' ? trText(c.tr, lang, f, false, 2000) : trText(c.tr, lang, f, f === 'title', f === 'title' ? 80 : 320);
    if (t) out[f] = t;
  }
  return out;
}

/** a collection's tile (sf_collections) */
export function localizeCollectionCard(c: CollectionCard, lang: Lang, own: Lang): CollectionCard & { lang?: Lang } {
  if (lang === own) return c;
  const f = collectionFields(c, lang);
  return f.title ? { ...c, title: f.title, description: f.description ?? '' } : { ...c, lang: own };
}

/**
 * A list of products (sf_products): its cards, and its collection — translated when it has a title in the page's language
 * (then its own description and SEO, or none: never the store's own language's beside a translated title).
 */
export function localizeList(l: ProductList, lang: Lang, own: Lang): ProductList & { lang?: Lang } {
  if (lang === own) return l;
  const items = l.items.map((c) => localizeCard(c, lang, own));
  if (!l.collection) return { ...l, items };
  const f = collectionFields(l.collection, lang);
  if (!f.title) return { ...l, items, lang: own };
  return { ...l, items, collection: { ...l.collection, title: f.title, description: f.description ?? '', seo_title: f.seo_title ?? '', seo_description: f.seo_description ?? '' } };
}

/** the languages a collection of the list has a title in (the store's own always) */
export const listLangs = (l: ProductList, own: Lang): Lang[] => (l.collection ? [own, ...trLangs(l.collection.tr, 'title').filter((x) => x !== own)] : []);

/**
 * A product in the page's language: name, description and SEO from its translation (translated = it has a name there), its
 * collection's name, its related cards; the names and values of its options and the labels of its details through the store's
 * glossary (the variants' values too — the same words, so the picker still matches them). The store's own language: as is.
 */
export function localizeProduct(p: Product, lang: Lang, own: Lang, gloss: (w: string) => string = (w) => w): { product: Product; translated: boolean; descLang: Lang } {
  if (lang === own) return { product: p, translated: true, descLang: own };
  const name = trText(p.tr, lang, 'name', true, 200);
  const desc = trText(p.tr, lang, 'description', false, 20000);
  const out: Product = {
    ...p,
    name: name || p.name,
    description: name ? desc || (p.description ? p.description : '') : p.description,
    seo_title: name ? trText(p.tr, lang, 'seo_title', false, 120) : p.seo_title,
    seo_description: name ? trText(p.tr, lang, 'seo_description', false, 320) : p.seo_description,
    collection: p.collection ? { ...p.collection, title: trText(p.collection.tr, lang, 'title', true, 80) || p.collection.title } : null,
    related: p.related.map((c) => localizeCard(c, lang, own)),
    // translated: the images' alts (in the store's own language) give way to the product's name in the page's language
    images: name ? p.images.map((i) => ({ ...i, alt: '' })) : p.images,
    options: p.options.map((o) => ({ ...o, name: gloss(o.name), values: o.values.map(gloss) })),
    variants: p.variants.map((v) => ({ ...v, options: v.options.map((x) => (x ? gloss(x) : x)) as [string, string, string] })),
    fields: p.fields.map((f) => ({ ...f, label: gloss(f.label) })),
  };
  return { product: out, translated: Boolean(name), descLang: name && desc ? lang : own };
}

/** the languages a product is translated into (the store's own always) */
export const productLangs = (p: Pick<Product, 'tr'>, own: Lang): Lang[] => [own, ...trLangs(p.tr, 'name').filter((x) => x !== own)];

/**
 * A page or a policy in the page's language — translated only with both a title and a body there (sf_page gives only the
 * published languages; the owner's preview all). Not translated: the store's own text.
 */
export function localizePage<G extends Pick<Page, 'title' | 'body' | 'seo_title' | 'seo_description'> & { tr?: Tr }>(g: G, lang: Lang, own: Lang): { page: G; translated: boolean } {
  if (lang === own) return { page: g, translated: true };
  const title = trText(g.tr, lang, 'title', false, 120), body = trText(g.tr, lang, 'body', false, 30000);
  if (!title || !body) return { page: g, translated: false };
  return { page: { ...g, title, body, seo_title: trText(g.tr, lang, 'seo_title', false, 120), seo_description: trText(g.tr, lang, 'seo_description', false, 320) }, translated: true };
}
export const pageLangs = (g: { tr?: Tr }, own: Lang): Lang[] =>
  [own, ...Object.keys(obj(g.tr)).filter(isLang).filter((l) => l !== own && trText(g.tr, l, 'title', false) && trText(g.tr, l, 'body', false))];

/** an entry of the sitemap: its languages (the store's own, and those sf_sitemap names), within the store's */
export const sitemapLangs = (langs: unknown, own: Lang, enabled: readonly Lang[]): Lang[] =>
  [own, ...(Array.isArray(langs) ? langs : []).filter((l): l is Lang => isLang(l) && l !== own && enabled.includes(l))].filter((l, i, a) => a.indexOf(l) === i);

// ---- the theme: settings.i18n ---------------------------------------------------------------------------------------------
const TEXT_KINDS = new Set(['text', 'longtext']);
const cleanText = (kind: string, max: number, v: unknown): string =>
  kind === 'longtext' ? block(v, max) : line(v, max);

/** a section has words of its own (a title, a text, an item) — else its words are the site's (the dictionary's) anyway */
function hasWords(s: Section): boolean {
  for (const [k, f] of Object.entries(SCHEMA[s.type] ?? {})) {
    const v = s.settings[k];
    if (TEXT_KINDS.has(f.kind) && typeof v === 'string' && v.trim()) return true;
    if (f.kind === 'list' && Array.isArray(v)) {
      for (const row of v) for (const [ik, iff] of Object.entries(f.item)) if (TEXT_KINDS.has(iff.kind) && typeof obj(row)[ik] === 'string' && (obj(row)[ik] as string).trim()) return true;
    }
  }
  return (s.columns ?? []).some((c) => c.blocks.some((b) => BLOCKS[b.type].fields.some((f) => TEXT_KINDS.has(f.kind) && (b.settings[f.key] ?? '').trim())));
}

/**
 * The theme in the page's language: settings.i18n[lang] = {announcement:{text}, ctaText, business:{area}, sections:{"<id>":
 * {<field>, items:[{…}], blocks:{"<blockId>":{…}}}}}. Only text fields (never a link, a picture or a choice), each checked
 * like the theme's own (theme.ts SCHEMA, builder-registry.ts); a list by its rows' order. `fallback`: the sections with words
 * of their own and no translation at all — shown in the store's own language (the page marks them with its lang / dir).
 */
export function localizeTheme(theme: Theme, settings: unknown, lang: Lang, own: Lang): { theme: Theme; fallback: Set<string> } {
  const fallback = new Set<string>();
  if (lang === own) return { theme, fallback };
  const tr = obj(obj(obj(settings).i18n)[lang]);
  const sectionsTr = obj(tr.sections);
  const sections = theme.sections.map((s) => {
    const st = obj(sectionsTr[s.id]);
    if (!Object.keys(st).length) { if (hasWords(s)) fallback.add(s.id); return s; }
    const settingsOut = { ...s.settings };
    for (const [k, f] of Object.entries(SCHEMA[s.type] ?? {})) {
      if (TEXT_KINDS.has(f.kind)) {
        const t = cleanText(f.kind, (f as { max: number }).max, st[k]);
        if (t) settingsOut[k] = t;
      } else if (f.kind === 'list' && Array.isArray(settingsOut[k]) && Array.isArray(st[k])) {
        const rows = st[k] as unknown[];
        settingsOut[k] = (settingsOut[k] as Record<string, unknown>[]).map((row, i) => {
          const r = obj(rows[i]);
          const next = { ...row };
          for (const [ik, iff] of Object.entries(f.item)) {
            if (!TEXT_KINDS.has(iff.kind)) continue;
            const t = cleanText(iff.kind, (iff as { max: number }).max, r[ik]);
            if (t) next[ik] = t;
          }
          return next;
        });
      }
    }
    const blocksTr = obj(st.blocks);
    const columns = s.columns?.map((c) => ({
      ...c,
      blocks: c.blocks.map((b) => {
        const bt = obj(blocksTr[b.id]);
        if (!Object.keys(bt).length) return b;
        const next = { ...b.settings };
        for (const f of BLOCKS[b.type].fields) {
          if (!TEXT_KINDS.has(f.kind)) continue;
          const v = cleanField(f, bt[f.key]);
          if (v) next[f.key] = v;
        }
        return { ...b, settings: next };
      }),
    }));
    return { ...s, settings: settingsOut, ...(columns ? { columns } : {}) };
  });
  const ann = line(obj(tr.announcement).text, 120);
  const cta = line(tr.ctaText, STICKY_CTA_MAX);
  const area = line(obj(tr.business).area, AREA_MAX);
  // the announcement bar in the store's own language: marked like a section ('@' — never a section's id)
  if (!ann && theme.announcement.enabled && theme.announcement.text) fallback.add('@announcement');
  return {
    theme: {
      ...theme,
      sections,
      announcement: ann ? { ...theme.announcement, text: ann } : theme.announcement,
      ctaText: cta || theme.ctaText,
      business: theme.business && area ? { ...theme.business, area } : theme.business,
    },
    fallback,
  };
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
