/**
 * The sitemap's XML (app/site/[host]/sitemap.xml). 2.136: a site in more than one language — every address once per language
 * it has, each with all of them as <xhtml:link rel="alternate" hreflang> and x-default (the store's own language); an address
 * with no translation is listed in the store's own language only. A single-language store: exactly the XML of before. Pure
 * (tests/unit/sitemap.test.ts).
 */
import { sitemapLangs } from './i18n/content';
import { BCP47, type Lang } from './i18n/langs';
import { withPrefix, prefixOf } from './i18n/paths';

/** an address of the store (unprefixed), its last change ('' — none), and its languages (all: every one of the site) */
export interface SitemapUrl { path: string; mod: string; langs?: string[]; all?: boolean }

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export function sitemapXml(origin: string, urls: SitemapUrl[], own: Lang, languages: readonly Lang[]): string {
  const multi = languages.length > 1;
  const lines: string[] = [];
  for (const u of urls) {
    const mod = u.mod ? `<lastmod>${u.mod}</lastmod>` : '';
    if (!multi) { lines.push(`  <url><loc>${esc(`${origin}${u.path}`)}</loc>${mod}</url>`); continue; }
    const langs = u.all ? [...languages] : sitemapLangs(u.langs, own, languages);
    const at = (l: Lang) => `${origin}${withPrefix(prefixOf(l, own), u.path)}`;
    const alt = langs.length > 1
      ? langs.map((l) => `<xhtml:link rel="alternate" hreflang="${BCP47[l]}" href="${esc(at(l))}"/>`).join('')
        + `<xhtml:link rel="alternate" hreflang="x-default" href="${esc(at(own))}"/>`
      : '';
    for (const l of langs) lines.push(`  <url><loc>${esc(at(l))}</loc>${mod}${alt}</url>`);
  }
  const ns = multi ? ' xmlns:xhtml="http://www.w3.org/1999/xhtml"' : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${ns}>\n${lines.join('\n')}\n</urlset>\n`;
}
