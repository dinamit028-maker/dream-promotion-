import type { Metadata } from 'next';
import { Filters, Results } from '@/components/listing';
import { data } from '@/lib/data';
import { parseQuery } from '@/lib/query';
import { getSite, hostOf, liveSite } from '@/lib/site';
import { href } from '@/lib/i18n/paths';
import { glossOf, localizeList } from '@/lib/i18n/content';
import { getT } from '@/lib/i18n/t';
import { langOf } from '@/lib/i18n/langs';

type SP = Record<string, string | string[] | undefined>;
type Props = { params: Promise<{ host: string }>; searchParams: Promise<SP> };

// a page of results is never indexed (its links are followed)
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const site = await getSite(hostOf((await params).host)).catch(() => null);
  return { title: getT(site?.store.lang).catalog.searchTitle, robots: { index: false, follow: true } };
}

export default async function SearchPage({ params, searchParams }: Props) {
  const site = await liveSite((await params).host);
  const sp = await searchParams;
  const { page, ...q } = parseQuery(sp);
  const raw = await data.products(site.storeId, q, site.preview);
  // 2.136: the cards in the page's language, the links of the page's language
  const l = raw && localizeList(raw, site.lang, site.defaultLang);
  const path = href(site, '/search');
  const lang = langOf(site.store.lang);
  const t = getT(lang).catalog;
  return (
    <div className="wrap">
      <header className="page-head">
        <h1 className="page-title">{q.q ? <>{t.searchFor} <bdi>{q.q}</bdi></> : t.searchTitle}</h1>
      </header>
      {l && (
        <>
          <Filters list={l} query={q} sp={sp} path={path} sorts={['newest', 'price_asc', 'price_desc', 'name']} showSearch lang={lang} gloss={glossOf(site.store, site.lang, site.defaultLang)} />
          {q.q || Object.keys(sp).length ? <Results list={l} currency={site.store.currency} page={page} path={path} sp={sp} lang={lang} prefix={site.prefix} /> : <p className="empty">{t.searchEmpty}</p>}
        </>
      )}
    </div>
  );
}
