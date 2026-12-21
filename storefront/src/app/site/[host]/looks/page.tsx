import type { Metadata } from 'next';
import { LookCarousel, type LookProduct } from '@/components/LookCarousel';
import { data } from '@/lib/data';
import { cleanLooks, isAudience, localizeLook, lookTab, AUDIENCES } from '@/lib/looks';
import { og, pageTitle } from '@/lib/seo';
import { getSite, hostOf, liveSite } from '@/lib/site';
import { isFullStore, type Product } from '@/lib/types';
import { getT } from '@/lib/i18n/t';
import { langOf } from '@/lib/i18n/langs';
import { alternatesFor, href } from '@/lib/i18n/paths';
import { glossOf, localizeProduct } from '@/lib/i18n/content';

type SP = Record<string, string | string[] | undefined>;
type Props = { params: Promise<{ host: string }>; searchParams: Promise<SP> };

const audienceOf = (sp: SP) => { const a = Array.isArray(sp.a) ? sp.a[0] : sp.a; return isAudience(a) ? a : null; };
/** at most this many products are read for one page of looks (each one a sf_product — the live price and stock) */
const MAX_PRODUCTS = 40;

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const site = await getSite(hostOf((await params).host)).catch(() => null);
  if (!site?.live || !isFullStore(site.store)) return {};
  const t = getT(site.store.lang).catalog;
  const a = audienceOf(await searchParams);
  const title = a ? `${t.looksTitle} · ${t.looksAudience[a]}` : t.looksTitle;
  return {
    title: pageTitle(title, site.store.name),
    description: t.looksIntro,
    alternates: alternatesFor(site, '/looks'),
    openGraph: og(site, { url: '/looks', title }),
    // a tab is the same page filtered: only the page with no filter is indexed (its links are followed)
    ...(a ? { robots: { index: false, follow: true } } : {}),
  };
}

export default async function LooksPage({ params, searchParams }: Props) {
  const site = await liveSite((await params).host);
  const audience = audienceOf(await searchParams);
  const lang = langOf(site.store.lang);
  const t = getT(lang).catalog;
  const [mine, every] = await Promise.all([data.looks(site.storeId, audience, site.preview), audience ? data.looks(site.storeId, null, site.preview).catch(() => undefined) : null]);
  const all = cleanLooks(mine).map((l) => localizeLook(l, site.lang, site.defaultLang));

  // the products of these looks, each read once — its own price, variants and stock (never a look's copy of them).
  // whole looks only, in their order, up to MAX_PRODUCTS products: never a look cut short (review 2.145)
  const picked = new Set<string>();
  const looks: typeof all = [];
  for (const l of all) {
    const add = l.items.map((i) => i.slug).filter((s) => !picked.has(s));
    if (picked.size + add.length > MAX_PRODUCTS) continue; // a look that does not fit is skipped, a smaller one after it may still fit
    add.forEach((s) => picked.add(s));
    looks.push(l);
  }
  const slugs = [...picked];
  const gloss = glossOf(site.store, site.lang, site.defaultLang);
  const read = await Promise.all(slugs.map((s) => data.product(site.storeId, s, site.preview).catch(() => null)));
  const products: Record<string, LookProduct> = {};
  for (const raw of read) {
    if (!raw) continue;
    const p: Product = localizeProduct(raw, site.lang, site.defaultLang, gloss).product;
    products[p.id] = {
      id: p.id, slug: p.slug, name: p.name, price: p.price, compare_at: p.compare_at, in_stock: p.in_stock, stock: p.stock,
      options: p.options, variants: p.variants, can_buy: p.can_buy,
      pics: p.images.slice(0, 8).map((i) => ({ id: i.id ?? null, url: i.sizes?.['400'] || i.sizes?.['800'] || i.url })),
    };
  }
  // a look whose products are all gone from the site is not shown
  const shown = looks.filter((l) => l.items.some((i) => products[i.item_id]));
  const tabs = [null, ...AUDIENCES.filter(lookTab(audience, every === null ? mine : every))];

  return (
    <div className="wrap looks-page">
      <header className="page-head">
        <h1 className="page-title">{t.looksTitle}</h1>
        <p className="page-sub">{t.looksIntro}</p>
      </header>
      <nav className="looks-tabs" aria-label={t.looksTabs}>
        {tabs.map((a) => (
          <a key={a ?? 'all'} className={`looks-tab${a === audience ? ' looks-tab-on' : ''}`} aria-current={a === audience ? 'page' : undefined}
            href={href(site, a ? `/looks?a=${a}` : '/looks')}>{t.looksAudience[a ?? 'all']}</a>
        ))}
      </nav>
      {shown.length
        ? <LookCarousel looks={shown} products={products} currency={site.store.currency} />
        : <p className="empty">{t.looksEmpty}</p>}
    </div>
  );
}
