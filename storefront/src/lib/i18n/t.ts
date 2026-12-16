/**
 * 2.134: the site's words in a language. getT(lang) — the whole dictionary, for the server (pages, the layout, sections,
 * metadata); clientT(lang) — only its `client` part (lib/i18n/client-dicts.ts). Components in the browser read theirs with
 * useT() from lib/i18n/client.tsx, under the layout's <I18nProvider>. For now the language is the store's own (stores.lang);
 * an unknown one is Hebrew.
 */
import { he, type Dict } from './dict/he';
import { en } from './dict/en';
import { ar } from './dict/ar';
import { langOf, type Lang } from './langs';

export type { ClientDict, Dict } from './dict/he';
export { clientT } from './client-dicts';

/** every dictionary, by language (tests: the same keys and functions in each) */
export const DICTS: Record<Lang, Dict> = { he, en, ar };
export const getT = (lang: Lang | string | null | undefined): Dict => DICTS[langOf(lang)];
