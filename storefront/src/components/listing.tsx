import { pageHref, PAGE_SIZE } from '@/lib/query';
import { getT } from '@/lib/i18n/t';
import { langAttrs, type Lang } from '@/lib/i18n/langs';
import type { ProductList, ProductQuery, Sort } from '@/lib/types';
import { ProductGrid } from './ui';

type Params = Record<string, string | string[] | undefined>;
const has = (sp: Params, k: string, v: string) => (Array.isArray(sp[k]) ? (sp[k] as string[]).includes(v) : sp[k] === v);

/** filters and sort: a plain form (GET) — it works without JavaScript, and the address keeps the choice */
/** 2.136: gloss — the store's glossary in the page's language: the words shown of an option's name and values (the values sent
 *  stay the store's own, as the database filters by them) */
export function Filters({ list, query, sp, path, sorts, showSearch = false, lang = 'he', gloss = (w: string) => w }: {
  list: ProductList; query: ProductQuery; sp: Params; path: string; sorts: Sort[]; showSearch?: boolean; lang?: Lang; gloss?: (w: string) => string;
}) {
  const t = getT(lang).catalog;
  const optionNames = Object.keys(list.facets.options);
  const active = Object.keys(query.options ?? {}).length + (query.in_stock ? 1 : 0) + (query.min_price != null ? 1 : 0) + (query.max_price != null ? 1 : 0);
  return (
    <form method="get" action={path} className="filters" role="search" aria-label={t.filters}>
      {showSearch && (
        <div className="search-row">
          <label htmlFor="q" className="sr-only">{t.search}</label>
          <input id="q" name="q" type="search" defaultValue={query.q ?? ''} placeholder={t.searchPlaceholder} maxLength={80} autoComplete="off" />
          <button type="submit" className="btn btn-primary">{t.search}</button>
        </div>
      )}
      <details className="filter-panel" open={active > 0}>
        <summary>{t.filters}{active > 0 ? ` (${active})` : ''}</summary>
        <div className="filter-body">
          <div className="filter-group">
            <label htmlFor="sort">{t.sort}</label>
            <select id="sort" name="sort" defaultValue={query.sort ?? list.sort}>
              {sorts.map((s) => <option key={s} value={s}>{t.sorts[s]}</option>)}
            </select>
          </div>
          {optionNames.map((name) => (
            <fieldset key={name} className="filter-group">
              <legend>{gloss(name)}</legend>
              <div className="checks">
                {list.facets.options[name].map((v) => (
                  <label key={v} className="check">
                    <input type="checkbox" name={`o.${name}`} value={v} defaultChecked={has(sp, `o.${name}`, v)} /> {gloss(v)}
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
          {list.facets.price.min != null && list.facets.price.max != null && list.facets.price.max > list.facets.price.min && (
            <fieldset className="filter-group">
              <legend>{t.priceRange}</legend>
              <div className="price-range">
                <label>{t.priceFrom}<input name="min" type="number" inputMode="decimal" min={0} step="any" defaultValue={query.min_price ?? ''} placeholder={String(Math.floor(list.facets.price.min))} /></label>
                <label>{t.priceTo}<input name="max" type="number" inputMode="decimal" min={0} step="any" defaultValue={query.max_price ?? ''} placeholder={String(Math.ceil(list.facets.price.max))} /></label>
              </div>
            </fieldset>
          )}
          <label className="check"><input type="checkbox" name="stock" value="1" defaultChecked={query.in_stock} /> {t.inStockOnly}</label>
          <div className="filter-actions">
            {!showSearch && query.q && <input type="hidden" name="q" value={query.q} />}
            <button type="submit" className="btn btn-primary">{t.show}</button>
            {active > 0 && <a href={query.q ? `${path}?q=${encodeURIComponent(query.q)}` : path} className="btn btn-ghost">{t.clear}</a>}
          </div>
        </div>
      </details>
    </form>
  );
}

export function Pagination({ total, page, path, sp, lang = 'he' }: { total: number; page: number; path: string; sp: Params; lang?: Lang }) {
  const pages = Math.ceil(total / PAGE_SIZE);
  if (pages <= 1) return null;
  const t = getT(lang).catalog;
  return (
    <nav className="pager" aria-label={t.pages}>
      {page > 1 ? <a href={pageHref(path, sp, page - 1)} rel="prev">{t.prev}</a> : <span aria-hidden="true" />}
      <span>{t.pageOf(page, pages)}</span>
      {page < pages ? <a href={pageHref(path, sp, page + 1)} rel="next">{t.next}</a> : <span aria-hidden="true" />}
    </nav>
  );
}

export function Results({ list, currency, page, path, sp, lang = 'he', prefix = '' }: { list: ProductList; currency: string; page: number; path: string; sp: Params; lang?: Lang; prefix?: string }) {
  const t = getT(lang).catalog;
  return (
    <>
      <p className="count" aria-live="polite">{t.count(list.total)}</p>
      {list.items.length ? <ProductGrid items={list.items} currency={currency} eagerFirst={2} lang={lang} prefix={prefix} /> : <p className="empty">{t.empty}</p>}
      <Pagination total={list.total} page={page} path={path} sp={sp} lang={lang} />
    </>
  );
}

/**
 * 2.142: the store's categories as a row of links above the filters — every published collection with products, and "all the
 * products" first; the page's own is marked. Shown only when there are at least two. Plain links (no JavaScript), each in the
 * page's language; a collection's name not translated keeps its own language (lang attribute).
 */
export function CollectionNav({ items, current, hrefOf, lang = 'he' }: {
  items: { slug: string; title: string; lang?: Lang }[]; current: string; hrefOf: (path: string) => string; lang?: Lang;
}) {
  if (items.length < 2) return null;
  const t = getT(lang).catalog;
  const all = [{ slug: 'all', title: t.allProducts, lang: undefined as Lang | undefined }, ...items];
  return (
    <nav className="cat-nav" aria-label={t.categories}>
      <ul className="cat-nav-list">
        {all.map((c) => {
          const on = c.slug === current;
          return (
            <li key={c.slug}>
              <a className={`chip${on ? ' chip-on' : ''}`} href={hrefOf(`/collections/${encodeURIComponent(c.slug)}`)} aria-current={on ? 'page' : undefined} {...langAttrs(c.lang)}>{c.title}</a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
