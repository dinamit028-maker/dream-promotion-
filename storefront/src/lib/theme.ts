import { BAGS } from '@/templates/bags';
import { KIT } from '@/templates/kit';
import { kitImageCss } from './kit-images';
import { cleanColumns, cleanResponsive, cleanStyle, type Column, type Responsive, type StyleValues } from './builder-registry';
import { contrast, darkVars, tokenVars } from './theme-tokens';
import KIT_DESIGNS from './kit-designs.json';
import { businessOf, type Business } from './business';
import { bodyClasses, CHROME, COMMERCE, DESIGN, layered, sectionVariant, type Chrome, type Commerce, type Design } from './variants';

/**
 * A template is settings only (JSON), never code: colours, font, corners, the announcement bar, and the home page's sections
 * in order. The dashboard saves only what the business changed (store_theme_versions.settings); here every value is checked
 * against the schema below and anything that does not fit falls back to the template's own value — so a draft can never
 * break the storefront or inject anything (texts are text, links are a path of the store or https, pictures are https).
 * 2.58 (starter kits): the template "kit" is open — a kit's own sections come with their type in the settings (each one
 * checked against the schema of its type), so a new kit is data in the dashboard and never code here.
 */
export type SectionType = 'hero' | 'collections' | 'products' | 'imageText' | 'steps' | 'faq' | 'contact' | 'text' | 'gallery' | 'newsletter' | 'custom' | 'cards' | 'showcase'
  | 'beforeAfter' | 'trust' | 'testimonials';
export type Radius = 'none' | 'small' | 'medium' | 'large';
export type Font = 'heebo' | 'rubik' | 'assistant' | 'frank';
/** the drawing shown where the business has no picture yet: the template's bag, or a plain shape */
export type Art = 'bag' | 'plain';
export const FONTS: readonly Font[] = ['heebo', 'rubik', 'assistant', 'frank'];
export interface Colors { background: string; surface: string; text: string; muted: string; primary: string; accent: string; accentSoft: string; border: string }
/** variant (2.63): the section's layout — the business's, else the kit's, else the type's first (lib/variants.ts) */
export interface Section { id: string; type: SectionType; hidden: boolean; settings: Record<string, unknown>; variant?: string; hiddenOn?: Device[]; columns?: Column[]; style?: StyleValues; responsive?: Responsive }
/** 2.66: a screen — a phone (base, up to 699px), a tablet (md, 700–1023px), a computer (lg, from 1024px) */
export type Device = 'base' | 'md' | 'lg';
export const DEVICES: readonly Device[] = ['base', 'md', 'lg'];
/** the devices a section is hidden on: known ones, once each, in order — never all three (that is "hidden") */
export function hiddenOnOf(v: unknown): Device[] {
  const on = Array.isArray(v) ? DEVICES.filter((d) => v.includes(d)) : [];
  return on.length === DEVICES.length ? [] : on;
}
export interface Theme {
  template: string;
  /** the starter kit applied (2.58), its default pictures shown where the business has none (2.62); null = none */
  kit: string | null;
  colors: Colors;
  font: Font;
  art: Art;
  radius: Radius;
  announcement: { enabled: boolean; text: string; href: string };
  product: { related: boolean; whatsapp: boolean };
  sections: Section[];
  /** 2.63: spacing, headings, buttons, width, cards — and the header, the footer, the cards and the product page */
  design: Design;
  chrome: Chrome;
  /** 2.132: the words of the WhatsApp bar (chrome.stickyCtaText) — '' = STICKY_CTA_TEXT */
  ctaText: string;
  commerce: Commerce;
  /** 2.133: a local business for Google (lib/business.ts — settings.business): its type, hours, area; null = none (as before) */
  business: Business | null;
}
/** open: the sections are the settings' own (a kit's), not only the template's by id */
export interface Template extends Omit<Theme, 'template' | 'kit' | 'design' | 'chrome' | 'ctaText' | 'commerce' | 'business'> { id: string; name: string; open?: boolean }

type Field =
  | { kind: 'text'; max: number }
  | { kind: 'longtext'; max: number }
  | { kind: 'href' }
  | { kind: 'image' }
  | { kind: 'int'; min: number; max: number }
  | { kind: 'choice'; values: readonly string[] }
  | { kind: 'slug' }
  // 2.101: one of the kit's pictures, by its file (kit-images.ts — shown only while the business has no picture of its own)
  | { kind: 'kitfile' }
  // 2.101: a colour (#rrggbb) — a model's brand colour, for its drawing while it has no picture
  | { kind: 'hex' }
  | { kind: 'list'; max: number; item: Record<string, Field> };

/** 2.130: the hero's top picture (a layer) — the physical side it sits on, and where it enters from when the opening plays */
export const LAYER_SIDES = ['left', 'right'] as const;
/** 2.146: which part of the business's hero picture stays in sight when it is cropped (a phone, full-image) — physical sides */
export const HERO_FOCUS = ['left', 'center', 'right'] as const;
export const LAYER_FROM = ['left', 'right', 'bottom', 'top', 'fade'] as const;
export type LayerSide = typeof LAYER_SIDES[number];
export type LayerFrom = typeof LAYER_FROM[number];
const T = (max: number): Field => ({ kind: 'text', max });
const L = (max: number): Field => ({ kind: 'longtext', max });
export const SCHEMA: Record<SectionType, Record<string, Field>> = {
  // kitImage (2.66): which of the kit's two wide pictures the hero shows while the business has none (CORRECTIONS_HE.md §4)
  // alt (2.126): the words of the business's own picture, for a screen reader — empty = the section's title
  // reveal (2.130): 'on' — the picture opens from the left and the words fade up when the page loads (CSS only, .hero--reveal);
  // off unless the business turns it on
  // layer (2.130): a second picture over the first — a cut-out with no background (the owner's photo), on a physical side
  // (layerSide), entering from layerFrom when reveal is on; layerAlt its words (heroLayer below)
  hero: { eyebrow: T(60), title: T(90), subtitle: L(300), primaryLabel: T(30), primaryHref: { kind: 'href' }, secondaryLabel: T(30), secondaryHref: { kind: 'href' }, image: { kind: 'image' }, alt: T(120), kitImage: { kind: 'int', min: 1, max: 2 }, reveal: { kind: 'choice', values: ['on'] },
    layer: { kind: 'image' }, layerAlt: T(120), layerSide: { kind: 'choice', values: LAYER_SIDES }, layerFrom: { kind: 'choice', values: LAYER_FROM },
    focus: { kind: 'choice', values: HERO_FOCUS } },
  collections: { title: T(80), subtitle: L(200) },
  products: { title: T(80), collection: { kind: 'slug' }, limit: { kind: 'int', min: 2, max: 12 }, buttonLabel: T(30) },
  imageText: { title: T(90), text: L(800), image: { kind: 'image' }, alt: T(120), buttonLabel: T(30), buttonHref: { kind: 'href' }, imageSide: { kind: 'choice', values: ['start', 'end'] } },
  steps: { title: T(80), items: { kind: 'list', max: 6, item: { title: T(60), text: L(240) } } },
  faq: { title: T(80), items: { kind: 'list', max: 12, item: { q: T(160), a: L(1200) } } },
  // 2.102: form 'on' — a request form into the business's leads (lib/leads.ts), with the topics it offers ("א, ב, ג")
  contact: { title: T(80), text: L(400), form: { kind: 'choice', values: ['on'] }, topics: T(200) },
  text: { title: T(90), text: L(2000) },
  // 2.58: pictures with a caption (before / after, Instagram, a lookbook) and a button; the newsletter only shows from stage 5
  // 2.129: a picture may lead to a page (href), with its own words (alt — else the caption, else the section's title)
  gallery: { title: T(80), text: L(300), items: { kind: 'list', max: 8, item: { image: { kind: 'image' }, caption: T(80), alt: T(120), href: { kind: 'href' } } }, buttonLabel: T(30), buttonHref: { kind: 'href' } },
  newsletter: { title: T(80), text: L(300) },
  // 2.67: a free section — columns and blocks (builder-registry.ts, checked by cleanColumns), no fields of its own
  custom: {},
  // 2.101: cards with a picture each — categories (a link), finishes, numbered steps, banners (variants.ts); "label" is the
  // words of a card's link (a banner's button)
  cards: { title: T(80), subtitle: L(300), items: { kind: 'list', max: 8, item: {
    title: T(60), text: L(240), image: { kind: 'image' }, alt: T(120), pic: { kind: 'kitfile' }, href: { kind: 'href' }, label: T(30),
  } } },
  // 2.101: a catalog of models to show — never products (no price, no stock, no cart): each one asks for a quote on
  // WhatsApp; filtered by category, handle and material in the browser
  showcase: { title: T(80), subtitle: L(300), buttonLabel: T(30), items: { kind: 'list', max: 60, item: {
    name: T(60), brand: T(40), color: { kind: 'hex' }, category: T(40), material: T(40), handle: T(40), finish: T(40), shape: T(40),
    minQty: { kind: 'int', min: 1, max: 1000000 }, text: L(240), image: { kind: 'image' }, pic: { kind: 'kitfile' },
  } } },
  // 2.132 — sales and trust blocks, for every store; nothing shows until the business fills them (beforeAfterItems & co. below)
  // before / after: two pictures of the same thing, compared with a slider; alt — the words of both (else the caption)
  beforeAfter: { title: T(80), text: L(300), items: { kind: 'list', max: 6, item: {
    before: { kind: 'image' }, after: { kind: 'image' }, caption: T(80), alt: T(120),
  } } },
  // a trust bar: a number and its words ("15+" "שנות ניסיון"), or a logo with its words (alt); title optional
  trust: { title: T(80), items: { kind: 'list', max: 6, item: { value: T(20), label: T(60), image: { kind: 'image' }, alt: T(120) } } },
  // testimonials: the customer's words, name and a detail (the treatment, the product), stars 1–5 (optional), a picture
  testimonials: { title: T(80), items: { kind: 'list', max: 12, item: {
    quote: L(600), name: T(60), detail: T(80), rating: { kind: 'int', min: 1, max: 5 }, image: { kind: 'image' }, alt: T(120),
  } } },
};

export const TEMPLATES: Record<string, Template> = { bags: BAGS, kit: KIT };

/** 2.146: the focus class — only a value of HERO_FOCUS other than the default (center) */
export const heroFocus = (settings: Record<string, unknown>): string =>
  settings.focus === 'left' || settings.focus === 'right' ? ` hero-focus-${settings.focus}` : '';
/** 2.130: the hero's opening animation — only when the business turned it on ('on'); anything else (absent, '', junk) is off */
export const heroReveal = (settings: Record<string, unknown>): boolean => settings.reveal === 'on';
/** 2.130: the hero's top picture — only a picture that passes safeImage (https), with its words (else alt="" — decorative: the
 *  title is already read, a screen reader must not say it twice), the side it sits on (default left) and where it enters from
 *  (default left); null = no layer */
export function heroLayer(settings: Record<string, unknown>): { src: string; alt: string; side: LayerSide; from: LayerFrom } | null {
  const src = safeImage(settings.layer);
  if (!src) return null;
  const alt = typeof settings.layerAlt === 'string' && settings.layerAlt.trim() ? settings.layerAlt.trim() : '';
  const side = (LAYER_SIDES as readonly unknown[]).includes(settings.layerSide) ? settings.layerSide as LayerSide : 'left';
  const from = (LAYER_FROM as readonly unknown[]).includes(settings.layerFrom) ? settings.layerFrom as LayerFrom : 'left';
  return { src, alt, side, from };
}

/** 2.132: a comparison that shows — both pictures (https); alt: its words, else the caption, else '' (the section's title is used) */
export interface BeforeAfter { before: string; after: string; caption: string; alt: string }
export function beforeAfterItems(v: unknown): BeforeAfter[] {
  return (Array.isArray(v) ? v : []).flatMap((r) => {
    const o = r && typeof r === 'object' ? r as Record<string, unknown> : {};
    const before = safeImage(o.before), after = safeImage(o.after);
    if (!before || !after) return [];
    const caption = typeof o.caption === 'string' ? o.caption.trim() : '';
    const alt = typeof o.alt === 'string' && o.alt.trim() ? o.alt.trim() : caption;
    return [{ before, after, caption, alt }];
  });
}
/** 2.132: a trust item that shows — words (a value or a label), or a logo with its own words (alt) */
export interface TrustItem { value: string; label: string; image: string | null; alt: string }
export function trustItems(v: unknown): TrustItem[] {
  return (Array.isArray(v) ? v : []).flatMap((r) => {
    const o = r && typeof r === 'object' ? r as Record<string, unknown> : {};
    const s = (k: string) => (typeof o[k] === 'string' ? (o[k] as string).trim() : '');
    const image = safeImage(o.image);
    const words = [s('value'), s('label')].filter(Boolean).join(' ');
    if (!words && !(image && s('alt'))) return [];   // a logo with no words at all is not shown (a screen reader would have nothing)
    // a logo beside the item's own words: its alt (else "" — the words are read already, never twice)
    return [{ value: s('value'), label: s('label'), image, alt: image ? s('alt') : '' }];
  });
}
/** 2.132: a testimonial that shows — its words are required; stars only 1–5 (else none) */
export interface Testimonial { quote: string; name: string; detail: string; rating: number | null; image: string | null; alt: string }
export function testimonialItems(v: unknown): Testimonial[] {
  return (Array.isArray(v) ? v : []).flatMap((r) => {
    const o = r && typeof r === 'object' ? r as Record<string, unknown> : {};
    const s = (k: string) => (typeof o[k] === 'string' ? (o[k] as string).trim() : '');
    if (!s('quote')) return [];
    const rating = typeof o.rating === 'number' && Number.isInteger(o.rating) && o.rating >= 1 && o.rating <= 5 ? o.rating : null;
    const image = safeImage(o.image);
    return [{ quote: s('quote'), name: s('name'), detail: s('detail'), rating, image, alt: image ? s('alt') || s('name') : '' }];
  });
}
/** 2.132: the WhatsApp bar's default words, and its length (the dashboard's STICKY_CTA_TEXT / STICKY_CTA_MAX — a test compares) */
export const STICKY_CTA_TEXT = 'שאלה בוואטסאפ';
export const STICKY_CTA_MAX = 40;
/** 2.132: the WhatsApp bar is not shown on these pages (buying: the cart's and the payment's own buttons are at the bottom) */
export const noStickyCta = (path: string) => /^\/(cart|checkout|pay-mock)(\/|$)/.test(path);

const HEX = /^#[0-9a-fA-F]{6}$/;
const SLUG = /^[a-z0-9א-ת]+(-[a-z0-9א-ת]+)*$/;
/** a kit picture's file name (the same rule as kit-images.ts) */
const KIT_FILE = /^[a-z0-9-]{1,60}\.webp$/;
/** a link the storefront may render: a path of the store, an https address, or one of the store's contact actions */
export function safeHref(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (s === 'whatsapp' || s === '#contact') return s;
  if (s.length > 300 || /[\s<>"'\\]/.test(s)) return null;
  if (/^\/(?!\/)/.test(s) || s === '/') return s;
  if (/^https:\/\/[^/]/.test(s)) { try { return new URL(s).protocol === 'https:' ? s : null; } catch { return null; } }
  return null;
}
export const safeImage = (v: unknown): string | null =>
  typeof v === 'string' && /^https:\/\/[^\s<>"'\\]+$/.test(v.trim()) && v.trim().length <= 500 ? v.trim() : null;

function clean(field: Field, v: unknown): unknown {
  switch (field.kind) {
    case 'text': return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, field.max) : undefined;
    case 'longtext': return typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim().slice(0, field.max) : undefined;
    case 'href': return v === '' ? '' : safeHref(v) ?? undefined;
    case 'image': return v === '' ? '' : safeImage(v) ?? undefined;
    case 'int': return typeof v === 'number' && Number.isInteger(v) && v >= field.min && v <= field.max ? v : undefined;
    case 'choice': return typeof v === 'string' && field.values.includes(v) ? v : undefined;
    case 'slug': return v === '' || (typeof v === 'string' && SLUG.test(v) && v.length <= 80) ? v : undefined;
    case 'kitfile': return v === '' || (typeof v === 'string' && KIT_FILE.test(v)) ? v : undefined;
    case 'hex': return v === '' ? '' : typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : undefined;
    case 'list': {
      if (!Array.isArray(v)) return undefined;
      return v.slice(0, field.max).flatMap((row) => {
        if (!row || typeof row !== 'object') return [];
        const out: Record<string, unknown> = {};
        for (const [k, f] of Object.entries(field.item)) { const c = clean(f, (row as Record<string, unknown>)[k]); out[k] = c ?? ''; }
        return Object.values(out).some((x) => x !== '') ? [out] : [];
      });
    }
  }
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

const SECTION_ID = /^[a-z][a-z0-9-]{0,30}$/;
/** a section the settings bring (an open template): its type must be known, its values start empty */
function ownSection(r: Record<string, unknown>): Section | undefined {
  if (typeof r.id !== 'string' || !SECTION_ID.test(r.id) || typeof r.type !== 'string' || !(r.type in SCHEMA)) return undefined;
  const type = r.type as SectionType;
  const settings: Record<string, unknown> = {};
  for (const [k, f] of Object.entries(SCHEMA[type])) settings[k] = f.kind === 'list' ? [] : '';
  return { id: r.id, type, hidden: false, settings };
}

/** a kit's design defaults (generated from the dashboard's kits/ by scripts/kits.mjs — data only, checked like the rest) */
interface KitDesign { design: unknown; chrome: unknown; commerce: unknown; sections: Record<string, string> }
const kitDesign = (kit: string | null): KitDesign | null => (kit && Object.hasOwn(KIT_DESIGNS, kit) ? (KIT_DESIGNS as Record<string, KitDesign>)[kit] : null);

/** the template's sections, the business's order and visibility, every setting checked */
function mergeSections(base: Section[], raw: unknown, open = false, kit: KitDesign | null = null): Section[] {
  const byId = new Map(base.map((s) => [s.id, s]));
  const out: Section[] = [];
  const seen = new Set<string>();
  const list = Array.isArray(raw) ? raw.slice(0, 30) : [];
  for (const o of list) {
    const r = obj(o);
    const known = typeof r.id === 'string' ? byId.get(r.id) : undefined;
    // an open template: a section of the settings with its own type (a known id keeps its type — the type is not changed)
    const def = known && (!open || r.type === undefined || r.type === known.type) ? known : open && !known ? ownSection(r) : undefined;
    if (!def || seen.has(def.id)) continue;
    seen.add(def.id);
    const settings = { ...def.settings };
    for (const [k, v] of Object.entries(obj(r.settings))) {
      const f = SCHEMA[def.type][k];
      if (!f) continue;
      const c = clean(f, v);
      if (c !== undefined) settings[k] = c;
    }
    const hiddenOn = hiddenOnOf(r.hiddenOn);
    // 2.68: the section's own design — steps of the scales only (builder-registry.ts)
    const style = cleanStyle(r.style), responsive = cleanResponsive(r.responsive);
    const columns = def.type === 'custom' ? cleanColumns(r.columns) : undefined;
    out.push({ ...def, hidden: typeof r.hidden === 'boolean' ? r.hidden : def.hidden, settings, variant: sectionVariant(def.type, r.variant, kit?.sections[def.id]), ...(hiddenOn.length ? { hiddenOn } : {}), ...(columns ? { columns } : {}),
      ...(Object.keys(style).length ? { style } : {}), ...(Object.keys(responsive).length ? { responsive } : {}) });
  }
  // an open template with sections of its own shows exactly those; otherwise the template's missing ones are added
  if (!(open && out.length)) for (const s of base) if (!seen.has(s.id)) out.push({ ...s, variant: sectionVariant(s.type, undefined, kit?.sections[s.id]) });
  return out;
}

export { contrast, onColor } from './theme-tokens';

export function resolveTheme(templateId: string, raw: unknown): Theme {
  const t = TEMPLATES[templateId] ?? TEMPLATES.bags;
  const o = obj(raw);
  const colors: Colors = { ...t.colors };
  for (const [k, v] of Object.entries(obj(o.colors))) if (k in colors && typeof v === 'string' && HEX.test(v)) (colors as unknown as Record<string, string>)[k] = v.toLowerCase();
  // never unreadable: text on the background below 4.5:1 → the template's pair
  if (contrast(colors.text, colors.background) < 4.5) { colors.text = t.colors.text; colors.background = t.colors.background; }
  if (contrast(colors.muted, colors.background) < 4.5) colors.muted = contrast(t.colors.muted, colors.background) >= 4.5 ? t.colors.muted : colors.text;
  const a = obj(o.announcement);
  const p = obj(o.product);
  const kit = typeof o.kit === 'string' && /^[a-z][a-z0-9-]{1,30}$/.test(o.kit) ? o.kit : null;
  const kd = kitDesign(kit);
  return {
    template: t.id,
    kit,
    design: layered(DESIGN, o.design, kd?.design),
    chrome: layered(CHROME, o.chrome, kd?.chrome),
    ctaText: (clean(T(STICKY_CTA_MAX), obj(o.chrome).stickyCtaText) as string | undefined) ?? '',
    commerce: layered(COMMERCE, o.commerce, kd?.commerce),
    business: businessOf(o.business),
    colors,
    font: FONTS.includes(o.font as Font) ? (o.font as Font) : t.font,
    art: o.art === 'bag' || o.art === 'plain' ? o.art : t.art,
    radius: (['none', 'small', 'medium', 'large'] as const).includes(o.radius as Radius) ? (o.radius as Radius) : t.radius,
    announcement: {
      enabled: typeof a.enabled === 'boolean' ? a.enabled : t.announcement.enabled,
      text: (clean(T(120), a.text) as string | undefined) ?? t.announcement.text,
      href: (clean({ kind: 'href' }, a.href) as string | undefined) ?? t.announcement.href,
    },
    product: {
      related: typeof p.related === 'boolean' ? p.related : t.product.related,
      whatsapp: typeof p.whatsapp === 'boolean' ? p.whatsapp : t.product.whatsapp,
    },
    sections: mergeSections(t.sections, o.sections, t.open, kd),
  };
}

/** the <body>'s classes: one per design choice (lib/variants.ts) */
export const themeClasses = (t: Theme) => bodyClasses(t.design, t.chrome, t.commerce);

/** the theme as CSS variables (every value checked above: hex colours, fixed sizes, a font from a fixed list) */
export function themeCss(t: Theme): string {
  const vars = tokenVars(t.colors, t.font, t.radius) ?? [];
  // 2.101: a dark background's own colours (theme-tokens.ts) — nothing for a light one
  const dark = darkVars(t.colors);
  return `:root{${vars.map(([k, v]) => `${k}:${v}`).join(';')}}` + (dark ? `:root{${dark.map(([k, v]) => `${k}:${v}`).join(';')}}` : '')
    + (t.art === 'bag' ? '.plain-art{display:none}' : '.bag-art{display:none}') + kitImageCss(t.kit);
}
