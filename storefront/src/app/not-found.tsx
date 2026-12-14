import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { getSite } from '@/lib/site';

/** the tab's title of a 404 (Next takes a 404's metadata from here, not from the page that was not found); never indexed */
const NOT_FOUND_TITLE = 'העמוד לא נמצא';
export const metadata: Metadata = { title: NOT_FOUND_TITLE, robots: { index: false, follow: true } };

/** 404 — inside the store's header and footer when the store is known; a neutral page (no platform name) when it is not */
export default async function NotFound() {
  const site = await getSite((await headers()).get('x-sf-host') ?? '').catch(() => null);
  return (
    // data-sf-404: the WhatsApp bar names the store here, not "העמוד לא נמצא" (StickyCta)
    <div className="wrap not-found" data-sf-404="">
      <h1 className="page-title">{NOT_FOUND_TITLE}</h1>
      <p className="muted">ייתכן שהכתובת השתנתה או שהדף הוסר.</p>
      <p className="actions">
        <a href="/" className="btn btn-ghost">לדף הבית</a>
        {/* the store's catalog — only on a store that is open (a domain of no store has no catalog) */}
        {site?.live && <a href="/collections" className="btn btn-ghost">לקטלוג</a>}
      </p>
    </div>
  );
}
