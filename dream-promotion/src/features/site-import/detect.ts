/**
 * Which platform a site runs on, from the answers of its public endpoints (the server asks; this only reads), and the address the
 * admin typed → the site's origin. Only WooCommerce and Shopify; anything else is "פלטפורמה לא נתמכת".
 */
import type { Platform } from './types';

export const UNSUPPORTED = 'פלטפורמה לא נתמכת — אפשר לייבא רק אתרי WooCommerce ו-Shopify.';
export const API_BLOCKED = 'הגישה ל-API חסומה באתר';

/** what the admin typed ("shop.example.co.il", "https://Shop.Example.co.il/product/x") → "https://shop.example.co.il", or an error */
export function siteOrigin(raw: string): { ok: true; origin: string } | { ok: false; error: string } {
  let t = String(raw ?? '').trim().replace(/[‎‏‪-‮⁦-⁩]/g, '');
  if (!t) return { ok: false, error: 'חסרה כתובת של אתר.' };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) t = `https://${t}`;
  let u: URL;
  try { u = new URL(t); } catch { return { ok: false, error: 'הכתובת לא תקינה.' }; }
  if (u.protocol === 'http:') u = new URL(t.replace(/^http:/i, 'https:'));
  if (u.protocol !== 'https:') return { ok: false, error: 'רק כתובת https.' };
  if (u.username || u.password) return { ok: false, error: 'כתובת עם שם משתמש או סיסמה — לא.' };
  if (u.port && u.port !== '443') return { ok: false, error: 'רק אתר על הפורט הרגיל (443).' };
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (/^\[|^\d+\.\d+\.\d+\.\d+$|:/.test(host)) return { ok: false, error: 'צריך שם של אתר, לא כתובת IP.' };
  if (!/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(host)) return { ok: false, error: 'שם האתר לא תקין (באותיות לטיניות — דומיין בעברית: בכתיב punycode, xn--…).' };
  if (/(^|\.)(localhost|local|localdomain|internal|lan|home|corp|intranet|invalid)$/.test(host)) return { ok: false, error: 'כתובת פנימית — לא.' };
  return { ok: true, origin: `https://${host}` };
}

export interface Probe { status: number; contentType: string; body: unknown }
const isJson = (p: Probe | null) => !!p && p.status === 200 && /application\/(?:[\w.+-]+\+)?json/i.test(p.contentType);

/**
 * The platform, from three probes: WooCommerce's Store API (/wp-json/wc/store/v1/products?per_page=1), Shopify's meta.json and
 * products.json, and the home page's HTML (a hint only — the API must answer JSON).
 */
export function detectPlatform(p: { woo: Probe | null; shopifyMeta: Probe | null; shopifyProducts: Probe | null; homeHtml: string }):
  { ok: true; platform: Platform } | { ok: false; error: string } {
  if (isJson(p.woo) && Array.isArray(p.woo!.body)) return { ok: true, platform: 'woocommerce' };
  const meta = p.shopifyMeta?.body as Record<string, unknown> | undefined;
  if (isJson(p.shopifyMeta) && meta && typeof meta === 'object' && ('myshopify_domain' in meta || 'currency' in meta)) return { ok: true, platform: 'shopify' };
  const prods = p.shopifyProducts?.body as Record<string, unknown> | undefined;
  if (isJson(p.shopifyProducts) && prods && Array.isArray(prods.products)) return { ok: true, platform: 'shopify' };
  const html = p.homeHtml ?? '';
  const wooHint = /wp-content\/plugins\/woocommerce|woocommerce-page|\bwc-block|"wc_add_to_cart/i.test(html);
  const shopHint = /cdn\.shopify\.com|Shopify\.theme|myshopify\.com/i.test(html);
  // the site is one of ours, but its API does not answer JSON to a visitor (a security plugin, a firewall, a closed API)
  if (wooHint || shopHint) return { ok: false, error: `${API_BLOCKED} (${wooHint ? 'WooCommerce' : 'Shopify'}) — אפשר לבקש מבעל האתר לפתוח את ה-API הציבורי, או לייבא מקובץ.` };
  return { ok: false, error: UNSUPPORTED };
}
