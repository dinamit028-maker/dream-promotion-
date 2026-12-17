'use client';
/**
 * 2.134: the language of the page for the browser's components. The layout puts <I18nProvider lang> around the page; a
 * component reads its words with useT() (the dictionary's `client` part only — lib/i18n/client-dicts.ts) and the language
 * with useLang(). The provider gets the language, not the words: a dictionary holds functions (counts, names), and functions
 * cannot pass from the server to the browser. Outside a provider: Hebrew, as before.
 */
import { createContext, useContext, type ReactNode } from 'react';
import { clientT } from './client-dicts';
import type { ClientDict } from './dict/he.client';
import { DEFAULT_LANG, type Lang } from './langs';
import { withPrefix } from './paths';

const LangContext = createContext<Lang>(DEFAULT_LANG);
/** 2.136: the page's prefix (/en, /ar — '' for the store's own language) */
const PrefixContext = createContext<string>('');

/** prefix: given only on a page in another language than the store's own (so a single-language page is exactly as before) */
export function I18nProvider({ lang, prefix, children }: { lang: Lang; prefix?: string; children: ReactNode }) {
  const inner = <LangContext.Provider value={lang}>{children}</LangContext.Provider>;
  return prefix ? <PrefixContext.Provider value={prefix}>{inner}</PrefixContext.Provider> : inner;
}

export const useLang = (): Lang => useContext(LangContext);
/** 2.136: '' on the store's own language */
export const usePrefix = (): string => useContext(PrefixContext);
/** 2.136: a link of the browser's components to a page of the store, in the page's language ("/cart" → "/en/cart") */
export const useHref = (): ((path: string) => string) => {
  const prefix = useContext(PrefixContext);
  return (path: string) => withPrefix(prefix, path);
};
export const useT = (): ClientDict => clientT(useContext(LangContext));
