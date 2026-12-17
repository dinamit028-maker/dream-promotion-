/**
 * 2.136: the language suggestion bar — a shopper whose browser prefers another language the store's site has is told so, in that
 * language ("This site is also available in English — Switch to English"). It never moves anyone by itself, and once closed
 * it does not come back on this site (localStorage). Not for search engines, the owner's preview or the visual editor. Pure,
 * no import: the bar (components/LangSuggest.tsx) and the tests use it.
 */
import { isLang, type Lang } from './langs';

/** the storage key of "closed" (per site: localStorage is per address) */
export const SUGGEST_KEY = 'sf-lang-suggest';

/**
 * The language to suggest: the first of the browser's languages (navigator.languages, best first) that the site has — when it
 * is not the page's own. A browser whose first match is the page's language gets nothing; nothing matches — nothing.
 */
export function suggestLang(browser: readonly string[] | null | undefined, enabled: readonly Lang[], current: Lang): Lang | null {
  for (const raw of browser ?? []) {
    const code = String(raw ?? '').trim().toLowerCase().split(/[-_]/)[0];
    // "iw" — Hebrew's old code, still sent by some browsers
    const l = code === 'iw' ? 'he' : code;
    if (isLang(l) && enabled.includes(l)) return l === current ? null : l;
  }
  return null;
}

/** a search engine or another robot (its user agent): no bar for it */
export const isBot = (ua: string | null | undefined): boolean =>
  /bot|crawl|spider|slurp|bingpreview|facebookexternalhit|embedly|quora link preview|whatsapp|telegram|lighthouse|headless/i.test(ua ?? '');

/** whether the shopper closed it on this site (a storage that throws — a private window — counts as not closed) */
export function dismissed(storage: Pick<Storage, 'getItem'> | null | undefined): boolean {
  try { return storage?.getItem(SUGGEST_KEY) === '1'; } catch { return false; }
}
export function dismiss(storage: Pick<Storage, 'setItem'> | null | undefined): void {
  try { storage?.setItem(SUGGEST_KEY, '1'); } catch { /* a storage that refuses: the bar just closes for this page */ }
}
