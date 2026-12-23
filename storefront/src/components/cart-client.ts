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

/**
 * A JSON POST of the store's own API. `timeoutMs` (2.155.0, the BotID-protected forms — lead, order request, account code):
 * after it the form gives up with `net_slow` ("reload the page and try again") instead of spinning forever — the wait is
 * raced, since BotID's check runs before the request itself leaves.
 */
export async function postJson(path: string, body: unknown, o: { timeoutMs?: number } = {}): Promise<CartAnswer> {
  const ctl = o.timeoutMs ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<CartAnswer>((ok) => {
    if (o.timeoutMs) timer = setTimeout(() => { ctl?.abort(); ok({ ok: false, error: 'net_slow', message: heClient.net.slow }); }, o.timeoutMs);
  });
  const call = (async (): Promise<CartAnswer> => {
    try {
      const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin',
        ...(ctl ? { signal: ctl.signal } : {}) });
      const j = await res.json().catch(() => null);
      // the Hebrew `message` as before 2.134 (the dictionary's); a page of this version reads the code (netMessage)
      return j && typeof j === 'object' ? j : { ok: false, error: 'net_error', message: heClient.net.error };
    } catch {
      return { ok: false, error: 'net_offline', message: heClient.net.offline };
    }
  })();
  try { return await (o.timeoutMs ? Promise.race([call, slow]) : call); } finally { clearTimeout(timer); }
}

/** 2.155.0: how long a protected form waits before it says "reload the page and try again" */
export const FORM_TIMEOUT_MS = 15_000;

/** the words of postJson's own failures (`net_offline` / `net_error` / `net_slow`) in the page's language — undefined for a server's code */
export function netMessage(error: string | undefined, net: { offline: string; error: string; slow?: string }): string | undefined {
  return error === 'net_offline' ? net.offline : error === 'net_error' ? net.error : error === 'net_slow' ? (net.slow ?? net.error) : undefined;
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
