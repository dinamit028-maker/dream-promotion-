import { cache } from 'react';
import { editLink } from '@/lib/edit';
import type { Metadata } from 'next';
import { RichText, richCtx } from '@/components/RichText';
import { shared } from '@/lib/shared-cache';
import { excerpt } from '@/lib/format';
import { headers } from 'next/headers';
import { JsonLd } from '@/components/ui';
import { breadcrumbsJsonLd, og, pageTitle } from '@/lib/seo';
import { fillTokens, hasUpdatedLine } from '@/lib/content';
import { getSite, hostOf, liveSite, movedOr404 } from '@/lib/site';
import { POLICY_KINDS, isFullStore, type Page, type PolicyKind, type StoreAny } from '@/lib/types';
import { policyTitle } from '@/components/chrome';
import { getT } from '@/lib/i18n/t';
import { formatDate } from '@/lib/i18n/format';
import { langAttrs, langOf, SUPPORTED, type Lang } from '@/lib/i18n/langs';
import { alternatesFor, href } from '@/lib/i18n/paths';
import { localizePage, pageLangs } from '@/lib/i18n/content';
import type { Site } from '@/lib/site';
import { A11Y_STATEMENT_DATES, a11yStatement } from '@/lib/a11y-statement';

/**
 * a policy of the store (returns, privacy, accessibility…) — the business's own text, written in the dashboard. 2.104: every
 * site has an accessibility statement — until the business publishes its own, the automatic one (lib/a11y-statement.ts).
 */
type Props = { params: Promise<{ host: string; kind: string }> };
const policy = cache((store: string, kind: string, preview: boolean) => shared.page(store, 'policy', kind, preview));
function automatic(store: StoreAny) {
  if (!isFullStore(store)) return null;
  const lang = langOf(store.lang);
  const body = a11yStatement({ name: store.name, ...store.contact, widget: store.a11y_widget !== false }, lang);
  return { title: policyTitle('accessibility', lang), body, seo_title: '', seo_description: '', updated_at: A11Y_STATEMENT_DATES[lang] };
}
const policyOrAuto = async (store: StoreAny, id: string, kind: PolicyKind, preview: boolean) =>
  (await policy(id, kind, preview)) ?? (kind === 'accessibility' ? automatic(store) : null);
/**
 * 2.136: the policy in the page's language — the business's translation when published there; else its own text (not indexed
 * here). The automatic accessibility statement is written in every language (langs: all of them).
 */
async function localPolicy(site: Site, kind: PolicyKind) {
  const raw = await policyOrAuto(site.store, site.storeId, kind, site.preview);
  if (!raw) return null;
  if (!('slug' in raw)) return { g: raw, translated: true, langs: [...SUPPORTED] as Lang[] };
  const own = raw as Page;
  const { page, translated } = localizePage(own, site.lang, site.defaultLang);
  return { g: page, translated, langs: pageLangs(own, site.defaultLang) };
}
const known = (k: string): k is PolicyKind => (POLICY_KINDS as readonly string[]).includes(k);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { host, kind } = await params;
  const site = await getSite(hostOf(host));
  if (!site?.live || !known(kind) || !isFullStore(site.store)) return {};
  const p = await localPolicy(site, kind);
  if (!p) return {};
  const { g, translated, langs } = p;
  const description = g.seo_description || excerpt(fillTokens(g.body, site.store)) || undefined;
  const title = g.seo_title || g.title;
  return { title: pageTitle(title, site.store.name), description, alternates: alternatesFor(site, `/policies/${kind}`, langs), openGraph: og(site, { url: `/policies/${kind}`, title, description, langs }),
    ...(translated ? {} : { robots: { index: false, follow: true } }) };
}

export default async function PolicyPage({ params }: Props) {
  const { host, kind } = await params;
  const site = await liveSite(host);
  const p = known(kind) ? await localPolicy(site, kind) : null;
  if (!p) return movedOr404(site, `/policies/${kind}`);
  const { g, translated } = p;
  const own = translated ? undefined : site.defaultLang;
  const T = getT(site.lang).shell.lang;
  // the business's details as tokens ({email}, {phone}…) — from the settings (lib/content.ts)
  const body = fillTokens(g.body, site.store);
  const title = <h1 className="page-title" {...langAttrs(own)}>{g.title}</h1>;
  const text = <RichText text={body} ctx={await richCtx(site, body)} />;
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  // 2.141: Home › the policy, for search engines — only where it is indexed (in its language)
  const crumbs = translated && <JsonLd data={breadcrumbsJsonLd(site.origin, [{ name: getT(site.lang).catalog.home, path: href(site, '/') }, { name: g.title, path: href(site, `/policies/${kind}`) }])} nonce={nonce} />;
  return (
    <div className="wrap content-page" {...editLink(Boolean(site.edit), `page:policy:${kind}`)}>
      {crumbs}
      {own && <p className="note lang-note">{T.notTranslated(T.names[site.defaultLang])}</p>}
      <header className="page-head">
        {title}
        {/* a text that says when it was updated itself ("עודכן: …", "Updated: …" — in the language it is written in) — not a
            second date beside it */}
        {!hasUpdatedLine(body, own ?? langOf(site.store.lang)) && <p className="muted">{getT(site.store.lang).rich.updated} <time dateTime={g.updated_at}>{formatDate(g.updated_at, langOf(site.store.lang))}</time></p>}
      </header>
      {own ? <div className="lang-fallback" {...langAttrs(own)}>{text}</div> : text}
    </div>
  );
}
