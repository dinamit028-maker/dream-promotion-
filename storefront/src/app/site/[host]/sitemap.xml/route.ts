import { shared } from '@/lib/shared-cache';
import { getSite, hostOf } from '@/lib/site';
import { A11Y_STATEMENT_DATES } from '@/lib/a11y-statement';
import { langOf } from '@/lib/i18n/langs';

/** every address of a store on the air, with its last change — the address Search Console gets once */
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const day = (iso: string) => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : '');

export async function GET(_req: Request, { params }: { params: Promise<{ host: string }> }) {
  const site = await getSite(hostOf((await params).host));
  const map = site && site.via === 'public' && !site.locked && !site.platform && site.isPrimary ? await shared.sitemap(site.storeId) : null;
  if (!site || !map) return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  const o = site.origin;
  const urls: [string, string][] = [
    [`${o}/`, day(map.store)],
    [`${o}/collections/all`, ''],
    ...map.collections.map((c) => [`${o}/collections/${encodeURIComponent(c.slug)}`, day(c.updated_at)] as [string, string]),
    ...map.products.map((p) => [`${o}/products/${encodeURIComponent(p.slug)}`, day(p.updated_at)] as [string, string]),
    ...map.pages.map((g) => [g.kind === 'policy' ? `${o}/policies/${g.policy}` : `${o}/pages/${encodeURIComponent(g.slug)}`, day(g.updated_at)] as [string, string]),
    // 2.104: every site has an accessibility statement — the automatic one until the business publishes its own
    ...(map.pages.some((g) => g.kind === 'policy' && g.policy === 'accessibility') ? [] : [[`${o}/policies/accessibility`, A11Y_STATEMENT_DATES[langOf((site.store as { lang?: string }).lang)]] as [string, string]]),
  ];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${
    urls.map(([loc, mod]) => `  <url><loc>${esc(loc)}</loc>${mod ? `<lastmod>${mod}</lastmod>` : ''}</url>`).join('\n')}\n</urlset>\n`;
  return new Response(xml, { headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=300' } });
}
