'use client';
import type { Cart } from '@/lib/types';
import { heClient } from '@/lib/i18n/dict/he.client';

/**
 * the browser's side of the cart: one JSON request to this store's own server, and a signal for the header's badge. 2.135: a
 * page reads the answer's code (`error`, with `available` / `reason` / `min` / `kind`) and words it in its own language
 * (lib/shop-messages.ts); `message` is the server's Hebrew, kept for a tab loaded before the deploy.
 */
export interface CartAnswer { ok: boolean; error?: string; message?: string; available?: number; cart?: Cart; url?: string;
  fields?: string[]; lines?: { name: string; available: number }[]; reason?: string; min?: number; kind?: string }

export async function postJson(path: string, body: unknown): Promise<CartAnswer> {
  try {
    const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' });
    const j = await res.json().catch(() => null);
    // the Hebrew `message` as before 2.134 (the dictionary's); a page of this version reads the code (netMessage)
    return j && typeof j === 'object' ? j : { ok: false, error: 'net_error', message: heClient.net.error };
  } catch {
    return { ok: false, error: 'net_offline', message: heClient.net.offline };
  }
}

/** the words of postJson's own two failures (`net_offline` / `net_error`) in the page's language — undefined for a server's code */
export function netMessage(error: string | undefined, net: { offline: string; error: string }): string | undefined {
  return error === 'net_offline' ? net.offline : error === 'net_error' ? net.error : undefined;
}

export const CART_EVENT = 'sf-cart';
/** the header's count changes now, and stays right on the next page (the same small cookie the cart's answers write) */
export function announceCount(count: number) {
  const n = Math.max(0, Math.floor(count) || 0);
  document.cookie = `sf_cart_n=${n}; path=/; max-age=${30 * 86400}; samesite=lax${location.protocol === 'https:' ? '; secure' : ''}`;
  window.dispatchEvent(new CustomEvent(CART_EVENT, { detail: n }));
}
export function countFromCookie(): number {
  const m = /(?:^|;\s*)sf_cart_n=(\d{1,3})/.exec(document.cookie);
  return m ? Number(m[1]) : 0;
}
