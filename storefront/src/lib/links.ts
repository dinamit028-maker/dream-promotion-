/**
 * A button of a home-page section that leads to a page of the store which shoppers cannot open (a page not published yet —
 * a kit's "איך מזמינים" → /pages/how-to-order before the business wrote it, a policy not published, a collection not on the
 * site) is not shown, as the menus already do (sf_menu_visible). Only what the storefront already reads: the published pages
 * of sf_sitemap, and the store's policies and collections of sf_store. The owner's preview shows every button. Pure, no import
 * of the server (tests/unit/content.test.ts).
 */
import type { Sitemap, Store } from './types';

/** what a shopper can open; pages null = not known (the sitemap is only for a store on the air) — then a page link stays */
export interface Published { pages: Set<string> | null; policies: Set<string>; collections: Set<string> }

const slugOf = (s: string) => { try { return decodeURIComponent(s).normalize('NFC'); } catch { return s; } };

export function publishedOf(store: Pick<Store, 'policies' | 'collections'>, sitemap: Pick<Sitemap, 'pages'> | null): Published {
  return {
    pages: sitemap ? new Set(sitemap.pages.filter((g) => g.kind === 'page').map((g) => slugOf(g.slug))) : null,
    // the accessibility statement is on every site (the business's, else the automatic one — 2.104)
    policies: new Set(['accessibility', ...store.policies.map((p) => p.policy)]),
    collections: new Set(['all', ...store.collections.map((c) => slugOf(c.slug))]),
  };
}

/** a link of a section a shopper can follow: null published (a preview) = every link */
export function linkOpen(href: string, published: Published | null): boolean {
  if (!published) return true;
  const path = href.replace(/[?#].*$/, '');
  let m = path.match(/^\/pages\/([^/]+)\/?$/);
  if (m) return published.pages === null || published.pages.has(slugOf(m[1]));
  m = path.match(/^\/policies\/([a-z]+)\/?$/);
  if (m) return published.policies.has(m[1]);
  m = path.match(/^\/collections\/([^/]+)\/?$/);
  if (m) return published.collections.has(slugOf(m[1]));
  return true;
}

/** 2.142: the store's privacy policy is published (a form shows a line that leads to it) */
export const hasPrivacy = (store: Pick<Store, 'policies'>): boolean => (store.policies ?? []).some((p) => p.policy === 'privacy');
