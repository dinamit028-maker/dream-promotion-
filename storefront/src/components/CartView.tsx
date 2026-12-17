'use client';
import { useEffect, useState } from 'react';
import { money } from '@/lib/format';
import type { Cart, CartLine } from '@/lib/types';
import { langAttrs, type Lang } from '@/lib/i18n/langs';
import { useHref, useLang, useT } from '@/lib/i18n/client';
import { cartCouponText, cartText } from '@/lib/shop-messages';
import { announceCount, netMessage, postJson } from './cart-client';
import { lineName, type ItemNames } from '@/lib/i18n/item-names';

/**
 * the cart: change a quantity, remove a line, a coupon; the sums are always the ones the store's server returned. 2.135: in the
 * page's language — the server's refusals by their code (lib/shop-messages.ts). 2.136 (review): `nameLang` — the products'
 * names are in the store's own language on a page in another one (their lang / dir). 2.139: `names` — the translated names in
 * the page's language (by item id; a line has no other item to become); only a name that is not translated keeps the marking
 */
export function CartView({ initial, nameLang, names = {} }: { initial: Cart; nameLang?: Lang; names?: ItemNames }) {
  const all = useT();
  const t = all.cart;
  const lang = useLang();
  const to = useHref();
  const [cart, setCart] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [code, setCode] = useState(initial.coupon?.code ?? '');
  const cur = cart.currency;
  const price = (n: number) => money(n, cur, lang);
  useEffect(() => { announceCount(initial.count); }, [initial.count]);

  async function send(body: Record<string, unknown>) {
    setBusy(true); setMsg('');
    const r = await postJson('/api/cart', body);
    setBusy(false);
    if (r.cart) { setCart(r.cart); announceCount(r.cart.count); }
    if (!r.ok) setMsg(netMessage(r.error, all.net) ?? ((body.action === 'coupon' ? cartCouponText(all, r) : cartText(all, r)) || all.net.error));
    return r;
  }
  const setQty = (l: CartLine, qty: number) => send({ action: 'set', item: l.item, variant: l.variant, qty });

  const lines = cart.lines;
  if (!lines.length) {
    return (
      <div className="empty-cart">
        <p>{t.empty}</p>
        <a href={to('/collections/all')} className="btn btn-primary">{t.toAll}</a>
      </div>
    );
  }
  const couponErr = cart.coupon?.error === 'min_subtotal' ? t.couponFrom(price(cart.coupon.min ?? 0)) : cart.coupon?.error ? all.coupon.errors[cart.coupon.error] : '';
  const delivery = cart.shipping.delivery;
  return (
    <div className="cart-grid">
      <ul className="cart-lines" role="list" aria-busy={busy}>
        {lines.map((l) => { const n = lineName(names, l.item, l.name); return (
          <li key={`${l.item}:${l.variant ?? ''}`} className={`cart-line${l.problem ? ' cart-line-bad' : ''}`}>
            <a href={to(`/products/${encodeURIComponent(l.slug)}`)} className="cart-thumb" tabIndex={-1} aria-hidden="true">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {l.image?.url ? <img src={l.image.sizes?.['400'] || l.image.url} alt="" width={72} height={90} loading="lazy" /> : <span className="cart-noimg" />}
            </a>
            <div className="cart-info">
              <a href={to(`/products/${encodeURIComponent(l.slug)}`)} className="cart-name" {...langAttrs(n.own ? nameLang : undefined)}>{n.name}</a>
              {l.variant_label && <span className="muted" {...langAttrs(nameLang)}>{l.variant_label}</span>}
              <span><bdi>{price(l.price)}</bdi></span>
              {l.problem && <span className="note note-bad">{t.problem[l.problem]}{l.problem === 'short' && l.available != null ? t.shortLeft(l.available) : ''}</span>}
            </div>
            <div className="cart-qty">
              <div className="stepper" role="group" aria-label={t.qtyOf(n.name)}>
                <button type="button" onClick={() => setQty(l, l.qty - 1)} disabled={busy} aria-label={t.less}>−</button>
                <output aria-live="polite">{l.qty}</output>
                <button type="button" onClick={() => setQty(l, l.qty + 1)} disabled={busy || l.qty >= l.max || Boolean(l.problem)} aria-label={t.more}>+</button>
              </div>
              <button type="button" className="link-button" onClick={() => setQty(l, 0)} disabled={busy}>{t.remove}</button>
              {l.line_total != null && <bdi className="cart-line-total">{price(l.line_total)}</bdi>}
            </div>
          </li>
        ); })}
      </ul>
      <aside className="cart-summary" aria-labelledby="sum-t">
        <h2 id="sum-t" className="summary-title">{t.summary}</h2>
        <form className="coupon" onSubmit={(e) => { e.preventDefault(); void send({ action: 'coupon', code }); }}>
          <label htmlFor="coupon">{t.couponLabel}</label>
          <div className="coupon-row">
            <input id="coupon" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} autoComplete="off" maxLength={30} dir="ltr" />
            <button type="submit" className="btn btn-ghost" disabled={busy}>{t.apply}</button>
          </div>
          {cart.coupon?.code && !cart.coupon.error && (
            <p className="note note-ok">{t.couponApplied(cart.coupon.code)} · <button type="button" className="link-button" onClick={() => { setCode(''); void send({ action: 'coupon', code: '' }); }}>{t.remove}</button></p>
          )}
          {couponErr && <p className="note note-bad">{couponErr}</p>}
        </form>
        <dl className="sums">
          <div><dt>{t.subtotal}</dt><dd><bdi>{price(cart.subtotal)}</bdi></dd></div>
          {cart.discount > 0 && <div><dt>{t.discount}</dt><dd><bdi>−{price(cart.discount)}</bdi></dd></div>}
          {delivery && <div><dt>{t.shipping}</dt><dd>{delivery.price > 0 ? <bdi>{price(delivery.price)}</bdi> : t.free}</dd></div>}
          {cart.shipping.pickup && <div><dt>{t.pickup}</dt><dd>{t.free}</dd></div>}
        </dl>
        {delivery?.free_over != null && delivery.price > 0 && (
          <p className="muted small">{t.freeOver} <bdi>{price(delivery.free_over)}</bdi></p>
        )}
        <p role="status" aria-live="polite" className={msg ? 'note note-bad' : 'sr-only'}>{msg}</p>
        {cart.test && <p className="note note-test">{t.test}</p>}
        {cart.can_checkout
          ? <a href={to('/checkout')} className="btn btn-primary btn-wide">{t.toCheckout}</a>
          : <button type="button" className="btn btn-primary btn-wide" disabled aria-disabled="true">{cart.problems ? t.fixLines : t.cannotPay}</button>}
      </aside>
    </div>
  );
}
