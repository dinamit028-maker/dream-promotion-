import { cache } from 'react';
import { editLink } from '@/lib/edit';
import type { Metadata } from 'next';
import { RichText, richCtx } from '@/components/RichText';
import { shared } from '@/lib/shared-cache';
import { excerpt } from '@/lib/format';
import { og, pageTitle } from '@/lib/seo';
import { fillTokens, hasUpdatedLine } from '@/lib/content';
import { getSite, hostOf, liveSite, movedOr404 } from '@/lib/site';
import { POLICY_KINDS, isFullStore, type PolicyKind, type StoreAny } from '@/lib/types';
import { policyTitle } from '@/components/chrome';
import { getT } from '@/lib/i18n/t';
import { formatDate } from '@/lib/i18n/format';
import { langOf } from '@/lib/i18n/langs';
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
const known = (k: string): k is PolicyKind => (POLICY_KINDS as readonly string[]).includes(k);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { host, kind } = await params;
  const site = await getSite(hostOf(host));
  if (!site?.live || !known(kind) || !isFullStore(site.store)) return {};
  const g = await policyOrAuto(site.store, site.storeId, kind, site.preview);
  if (!g) return {};
  const description = g.seo_description || excerpt(fillTokens(g.body, site.store)) || undefined;
  const title = g.seo_title || g.title;
  return { title: pageTitle(title, site.store.name), description, alternates: { canonical: `/policies/${kind}` }, openGraph: og(site, { url: `/policies/${kind}`, title, description }) };
}

export default async function PolicyPage({ params }: Props) {
  const { host, kind } = await params;
  const site = await liveSite(host);
  const g = known(kind) ? await policyOrAuto(site.store, site.storeId, kind, site.preview) : null;
  if (!g) return movedOr404(site, `/policies/${kind}`);
  // the business's details as tokens ({email}, {phone}…) — from the settings (lib/content.ts)
  const body = fillTokens(g.body, site.store);
  return (
    <div className="wrap content-page" {...editLink(Boolean(site.edit), `page:policy:${kind}`)}>
      <header className="page-head">
        <h1 className="page-title">{g.title}</h1>
        {/* a text that says when it was updated itself ("עודכן: …") — not a second date beside it */}
        {!hasUpdatedLine(body) && <p className="muted">{getT(site.store.lang).rich.updated} <time dateTime={g.updated_at}>{formatDate(g.updated_at, langOf(site.store.lang))}</time></p>}
      </header>
      <RichText text={body} ctx={await richCtx(site, body)} />
    </div>
  );
}
