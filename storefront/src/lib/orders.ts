import { data } from './data';
import { orderRefOk } from './order-link';
import { hashToken, isToken } from './tokens';
import type { OrderView } from './types';
import { he } from './i18n/dict/he';

/**
 * The customer's order page (/orders/<ref>): <ref> is the checkout's own token (the "back from paying" link), or the signed
 * link of an email (<order id>.<mac>, ORDER_LINK_SECRET). Anything else is "not found" — never another order.
 */
export async function orderOfRef(storeId: string, ref: string): Promise<OrderView | null> {
  if (isToken(ref)) return data.order(storeId, hashToken(ref));
  const id = orderRefOk(ref);
  return id ? data.orderById(storeId, id) : null;
}

// 2.135: the words of the order's pages are the dictionaries' (orders.*, orderRequest.*); these are the Hebrew ones, kept for
// what still reads them by name (the e2e test of the "יש חשבונית" store, a tab loaded before the deploy)
/** 2.128: an order whose invoice the business issues and emails itself — the same words as its "thank you" email */
export const EXTERNAL_INVOICE_TEXT = he.orders.externalInvoice;
export const FULFILLMENT_TEXT: Record<string, string> = he.orders.fulfillment;
export const REQUEST_ERRORS: Record<string, string> = he.client.orderRequest.errors;
