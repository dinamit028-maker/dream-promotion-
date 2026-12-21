'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { money, stockLabel } from '@/lib/format';
import { lookLines, lookSrcSet, lookTotal, repick, slotOf, startPick, valueExists, variantFor, wrap, type Look } from '@/lib/looks';
import type { Product } from '@/lib/types';
import { announceCount, netMessage, postJson } from './cart-client';
import { useHref, useLang, useT } from '@/lib/i18n/client';
import { cartText } from '@/lib/shop-messages';

/** the part of a product the panel needs (the page sends only this to the browser) */
export type LookProduct = Pick<Product, 'id' | 'slug' | 'name' | 'price' | 'compare_at' | 'in_stock' | 'stock' | 'options' | 'variants' | 'can_buy'> & {
  /** its pictures (the first few) — a variant's own picture shows when it is chosen */
  pics: { id: string | null; url: string }[];
};

const AUTOPLAY_MS = 6000;
const SWIPE_PX = 40;

/**
 * 2.145: Shop the Look — the selected look large in the middle, its neighbours smaller on both sides; arrows, swipe, the
 * keyboard (← / → by the page's direction, Home / End) and a dot per look. It moves by itself every few seconds until the
 * shopper touches it, with a pause button (WCAG 2.2.2); never for someone who asked for less motion. All the movement is CSS
 * (a class per slot — no style=, the CSP). Under it: the look's products — the product's own price, colors, sizes and stock,
 * one item to the cart or the whole look.
 */
export function LookCarousel({ looks, products, currency }: { looks: Look[]; products: Record<string, LookProduct>; currency: string }) {
  const t = useT().looks;
  const lang = useLang();
  const count = looks.length;
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [reduced, setReduced] = useState(true);
  const touched = useRef(false);
  const startX = useRef<number | null>(null);
  const rtl = useRef(true);
  const root = useRef<HTMLDivElement>(null);

  // autoplay starts only in the browser, and never with "reduce motion"
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const set = () => { setReduced(mq.matches); if (mq.matches) setPlaying(false); };
    rtl.current = getComputedStyle(root.current ?? document.documentElement).direction === 'rtl';
    setReduced(mq.matches);
    if (!mq.matches && count > 1) setPlaying(true);
    mq.addEventListener('change', set);
    return () => mq.removeEventListener('change', set);
  }, [count]);

  useEffect(() => {
    if (!playing || count < 2) return;
    const id = window.setInterval(() => setActive((a) => wrap(a + 1, count)), AUTOPLAY_MS);
    return () => window.clearInterval(id);
  }, [playing, count]);

  const go = useCallback((i: number, byUser = true) => {
    if (byUser && !touched.current) { touched.current = true; setPlaying(false); }
    setActive(wrap(i, count));
  }, [count]);

  const onKey = (e: React.KeyboardEvent) => {
    const fwd = rtl.current ? 'ArrowLeft' : 'ArrowRight', back = rtl.current ? 'ArrowRight' : 'ArrowLeft';
    if (e.key === fwd) { e.preventDefault(); go(active + 1); }
    else if (e.key === back) { e.preventDefault(); go(active - 1); }
    else if (e.key === 'Home') { e.preventDefault(); go(0); }
    else if (e.key === 'End') { e.preventDefault(); go(count - 1); }
  };
  const onDown = (e: React.PointerEvent) => { startX.current = e.clientX; };
  const onUp = (e: React.PointerEvent) => {
    if (startX.current == null) return;
    const dx = e.clientX - startX.current; startX.current = null;
    if (Math.abs(dx) < SWIPE_PX) return;
    // in a right-to-left page a swipe to the right brings the next look (the way the row reads)
    const next = rtl.current ? dx > 0 : dx < 0;
    go(active + (next ? 1 : -1));
  };

  if (!count) return null;
  const look = looks[active];

  return (
    <div className="looks" ref={root}>
      <section className="looks-stage" aria-roledescription="carousel" aria-label={t.region}
        onKeyDown={onKey} onPointerDown={onDown} onPointerUp={onUp} onPointerCancel={() => { startX.current = null; }}
        onMouseEnter={() => { if (playing) setPlaying(false); }} >
        <div className="looks-track" aria-live={playing ? 'off' : 'polite'}>
          {looks.map((l, i) => {
            const slot = slotOf(i, active, count);
            const on = i === active;
            return (
              <figure key={l.id} className={`look-card look-slot-${slot === 'far' ? 'far' : String(slot).replace('-', 'm')}${on ? ' look-on' : ''}`}
                role="group" aria-roledescription="slide" aria-label={t.lookOf(i + 1, count)} aria-hidden={on ? undefined : true}
                onClick={on ? undefined : () => go(i)}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={l.image} srcSet={lookSrcSet(l.sizes)} sizes="(max-width: 699px) 70vw, 34vw" alt={on ? (l.alt || l.title) : ''}
                  loading={Math.abs(Number(slot)) <= 1 ? 'eager' : 'lazy'} decoding="async" draggable={false} />
                {on && (l.title || l.caption) && (
                  <figcaption className="look-cap">
                    {l.title && <span className="look-title">{l.title}</span>}
                    {l.caption && <span className="look-caption">{l.caption}</span>}
                  </figcaption>
                )}
              </figure>
            );
          })}
        </div>
        {count > 1 && (
          <div className="looks-controls">
            <button type="button" className="looks-arrow looks-prev" onClick={() => go(active - 1)} aria-label={t.prev}><span aria-hidden="true">›</span></button>
            <div className="looks-dots">
              {looks.map((l, i) => (
                <button key={l.id} type="button" className={`looks-dot${i === active ? ' looks-dot-on' : ''}`} aria-label={t.pick(i + 1)}
                  aria-current={i === active ? 'true' : undefined} onClick={() => go(i)} />
              ))}
            </div>
            <button type="button" className="looks-arrow looks-next" onClick={() => go(active + 1)} aria-label={t.next}><span aria-hidden="true">‹</span></button>
            {!reduced && (
              <button type="button" className="looks-play" onClick={() => { touched.current = true; setPlaying((p) => !p); }} aria-label={playing ? t.pause : t.play}>
                <span aria-hidden="true">{playing ? '❚❚' : '▶'}</span>
              </button>
            )}
          </div>
        )}
      </section>
      <LookPanel key={look.id} look={look} products={products} currency={currency} lang={lang} />
    </div>
  );
}

function LookPanel({ look, products, currency, lang }: { look: Look; products: Record<string, LookProduct>; currency: string; lang: ReturnType<typeof useLang> }) {
  const all = useT();
  const t = all.looks;
  const to = useHref();
  const items = useMemo(() => look.items.map((r) => ({ ref: r, product: products[r.item_id] })).filter((x) => x.product), [look, products]);
  const [picks, setPicks] = useState<Record<string, string[]>>(
    () => Object.fromEntries(items.map(({ ref, product }) => [product.id, startPick(product, ref.variant_id)])));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const rows = items.map(({ product }) => ({ product, picked: picks[product.id] ?? ['', '', ''] }));
  const total = lookTotal(rows);
  const plan = lookLines(rows);
  const canAll = plan.lines.length > 0 && rows.some((r) => r.product.can_buy);

  async function addAll() {
    if (plan.missing) { setMsg({ ok: false, text: t.chooseAll }); return; }
    setBusy(true); setMsg(null);
    let done = 0, last: Awaited<ReturnType<typeof postJson>> | null = null;
    // one line at a time — the cart's server checks the price and the stock of each, and answers how many are left
    for (const l of plan.lines) {
      const r = await postJson('/api/cart', { action: 'add', item: l.item, variant: l.variant, qty: 1 });
      if (r.ok && r.cart) { done++; announceCount(r.cart.count); } else last = r;
    }
    setBusy(false);
    const want = rows.length;
    if (done === want) setMsg({ ok: true, text: t.addedAll });
    else if (done > 0) setMsg({ ok: true, text: t.addedSome(done, want) });
    else setMsg({ ok: false, text: last ? (netMessage(last.error, all.net) ?? cartText(all, last)) : t.unavailable });
  }

  return (
    <section className="look-panel" aria-labelledby={`look-${look.id}-h`}>
      <h2 id={`look-${look.id}-h`} className="look-panel-h">{look.title || t.inLook}</h2>
      <ul className="look-items">
        {rows.map(({ product: p, picked }) => (
          <LookItem key={p.id} p={p} picked={picked} currency={currency} lang={lang}
            onPick={(pos, value) => setPicks((s) => ({ ...s, [p.id]: repick(p, s[p.id] ?? ['', '', ''], pos, value) }))} />
        ))}
      </ul>
      {rows.length > 1 && canAll && (
        <div className="look-all">
          <p className="look-total"><bdi>{money(total, currency, lang)}</bdi></p>
          <button type="button" className="btn btn-primary btn-wide" disabled={busy} aria-disabled={busy} onClick={addAll}>
            {busy ? t.buyAllBusy : t.buyAll}
          </button>
        </div>
      )}
      <p className={msg ? (msg.ok ? 'note note-ok' : 'note note-bad') : 'sr-only'} role="status" aria-live="polite">
        {msg?.text}{msg?.ok && <> · <a href={to('/cart')}>{all.cart.toCart}</a></>}
      </p>
    </section>
  );
}

function LookItem({ p, picked, currency, lang, onPick }: {
  p: LookProduct; picked: string[]; currency: string; lang: ReturnType<typeof useLang>; onPick: (pos: number, value: string) => void;
}) {
  const all = useT();
  const t = all.looks;
  const to = useHref();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const v = variantFor(p, picked);
  const price = v ? v.price : p.price;
  const compare = v ? v.compare_at : p.compare_at;
  const inStock = p.options.length ? Boolean(v?.in_stock) : p.in_stock;
  const stock = v ? v.stock : p.stock;
  const pic = (v?.image ? p.pics.find((x) => x.id === v.image) : undefined) ?? p.pics[0] ?? null;

  async function add() {
    setBusy(true); setMsg(null);
    const r = await postJson('/api/cart', { action: 'add', item: p.id, variant: v?.id ?? null, qty: 1 });
    setBusy(false);
    if (r.ok && r.cart) { announceCount(r.cart.count); setMsg({ ok: true, text: all.cart.added }); }
    else setMsg({ ok: false, text: netMessage(r.error, all.net) ?? (r.ok ? all.cart.failed : cartText(all, r)) });
  }

  return (
    <li className="look-item">
      <a className="look-item-pic" href={to(`/products/${encodeURIComponent(p.slug)}`)} tabIndex={-1} aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {pic ? <img src={pic.url} alt="" loading="lazy" decoding="async" /> : <span className="look-item-none" />}
      </a>
      <div className="look-item-body">
        <a className="look-item-name" href={to(`/products/${encodeURIComponent(p.slug)}`)}>{p.name}</a>
        <p className="look-item-price">
          <bdi className="price-now">{money(price, currency, lang)}</bdi>
          {compare != null && compare > price && <> <span className="sr-only">{all.price.instead}</span><s className="price-was"><bdi>{money(compare, currency, lang)}</bdi></s></>}
        </p>
        {p.options.map((o) => (
          <fieldset key={o.position} className="option option-sm">
            <legend>{o.name}: <span className="option-value">{picked[o.position - 1] || '—'}</span></legend>
            <div className="chips">
              {o.values.map((val) => {
                const on = picked[o.position - 1] === val;
                const ok = valueExists(p, picked, o.position, val);
                return (
                  <button key={val} type="button" className={`chip${on ? ' chip-on' : ''}${ok ? '' : ' chip-off'}`} aria-pressed={on}
                    onClick={() => onPick(o.position, val)}>
                    {val}{!ok && <span className="sr-only">{all.variant.notInCombo}</span>}
                  </button>
                );
              })}
            </div>
          </fieldset>
        ))}
        <p className={inStock ? 'stock stock-in' : 'stock stock-out'} aria-live="polite">
          {p.options.length > 0 && !v ? all.variant.comboMissing : stockLabel(inStock, stock, lang)}
        </p>
        {p.can_buy ? (
          <>
            <button type="button" className="btn btn-ghost" disabled={busy || !inStock} aria-disabled={busy || !inStock} onClick={add}>
              {busy ? all.cart.adding : inStock ? all.cart.add : all.stock.out}
            </button>
            <p className={msg ? (msg.ok ? 'note note-ok' : 'note note-bad') : 'sr-only'} role="status" aria-live="polite">{msg?.text}</p>
          </>
        ) : (
          <a className="btn btn-ghost" href={to(`/products/${encodeURIComponent(p.slug)}`)}>{t.view}</a>
        )}
      </div>
    </li>
  );
}
