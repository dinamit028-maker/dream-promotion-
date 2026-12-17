import { shared } from '@/lib/shared-cache';
import { getSite, hostOf } from '@/lib/site';
import { A11Y_STATEMENT_DATES } from '@/lib/a11y-statement';
import { langOf } from '@/lib/i18n/langs';
import { sitemapXml, type SitemapUrl } from '@/lib/sitemap';

/** every address of a store on the air, with its last change — the address Search Console gets once */
const day = (iso: string) => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : '');

export async function GET(_req: Request, { params }: { params: Promise<{ host: string }> }) {
  const site = await getSite(hostOf((await params).host));
  const map = site && site.via === 'public' && !site.locked && !site.platform && site.isPrimary ? await shared.sitemap(site.storeId) : null;
  if (!site || !map) return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  // 2.136: each address in the languages it has (the home page, "all the products" and the automatic statement — every one);
  // a single-language store: exactly the XML of before
  const urls: SitemapUrl[] = [
    { path: '/', mod: day(map.store), all: true },
    { path: '/collections/all', mod: '', all: true },
    ...map.collections.map((c) => ({ path: `/collections/${encodeURIComponent(c.slug)}`, mod: day(c.updated_at), langs: c.langs })),
    ...map.products.map((p) => ({ path: `/products/${encodeURIComponent(p.slug)}`, mod: day(p.updated_at), langs: p.langs })),
    ...map.pages.map((g) => ({ path: g.kind === 'policy' ? `/policies/${g.policy}` : `/pages/${encodeURIComponent(g.slug)}`, mod: day(g.updated_at), langs: g.langs })),
    // 2.104: every site has an accessibility statement — the automatic one until the business publishes its own
    ...(map.pages.some((g) => g.kind === 'policy' && g.policy === 'accessibility') ? [] : [{ path: '/policies/accessibility', mod: A11Y_STATEMENT_DATES[langOf((site.store as { lang?: string }).lang)], all: true }]),
  ];
  return new Response(sitemapXml(site.origin, urls, site.defaultLang, site.languages), { headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=300' } });
}
