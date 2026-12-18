'use client';
import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useT } from '@/lib/i18n/client';
import { fbqStub, isGa4Id, isPixelId, linkEvent, stopTracking, track } from '@/lib/track';

/**
 * Google Analytics and (2.141) the Meta Pixel only after the shopper agreed: no script, no cookie of Google or Meta before
 * "אישור". "דחייה" is as easy as
 * "אישור", nothing is pre-checked, and the choice can be changed later from the footer. The choice is one first-party
 * cookie (sf_consent) for 180 days. Under the page's CSP ('strict-dynamic') a script this code adds is allowed.
 */
const COOKIE = 'sf_consent';
type Choice = 'analytics' | 'none';
/** the tools a "yes" covers: ga (Google Analytics), px (Meta Pixel). 2.141: saved with the choice — a "yes" given before a tool
 *  was added never covers it (the banner asks again); an old cookie "analytics" covered Google Analytics only */
type Tool = 'ga' | 'px';

function readChoice(): { choice: Choice; tools: Tool[] } | null {
  const m = document.cookie.match(/(?:^|;\s*)sf_consent=(analytics(?::[a-z,]*)?|none)/);
  if (!m) return null;
  if (m[1] === 'none') return { choice: 'none', tools: [] };
  const list = m[1].includes(':') ? m[1].split(':')[1].split(',') : ['ga'];
  return { choice: 'analytics', tools: list.filter((t): t is Tool => t === 'ga' || t === 'px') };
}
function saveChoice(c: Choice, tools: Tool[]) {
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  const v = c === 'analytics' ? `analytics:${tools.join(',')}` : 'none';
  document.cookie = `${COOKIE}=${v}; Max-Age=${180 * 24 * 3600}; Path=/; SameSite=Lax${secure}`;
}

let loaded = false;
function loadAnalytics(id: string) {
  if (loaded || !isGa4Id(id)) return;
  loaded = true;
  window.dataLayer = window.dataLayer || [];
  window.gtag = function gtag() { window.dataLayer!.push(arguments); }; // eslint-disable-line prefer-rest-params
  window.gtag('js', new Date());
  window.gtag('config', id);
  const s = document.createElement('script');
  s.async = true;
  s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`;
  document.head.appendChild(s);
}

/** 2.141: the Meta Pixel — Meta's own loader (fbevents.js), its first page view; later pages by PageViews below */
let pixelLoaded = false;
function loadPixel(id: string) {
  if (pixelLoaded || !isPixelId(id)) return;
  pixelLoaded = true;
  const n = fbqStub();
  window.fbq = n;
  const w = window as unknown as { _fbq?: unknown };
  if (!w._fbq) w._fbq = n;
  // no automatic reading of the page's forms or buttons (Meta's autoConfig) — the site's own events only, no personal details
  window.fbq('set', 'autoConfig', false, id);
  window.fbq('init', id);
  window.fbq('track', 'PageView');
  const s = document.createElement('script');
  s.async = true;
  s.src = 'https://connect.facebook.net/en_US/fbevents.js';
  document.head.appendChild(s);
}

export function CookieConsent({ ga4, pixel = '' }: { ga4: string; pixel?: string }) {
  const [choice, setChoice] = useState<Choice | null | 'unknown'>('unknown');
  const t = useT().cookies;
  const tools: Tool[] = [...(isGa4Id(ga4) ? ['ga' as const] : []), ...(isPixelId(pixel) ? ['px' as const] : [])];
  const load = (ok: Tool[]) => { if (ok.includes('ga')) loadAnalytics(ga4); if (ok.includes('px')) loadPixel(pixel); };
  useEffect(() => {
    const c = readChoice();
    // a "yes" that does not cover every tool the site has now: the banner again (what it did cover loads meanwhile)
    const asked = c && (c.choice === 'none' || tools.every((x) => c.tools.includes(x)));
    setChoice(asked ? c.choice : null);
    if (c?.choice === 'analytics') load(c.tools);
    const reopen = () => setChoice(null);
    window.addEventListener('sf-cookie-settings', reopen);
    // a WhatsApp / phone link clicked anywhere on the page (also a middle / Ctrl click) — measured only by tools agreed to
    const click = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.('a[href]');
      const ev = a ? linkEvent(a.getAttribute('href')) : null;
      if (ev) track(ev);
    };
    document.addEventListener('click', click, true);
    document.addEventListener('auxclick', click, true);
    return () => { window.removeEventListener('sf-cookie-settings', reopen); document.removeEventListener('click', click, true); document.removeEventListener('auxclick', click, true); };
  }, [ga4, pixel]); // eslint-disable-line react-hooks/exhaustive-deps
  // the Pixel's page views after the first (moving between pages without a reload); Google Analytics counts them itself
  const path = usePathname();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    try { window.fbq?.('track', 'PageView'); } catch { /* never breaks the page */ }
  }, [path]);
  if (choice !== null) return null;
  const decide = (c: Choice) => {
    saveChoice(c, tools); setChoice(c);
    if (c === 'analytics') { load(tools); return; }
    // "דחייה" after a "yes" on this page: nothing more is sent, and a fresh page has no tool at all
    if (loaded || pixelLoaded) { stopTracking(); location.reload(); }
  };
  const named = tools.map((x) => (x === 'ga' ? 'Google Analytics' : 'Meta Pixel')).join(t.and);
  return (
    <div className="consent" role="dialog" aria-modal="false" aria-labelledby="consent-title">
      <p id="consent-title" className="consent-title">{t.title}</p>
      <p className="consent-text">
        {t.text(named)}
      </p>
      <div className="consent-actions">
        <button type="button" className="btn btn-primary" onClick={() => decide('analytics')}>{t.accept}</button>
        <button type="button" className="btn btn-ghost" onClick={() => decide('none')}>{t.decline}</button>
      </div>
    </div>
  );
}

/** "הגדרות עוגיות" in the footer: the banner again */
export function CookieSettings() {
  const t = useT().cookies;
  return (
    <button type="button" className="link-button" onClick={() => window.dispatchEvent(new Event('sf-cookie-settings'))}>
      {t.settings}
    </button>
  );
}
