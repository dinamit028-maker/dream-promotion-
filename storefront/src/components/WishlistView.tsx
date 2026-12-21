'use client';
// 2.145: the wishlist page — the products this browser kept; each card leads to the product (its live price and stock)
import { useEffect, useState } from 'react';
import { removeWish, WISH_EVENT, type WishItem } from '@/lib/wishlist';
import { useHref, useT } from '@/lib/i18n/client';
import { loadWish, saveWish } from './wish-store';

export function WishlistView({ store }: { store: string }) {
  const t = useT().wish;
  const to = useHref();
  const [list, setList] = useState<WishItem[] | null>(null);
  useEffect(() => {
    const sync = () => setList(loadWish(store));
    sync();
    window.addEventListener(WISH_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener(WISH_EVENT, sync); window.removeEventListener('storage', sync); };
  }, [store]);

  if (list === null) return null;
  if (!list.length) return <p className="empty">{t.empty} <a href={to('/collections/all')}>{t.browse}</a></p>;
  return (
    <>
      <p className="note">{t.local}</p>
      <ul className="wish-grid">
        {list.map((i) => (
          <li key={i.slug} className="wish-card">
            <a href={to(`/products/${encodeURIComponent(i.slug)}`)} className="wish-card-link">
              {i.image ? <img src={i.image} alt="" loading="lazy" decoding="async" /> : <span className="wish-noimg" aria-hidden="true" />}
              <span className="wish-name">{i.name}</span>
            </a>
            <button type="button" className="wish-remove" onClick={() => saveWish(store, removeWish(list, i.slug))}>
              {t.remove(i.name)}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
