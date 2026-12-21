'use client';
// 2.145: ♡ on a product page — adds it to the wishlist of this browser, or takes it off
import { useEffect, useState } from 'react';
import { hasWish, toggleWish, WISH_EVENT, type WishItem } from '@/lib/wishlist';
import { useHref, useT } from '@/lib/i18n/client';
import { loadWish, saveWish } from './wish-store';

export function WishButton({ store, item }: { store: string; item: WishItem }) {
  const t = useT().wish;
  const to = useHref();
  const [on, setOn] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const sync = () => setOn(hasWish(loadWish(store), item.slug));
    sync();
    window.addEventListener(WISH_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener(WISH_EVENT, sync); window.removeEventListener('storage', sync); };
  }, [store, item.slug]);

  const click = () => {
    const ok = saveWish(store, toggleWish(loadWish(store), item));
    setFailed(!ok);
    if (ok) setOn(!on);
  };

  return (
    <div className="wish">
      <button type="button" className={`wish-btn${on ? ' wish-on' : ''}`} aria-pressed={on} onClick={click}>
        <span aria-hidden="true">{on ? '♥' : '♡'}</span> {on ? t.saved : t.add}
      </button>
      {on && <a className="wish-link" href={to('/wishlist')}>{t.view}</a>}
      <p className="wish-msg" role="status">{failed ? t.failed : ''}</p>
    </div>
  );
}
