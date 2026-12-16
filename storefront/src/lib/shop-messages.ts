/**
 * 2.135: what a shopper reads when the cart, the checkout or a request to cancel / return is refused — from the server's code
 * (`error`, and the values it sends with it: `available`, `reason`, `min`, `kind`), in the page's language. The servers
 * (api/cart, api/checkout, api/order-request) send only the code for a page of this version; they also keep a Hebrew `message`
 * for one version — for a tab loaded before the deploy — and build it with these same functions and the Hebrew dictionary
 * (heClient), so it is exactly the Hebrew of before. Pure (tests/unit/checkout.test.ts, orders.test.ts): its one import is a type.
 */
import type { ClientDict } from './i18n/dict/he.client';

/** what a server sends beside its code */
export interface ShopAnswer { error?: string | null; available?: number | null; reason?: string | null; min?: number | null }

/** a word of a map, by its own key only ("toString" is not a code) */
const own = (map: Record<string, string>, key: string | null | undefined): string | undefined =>
  key != null && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;

/** a coupon's refusal ('' — no refusal, or one this version does not know) */
export function couponText(t: ClientDict, reason: string | null | undefined, min?: number | null): string {
  if (!reason) return '';
  if (reason === 'min_subtotal' && min != null) return t.coupon.minSubtotal(min);
  return own(t.coupon.errors, reason) ?? '';
}

/** "add" / "set" of the cart refused (api/cart): the code's words; not_enough with the count left */
export function cartText(t: ClientDict, a: ShopAnswer): string {
  if (a.error === 'not_enough' && a.available != null) return a.available > 0 ? t.cart.onlyLeft(a.available) : t.cart.soldOut;
  return own(t.cart.errors, a.error ?? 'bad_request') ?? t.cart.errors.bad_request;
}

/** a coupon refused by the cart (api/cart, action "coupon"): a code of the cart's, else the coupon's own ('' — unknown) */
export function cartCouponText(t: ClientDict, a: ShopAnswer): string {
  return own(t.cart.errors, a.error) ?? couponText(t, a.error, a.min);
}

/** "לתשלום" refused (api/checkout): a coupon by its reason, else the code's words */
export function checkoutText(t: ClientDict, a: ShopAnswer): string {
  const coupon = a.error === 'coupon' && a.reason ? couponText(t, a.reason, a.min) : '';
  return coupon || own(t.checkout.errors, a.error) || t.checkout.errors.bad_request;
}

/** a request to cancel / return refused (api/order-request) */
export function requestText(t: ClientDict, error: string | null | undefined): string {
  return own(t.orderRequest.errors, error) ?? t.orderRequest.errors.bad_request;
}

/** a request recorded: what was asked */
export function requestDoneText(t: ClientDict, kind: string | null | undefined): string {
  return own(t.orderRequest.done, kind) ?? t.orderRequest.received;
}
