'use client';
import { useEffect, useState } from 'react';
import { dirOf, type Lang } from '@/lib/i18n/langs';
import { dismiss, dismissed, suggestLang } from '@/lib/i18n/suggest';

/** one language the bar may suggest: its address of this page and its words — in that language (the server writes them) */
export interface LangOffer { lang: Lang; href: string; text: string; cta: string; close: string; label: string }

/**
 * 2.136: "This site is also available in English — Switch to English ✕" — only when the browser prefers another language the
 * site has (lib/i18n/suggest.ts). Nothing on the server's page (no shopper's language there): it appears after the page loads,
 * never moves anyone, and once closed stays closed on this site.
 */
export function LangSuggest({ current, offers }: { current: Lang; offers: LangOffer[] }) {
  const [offer, setOffer] = useState<LangOffer | null>(null);
  useEffect(() => {
    let store: Storage | null = null;
    try { store = window.localStorage; } catch { store = null; }
    if (dismissed(store)) return;
    const l = suggestLang(navigator.languages?.length ? navigator.languages : [navigator.language], [current, ...offers.map((o) => o.lang)], current);
    setOffer(offers.find((o) => o.lang === l) ?? null);
  }, [current, offers]);
  if (!offer) return null;
  const close = () => {
    try { dismiss(window.localStorage); } catch { /* no storage: closed for this page only */ }
    setOffer(null);
  };
  return (
    <div className="lang-suggest" role="region" aria-label={offer.label} lang={offer.lang} dir={dirOf(offer.lang)}>
      <div className="wrap lang-suggest-row">
        <p className="lang-suggest-text">{offer.text}</p>
        <a className="btn btn-primary lang-suggest-go" href={offer.href} hrefLang={offer.lang}>{offer.cta}</a>
        <button type="button" className="lang-suggest-close" aria-label={offer.close} onClick={close}><span aria-hidden="true">×</span></button>
      </div>
    </div>
  );
}
