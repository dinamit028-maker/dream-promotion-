import type { Metadata } from 'next';
import { Filters, Results } from '@/components/listing';
import { data } from '@/lib/data';
import { parseQuery } from '@/lib/query';
import { getSite, hostOf, liveSite } from '@/lib/site';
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
  const l = await data.products(site.storeId, q, site.preview);
  const lang = langOf(site.store.lang);
  const t = getT(lang).catalog;
  return (
    <div className="wrap">
      <header className="page-head">
        <h1 className="page-title">{q.q ? <>{t.searchFor} <bdi>{q.q}</bdi></> : t.searchTitle}</h1>
      </header>
      {l && (
        <>
          <Filters list={l} query={q} sp={sp} path="/search" sorts={['newest', 'price_asc', 'price_desc', 'name']} showSearch lang={lang} />
          {q.q || Object.keys(sp).length ? <Results list={l} currency={site.store.currency} page={page} path="/search" sp={sp} lang={lang} /> : <p className="empty">{t.searchEmpty}</p>}
        </>
      )}
    </div>
  );
}
