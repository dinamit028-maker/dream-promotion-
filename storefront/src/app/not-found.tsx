import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { getSite } from '@/lib/site';
import { getT } from '@/lib/i18n/t';
import { href } from '@/lib/i18n/paths';

const siteOf = async () => getSite((await headers()).get('x-sf-host') ?? '').catch(() => null);

/** the tab's title of a 404 (Next takes a 404's metadata from here, not from the page that was not found); never indexed —
 *  in the store's language (2.134) */
export async function generateMetadata(): Promise<Metadata> {
  const site = await siteOf();
  return { title: getT(site?.store.lang).shell.notFoundTitle, robots: { index: false, follow: true } };
}

/** 404 — inside the store's header and footer when the store is known; a neutral page (no platform name) when it is not */
export default async function NotFound() {
  const site = await siteOf();
  const t = getT(site?.store.lang).shell;
  return (
    // data-sf-404: the WhatsApp bar names the store here, not the page's title (StickyCta)
    <div className="wrap not-found" data-sf-404="">
      <h1 className="page-title">{t.notFoundTitle}</h1>
      <p className="muted">{t.notFoundText}</p>
      <p className="actions">
        <a href={site ? href(site, '/') : '/'} className="btn btn-ghost">{t.toHome}</a>
        {/* the store's catalog — only on a store that is open (a domain of no store has no catalog) */}
        {site?.live && <a href={href(site, '/collections')} className="btn btn-ghost">{t.toCatalog}</a>}
      </p>
    </div>
  );
}
