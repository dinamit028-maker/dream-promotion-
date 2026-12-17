import { CHECKOUT_ERRORS, customerOf, startCheckout } from '@/lib/checkout';
import { clientIp, readJson, requestOrigin, sameOrigin } from '@/lib/request';
import { allowed, cartJson, cartToken, shopSite } from '@/lib/shop';
import { shopperKey } from '@/lib/tokens';
import { isLang, SUPPORTED } from '@/lib/i18n/langs';
import { prefixOf } from '@/lib/i18n/paths';

/**
 * "לתשלום": the customer's details → the order (the database computes it and holds the stock) → the provider's payment page.
 * The answer is the page's address; the browser goes there (a full redirect: the card is typed on the provider's page).
 * 2.135: a refusal is a code — the form says it in the page's language; `message` (Hebrew) for a tab loaded before the deploy.
 */
type Ctx = { params: Promise<{ host: string }> };

export async function POST(req: Request, { params }: Ctx) {
  const fail = (error: string, status = 400, extra: Record<string, unknown> = {}) =>
    cartJson(req, { ok: false, error, message: CHECKOUT_ERRORS[error] ?? CHECKOUT_ERRORS.bad_request, ...extra }, { status });
  if (!sameOrigin(req)) return fail('bad_request', 403);
  const site = await shopSite((await params).host);
  if (!site) return fail('store', 404);
  if (!(await allowed(req, site, 'checkout', 10, 600))) return fail('rate', 429);
  const body = await readJson(req);
  if (!body) return fail('bad_request');
  if (typeof body.website === 'string' && body.website.trim() !== '') return fail('bot');   // a field people never see
  const token = await cartToken();
  if (!token) return fail('empty');
  // 2.136: the page's language (the form sends it from a page in another language of the store) — only one this store's site has
  // (the owner's preview: any we speak); else the store's own, as before. It chooses only the way back (the return address's
  // prefix): the provider's line of the order is always in the store's own language, with its own name (2.136 review)
  const langs = site.via === 'token' ? SUPPORTED : site.languages;
  const pageLang = isLang(body.lang) && langs.includes(body.lang) ? body.lang : site.defaultLang;
  const r = await startCheckout({
    storeId: site.storeId, storeName: site.ownName, preview: site.preview, origin: requestOrigin(req), cart: token,
    customer: customerOf(body), shopper: shopperKey(clientIp(req), site.storeId), lang: site.defaultLang, prefix: prefixOf(pageLang, site.defaultLang),
    // 2.139: the order remembers the language it was bought in — only on a store with other languages, and only one of its own
    // (the owner's preview of a language the store has not turned on: not recorded)
    orderLang: site.languages.length > 1 && site.languages.includes(pageLang) ? pageLang : undefined,
  });
  return cartJson(req, r);                 // a refusal of the shop (details, stock, coupon) is an answer, not a broken request
}
