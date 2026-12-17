import { data } from './data';
import { isLang, type Lang } from './i18n/langs';
import { namesIn, type ItemNames } from './i18n/item-names';

/**
 * the translated names of the items, for a page in another language than the store's own — nothing on a page in its own
 * (exactly as before). A failure (or no such function yet) is no translation: the stored names, never a broken page.
 */
export async function itemNamesFor(site: { storeId: string; lang: Lang; defaultLang: Lang }, items: string[]): Promise<ItemNames> {
  if (site.lang === site.defaultLang || !isLang(site.lang)) return {};
  const ids = [...new Set(items)].slice(0, 200);
  if (!ids.length) return {};
  try {
    return namesIn(await data.itemNames(site.storeId, ids), site.lang);
  } catch {
    return {};
  }
}
