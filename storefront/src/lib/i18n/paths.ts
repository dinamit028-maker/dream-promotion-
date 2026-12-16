/**
 * 2.136: the addresses of a site in more than one language. The store's own language has no prefix (/products/x); every other
 * one its code first (/en/products/x, /ar/products/x). A single-language store gets exactly the addresses it always had.
 * Pure, no import of the server: the browser's components and the tests use it too.
 */
import { BCP47, type Lang } from './langs';

/** what a page knows of its language (a Site has all of it) */
export interface LangSite { lang: Lang; defaultLang: Lang; languages: Lang[]; prefix: string }

/** the prefix of a language on a store whose own language is `base`: '' for its own, '/en' for English… */
export const prefixOf = (lang: Lang, base: Lang): string => (lang === base ? '' : `/${lang}`);

/** the addresses that never take a prefix: the servers (/api) and the files for machines */
const NO_PREFIX = /^\/(api|sitemap\.xml|robots\.txt|feeds|s)(\/|$|\?|#)/;

/** a path of the store under a prefix: "/" → "/en", "/?q=1" → "/en?q=1", "/cart" → "/en/cart"; anything else (https://…,
 *  #contact, whatsapp, mailto:, an /api address) as it is */
export function withPrefix(prefix: string, path: string): string {
  if (!prefix || typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || NO_PREFIX.test(path)) return path;
  if (path === '/') return prefix;
  if (path.startsWith('/?') || path.startsWith('/#')) return prefix + path.slice(1);
  return prefix + path;
}

/** a link of this page's language to a path of the store */
export const href = (site: Pick<LangSite, 'prefix'>, path: string): string => withPrefix(site.prefix, path);

/** the same path in another language of the store */
export const langPath = (site: Pick<LangSite, 'defaultLang'>, lang: Lang, path: string): string => withPrefix(prefixOf(lang, site.defaultLang), path);

/**
 * A page's alternates for its metadata (canonical + hreflang). `available` — the languages this page has content in (absent =
 * every language of the store). A store in one language: only the canonical, exactly as before. A page in a language it has no
 * translation for: its canonical is the store's own language's address, and no hreflang at all (it is not indexed either —
 * see translatedIn). Otherwise its own address, every available language, and x-default = the store's own language.
 */
export function alternatesFor(site: LangSite, path: string, available?: readonly Lang[]): { canonical: string; languages?: Record<string, string> } {
  if (site.languages.length <= 1) return { canonical: path };
  const langs = site.languages.filter((l) => l === site.defaultLang || !available || available.includes(l));
  if (!langs.includes(site.lang)) return { canonical: path };
  const languages: Record<string, string> = {};
  for (const l of langs) languages[BCP47[l]] = langPath(site, l, path);
  languages['x-default'] = path;
  return { canonical: langPath(site, site.lang, path), ...(langs.length > 1 ? { languages } : {}) };
}

/** whether a page has its content in the page's language (the store's own language always has) */
export const translatedIn = (site: LangSite, available?: readonly Lang[]): boolean =>
  site.lang === site.defaultLang || !available || available.includes(site.lang);

/**
 * 2.136: a page in another language of the store — /en/…, /ar/… (and /he/…: the store's own language answers 308 without it).
 * The prefix comes off here and the page learns its language from x-sf-lang (lib/site.ts decides whether this store has it —
 * the proxy has no database); the servers and the files for machines never take a prefix, so /en/api/… stays what it was.
 */
const LANG_PREFIX = /^\/(he|en|ar)(?=\/|$)/;
const NO_LANG = /^\/(api|sitemap\.xml|robots\.txt|feeds|s|orders\/[^/]+\/document)(\/|$)/;
/** the prefix of an address, and the address without it (the proxy: x-sf-lang / x-sf-lpath) */
export function splitLang(pathname: string): { lang: string | null; path: string } {
  const m = pathname.match(LANG_PREFIX);
  if (!m) return { lang: null, path: pathname };
  const rest = pathname.slice(m[0].length) || '/';
  return NO_LANG.test(rest) ? { lang: null, path: pathname } : { lang: m[1], path: rest };
}


/**
 * 2.136: where a gone address moved. On a page in another language (/en/…): the store's redirect of the whole address first
 * (a move the owner wrote for /en/old itself), then of the address without the prefix — and that one's target in the page's
 * language (/old → /new becomes /en/old → /en/new). The store's own language: as before. null — nowhere (404).
 */
export async function redirectTarget(site: Pick<LangSite, 'prefix'>, path: string, lookup: (p: string) => Promise<string | null>): Promise<string | null> {
  if (site.prefix) {
    const whole = `${site.prefix}${path === '/' ? '' : path}`;
    const first = await lookup(whole);
    if (first && first !== whole) return first;
  }
  const to = await lookup(path);
  if (!to || to === path) return null;
  return withPrefix(site.prefix, to);
}
