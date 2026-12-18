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

/**
 * the addresses that never take a prefix: the servers (/api), the files for machines and an order's document (a PDF route of
 * its own). One list for both ways — the links (withPrefix) and the proxy (splitLang: /en/api/… stays what it was).
 */
const NO_PREFIX = /^\/(api|sitemap\.xml|robots\.txt|feeds|s|orders\/[^/?#]+\/document)(\/|$|\?|#)/;

/**
 * 2.136 (review): a path that a browser would read as another site — "//evil.test", "/\\evil.test" (a backslash is a slash
 * to a browser), and their encoded forms (%2F, %5C). Never a page of the store: never a link, a Location or a language's path.
 */
const HOSTLIKE = /^[/\\](?:[/\\]|%2f|%5c)/i;
/** a path of this site, never another one: starts with one "/" (and no encoded "/" or "\\" right after it) */
export const isLocalPath = (p: string): boolean => typeof p === 'string' && p.startsWith('/') && !HOSTLIKE.test(p);
/** "//evil.test/a", "/\\evil.test" → "/evil.test/a": the leading run of slashes (plain or encoded) becomes one "/" */
const onePath = (p: string): string => '/' + p.replace(/^(?:[/\\]|%2f|%5c)+/i, '');

/** a path of the store under a prefix: "/" → "/en", "/?q=1" → "/en?q=1", "/cart" → "/en/cart"; anything else (https://…,
 *  #contact, whatsapp, mailto:, an /api address) as it is. 2.136 (review): a path never comes back as another site — "//x" or
 *  "/\\x" (the address a page was asked at: the language switcher's links) is "/x", with or without a prefix */
export function withPrefix(prefix: string, path: string): string {
  if (typeof path !== 'string') return path;
  if (HOSTLIKE.test(path) || path.startsWith('\\')) path = onePath(path);
  if (!prefix || !path.startsWith('/') || NO_PREFIX.test(path)) return path;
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

/** 2.141.1: a list's further page (?page=N, and no filter) is its own page for search engines — its canonical and every
 *  language's address carry the same ?page=N (never page 1's: Google reads that as a duplicate and drops the products on it) */
export function withPage<A extends { canonical: string; languages?: Record<string, string> }>(alt: A, page: number): A {
  if (page <= 1) return alt;
  const q = (u: string) => `${u}${u.includes('?') ? '&' : '?'}page=${page}`;
  return { ...alt, canonical: q(alt.canonical), ...(alt.languages ? { languages: Object.fromEntries(Object.entries(alt.languages).map(([k, v]) => [k, q(v)])) } : {}) };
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
/** the prefix of an address, and the address without it (the proxy: x-sf-lang / x-sf-lpath). 2.136 (review): a rest that is
 *  another site's address (/he//evil.test, /en/\\evil.test, /en/%2F%2Fevil.test) is no language at all — the whole address
 *  goes to the page as it is (no store has it: a move of store_redirects, else 404), never a 308 to "//evil.test" */
export function splitLang(pathname: string): { lang: string | null; path: string } {
  const m = pathname.match(LANG_PREFIX);
  if (!m) return { lang: null, path: pathname };
  const rest = pathname.slice(m[0].length) || '/';
  return NO_PREFIX.test(rest) || !isLocalPath(rest) ? { lang: null, path: pathname } : { lang: m[1], path: rest };
}

/**
 * 2.136 (review): /he/… on a Hebrew store with more languages (the store's own language's prefix). An address of the site
 * before it had languages may have been /he/old itself (store_redirects imported from an old site): its move first, then 308
 * to the same address without the prefix. `whole` — the address as asked (decoded, no query); `to` — without the prefix (with
 * its query). null — nowhere safe (404): `to` is checked to be a path of this site, never "//evil.test".
 */
export async function ownLangTarget(whole: string, to: string, lookup: (p: string) => Promise<string | null>): Promise<string | null> {
  const moved = await lookup(whole);
  if (moved && moved !== whole) return moved;
  return isLocalPath(to) ? to : null;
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
