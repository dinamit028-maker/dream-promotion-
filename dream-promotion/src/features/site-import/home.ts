/**
 * What the source's home page tells about the business — suggestions for the store's settings (the logo, the colours, the
 * phone, WhatsApp, the email) and the social profiles (reported only: Dream has no field for them). Read from the HTML only;
 * nothing here is applied by itself (the writer applies a setting only into an empty field of a draft store, when ticked).
 */
import { attrOf, collectImages, detectForms, decodeEntities } from './html';
import type { HomeFacts } from './types';

const HEX = /^#[0-9a-f]{6}$/i;
const hex6 = (c: string): string => {
  const t = c.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(t)) return `#${t[1]}${t[1]}${t[2]}${t[2]}${t[3]}${t[3]}`;
  return HEX.test(t) ? t : '';
};
const SOCIAL = /^https?:\/\/(?:www\.|m\.)?(facebook\.com|instagram\.com|tiktok\.com|youtube\.com|linkedin\.com|pinterest\.com|x\.com|twitter\.com|threads\.net)\/[^\s"'<>]+/i;

/** an Israeli or international phone as the store keeps it (^[0-9+() -]{7,20}$), or '' */
export function cleanPhone(raw: string): string {
  const t = decodeEntities(raw).replace(/^tel:/i, '').replace(/%20/g, ' ').replace(/[^\d+() -]/g, '').trim();
  return /^[0-9+() -]{7,20}$/.test(t) && (t.match(/\d/g) ?? []).length >= 7 ? t : '';
}
/** WhatsApp as the store keeps it: international digits, 9–15 (an Israeli 05x → 9725x) */
export function cleanWhatsapp(raw: string): string {
  let d = raw.replace(/\D/g, '');
  if (/^0[5-9]\d{7,8}$/.test(d)) d = `972${d.slice(1)}`;
  return /^[0-9]{9,15}$/.test(d) ? d : '';
}
export function cleanEmail(raw: string): string {
  let t = decodeEntities(raw).replace(/^mailto:/i, '').split('?')[0].trim();
  try { t = decodeURIComponent(t); } catch { /* as it is */ }
  return t.length <= 120 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(t) ? t.toLowerCase() : '';
}

/** the business's details on the source's home page */
export function homeFacts(html: string, base: string): HomeFacts {
  const s = String(html ?? '');
  const tagsOf = (name: string) => [...s.matchAll(new RegExp(`<${name}\\b((?:[^>"']|"[^"]*"|'[^']*')*)>`, 'gi'))].map((m) => m[1]);

  // the logo: an <img> marked as the logo (WordPress custom-logo, Flatsome header-logo, Shopify header__heading-logo)
  let logo = '';
  for (const a of tagsOf('img')) {
    const cls = `${attrOf(a, 'class') ?? ''} ${attrOf(a, 'id') ?? ''} ${attrOf(a, 'alt') ?? ''}`;
    if (/logo/i.test(cls)) { logo = collectImages(`<img${a}>`, base).urls[0] ?? ''; if (logo) break; }
  }
  if (!logo) {
    const wrap = /<(?:a|div|span)\b[^>]*class=["'][^"']*logo[^"']*["'][^>]*>\s*(?:<[^>]+>\s*)*?<img\b((?:[^>"']|"[^"]*"|'[^']*')*)>/i.exec(s);
    if (wrap) logo = collectImages(`<img${wrap[1]}>`, base).urls[0] ?? '';
  }

  // the colours: theme-color, then the theme's own variables (Flatsome --primary-color, generic --color-primary / --accent…)
  let primary = '', accent = '';
  for (const a of tagsOf('meta')) if (/theme-color/i.test(attrOf(a, 'name') ?? '')) primary ||= hex6(attrOf(a, 'content') ?? '');
  const cssVar = (re: RegExp) => { const m = re.exec(s); return m ? hex6(m[1]) : ''; };
  primary ||= cssVar(/--(?:primary-color|color-primary|wp--preset--color--primary)\s*:\s*(#[0-9a-f]{3,6})\b/i);
  accent = cssVar(/--(?:secondary-color|color-secondary|accent-color|color-accent|wp--preset--color--secondary)\s*:\s*(#[0-9a-f]{3,6})\b/i);

  // contact: the first tel:, WhatsApp and mailto: link
  let phone = '', whatsapp = '', email = '';
  const socials: string[] = [];
  for (const a of tagsOf('a')) {
    const href = (attrOf(a, 'href') ?? '').trim();
    if (!phone && /^tel:/i.test(href)) phone = cleanPhone(href);
    if (!whatsapp) {
      const w = /^https?:\/\/(?:wa\.me\/|(?:api|web)\.whatsapp\.com\/send\/?\?(?:[^#]*&)?phone=)\+?([\d%]+)/i.exec(href);
      if (w) whatsapp = cleanWhatsapp(w[1].replace(/%2B/gi, ''));
    }
    if (!email && /^mailto:/i.test(href)) email = cleanEmail(href);
    const so = SOCIAL.exec(href);
    if (so && !/\/(?:sharer|share|intent|dialog)\b/i.test(href)) {
      const clean = href.split(/[?#]/)[0].replace(/\/+$/, '');
      if (!socials.includes(clean) && socials.length < 12) socials.push(clean);
    }
  }
  return { logo, colors: { primary, accent }, phone, whatsapp, email, socials, forms: detectForms(s) };
}
