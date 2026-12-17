import type { PaymentKeys } from '../seal';
import type { Lang } from '../i18n/langs';

/**
 * A payment provider, as the checkout uses it (DREAM_COMMERCE_ARCHITECTURE §6.4): a payment page of the provider (a full
 * redirect: no card detail ever passes through the store), and a direct question about a page — the only thing that can
 * make an order paid. A notice from the provider only starts that question.
 */
export interface PageRequest {
  orderId: string; number: number; amount: number; currency: string;
  customer: { name: string; email: string; phone: string };
  successUrl: string; failureUrl: string; callbackUrl: string;
  storeName: string;
  /** what the customer pays, as the page shows it (a payment link: its label); an order: "הזמנה <number> — <store>" */
  itemName?: string;
  /** 2.135: the language an order's line is named in — the store's own (site.defaultLang; Hebrew when not given), with the
   *  store's own name, even when bought on /en or /ar (2.136: the page's language only chooses the return address's prefix).
   *  PayPlus's language_code is not sent until it is verified */
  lang?: Lang;
  /** 2.128.1: "בדיקת חיבור" only — an empty email / phone is left out of the page (orders and links send them as before) */
  check?: boolean;
}
export interface Verified {
  status: 'approved' | 'declined' | 'pending';
  txn: string;              // the provider's transaction (empty while there is none)
  amount: number | null;
  currency: string;
  orderId: string;          // what the provider says the page was for (our order id, sent with the page)
  detail: string;           // the provider's own words, for the log
}
export interface Notice {
  signature: boolean | null; // null: the provider sent no signature
  page: string;              // the provider's page id it is about
  orderId: string;
}
export interface Provider {
  id: 'payplus' | 'mock';
  createPage(keys: PaymentKeys, pageUid: string, test: boolean, req: PageRequest): Promise<{ url: string; page: string }>;
  verify(keys: PaymentKeys, test: boolean, page: string): Promise<Verified>;
  readNotice(keys: PaymentKeys, body: string, headers: Headers): Notice;
  /**
   * 2.128: which order (and page) a notice says it is about — NOT verified. Only to choose whose terminal's keys check its
   * signature (readNotice); nothing else is ever done with it.
   */
  peekNotice?(body: string): { page: string; orderId: string };
}
/** what the provider answered, safe to log and to show the owner: never a key, never a customer's detail */
export interface ProviderAnswer { http: number; status: string; code: string; description: string; kind: 'keys' | 'page' | 'origin' | 'permission' | 'other'; env: 'staging' | 'production' }
export class ProviderError extends Error {
  constructor(message: string, readonly answer?: ProviderAnswer) { super(message); }
}
