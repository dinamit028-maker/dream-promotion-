import { money } from '@/lib/format';
import type { OrderView } from '@/lib/types';
import { getT } from '@/lib/i18n/t';
import { langAttrs, type Lang } from '@/lib/i18n/langs';

/** an order's lines and sums — the "back from paying" page and the customer's order page (2.135: in the store's language).
 *  2.136 (review): `nameLang` — the products' names in the store's own language on a page in another one. 2.139: a line's
 *  shopper_name (sf_order_view, migration 20261217008000) on a page in the order's own language — shown as it is; only a name
 *  that falls back (and a variant's label) is marked with the store's language. Before the migration: no key, as before */
export function OrderSummary({ order, lang = 'he', nameLang }: { order: OrderView; lang?: Lang; nameLang?: Lang }) {
  const all = getT(lang);
  const t = all.orders, c = all.client.cart;
  const price = (n: number) => money(n, order.currency, lang);
  // a page in the store's own language: the words as before (no element of their own)
  const own = (words: string) => (nameLang ? <span {...langAttrs(nameLang)}>{words}</span> : words);
  return (
    <section aria-labelledby="ol-t" className="order-lines">
      <h2 id="ol-t" className="summary-title">{t.orderNo(order.number)}</h2>
      <ul role="list">
        {order.lines.map((l, i) => (
          <li key={i}><span>{l.qty} × {shopperName(order, l, lang, nameLang)
            ? <>{shopperName(order, l, lang, nameLang)}{l.variant ? <> — {own(l.variant)}</> : null}</>
            : own(`${l.name}${l.variant ? ` — ${l.variant}` : ''}`)}</span><bdi>{price(l.total)}</bdi></li>
        ))}
      </ul>
      <dl className="sums">
        {order.discount > 0 && <div><dt>{c.discount}{order.coupon ? ` (${order.coupon})` : ''}</dt><dd><bdi>−{price(order.discount)}</bdi></dd></div>}
        <div><dt>{order.method === 'delivery' ? c.shipping : c.pickup}</dt><dd>{order.shipping > 0 ? <bdi>{price(order.shipping)}</bdi> : c.free}</dd></div>
        <div className="sum-total"><dt>{t.total}</dt><dd><bdi>{price(order.total)}</bdi></dd></div>
        {(order.refunded ?? 0) > 0 && <div><dt>{t.refunded}</dt><dd><bdi>−{price(order.refunded ?? 0)}</bdi></dd></div>}
      </dl>
    </section>
  );
}

/** 2.139: the line's name in the page's language — only on a page in another language than the store's, and only when the order
 *  was bought in this very language (a name in English is never shown on /ar); '' = the stored name (marked) */
export function shopperName(order: Pick<OrderView, 'lang'>, l: { shopper_name?: string }, lang: Lang, nameLang: Lang | undefined): string {
  const n = typeof l.shopper_name === 'string' ? l.shopper_name.trim() : '';
  return nameLang && n && order.lang === lang ? n : '';
}
