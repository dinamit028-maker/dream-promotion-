/**
 * Site import ("ייבוא אתר", 2.127.0) — the platform owner copies a WooCommerce / Shopify site into a business's Dream store as
 * drafts (migration 20261213007500). The shapes here are the source as the importer reads it, normalised: text is plain already
 * (html.ts), prices are decimal strings already (money.ts). The platform mappers (woocommerce.ts, shopify.ts) make them; the
 * plan (plan.ts) turns them into Dream columns; the server (lib/server/site-import) fetches and writes.
 */
export type Platform = 'woocommerce' | 'shopify';
export const PLATFORM_HE: Record<Platform, string> = { woocommerce: 'WooCommerce', shopify: 'Shopify' };

export type ItemKind = 'collection' | 'product' | 'variant' | 'image' | 'page' | 'page_image' | 'setting' | 'form' | 'redirect';
export type ItemState = 'pending' | 'created' | 'updated' | 'unchanged' | 'linked' | 'skipped' | 'failed';
export type JobStatus = 'scanning' | 'scanned' | 'importing' | 'paused' | 'done' | 'failed' | 'cancelled';
export type DestTable = 'catalog_items' | 'catalog_variants' | 'catalog_media' | 'catalog_collections' | 'store_pages' | 'stores'
  | 'store_theme_versions' | 'store_redirects';

/** the statuses that hold a business's one active job (the migration's partial unique index) */
export const ACTIVE_STATUSES: JobStatus[] = ['scanning', 'scanned', 'importing', 'paused'];
export const JOB_STATUS_HE: Record<JobStatus, string> = {
  scanning: 'סורק את האתר', scanned: 'נסרק — ממתין לאישור', importing: 'מייבא', paused: 'מושהה', done: 'הסתיים', failed: 'נכשל', cancelled: 'בוטל',
};
export const STATE_HE: Record<ItemState, string> = {
  pending: 'ממתין', created: 'נוצר', updated: 'עודכן', unchanged: 'ללא שינוי', linked: 'קושר לקיים', skipped: 'דולג', failed: 'נכשל',
};
export const MIGRATION_7500 = 'צריך להריץ את מיגרציה 20261213007500 (ייבוא אתר) ב-Supabase.';

export interface SrcImage {
  /** the source's own id of the picture (Woo media id / Shopify image id), else a hash of its address */
  id: string;
  src: string;
  alt: string;
  /** Shopify: the variants this picture belongs to (their source ids) */
  variantIds: string[];
}

export interface SrcCollection {
  id: string; title: string; slug: string; description: string;
  /** Woo: the parent category (kept only for the report — Dream collections are flat) */
  parentId: string | null;
  count: number | null; url: string; imageUrl: string;
}

export interface SrcOption { name: string; values: string[] }

export interface SrcVariant {
  /** v:<variation id> (Woo, with :<n> for each combination an "any" value expanded to), Shopify: the variant id */
  id: string;
  /** the value of each option, in the options' order ('' = none) */
  options: string[];
  price: string | null;
  regular: string | null;
  sku: string;
  imageId: string | null;
  /** what the source says about its stock — the report only, never written (stock_qty is never written) */
  stock: string;
}

export type ProductType = 'simple' | 'variable' | 'grouped' | 'external' | 'other';

export interface SrcProduct {
  id: string;
  type: ProductType;
  name: string;
  /** the source's address of the product, decoded (Woo /product/<slug>/, Shopify /products/<handle>) */
  slug: string;
  url: string;
  sku: string;
  /** plain text, already escaped for the storefront (html.ts) */
  description: string;
  seoDescription: string;
  /** decimal strings ("129.90"); null = no price at the source */
  price: string | null;
  regular: string | null;
  currency: string;
  manufacturer: string;
  tags: string[];
  collectionIds: string[];
  images: SrcImage[];
  options: SrcOption[];
  variants: SrcVariant[];
  /** Woo: the variations to fetch one by one (/wc/store/v1/products/<id>) — with the attribute values the parent lists */
  variationRefs: { id: string; attrs: Record<string, string> }[];
  stock: string;
  notes: string[];
}

export interface SrcPage {
  id: string; slug: string; title: string; url: string;
  /** plain text, escaped */
  body: string;
  images: string[];
  forms: string[];
  /** set when the page is not imported at all (pageProblem) */
  skip: string | null;
  /** "ייתכן שזו מדיניות — להעביר ידנית" */
  policyLike: boolean;
  parentId: string | null;
  order: number;
}

export interface HomeFacts {
  logo: string; colors: { primary: string; accent: string }; phone: string; whatsapp: string; email: string;
  socials: string[]; forms: string[];
}

export interface Finding { level: 'block' | 'warn' | 'info'; text: string }

/** the admin's choices before the import (the preview) */
export interface ImportOptions {
  /** imported products are active in the register ("פעיל בקופה") — default on */
  active: boolean;
  /** logo / contact details / colours — only into an empty field of a draft store */
  applyLogo: boolean; applyContact: boolean; applyColors: boolean;
  /** "לעדכן מוצרים קיימים לפי מק״ט" — default off */
  updateBySku: boolean;
}
export const DEFAULT_OPTIONS: ImportOptions = { active: true, applyLogo: false, applyContact: false, applyColors: false, updateBySku: false };
export function cleanOptions(v: unknown): ImportOptions {
  const o = v && typeof v === 'object' ? v as Record<string, unknown> : {};
  const b = (k: keyof ImportOptions) => (typeof o[k] === 'boolean' ? o[k] as boolean : DEFAULT_OPTIONS[k]);
  return { active: b('active'), applyLogo: b('applyLogo'), applyContact: b('applyContact'), applyColors: b('applyColors'), updateBySku: b('updateBySku') };
}

/** per-job caps (the plan's "Caps") */
export const CAPS = {
  products: 3000, pages: 300, requests: 20_000, bytes: 2 * 1024 ** 3,
  jsonBytes: 8 * 1024 * 1024, jsonMs: 20_000, htmlBytes: 3 * 1024 * 1024, htmlMs: 20_000, imageBytes: 15 * 1024 * 1024, imageMs: 30_000,
  pictures: 12, pageImages: 20,
} as const;
/** the screen's step loop: after a step that did not run (another runner holds the job, or it is not due), wait this long */
export const STEP_IDLE_MS = 5_000;
export const stepPause = (run: { ran?: boolean } | null | undefined) => (run?.ran ? 0 : STEP_IDLE_MS);
/** a consent note ("מי אישר ואיך") — the migration's limit */
export const CONSENT_NOTE_MAX = 200;
/** a scan older than this is scanned again before an import */
export const SCAN_FRESH_MS = 24 * 3600_000;

/** a short stable id of a text (a picture with no id of its own → its address): FNV-1a 32-bit, hex */
export function hashId(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
/** a path segment as people read it: percent-decoded (Hebrew slugs), lower case, never throwing */
export function decodeSegment(s: string): string {
  let t = String(s ?? '').trim();
  try { if (t.includes('%')) t = decodeURIComponent(t); } catch { /* left as it is */ }
  return t.normalize('NFC').toLowerCase();
}
/** the path of a source address, decoded and without the trailing slash ("/product/%d7%a9/" → "/product/ש"), or null */
export function sourcePath(url: string, origin: string): string | null {
  try {
    const u = new URL(url, origin);
    if (u.origin !== new URL(origin).origin) return null;
    const parts = u.pathname.split('/').filter(Boolean).map((x) => { try { return decodeURIComponent(x).normalize('NFC'); } catch { return x; } });
    return parts.length ? `/${parts.join('/')}` : null;
  } catch { return null; }
}

/** one picture once: a WooCommerce gallery can list the main picture again (same id) — two items with one key would fail the upsert */
export function uniqueImages<T extends { id: string }>(list: T[]): T[] {
  const seen = new Set<string>();
  return list.filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true)));
}
