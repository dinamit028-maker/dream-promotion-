import { data } from './data';
import { providerOf } from './pay';
import { ProviderError, type Provider, type Verified } from './pay/types';
import { openKeys } from './seal';
import { notifyPaid } from './dashboard';
import { after } from 'next/server';
import { hashToken, newToken } from './tokens';
import type { Cart, CheckoutStart, CouponError, OrderView } from './types';
import type { Lang } from './i18n/langs';
import { heClient } from './i18n/dict/he.client';
import { checkoutText, couponText } from './shop-messages';

/**
 * The checkout on the storefront's server (DREAM_COMMERCE_ARCHITECTURE §6.4). The database computes the amount and holds the
 * stock (sf_checkout_start); this side asks the provider for a payment page, and later asks it — directly — whether the page
 * was paid. Only that answer, for this order and this exact amount, makes an order paid (sf_order_paid). A notice or a
 * return to the site only starts the question.
 */

// ---- what the shopper reads ----------------------------------------------------------------------------------------------
// 2.135: the servers answer a code; the page says it in its own language (lib/shop-messages.ts with useT()). The Hebrew words
// stay in the answers' `message` for one version — for a tab loaded before the deploy — from the Hebrew dictionary, as before.
export const CART_ERRORS: Record<string, string> = heClient.cart.errors;
export const COUPON_ERRORS: Record<CouponError, string> = heClient.coupon.errors as Record<CouponError, string>;
export const CHECKOUT_ERRORS: Record<string, string> = heClient.checkout.errors;
export const FIELD_LABELS: Record<string, string> = heClient.checkout.labels;

/** a coupon's refusal in Hebrew (the answers' `message`) */
export function couponMessage(c: Cart['coupon']): string {
  return couponText(heClient, c?.error, c?.min);
}

// ---- the customer's form ---------------------------------------------------------------------------------------------------
const FIELDS = ['name', 'phone', 'email', 'method', 'city', 'street', 'house', 'apartment', 'notes'] as const;
/** only the known fields, as strings of a sane length; the price, the total or anything else the browser sends is dropped */
export function customerOf(body: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of FIELDS) out[f] = typeof body[f] === 'string' ? (body[f] as string).slice(0, f === 'notes' ? 600 : 140) : '';
  out.terms = body.terms === true || body.terms === 'true' || body.terms === 'on' ? 'true' : 'false';
  return out;
}

// ---- start: the order, then the provider's page ---------------------------------------------------------------------------
export interface StartResult extends Omit<CheckoutStart, 'order' | 'account'> { url?: string; message?: string }

export async function startCheckout(o: {
  storeId: string; storeName: string; preview: boolean; origin: string; cart: string; customer: Record<string, string>; shopper: string;
  /** 2.135: the store's own language (site.defaultLang) — what the provider's page names the order in (Hebrew when not given).
   *  Never the page's language: an order bought on /en is still named in the store's own (2.136 review); storeName likewise */
  lang?: Lang;
  /** 2.136: the prefix of the page's language (/en, /ar — '' for the store's own): the way back from the provider's page */
  prefix?: string;
  /** 2.139: the language the order is bought in (the page's) — recorded on the order (sf_order_lang) right after it is made;
   *  not given for a store with no other languages (exactly as before). Its failure never stops the payment */
  orderLang?: Lang;
}): Promise<StartResult> {
  const token = newToken();
  const r = await data.checkoutStart(o.storeId, hashToken(o.cart), hashToken(token), o.customer, o.shopper, o.preview);
  if (!r?.ok || !r.order || !r.account) {
    const error = r?.error ?? 'store';
    // 2.135: the code, and for a coupon its reason and minimum — the page words it (`message`: the Hebrew of before)
    const coupon = error === 'coupon' && r?.reason ? { reason: r.reason, min: r.min } : {};
    return { ok: false, error, ...coupon, fields: r?.fields, lines: r?.lines, message: checkoutText(heClient, { error, reason: r?.reason, min: r?.min }) };
  }
  if (o.orderLang) await recordOrderLang(o.storeId, r.order.id, o.orderLang);
  const keys = openKeys(r.account.sealed);
  if (!keys) return { ok: false, error: 'payment', message: CHECKOUT_ERRORS.payment };
  const back = `${o.origin}${o.prefix ?? ''}/checkout/return?o=${token}`;
  try {
    const provider = providerOf(r.account.provider);
    const page = await provider.createPage(keys, r.account.page_uid, r.account.mode === 'test', {
      orderId: r.order.id, number: r.order.number, amount: r.order.total, currency: r.order.currency,
      customer: { name: r.order.name, email: r.order.email, phone: r.order.phone },
      successUrl: back, failureUrl: `${back}&r=failed`, callbackUrl: `${o.origin}/api/pay/${provider.id}/webhook`, storeName: o.storeName,
      lang: o.lang,
    });
    await data.orderPage(o.storeId, r.order.id, page.page);
    return { ok: true, url: page.url };
  } catch (e) {
    // no page: the order fails at once and its units go back on sale (the shopper may try again)
    await data.orderFailed(o.storeId, r.order.id, e instanceof ProviderError ? e.message.slice(0, 100) : 'provider').catch(() => undefined);
    return { ok: false, error: 'provider', message: CHECKOUT_ERRORS.provider };
  }
}

/**
 * 2.139: sf_order_lang — the order's language (and its lines' names in it, for the emails). Never stops the payment: a refusal
 * or a failure is logged by its code only (no order, no customer detail).
 */
export async function recordOrderLang(storeId: string, orderId: string, lang: Lang): Promise<void> {
  try {
    const r = await data.orderLang(storeId, orderId, lang);
    if (!r?.ok) console.warn('[order-lang]', orderLangCode(r?.error));
  } catch (e) {
    console.warn('[order-lang]', orderLangCode(e));
  }
}

/** the code to log: the function's answer ('lang', 'state', …), a REST status (sf_order_lang: 500) or a Postgres code */
export function orderLangCode(e: unknown): string {
  if (typeof e === 'string') return /^[a-z_]{1,20}$/.test(e) ? e : 'error';
  if (e instanceof Error && /^sf_order_lang: \d{3}$/.test(e.message)) return e.message.slice('sf_order_lang: '.length);
  const code = String((e as { code?: unknown })?.code ?? '');
  return /^[0-9A-Z]{5}$/.test(code) ? code : 'error';
}

// ---- confirm: ask the provider about the order's page -----------------------------------------------------------------------
export type Confirmed = OrderView['status'] | 'unknown';

/**
 * Asks the provider whether the order's page was paid, and records the answer: approved for THIS order → sf_order_paid (which
 * checks the amount and the currency itself, and ignores a repeat); declined → sf_order_failed; anything else changes nothing.
 */
export async function confirmOrder(storeId: string, order: Pick<OrderView, 'id' | 'status' | 'provider' | 'page'>,
                                   why: 'return' | 'callback' | 'poll'): Promise<Confirmed> {
  if (!order.page || !['pending', 'expired', 'failed'].includes(order.status)) return order.status;
  // 2.128: the terminal the order was made on (a test order — the test one and its test address; a real one — its production one)
  const account = await data.orderAccount(storeId, order.id);
  if (!account || account.provider !== order.provider) return order.status;
  const keys = openKeys(account.sealed);
  if (!keys) return order.status;
  let v: Verified;
  try {
    v = await providerOf(account.provider).verify(keys, account.mode === 'test', order.page);
  } catch {
    return 'unknown';
  }
  await data.paymentEvent(storeId, order.id, account.provider, `${account.provider}:verify:${order.page}:${v.status}:${v.txn || '-'}`,
    why === 'poll' ? 'poll' : 'verify', null, { status: v.status, txn: v.txn, amount: v.amount, currency: v.currency, detail: v.detail.slice(0, 80) });
  if (v.orderId && v.orderId !== order.id) return order.status;              // a page of another order: never this one
  if (v.status === 'approved' && v.amount != null) {
    const r = await data.orderPaid(storeId, order.id, account.provider, v.txn, v.amount, v.currency || 'ILS');
    if (r?.result === 'ok') afterResponse(() => notifyPaid(order.id));   // the sale, the document, the alert, the email — now
    return (r?.status as Confirmed) ?? order.status;
  }
  if (v.status === 'declined' && order.status === 'pending') {
    const r = await data.orderFailed(storeId, order.id, v.detail || 'declined');
    return (r?.status as Confirmed) ?? order.status;
  }
  return order.status;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/**
 * 2.128: whose terminal checks a provider's notice — the terminal of the order it names (sf_order_account: a test order's test
 * terminal, a real one's production terminal); a notice that names no order of ours — the store's current one. The order id is
 * read unverified, only to choose the keys: the signature is then checked with them, and the provider is asked directly anyway.
 */
export async function noticeAccount(storeId: string, provider: Pick<Provider, 'peekNotice'>, body: string) {
  const id = provider.peekNotice?.(body).orderId ?? '';
  return UUID.test(id) ? data.orderAccount(storeId, id) : data.paymentAccount(storeId);
}

/** after the answer went out (the shopper does not wait); outside a request (tests, scripts) it simply runs */
function afterResponse(job: () => Promise<unknown>) {
  try { after(job); } catch { void job().catch(() => undefined); }
}
