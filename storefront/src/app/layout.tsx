import '@fontsource-variable/heebo';
import '@fontsource-variable/rubik';
import '@fontsource-variable/assistant';
import '@fontsource-variable/frank-ruhl-libre';
import './globals.css';
import type { ReactNode } from 'react';
import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import { permanentRedirect } from 'next/navigation';
import { after } from 'next/server';
import { ComingSoon, StoreChrome, a11yMenuOn } from '@/components/chrome';
import { A11Y_BOOT } from '@/lib/a11y';
import { defaultOgImage, storeIcon } from '@/lib/seo';
import { getSite, markSeen } from '@/lib/site';
import { themeClasses, themeCss } from '@/lib/theme';
import { arabicFontCss } from '@/lib/theme-tokens';
import { isFullStore } from '@/lib/types';
import { getT } from '@/lib/i18n/t';
import { I18nProvider } from '@/lib/i18n/client';
import { DEFAULT_LANG, dirOf, langOf, OG_LOCALE } from '@/lib/i18n/langs';
import { isBot } from '@/lib/i18n/suggest';

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

async function current() {
  const h = await headers();
  return { h, site: await getSite(h.get('x-sf-host') ?? '') };
}

export async function generateMetadata(): Promise<Metadata> {
  const { site } = await current();
  // the tab's icon: the store's logo, else none at all ("data:," — no request for a /favicon.ico that does not exist)
  // a domain of no store: no store's language to speak — the default one (DEFAULT_LANG). A store's 404 takes its title in
  // the store's language from app/not-found.tsx and the pages' own generateMetadata (2.135: the cart, checkout, orders, cancel)
  if (!site) return { title: getT(DEFAULT_LANG).shell.notFoundTitle, robots: { index: false, follow: false }, icons: { icon: 'data:,' } };
  const s = site.store;
  // only a store open to everyone, at its primary address, is indexed: never before publishing, locked, previewed or by password
  const indexable = site.via === 'public' && !site.locked && !site.platform && s.status === 'published';
  return {
    metadataBase: new URL(site.origin),
    title: { default: s.name, template: `%s | ${s.name}` },
    description: isFullStore(s) && s.description ? s.description : undefined,
    robots: indexable ? undefined : { index: false, follow: false },
    verification: indexable && isFullStore(s) && s.gsc_code ? { google: s.gsc_code } : undefined,
    // a page with no Open Graph of its own (the catalog, the search…) still shares with the store's picture (seo.ts)
    openGraph: { siteName: s.name, locale: OG_LOCALE[langOf(s.lang)], type: 'website', images: defaultOgImage(s) ? [defaultOgImage(s)!] : undefined },
    formatDetection: { telephone: false, email: false, address: false },
    // the tab's icon: the store's favicon, else its logo (also on "בקרוב" and the password page — sf_store gives it there too)
    icons: { icon: storeIcon(s) ?? 'data:,' },
  };
}

/** the storage's origin (https only), where the store's pictures are served from */
const STORAGE_ORIGIN = (() => { try { const u = new URL(String(process.env.SUPABASE_URL ?? '')); return u.protocol === 'https:' ? u.origin : null; } catch { return null; } })();

export default async function RootLayout({ children }: { children: ReactNode }) {
  const { h, site } = await current();
  const nonce = h.get('x-nonce') ?? undefined;
  // www ↔ the bare name, and the subdomain ↔ the store's own domain once it works: one address per store (308, permanent)
  if (site && !site.isPrimary && site.primaryDomain && site.via !== 'token' && (!site.platform || site.platformSlug)) {
    permanentRedirect(`https://${site.primaryDomain}${h.get('x-sf-path') || '/'}`);
  }
  // the storefront served this domain: it works (DNS + certificate) — the dashboard shows it "active"
  if (site && !site.platform) after(() => markSeen(site.host, site.subdomain));
  // the store's language (2.134: he / en / ar — Hebrew and Arabic right-to-left); a domain of no store: Hebrew
  const lang = langOf(site?.store.lang);
  const full = site && site.live && isFullStore(site.store) ? { ...site, store: site.store } : null;
  return (
    // the boot script below may put the shopper's accessibility classes on <html> before React arrives (2.104)
    <html lang={lang} dir={dirOf(lang)} suppressHydrationWarning>
      <head>
        {/* 2.140.3: the pictures come from the storage's own address — its connection opened at once, not when the first picture
            (the hero, the page's largest) is found */}
        {site && STORAGE_ORIGIN && <link rel="preconnect" href={STORAGE_ORIGIN} />}
        {/* 2.136: a page in Arabic adds Rubik (its Arabic letters) after the theme's font — globals.css html:lang(ar) */}
        {site?.theme && <style nonce={nonce} dangerouslySetInnerHTML={{ __html: themeCss(site.theme) + (lang === 'ar' ? arabicFontCss(site.theme.font) : '') }} />}
        {full && a11yMenuOn(full) && <script nonce={nonce} dangerouslySetInnerHTML={{ __html: A11Y_BOOT }} />}
      </head>
      {/* 2.63: the design choices as classes (every one from a fixed list — lib/variants.ts). 2.136 (review): "multi-lang" only
          on a site with more than one language (globals.css — a single-language site's body exactly as before) */}
      <body className={site?.theme ? [themeClasses(site.theme), full && full.languages.length > 1 ? 'multi-lang' : ''].filter(Boolean).join(' ') : undefined}>
        {/* 2.134: the browser's components read their words in this language (lib/i18n/client.tsx — useT) */}
        <I18nProvider lang={lang} prefix={site?.prefix || undefined}>
          {!site ? (
            <main id="main" className="bare">{children}</main>
          ) : full ? (
            // 2.132: the path — the WhatsApp bar is not shown on the cart and the payment
            // 2.136: the path without the language's prefix too — the language switcher's links (x-sf-lpath)
            <StoreChrome site={full} path={(h.get('x-sf-lpath') || h.get('x-sf-path') || '/').split('?')[0]} here={h.get('x-sf-lpath') || h.get('x-sf-path') || '/'}
              bot={isBot(h.get('user-agent'))}>{children}</StoreChrome>
          ) : (
            <ComingSoon name={site.store.name} logo={site.store.logo_url} password={site.passwordPage} lang={lang} />
          )}
        </I18nProvider>
      </body>
    </html>
  );
}
