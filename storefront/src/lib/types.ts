import type { Lang } from './i18n/langs';

/** What the database's sf_* functions return (migrations 20261005003400, 20261006003500) — the storefront's whole view of a store. */

export type StoreStatus = 'draft' | 'published' | 'paused';

export interface HostInfo { store: string; status: StoreStatus; primary: boolean; primary_domain: string | null }

/** 2.136 (migration 7900): a menu link's words in the store's other languages (t: {"en":"Shop"}); lang — set by the overlay when
 *  the words shown are the store's own language's on a page of another one (lib/i18n/content.ts) */
export interface Link { label: string; href: string; t?: Tr; lang?: Lang }

/**
 * 2.136 (migration 7900): translations of a store's content — by language, either the words themselves ({"en":"Shop"}) or an
 * object of fields ({"en":{"name":"…","description":"…"}}). Every key optional: absent = no translation (the store's own words).
 */
export type Tr = Partial<Record<string, unknown>>;

export interface StoreLite {
  id: string; status: StoreStatus; name: string; lang: Lang; logo_url: string; primary_domain: string | null;
  /** 2.57.1 (migration 3700): the store's own subdomain, and who may see it now (absent before it runs) */
  slug?: string; access?: StoreAccess;
  /** 2.126 (migration 7400): the tab icon (https) — only when set, also while the store is not on the air */
  favicon_url?: string;
  /** 2.136 (migration 7900): the store's other languages (en / ar, never its own) and its translations; absent = none */
  languages?: string[];
  translations?: Tr;
}

/** ח.פ. / ע.מ. / an American company's EIN; '' — no number shown */
export type LegalNumberKind = 'company' | 'dealer' | 'ein' | '';

export interface Store extends StoreLite {
  template: string; currency: string; country: string; description: string;
  contact: { phone: string; whatsapp: string; email: string; address: string };
  ga4_id: string; gsc_code: string; show_stock_count: boolean;
  /** 2.141 (migration 8100): the Meta Pixel's id (digits) — '' none; absent before the migration */
  meta_pixel_id?: string;
  theme: { version: number | null; settings: unknown };
  /** who runs the site: the store's own company (2.103, migration 5500), else the business's details for its documents; country —
   *  the company's (two letters), absent before the migration */
  legal: { name: string; number: string; number_kind: LegalNumberKind; address: string; country?: string };
  menus: { main: Link[]; footer: Link[] };
  policies: { policy: PolicyKind; title: string; tr?: Tr; lang?: Lang }[];
  collections: { slug: string; title: string; image_url: string; tr?: Tr; lang?: Lang }[];
  can_buy: boolean;          // sells on the site (stage 3): a cart in the header, "הוספה לסל" on a product
  /** 2.104 (migration 5600): the accessibility menu — false only when the owner turned it off; absent before the migration = on */
  a11y_widget?: boolean;
  /** 2.126 (migration 7400): the home page's <title> (up to 70) and the default share image (https) — each only when set */
  seo_title?: string; og_image_url?: string;
}

/** the store as sf_store returns it: whole when it may be shown, only its name when it is not on the air */
export type StoreAny = Store | StoreLite;
/** public: on the air · password: before publishing or locked — open with the password (key: what the cookie is signed with) · closed: preview only */
export interface StoreAccess { mode: 'public' | 'password' | 'closed'; key: string | null }
export const isFullStore = (s: StoreAny): s is Store => 'theme' in s;

export type PolicyKind = 'returns' | 'privacy' | 'accessibility' | 'terms' | 'shipping';
export const POLICY_KINDS: readonly PolicyKind[] = ['returns', 'privacy', 'accessibility', 'terms', 'shipping'];

export interface Picture { url: string; sizes: Record<string, string>; alt: string; width?: number | null; height?: number | null }

/**
 * 2.102 (migration 20261017005400): a product sold by a quote — no cart and no payment on the site, a request instead. "from" is
 * the price of one unit as the business wrote it, in its own currency ('' = the store's): shown only, never converted or charged.
 */
export interface Quote {
  from: number | null; currency: string; min: number | null;
  /** 2.126 (migration 7400): the price of one unit from a quantity on — min strictly increasing, up to 10; absent = none */
  tiers?: QuoteTier[];
}
export interface QuoteTier { min: number; price: number }

export interface Card {
  slug: string; name: string; price: number; price_max: number; compare_at: number | null; in_stock: boolean;
  stock: number | null; image: Picture | null;
  /** 2.146 (migration 8800): its second picture, shown when the pointer is over the card; absent = none (or before 8800) */
  image2?: Picture | null;
  /** absent before migration 20261017005400; null = sold as before */
  quote?: Quote | null;
  /** 2.136 (migration 7900): its name in the store's other languages ({"en":"…"}) */
  tr?: Tr;
}

export interface ProductList {
  total: number; sort: Sort; items: Card[];
  facets: { options: Record<string, string[]>; price: { min: number | null; max: number | null } };
  collection: null | { slug: string; title: string; description: string; image_url: string; seo_title: string; seo_description: string; updated_at: string; tr?: Tr };
}

export type Sort = 'manual' | 'newest' | 'price_asc' | 'price_desc' | 'name';

export interface ProductQuery {
  collection?: string; q?: string; sort?: Sort; in_stock?: boolean; min_price?: number; max_price?: number;
  options?: Record<string, string[]>; limit?: number; offset?: number;
}

export interface Variant {
  id: string; options: [string, string, string]; price: number; compare_at: number | null; in_stock: boolean;
  stock: number | null; sku: string; barcode: string; image: string | null;
}

export interface Product {
  id: string; slug: string; name: string; kind: string; description: string; seo_title: string; seo_description: string;
  price: number; price_max: number; compare_at: number | null; in_stock: boolean; stock: number | null;
  sku: string; barcode: string; tags: string[]; manufacturer: string; country_of_origin: string; updated_at: string;
  images: (Picture & { id?: string; variant?: string | null })[];
  options: { name: string; position: number; values: string[] }[];
  variants: Variant[];
  fields: { label: string; value: string; kind: string }[];
  collection: { slug: string; title: string; tr?: Tr } | null;
  related: Card[];
  can_buy: boolean;
  /** absent before migration 20261017005400; null = sold as before */
  quote?: Quote | null;
  /** 2.136 (migration 7900): {"en":{"name","description","seo_title","seo_description"}} */
  tr?: Tr;
}

export interface CollectionCard { slug: string; title: string; description: string; image_url: string; count: number; tr?: Tr }

export interface Page {
  slug: string; kind: 'page' | 'policy'; policy: PolicyKind | null; title: string; body: string;
  seo_title: string; seo_description: string; updated_at: string;
  /** 2.136 (migration 7900): {"en":{"title","body","seo_title","seo_description"}} — only the published languages (a preview: all) */
  tr?: Tr;
}

/** 2.136 (migration 7900): langs — the store's other languages this address is translated into (absent = none) */
export interface Sitemap {
  store: string;
  products: { slug: string; updated_at: string; langs?: string[] }[];
  collections: { slug: string; updated_at: string; langs?: string[] }[];
  pages: { kind: 'page' | 'policy'; slug: string; policy: PolicyKind | null; updated_at: string; langs?: string[] }[];
}

/** 2.141.3 (sf_store_shipping): delivery as the cart charges it — null when the store does not deliver */
export interface StoreShipping { delivery: null | { price: number; free_over: number | null }; country: string; currency: string }

// ---- stage 3: cart, checkout, orders --------------------------------------------------------------------------------------
export type LineProblem = 'gone' | 'out' | 'short';
export interface CartLine {
  item: string; variant: string | null; qty: number; slug: string; name: string; variant_label: string; price: number;
  line_total: number | null; image: Picture | null; available: number | null; max: number; problem: LineProblem | null;
}
export type CouponError = 'not_found' | 'not_started' | 'ended' | 'used_up' | 'min_subtotal';
export interface Cart {
  lines: CartLine[]; count: number; subtotal: number; discount: number; currency: string; problems: number;
  coupon: null | { code: string; discount?: number; kind?: 'percent' | 'amount'; value?: number; error?: CouponError; min?: number };
  shipping: {
    pickup: null | { price: number; note: string };
    delivery: null | { price: number; base: number; free_over: number | null; note: string };
  };
  can_checkout: boolean;
  test: boolean;             // the terminal is in test mode: nothing is really charged
}
export interface CartResult { ok: boolean; error?: string; available?: number; max?: number; min?: number; cart?: Cart }

export interface PaymentAccount { provider: 'payplus' | 'mock'; mode: 'test' | 'live'; sealed: string; page_uid: string }

/** a payment link (migration 4300, sf_paylink): what is paid, how much, its status and the provider's pages for it */
export type PaylinkStatus = 'sent' | 'paid' | 'failed' | 'expired' | 'cancelled';
export interface PaylinkPage { page: string; url: string; at: string; state: 'pending' | 'approved' | 'declined' }
export interface PaylinkView {
  id: string; business: string; status: PaylinkStatus; amount: number; currency: string; test: boolean;
  provider: 'payplus' | 'mock'; expires_at: string; expired: boolean; pages: PaylinkPage[]; label: string;
  customer: { name: string; email: string; phone: string };
  business_name: string;
  account: PaymentAccount | null;
}
/** the terminal of a business, for "בדיקת חיבור" (sf_paylink_account) */
export interface PaylinkAccount extends PaymentAccount { business_name: string }

export interface CheckoutStart {
  ok: boolean; error?: string; fields?: string[]; reason?: CouponError; min?: number;
  lines?: { item: string; variant: string | null; name: string; available: number }[];
  order?: {
    id: string; number: number; total: number; currency: string; name: string; email: string; phone: string; expires_at: string;
    lines: { name: string; qty: number; price: number }[]; shipping: number; discount: number;
  };
  account?: PaymentAccount;
}

export type PaymentStatus = 'pending' | 'paid' | 'failed' | 'expired' | 'refunded' | 'partially_refunded' | 'test_paid';
export interface OrderView {
  id: string; number: number; status: PaymentStatus; test: boolean; currency: string;
  subtotal: number; discount: number; shipping: number; total: number; coupon: string; method: 'pickup' | 'delivery'; name: string;
  provider: 'payplus' | 'mock'; page: string; created_at: string; expires_at: string; paid_at: string | null;
  lines: { name: string; variant: string; qty: number; price: number; total: number; image: string;
    /** 2.139 (migration 20261217008000): the product's name in the order's language (order_lines.shopper_name) — absent when none */
    shopper_name?: string }[];
  /** 2.139 (migration 20261217008000): the language the order was bought in — absent when none (or before the migration) */
  lang?: string;
  /** stage 4 (migration 3600) — absent before it runs */
  fulfillment?: 'unfulfilled' | 'processing' | 'ready' | 'shipped' | 'delivered' | 'returned'; tracking?: string; tracking_url?: string;
  document?: 'not_required' | 'pending' | 'issued' | 'blocked'; doc_token?: string | null; doc_awaiting?: boolean; request?: '' | 'cancel' | 'return';
  refunded?: number; state?: string;
  /** 2.128 (migration 7700): the invoice is issued outside (the business sends it by email) — never a document link here */
  invoice_external?: boolean;
}
/** sf_lead_request: a request of the site recorded (the same request again: already) — or why not (lib/leads.ts) */
export type LeadRequestResult = { ok: true; request: string; already?: boolean } | { ok: false; error: string; fields?: string[] };
export type OrderRequestResult = { ok: true; kind: 'cancel' | 'return'; number?: number } | { ok: false; error: 'bad_request' | 'not_found' | 'not_paid' | 'already'; kind?: string };
