/**
 * What the dashboard's "עיצוב" screen edits of a template (2.55) — and the template's own values, to start from.
 * The template lives in the storefront (storefront/src/templates/bags.ts) and the storefront checks every value it is
 * given; this file is the editor's side of the same contract: the sections, their fields (with Hebrew labels), and a copy
 * of the template's defaults — tests/store-theme.test.ts fails if the copy and the storefront's template drift apart.
 * The dashboard never imports the storefront and the storefront never imports this.
 * 2.58 (starter kits): the template "kit" is open — a kit's sections, with their types, are in the saved settings; the
 * editor works on them the same way. Gallery and newsletter are new kinds of sections; font and art are new settings.
 */
/** kitpick (2.66): which of the kit's two wide hero pictures shows while there is no picture of the business — 1 or 2 */
/** 2.101: kitfile — one of the kit's pictures by its file (bag-007.webp), shown while the row has no picture of its own;
 *  color — #rrggbb (a model's brand colour, for its drawing); qty — a whole number from 1 (a minimum order), or empty */
/** toggle (2.102): a switch — 'on' or '' (the contact section's request form) */
/** choice (2.130): one of a fixed list (options — the storefront's values, with Hebrew labels); empty = the first */
/** requiredWith (2.130): the field must be filled when that field of the same section has a value (a picture's words) */
/** showWith (2.130): the field is shown only while that field of the same section has a value (the top picture's side, way in
 *  and words — they mean nothing without it; fieldShown) */
/** cutout (2.130): a picture meant to have no background — the editor warns when this browser saved it as JPEG (white) */
/** rating (2.132): a testimonial's stars — a whole number 1–5, or empty (no stars shown) */
export type FieldKind = 'text' | 'longtext' | 'link' | 'image' | 'number' | 'side' | 'collection' | 'kitpick' | 'kitfile' | 'color' | 'qty' | 'toggle' | 'choice' | 'rating';
export interface FieldDef { key: string; label: string; kind: FieldKind; max?: number; hint?: string; options?: { value: string; label: string }[]; requiredWith?: string; showWith?: string; cutout?: boolean }
/** fold (2.101): a long list — each row closed under its "fold" field (a catalog's 60 models), opened one at a time */
export interface ListDef { key: 'items'; label: string; max: number; fields: FieldDef[]; add: string; fold?: string }
import { CHROME_OPTIONS, cleanGroup, COMMERCE_OPTIONS, ctaTextOf, DESIGN_OPTIONS, sectionVariantOk, type Overrides } from './variants';
import { cleanColumns, cleanResponsive, cleanStyle, type Column, type Responsive, type StyleValues } from './builder-registry';
import { businessDraftOf, businessErrors, businessSettings, type BusinessDraft } from './business';

export type SectionType = 'hero' | 'collections' | 'products' | 'imageText' | 'steps' | 'faq' | 'contact' | 'text' | 'gallery' | 'newsletter' | 'custom' | 'cards' | 'showcase'
  | 'beforeAfter' | 'trust' | 'testimonials';
/** soon: the storefront does not show it yet (the newsletter waits for the consent to marketing of stage 5) */
export interface SectionDef { type: SectionType; label: string; fields: FieldDef[]; list?: ListDef; soon?: string }
/** variant (2.63): the layout the business picked for this section — absent = the kit's (variants.ts) */
/** columns (2.67): only a free section ("custom") — its columns and their blocks (builder-registry.ts) */
export interface Section { id: string; type: SectionType; hidden: boolean; settings: Record<string, unknown>; variant?: string; hiddenOn?: Device[]; columns?: Column[]; style?: StyleValues; responsive?: Responsive }
/** 2.66: a screen — the same names as the storefront (lib/theme.ts): a phone, a tablet, a computer */
export type Device = 'base' | 'md' | 'lg';
export const DEVICES: { id: Device; label: string; width: number }[] = [
  { id: 'base', label: 'טלפון', width: 390 }, { id: 'md', label: 'טאבלט', width: 820 }, { id: 'lg', label: 'מחשב', width: 1280 },
];
/** the devices a section is hidden on: known ones, once each, in order — never all three (that is "hidden") */
export function hiddenOnOf(v: unknown): Device[] {
  const on = Array.isArray(v) ? DEVICES.map((d) => d.id).filter((d) => v.includes(d)) : [];
  return on.length === DEVICES.length ? [] : on;
}
export interface Colors { background: string; surface: string; text: string; muted: string; primary: string; accent: string; accentSoft: string; border: string }
export type Radius = 'none' | 'small' | 'medium' | 'large';
export type Font = 'heebo' | 'rubik' | 'assistant' | 'frank';
export type Art = 'bag' | 'plain';
export const FONTS: { id: Font; label: string }[] = [
  { id: 'heebo', label: 'Heebo — נקי ומודרני' }, { id: 'rubik', label: 'Rubik — עגול וידידותי' },
  { id: 'assistant', label: 'Assistant — דק ואלגנטי' }, { id: 'frank', label: 'Frank Ruhl — קלאסי, עם סריפים' },
];
export interface Template {
  id: string; name: string; colors: Colors; font: Font; art: Art; radius: Radius; open?: boolean;
  announcement: { enabled: boolean; text: string; href: string };
  product: { related: boolean; whatsapp: boolean };
  sections: Section[];
}

const LINK_HINT = 'כתובת באתר (למשל /collections/all), קישור https, או whatsapp';
// 2.126: the words a screen reader says for the business's own picture (storefront: components/sections)
const ALT_HINT = 'מה רואים בתמונה, במשפט קצר. ריק = הכותרת.';
const KITFILE_HINT = 'למשל bag-007.webp — מוצגת רק כשאין תמונה שלכם. ריק = ציור.';
// 2.130: the same values as the storefront (lib/theme.ts LAYER_SIDES / LAYER_FROM) — physical sides, the same in RTL
const LAYER_HINT = 'הטקסט של הפתיח עובר לצד השני.';
export const LAYER_SIDE_OPTIONS = [{ value: 'left', label: 'שמאל' }, { value: 'right', label: 'ימין' }];
// 2.146: the storefront's HERO_FOCUS (lib/theme.ts) — which side of the picture stays in sight when it is cropped
export const HERO_FOCUS_OPTIONS = [{ value: 'left', label: 'שמאל' }, { value: 'center', label: 'מרכז' }, { value: 'right', label: 'ימין' }];
export const LAYER_FROM_OPTIONS = [
  { value: 'left', label: 'משמאל' }, { value: 'right', label: 'מימין' }, { value: 'bottom', label: 'מלמטה' },
  { value: 'top', label: 'מלמעלה' }, { value: 'fade', label: 'הופעה הדרגתית' },
];
export const SECTION_DEFS: Record<SectionType, SectionDef> = {
  hero: { type: 'hero', label: 'פתיח', fields: [
    { key: 'eyebrow', label: 'שורה קטנה מעל הכותרת', kind: 'text', max: 60 },
    { key: 'title', label: 'כותרת', kind: 'text', max: 90 },
    { key: 'subtitle', label: 'טקסט', kind: 'longtext', max: 300 },
    { key: 'primaryLabel', label: 'כפתור ראשי', kind: 'text', max: 30 },
    { key: 'primaryHref', label: 'לאן הכפתור הראשי מוביל', kind: 'link', hint: LINK_HINT },
    { key: 'secondaryLabel', label: 'כפתור שני', kind: 'text', max: 30 },
    { key: 'secondaryHref', label: 'לאן הכפתור השני מוביל', kind: 'link', hint: LINK_HINT },
    { key: 'image', label: 'תמונה (בלי תמונה מוצגת התמונה של הערכה, או ציור)', kind: 'image' },
    { key: 'alt', label: 'תיאור התמונה (לקוראי מסך)', kind: 'text', max: 120, hint: ALT_HINT },
    { key: 'kitImage', label: 'איזו תמונה של הערכה', kind: 'kitpick' },
    // 2.146: the part of the picture that stays in sight when a phone crops it (storefront: heroFocus, .hero-focus-*)
    { key: 'focus', label: 'נקודת מיקוד — איזה צד של התמונה נשאר כשהיא נחתכת', kind: 'choice', options: HERO_FOCUS_OPTIONS, hint: 'כשהתמונה רחבה והמסך צר (בעיקר בטלפון), רואים רק חלק ממנה. בחרו את הצד שבו האנשים או המוצר. חל רק על תמונה שהעליתם.' },
    // 2.130: the opening animation (storefront: .hero--reveal) — off unless turned on
    { key: 'reveal', label: 'אנימציית פתיחה — התמונה והכותרת נכנסות בהדרגה כשהעמוד נטען', kind: 'toggle' },
    // 2.130: a second picture over the first (a cut-out — the owner's photo), its side and its way in (storefront: heroLayer)
    { key: 'layer', label: 'תמונה עליונה (שכבה) — תמונה בלי רקע שיושבת מעל תמונת הרקע', kind: 'image', cutout: true },
    { key: 'layerAlt', label: 'תיאור התמונה העליונה (לקוראי מסך)', kind: 'text', max: 120, hint: 'מה רואים בתמונה, במשפט קצר. חובה כשיש תמונה עליונה.', requiredWith: 'layer', showWith: 'layer' },
    { key: 'layerSide', label: 'באיזה צד התמונה העליונה', kind: 'choice', options: LAYER_SIDE_OPTIONS, showWith: 'layer', hint: LAYER_HINT },
    { key: 'layerFrom', label: 'מאיפה התמונה העליונה נכנסת (כשאנימציית הפתיחה פועלת)', kind: 'choice', options: LAYER_FROM_OPTIONS, showWith: 'layer' },
  ] },
  collections: { type: 'collections', label: 'סוגי מוצרים (קולקציות)', fields: [
    { key: 'title', label: 'כותרת', kind: 'text', max: 80 },
    { key: 'subtitle', label: 'טקסט', kind: 'longtext', max: 200 },
  ] },
  products: { type: 'products', label: 'מוצרים נבחרים', fields: [
    { key: 'title', label: 'כותרת', kind: 'text', max: 80 },
    { key: 'collection', label: 'מאיזו קולקציה (ריק = החדשים באתר)', kind: 'collection' },
    { key: 'limit', label: 'כמה מוצרים', kind: 'number' },
    { key: 'buttonLabel', label: 'כפתור "לכל המוצרים"', kind: 'text', max: 30 },
  ] },
  imageText: { type: 'imageText', label: 'תמונה וטקסט', fields: [
    { key: 'title', label: 'כותרת', kind: 'text', max: 90 },
    { key: 'text', label: 'טקסט', kind: 'longtext', max: 800 },
    { key: 'image', label: 'תמונה', kind: 'image' },
    { key: 'alt', label: 'תיאור התמונה (לקוראי מסך)', kind: 'text', max: 120, hint: ALT_HINT },
    { key: 'buttonLabel', label: 'כפתור', kind: 'text', max: 30 },
    { key: 'buttonHref', label: 'לאן הכפתור מוביל', kind: 'link', hint: LINK_HINT },
    { key: 'imageSide', label: 'צד התמונה', kind: 'side' },
  ] },
  steps: { type: 'steps', label: 'איך זה עובד', fields: [{ key: 'title', label: 'כותרת', kind: 'text', max: 80 }],
    list: { key: 'items', label: 'שלבים', max: 6, add: '+ שלב', fields: [{ key: 'title', label: 'שלב', kind: 'text', max: 60 }, { key: 'text', label: 'הסבר', kind: 'longtext', max: 240 }] } },
  faq: { type: 'faq', label: 'שאלות נפוצות', fields: [{ key: 'title', label: 'כותרת', kind: 'text', max: 80 }],
    list: { key: 'items', label: 'שאלות', max: 12, add: '+ שאלה', fields: [{ key: 'q', label: 'שאלה', kind: 'text', max: 160 }, { key: 'a', label: 'תשובה', kind: 'longtext', max: 1200 }] } },
  contact: { type: 'contact', label: 'יצירת קשר', fields: [
    { key: 'title', label: 'כותרת', kind: 'text', max: 80 },
    { key: 'text', label: 'טקסט', kind: 'longtext', max: 400 },
    // 2.102: a request form — every request becomes a contact in "לידים" and goes to its department on WhatsApp
    { key: 'form', label: 'טופס פנייה באתר (כל פנייה נכנסת ללידים)', kind: 'toggle' },
    { key: 'topics', label: 'נושאים לבחירה בטופס (מופרדים בפסיק, לא חובה)', kind: 'text', max: 200 },
  ] },
  text: { type: 'text', label: 'טקסט', fields: [{ key: 'title', label: 'כותרת', kind: 'text', max: 90 }, { key: 'text', label: 'טקסט', kind: 'longtext', max: 2000 }] },
  gallery: { type: 'gallery', label: 'גלריה (לפני ואחרי, אינסטגרם)', fields: [
    { key: 'title', label: 'כותרת', kind: 'text', max: 80 },
    { key: 'text', label: 'טקסט', kind: 'longtext', max: 300 },
    { key: 'buttonLabel', label: 'כפתור', kind: 'text', max: 30 },
    { key: 'buttonHref', label: 'לאן הכפתור מוביל (למשל הקישור לאינסטגרם)', kind: 'link', hint: LINK_HINT },
  ], list: { key: 'items', label: 'תמונות', max: 8, add: '+ תמונה', fields: [{ key: 'image', label: 'תמונה', kind: 'image' }, { key: 'caption', label: 'כיתוב', kind: 'text', max: 80 },
    // 2.129: a picture may lead to a page (a treatment, a course) — and then it must have words (alt, else the caption)
    { key: 'alt', label: 'תיאור התמונה (לקוראי מסך)', kind: 'text', max: 120, hint: 'מה רואים בתמונה, במשפט קצר. ריק = הכיתוב.' },
    { key: 'href', label: 'לאן התמונה מובילה (לא חובה)', kind: 'link', hint: LINK_HINT }] } },
  // 2.67: columns and blocks (builder-registry.ts) — its content is not fields but `columns`
  custom: { type: 'custom', label: 'חלק חופשי (עמודות)', fields: [] },
  // 2.101: cards with a picture each — categories, finishes, numbered steps or banners (the layout: variants.ts)
  cards: { type: 'cards', label: 'כרטיסים עם תמונה', fields: [
    { key: 'title', label: 'כותרת', kind: 'text', max: 80 },
    { key: 'subtitle', label: 'טקסט', kind: 'longtext', max: 300 },
  ], list: { key: 'items', label: 'כרטיסים', max: 8, add: '+ כרטיס', fields: [
    { key: 'title', label: 'כותרת', kind: 'text', max: 60 },
    { key: 'text', label: 'טקסט', kind: 'longtext', max: 240 },
    { key: 'image', label: 'תמונה (בלי תמונה מוצגת התמונה של הערכה, או ציור)', kind: 'image' },
    { key: 'alt', label: 'תיאור התמונה (לקוראי מסך)', kind: 'text', max: 120, hint: ALT_HINT },
    { key: 'pic', label: 'תמונה של הערכה (שם הקובץ)', kind: 'kitfile', hint: KITFILE_HINT },
    { key: 'href', label: 'לאן הכרטיס מוביל (לא חובה)', kind: 'link', hint: `${LINK_HINT}, או חלק בעמוד הבית (/#catalog)` },
    { key: 'label', label: 'מילים על הקישור', kind: 'text', max: 30 },
  ] } },
  // 2.101: a catalog of models — not products: no price and no cart; each one asks for a quote on WhatsApp
  showcase: { type: 'showcase', label: 'קטלוג דגמים (הצעת מחיר)', fields: [
    { key: 'title', label: 'כותרת', kind: 'text', max: 80 },
    { key: 'subtitle', label: 'טקסט', kind: 'longtext', max: 300 },
    { key: 'buttonLabel', label: 'כפתור בכל דגם (ריק = "בקשת הצעת מחיר")', kind: 'text', max: 30 },
  ], list: { key: 'items', label: 'דגמים', max: 60, add: '+ דגם', fold: 'name', fields: [
    { key: 'name', label: 'שם הדגם', kind: 'text', max: 60 },
    { key: 'brand', label: 'מותג', kind: 'text', max: 40 },
    { key: 'color', label: 'צבע המותג (לציור, כשאין תמונה)', kind: 'color' },
    { key: 'category', label: 'קטגוריה (לסינון)', kind: 'text', max: 40 },
    { key: 'material', label: 'חומר (לסינון)', kind: 'text', max: 40 },
    { key: 'handle', label: 'ידית (לסינון)', kind: 'text', max: 40 },
    { key: 'finish', label: 'גימור', kind: 'text', max: 40 },
    { key: 'shape', label: 'צורה', kind: 'text', max: 40 },
    { key: 'minQty', label: 'כמות מינימום', kind: 'qty' },
    { key: 'text', label: 'תיאור קצר', kind: 'longtext', max: 240 },
    { key: 'image', label: 'תמונה (בלי תמונה מוצגת התמונה של הערכה, או ציור בצבע המותג)', kind: 'image' },
    { key: 'pic', label: 'תמונה של הערכה (שם הקובץ)', kind: 'kitfile', hint: KITFILE_HINT },
  ] } },
  // 2.132: sales and trust blocks, for every store (none of them in a kit — the business adds them; nothing shows until it fills them)
  // before / after: two pictures of the same thing, compared with a slider (storefront: BeforeAfter); both pictures required
  beforeAfter: { type: 'beforeAfter', label: 'לפני ואחרי (השוואה)', fields: [
    { key: 'title', label: 'כותרת', kind: 'text', max: 80 },
    { key: 'text', label: 'טקסט', kind: 'longtext', max: 300 },
  ], list: { key: 'items', label: 'השוואות', max: 6, add: '+ השוואה', fields: [
    { key: 'before', label: 'תמונה — לפני', kind: 'image' },
    { key: 'after', label: 'תמונה — אחרי', kind: 'image' },
    { key: 'caption', label: 'כיתוב', kind: 'text', max: 80 },
    { key: 'alt', label: 'מה רואים בתמונות (לקוראי מסך)', kind: 'text', max: 120, hint: 'במשפט קצר, בלי "לפני" ו"אחרי" — הם נוספים לבד. ריק = הכיתוב.' },
  ] } },
  // a trust bar: a number and a few words each ("15+" "שנות ניסיון"), or a logo (a certificate, a brand one works with)
  trust: { type: 'trust', label: 'מספרים ואמון', fields: [
    { key: 'title', label: 'כותרת (לא חובה)', kind: 'text', max: 80 },
  ], list: { key: 'items', label: 'פריטים', max: 6, add: '+ פריט', fields: [
    { key: 'value', label: 'מספר או מילה בולטת (למשל 15+)', kind: 'text', max: 20 },
    { key: 'label', label: 'מה זה (למשל שנות ניסיון)', kind: 'text', max: 60 },
    { key: 'image', label: 'לוגו (לא חובה)', kind: 'image' },
    { key: 'alt', label: 'מה כתוב בלוגו (לקוראי מסך)', kind: 'text', max: 120, hint: 'ריק = המילים של הפריט.' },
  ] } },
  // testimonials: only real words of real customers — the editor says so; stars optional
  testimonials: { type: 'testimonials', label: 'המלצות לקוחות', fields: [
    { key: 'title', label: 'כותרת', kind: 'text', max: 80 },
  ], list: { key: 'items', label: 'המלצות', max: 12, add: '+ המלצה', fold: 'name', fields: [
    { key: 'quote', label: 'מה הלקוח/ה כתב/ה', kind: 'longtext', max: 600, hint: 'רק המלצה אמיתית, במילים של הלקוח/ה ובאישורם.' },
    { key: 'name', label: 'שם', kind: 'text', max: 60 },
    { key: 'detail', label: 'פרט נוסף (למשל הטיפול או המוצר)', kind: 'text', max: 80 },
    { key: 'rating', label: 'כוכבים', kind: 'rating' },
    { key: 'image', label: 'תמונה (לא חובה)', kind: 'image' },
    { key: 'alt', label: 'תיאור התמונה (לקוראי מסך)', kind: 'text', max: 120, hint: 'ריק = השם.' },
  ] } },
  newsletter: { type: 'newsletter', label: 'הרשמה לדיוור', soon: 'יוצג באתר רק כשההרשמה לדיוור תיבנה, עם הסכמה לקבלת דיוור (שלב 5).', fields: [
    { key: 'title', label: 'כותרת', kind: 'text', max: 80 },
    { key: 'text', label: 'טקסט', kind: 'longtext', max: 300 },
  ] },
};

/** "שקיות ממותגות" — a copy of storefront/src/templates/bags.ts (the test keeps them equal) */
export const BAGS: Template = {
  id: 'bags',
  name: 'שקיות ממותגות',
  colors: {
    background: '#fbf8f3', surface: '#ffffff', text: '#1f1b16', muted: '#5f574e', primary: '#1f1b16',
    accent: '#8a5a2b', accentSoft: '#f1e6d6', border: '#e7ddcf',
  },
  font: 'heebo',
  art: 'bag',
  radius: 'medium',
  announcement: { enabled: true, text: 'שקיות ממותגות לעסקים — עם הלוגו שלכם', href: '/collections/all' },
  product: { related: true, whatsapp: true },
  sections: [
    { id: 'hero', type: 'hero', hidden: false, settings: {
      eyebrow: 'שקיות ממותגות',
      title: 'הלוגו שלכם, על כל שקית',
      subtitle: 'שקיות לעסקים בהדפסה לפי המידה שלכם. בוחרים דגם, שולחים לוגו — ומקבלים שקיות מוכנות.',
      primaryLabel: 'לכל השקיות', primaryHref: '/collections/all',
      secondaryLabel: 'שאלה בוואטסאפ', secondaryHref: 'whatsapp',
      image: '',
    } },
    { id: 'collections', type: 'collections', hidden: false, settings: { title: 'סוגי שקיות', subtitle: '' } },
    { id: 'featured', type: 'products', hidden: false, settings: { title: 'הכי מבוקשות', collection: '', limit: 8, buttonLabel: 'לכל השקיות' } },
    { id: 'about', type: 'imageText', hidden: false, settings: {
      title: 'למה שקית ממותגת?',
      text: 'שקית עם הלוגו ממשיכה ללכת עם הלקוח גם אחרי הקנייה. היא חלק מהחוויה, והיא מזכירה את העסק בכל מקום שהיא מגיעה אליו.',
      image: '', buttonLabel: 'לקטלוג', buttonHref: '/collections/all', imageSide: 'start',
    } },
    { id: 'steps', type: 'steps', hidden: false, settings: {
      title: 'איך זה עובד',
      items: [
        { title: 'בוחרים שקית', text: 'דגם, מידה וצבע מהקטלוג.' },
        { title: 'שולחים לוגו', text: 'קובץ של הלוגו, ואם יש — גם הנחיות להדפסה.' },
        { title: 'מאשרים', text: 'מקבלים את כל הפרטים ומאשרים לפני ההדפסה.' },
        { title: 'מקבלים', text: 'השקיות מגיעות מודפסות ומוכנות.' },
      ],
    } },
    { id: 'faq', type: 'faq', hidden: true, settings: { title: 'שאלות נפוצות', items: [] } },
    { id: 'contact', type: 'contact', hidden: false, settings: { title: 'נדבר?', text: 'שאלה על דגם, כמויות או הדפסה — כתבו לנו ונחזור אליכם.' } },
  ],
};
/** "kit" — a copy of storefront/src/templates/kit.ts (the test keeps them equal): what an open template shows before settings */
export const KIT: Template = {
  id: 'kit',
  name: 'ערכת הקמה',
  open: true,
  colors: {
    background: '#fafafa', surface: '#ffffff', text: '#1a1a1a', muted: '#595959', primary: '#1a1a1a',
    accent: '#2f5d8a', accentSoft: '#e8eef5', border: '#e2e2e2',
  },
  font: 'heebo',
  art: 'plain',
  radius: 'medium',
  announcement: { enabled: false, text: '', href: '' },
  product: { related: true, whatsapp: true },
  sections: [
    { id: 'hero', type: 'hero', hidden: false, settings: {
      eyebrow: '', title: '', subtitle: '', primaryLabel: 'לכל המוצרים', primaryHref: '/collections/all',
      secondaryLabel: 'שאלה בוואטסאפ', secondaryHref: 'whatsapp', image: '',
    } },
    { id: 'featured', type: 'products', hidden: false, settings: { title: 'חדש באתר', collection: '', limit: 8, buttonLabel: 'לכל המוצרים' } },
    { id: 'collections', type: 'collections', hidden: false, settings: { title: 'קטגוריות', subtitle: '' } },
    { id: 'contact', type: 'contact', hidden: false, settings: { title: 'יצירת קשר', text: '' } },
  ],
};
export const TEMPLATES: Record<string, Template> = { bags: BAGS, kit: KIT };

/** the editor's state: the template's values with what the business saved over them (only known keys) */
export interface Draft {
  colors: Colors;
  font: Font;
  art: Art;
  /** the starter kit applied (2.58) — the texts "חזרה לטקסט של הערכה" go back to; '' = none */
  kit: string;
  radius: Radius;
  announcement: { enabled: boolean; text: string; href: string };
  product: { related: boolean; whatsapp: boolean };
  sections: Section[];
  /** 2.63: the business's own design choices — only what it picked (the rest comes from the kit) */
  overrides: Overrides;
  /** 2.133: "עסק מקומי (לגוגל)" — settings.business (business.ts); absent = nothing saved, as before */
  business?: BusinessDraft;
  /** 2.136: the theme's texts in the site's other languages — settings.i18n ({en: {sections, announcement, ctaText, business}}),
   *  read by the storefront (lib/i18n/content.ts localizeTheme). Kept as it is here (i18nOf) and by settingsOf; from 2.138 the
   *  editors edit it and save through theme-i18n.ts savedSettings (pruned to what the site shows). Absent = none saved, as before */
  i18n?: Record<string, unknown>;
}
const HEX = /^#[0-9a-fA-F]{6}$/;
/** a kit picture's file name — the storefront's rule (lib/theme.ts) */
const KIT_FILE = /^[a-z0-9-]{1,60}\.webp$/;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

const SECTION_ID = /^[a-z][a-z0-9-]{0,30}$/;
/** a section the settings bring (an open template): a known type, its fields empty until the settings fill them */
function ownSection(r: Record<string, unknown>): Section | undefined {
  if (typeof r.id !== 'string' || !SECTION_ID.test(r.id) || typeof r.type !== 'string' || !(r.type in SECTION_DEFS)) return undefined;
  const def = SECTION_DEFS[r.type as SectionType];
  const settings: Record<string, unknown> = Object.fromEntries(def.fields.map((f) => [f.key, '']));
  if (def.list) settings.items = [];
  return { id: r.id, type: def.type, hidden: false, settings };
}

/** the chrome choices (from the lists) and (2.132) the WhatsApp bar's own words, only when there are some */
function chromeOf(raw: unknown): Overrides['chrome'] {
  const text = ctaTextOf(obj(raw).stickyCtaText);
  return { ...cleanGroup(CHROME_OPTIONS, raw), ...(text ? { stickyCtaText: text } : {}) };
}

export function draftOf(templateId: string, saved: unknown): Draft {
  const t = TEMPLATES[templateId] ?? BAGS;
  const o = obj(saved);
  const c = obj(o.colors), a = obj(o.announcement), p = obj(o.product);
  const pick = (k: keyof Colors) => (typeof c[k] === 'string' && HEX.test(c[k] as string) ? (c[k] as string).toLowerCase() : t.colors[k]);
  const byId = new Map(t.sections.map((s) => [s.id, s]));
  const sections: Section[] = [];
  for (const raw of Array.isArray(o.sections) ? o.sections.slice(0, 30) : []) {
    const r = obj(raw); const known = typeof r.id === 'string' ? byId.get(r.id) : undefined;
    // the same rule as the storefront: an open template takes a section of the settings with its own type
    const def = known && (!t.open || r.type === undefined || r.type === known.type) ? known : t.open && !known ? ownSection(r) : undefined;
    if (!def || sections.some((s) => s.id === def.id)) continue;
    const own: Section = { ...def, hidden: typeof r.hidden === 'boolean' ? r.hidden : def.hidden, settings: { ...def.settings, ...obj(r.settings) } };
    delete own.variant; delete own.hiddenOn; delete own.columns; delete own.style; delete own.responsive;
    if (def.type === 'custom') own.columns = cleanColumns(r.columns);
    if (sectionVariantOk(def.type, r.variant)) own.variant = r.variant;
    const hiddenOn = hiddenOnOf(r.hiddenOn);
    if (hiddenOn.length) own.hiddenOn = hiddenOn;
    // 2.68: the section's own design — steps of the scales only (builder-registry.ts)
    const style = cleanStyle(r.style), responsive = cleanResponsive(r.responsive);
    if (Object.keys(style).length) own.style = style;
    if (Object.keys(responsive).length) own.responsive = responsive;
    sections.push(own);
  }
  if (!(t.open && sections.length)) for (const s of t.sections) if (!sections.some((x) => x.id === s.id)) sections.push({ ...s, settings: { ...s.settings } });
  return {
    colors: {
      background: pick('background'), surface: pick('surface'), text: pick('text'), muted: pick('muted'), primary: pick('primary'),
      accent: pick('accent'), accentSoft: pick('accentSoft'), border: pick('border'),
    },
    font: FONTS.some((f) => f.id === o.font) ? (o.font as Font) : t.font,
    art: o.art === 'bag' || o.art === 'plain' ? o.art : t.art,
    kit: typeof o.kit === 'string' && /^[a-z][a-z0-9-]{1,30}$/.test(o.kit) ? o.kit : '',
    radius: (['none', 'small', 'medium', 'large'] as const).includes(o.radius as Radius) ? (o.radius as Radius) : t.radius,
    announcement: {
      enabled: typeof a.enabled === 'boolean' ? a.enabled : t.announcement.enabled,
      text: typeof a.text === 'string' ? a.text : t.announcement.text,
      href: typeof a.href === 'string' ? a.href : t.announcement.href,
    },
    product: { related: typeof p.related === 'boolean' ? p.related : t.product.related, whatsapp: typeof p.whatsapp === 'boolean' ? p.whatsapp : t.product.whatsapp },
    sections,
    overrides: { design: cleanGroup(DESIGN_OPTIONS, o.design), chrome: chromeOf(o.chrome), commerce: cleanGroup(COMMERCE_OPTIONS, o.commerce) },
    ...withBusiness(businessDraftOf(o.business)),
    ...withI18n(i18nOf(o.i18n)),
  };
}
function withBusiness(b: BusinessDraft | undefined) { return b ? { business: b } : {}; }

/** 2.136: the settings' whole size cap (store_theme_versions.settings, octet_length ≤ 200000 — migration 3400) */
export const SETTINGS_MAX_BYTES = 200_000;
const bytes = (s: string) => new TextEncoder().encode(s).length;
/**
 * 2.136 (review): settings.i18n as it is — a plain object (never an array, a class or a primitive) whose JSON fits the
 * settings' cap; else none (it could never have been saved: the database refuses settings over the cap). Kept verbatim: the
 * storefront checks every value again (localizeTheme), the dashboard never rewrites a translation it does not edit.
 */
export function i18nOf(v: unknown): Record<string, unknown> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return undefined;
  let json: string;
  try { json = JSON.stringify(v); } catch { return undefined; }
  if (json === '{}' || bytes(json) > SETTINGS_MAX_BYTES) return undefined;
  return v as Record<string, unknown>;
}
function withI18n(t: Record<string, unknown> | undefined) { return t ? { i18n: t } : {}; }

/** what is saved in store_theme_versions.settings: the whole state (the storefront checks it again) */
export const settingsOf = (d: Draft) => ({
  ...(d.kit ? { kit: d.kit } : {}),
  colors: d.colors, font: d.font, art: d.art, radius: d.radius, announcement: d.announcement, product: d.product,
  sections: d.sections.map((s) => ({ id: s.id, type: s.type, hidden: s.hidden, settings: s.settings, ...(s.variant ? { variant: s.variant } : {}),
    ...(s.hiddenOn?.length ? { hiddenOn: s.hiddenOn } : {}), ...(s.type === 'custom' ? { columns: s.columns ?? [] } : {}),
    ...(s.style && Object.keys(s.style).length ? { style: s.style } : {}), ...(s.responsive && Object.keys(s.responsive).length ? { responsive: s.responsive } : {}) })),
  // only what the business picked: a choice that is not here is the kit's
  ...(Object.keys(d.overrides.design).length ? { design: d.overrides.design } : {}),
  ...(Object.keys(d.overrides.chrome).length ? { chrome: d.overrides.chrome } : {}),
  ...(Object.keys(d.overrides.commerce).length ? { commerce: d.overrides.commerce } : {}),
  // 2.133: the local business for Google — only when something is filled (business.ts)
  ...withBusinessSettings(businessSettings(d.business)),
  // 2.136 (review): the translations of the theme's texts — as they were (never dropped by a save of the design)
  ...withI18n(i18nOf(d.i18n)),
});
function withBusinessSettings(b: Record<string, unknown> | undefined) { return b ? { business: b } : {}; }

/** WCAG contrast of two colours (the editor warns below 4.5:1 — the storefront then falls back to the template's pair) */
export function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** a field's value as the storefront will accept it — else a sentence for the owner */
/** 2.130: is this field shown for these settings? (showWith — only while that field has a value) */
export const fieldShown = (f: FieldDef, settings: Record<string, unknown>): boolean => !f.showWith || String(settings[f.showWith] ?? '').trim() !== '';
export function fieldError(f: FieldDef, v: unknown): string | null {
  if (f.kind === 'link') {
    const s = String(v ?? '').trim();
    if (!s || s === 'whatsapp' || s === '#contact') return null;
    if (s.length <= 300 && (/^\/(?!\/)[^\s<>"'\\]*$/.test(s) || /^https:\/\/[^\s<>"'\\]+$/.test(s))) return null;
    return `"${f.label}": כתובת באתר שמתחילה ב-/, קישור https, או whatsapp.`;
  }
  if (f.kind === 'image') { const s = String(v ?? '').trim(); return !s || /^https:\/\/[^\s<>"'\\]+$/.test(s) ? null : `"${f.label}": תמונה צריכה להיות קישור https.`; }
  if (f.kind === 'number') { const n = Number(v); return Number.isInteger(n) && n >= 2 && n <= 12 ? null : `"${f.label}": מספר בין 2 ל-12.`; }
  if (f.kind === 'kitpick') return v === undefined || v === '' || v === 1 || v === 2 ? null : `"${f.label}": הראשונה או השנייה.`;
  if (f.kind === 'kitfile') return v === undefined || v === '' || (typeof v === 'string' && KIT_FILE.test(v)) ? null : `"${f.label}": שם קובץ כמו bag-007.webp (אותיות באנגלית קטנות, ספרות ומקפים).`;
  if (f.kind === 'color') return v === undefined || v === '' || (typeof v === 'string' && HEX.test(v)) ? null : `"${f.label}": צבע כמו #1f2a40.`;
  if (f.kind === 'rating') return v === undefined || v === '' || (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5) ? null : `"${f.label}": מספר שלם מ-1 עד 5.`;
  if (f.kind === 'qty') return v === undefined || v === '' || (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 1_000_000) ? null : `"${f.label}": מספר שלם מ-1 עד 1,000,000.`;
  if (f.kind === 'toggle') return v === undefined || v === '' || v === 'on' ? null : `"${f.label}": מופעל או כבוי.`;
  if (f.kind === 'choice') return v === undefined || v === '' || (f.options ?? []).some((o) => o.value === v) ? null : `"${f.label}": ${(f.options ?? []).map((o) => o.label).join(' / ')}.`;
  if ((f.kind === 'text' || f.kind === 'longtext') && f.max && String(v ?? '').length > f.max) return `"${f.label}": עד ${f.max} תווים.`;
  return null;
}
/**
 * 2.132: a row of before / after, trust or testimonials that is partly filled but that the storefront would drop
 * (storefront/src/lib/theme.ts — beforeAfterItems, trustItems, testimonialItems; the same rules, a test compares).
 * A row with nothing in it at all is not an error — the storefront just skips it.
 */
export function listRowErrors(type: SectionType, items: unknown): string[] {
  if (type !== 'beforeAfter' && type !== 'trust' && type !== 'testimonials') return [];
  const out: string[] = [];
  (Array.isArray(items) ? items : []).forEach((raw, i) => {
    const o = obj(raw);
    const s = (k: string) => (typeof o[k] === 'string' ? (o[k] as string).trim() : '');
    const filled = Object.values(o).some((v) => (typeof v === 'string' ? v.trim() !== '' : typeof v === 'number'));
    if (!filled) return;
    const n = i + 1;
    if (type === 'beforeAfter') {
      if (!s('before') && !s('after')) out.push(`השוואה ${n}: חסרות תמונת לפני ותמונת אחרי`);
      else if (!s('before')) out.push(`השוואה ${n}: חסרה תמונת לפני`);
      else if (!s('after')) out.push(`השוואה ${n}: חסרה תמונת אחרי`);
    } else if (type === 'trust') {
      if (!s('value') && !s('label') && !(s('image') && s('alt'))) out.push(`פריט אמון ${n}: חסרות מילים או תיאור ללוגו`);
    } else if (!s('quote')) out.push(`המלצה ${n}: חסר מה הלקוח/ה כתב/ה`);
  });
  return out;
}
export function draftErrors(d: Draft): string[] {
  const out: string[] = [];
  for (const s of d.sections) {
    const def = SECTION_DEFS[s.type];
    for (const f of def.fields) { const e = fieldError(f, s.settings[f.key]); if (e) out.push(`${def.label} — ${e}`); }
    // 2.130: a field that must be filled once another one is (the top picture's words)
    for (const f of def.fields) {
      if (f.requiredWith && String(s.settings[f.requiredWith] ?? '').trim() && !String(s.settings[f.key] ?? '').trim()) out.push(`${def.label} — "${f.label}": חובה.`);
    }
    if (def.list) for (const row of (Array.isArray(s.settings.items) ? s.settings.items : []) as Record<string, unknown>[]) {
      for (const f of def.list.fields) { const e = fieldError(f, row[f.key]); if (e) out.push(`${def.label} — ${e}`); }
    }
    for (const e of listRowErrors(s.type, s.settings.items)) out.push(`${def.label} — ${e}`);
  }
  const ann = fieldError({ key: 'href', label: 'קישור ההודעה העליונה', kind: 'link' }, d.announcement.href);
  if (ann) out.push(ann);
  if (contrast(d.colors.text, d.colors.background) < 4.5) out.push('הטקסט והרקע קרובים מדי בצבע — קשה לקרוא. בחרו זוג צבעים עם יותר ניגוד.');
  out.push(...businessErrors(d.business));
  return out;
}
