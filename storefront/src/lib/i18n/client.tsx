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

const LangContext = createContext<Lang>(DEFAULT_LANG);

export function I18nProvider({ lang, children }: { lang: Lang; children: ReactNode }) {
  return <LangContext.Provider value={lang}>{children}</LangContext.Provider>;
}

export const useLang = (): Lang => useContext(LangContext);
export const useT = (): ClientDict => clientT(useContext(LangContext));
