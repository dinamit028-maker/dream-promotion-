'use client';
// 2.145: the wishlist in localStorage — every read and write in try (a private window, blocked storage: the list is empty)
import { readWish, wishKey, WISH_EVENT, type WishItem } from '@/lib/wishlist';

export function loadWish(store: string): WishItem[] {
  try { return readWish(window.localStorage.getItem(wishKey(store))); } catch { return []; }
}

/** false = the browser did not keep it */
export function saveWish(store: string, list: WishItem[]): boolean {
  try {
    window.localStorage.setItem(wishKey(store), JSON.stringify(list));
    window.dispatchEvent(new CustomEvent(WISH_EVENT));
    return true;
  } catch { return false; }
}
