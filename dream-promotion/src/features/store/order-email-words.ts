/**
 * 2.139: the words of the customer's order emails, in the language the order was bought in (orders.lang; null = the store's
 * own) — one place, like the storefront's dictionary. `he` is the text of before, word for word: a Hebrew order's email is
 * byte-identical to 2.138 (tests/order-email-i18n.test.ts against tests/fixtures/order-emails/he-2.138.json). en / ar have the
 * same keys (the type). The business's own copy (order_owner_copy) is never translated — it stays in Hebrew (commerce.ts).
 * Only the words: the amounts keep their one format (₪ and Latin digits), and every value is still escaped by emailOf.
 */
export const EMAIL_LANGS = ['he', 'en', 'ar'] as const;
export type EmailLang = (typeof EMAIL_LANGS)[number];
export const isEmailLang = (v: unknown): v is EmailLang => typeof v === 'string' && (EMAIL_LANGS as readonly string[]).includes(v);

/**
 * The owner's sentence (12.12.2026), word for word: an order whose invoice is issued in יש חשבונית tells the customer the invoice
 * comes by email after the order is sent — Dream never sends it (the business does, from יש חשבונית).
 */
export const EXTERNAL_INVOICE_SENTENCE = 'החשבונית תישלח אלייך במייל לאחר שליחת ההזמנה';

export interface OrderEmailWords {
  dir: 'rtl' | 'ltr';
  /** after a test order's subject and its first sentence */
  testTag: string;
  hi: (name: string) => string;
  /** the link to the order's page (where its document is) — and, for an order whose invoice is issued outside, without one */
  viewOrderDoc: (url: string) => string;
  viewOrder: (url: string) => string;
  phone: (p: string) => string;
  email: (e: string) => string;
  seller: (details: string) => string;
  policies: (url: string) => string;
  subtotal: (m: string) => string;
  discount: (m: string) => string;
  shipping: (m: string) => string;
  free: string;
  pickupSelf: string;
  totalPaid: (m: string) => string;
  perUnit: (m: string) => string;
  apartment: (a: string) => string;
  shipTo: (address: string) => string;
  pickupAt: (where: string) => string;
  pickupLater: string;
  confirmSubject: (n: number, store: string, test: string) => string;
  confirmed: (n: number, test: string) => string;
  readySubject: (n: number, store: string, test: string) => string;
  ready: (n: number) => string;
  shippedSubject: (n: number, store: string, test: string) => string;
  shipped: (n: number) => string;
  trackingNo: (t: string) => string;
  trackingAt: (url: string) => string;
  refundSubject: (n: number, store: string, test: string) => string;
  refunded: (m: string, n: number) => string;
  refundTiming: string;
  /** "תודה שקנית" — an order whose invoice is issued in יש חשבונית */
  thanksSubject: (n: number, store: string) => string;
  thanks: (n: number) => string;
  /** the 'יש חשבונית' sentence (EXTERNAL_INVOICE_SENTENCE in Hebrew) and its credit-invoice sentence */
  externalInvoice: string;
  externalCredit: string;
}

const he: OrderEmailWords = {
  dir: 'rtl',
  testTag: ' (הזמנת בדיקה)',
  hi: (name) => `שלום ${name},`,
  viewOrderDoc: (url) => `לצפייה בהזמנה ובמסמך: ${url}`,
  viewOrder: (url) => `לצפייה בהזמנה: ${url}`,
  phone: (p) => `טלפון ${p}`,
  email: (e) => `מייל ${e}`,
  seller: (d) => `פרטי המוכר: ${d}`,
  policies: (url) => `מדיניות ביטולים והחזרות: ${url}`,
  subtotal: (m) => `סכום המוצרים: ${m}`,
  discount: (m) => `הנחה: −${m}`,
  shipping: (m) => `משלוח: ${m}`,
  free: 'חינם',
  pickupSelf: 'איסוף עצמי',
  totalPaid: (m) => `סה״כ ששולם: ${m}`,
  perUnit: (m) => `${m} ליחידה`,
  apartment: (a) => `דירה ${a}`,
  shipTo: (a) => `כתובת למשלוח: ${a}`,
  pickupAt: (w) => `איסוף: ${w}`,
  pickupLater: 'נעדכן כשההזמנה מוכנה',
  confirmSubject: (n, store, test) => `אישור הזמנה #${n} — ${store}${test}`,
  confirmed: (n, test) => `קיבלנו את ההזמנה שלך (#${n}) והתשלום אושר.${test}`,
  readySubject: (n, store, test) => `ההזמנה #${n} מוכנה לאיסוף — ${store}${test}`,
  ready: (n) => `ההזמנה שלך (#${n}) מוכנה לאיסוף.`,
  shippedSubject: (n, store, test) => `ההזמנה #${n} נשלחה — ${store}${test}`,
  shipped: (n) => `ההזמנה שלך (#${n}) יצאה אלייך.`,
  trackingNo: (t) => `מספר מעקב: ${t}`,
  trackingAt: (url) => `מעקב: ${url}`,
  refundSubject: (n, store, test) => `החזר כספי להזמנה #${n} — ${store}${test}`,
  refunded: (m, n) => `ביצענו החזר של ${m} להזמנה #${n}, לכרטיס שבו שילמת.`,
  refundTiming: 'הזמן עד שההחזר מופיע בפירוט החיובים תלוי בחברת האשראי.',
  thanksSubject: (n, store) => `תודה שקנית — הזמנה #${n} — ${store}`,
  thanks: (n) => `תודה שקנית! קיבלנו את ההזמנה שלך (#${n}) והתשלום אושר.`,
  externalInvoice: EXTERNAL_INVOICE_SENTENCE,
  externalCredit: 'חשבונית זיכוי תישלח אלייך במייל בנפרד.',
};

const en: OrderEmailWords = {
  dir: 'ltr',
  testTag: ' (test order)',
  hi: (name) => `Hello ${name},`,
  viewOrderDoc: (url) => `View the order and its document: ${url}`,
  viewOrder: (url) => `View the order: ${url}`,
  phone: (p) => `phone ${p}`,
  email: (e) => `email ${e}`,
  seller: (d) => `Seller details: ${d}`,
  policies: (url) => `Cancellation and returns policy: ${url}`,
  subtotal: (m) => `Products: ${m}`,
  discount: (m) => `Discount: −${m}`,
  shipping: (m) => `Shipping: ${m}`,
  free: 'free',
  pickupSelf: 'Pickup',
  totalPaid: (m) => `Total paid: ${m}`,
  perUnit: (m) => `${m} each`,
  apartment: (a) => `apt. ${a}`,
  shipTo: (a) => `Shipping address: ${a}`,
  pickupAt: (w) => `Pickup: ${w}`,
  pickupLater: 'we will let you know when the order is ready',
  confirmSubject: (n, store, test) => `Order confirmation #${n} — ${store}${test}`,
  confirmed: (n, test) => `We received your order (#${n}) and the payment was approved.${test}`,
  readySubject: (n, store, test) => `Order #${n} is ready for pickup — ${store}${test}`,
  ready: (n) => `Your order (#${n}) is ready for pickup.`,
  shippedSubject: (n, store, test) => `Order #${n} has shipped — ${store}${test}`,
  shipped: (n) => `Your order (#${n}) is on its way to you.`,
  trackingNo: (t) => `Tracking number: ${t}`,
  trackingAt: (url) => `Tracking: ${url}`,
  refundSubject: (n, store, test) => `Refund for order #${n} — ${store}${test}`,
  refunded: (m, n) => `We refunded ${m} for order #${n}, to the card you paid with.`,
  refundTiming: 'How long it takes to appear on your statement depends on your card company.',
  thanksSubject: (n, store) => `Thank you for your purchase — order #${n} — ${store}`,
  thanks: (n) => `Thank you for your purchase! We received your order (#${n}) and the payment was approved.`,
  externalInvoice: 'The invoice will be sent to you by email after the order is shipped',
  externalCredit: 'A credit invoice will be sent to you by email separately.',
};

const ar: OrderEmailWords = {
  dir: 'rtl',
  testTag: ' (طلب تجريبي)',
  hi: (name) => `مرحبًا ${name}،`,
  viewOrderDoc: (url) => `لعرض الطلب والمستند: ${url}`,
  viewOrder: (url) => `لعرض الطلب: ${url}`,
  phone: (p) => `هاتف ${p}`,
  email: (e) => `بريد إلكتروني ${e}`,
  seller: (d) => `تفاصيل البائع: ${d}`,
  policies: (url) => `سياسة الإلغاء والإرجاع: ${url}`,
  subtotal: (m) => `مجموع المنتجات: ${m}`,
  discount: (m) => `خصم: −${m}`,
  shipping: (m) => `الشحن: ${m}`,
  free: 'مجانًا',
  pickupSelf: 'استلام ذاتي',
  totalPaid: (m) => `المجموع المدفوع: ${m}`,
  perUnit: (m) => `${m} للوحدة`,
  apartment: (a) => `شقة ${a}`,
  shipTo: (a) => `عنوان الشحن: ${a}`,
  pickupAt: (w) => `الاستلام: ${w}`,
  pickupLater: 'سنخبرك عندما يكون الطلب جاهزًا',
  confirmSubject: (n, store, test) => `تأكيد الطلب #${n} — ${store}${test}`,
  confirmed: (n, test) => `استلمنا طلبك (#${n}) وتمت الموافقة على الدفع.${test}`,
  readySubject: (n, store, test) => `الطلب #${n} جاهز للاستلام — ${store}${test}`,
  ready: (n) => `طلبك (#${n}) جاهز للاستلام.`,
  shippedSubject: (n, store, test) => `تم شحن الطلب #${n} — ${store}${test}`,
  shipped: (n) => `طلبك (#${n}) في الطريق إليك.`,
  trackingNo: (t) => `رقم التتبع: ${t}`,
  trackingAt: (url) => `التتبع: ${url}`,
  refundSubject: (n, store, test) => `استرداد مبلغ للطلب #${n} — ${store}${test}`,
  refunded: (m, n) => `أعدنا مبلغ ${m} للطلب #${n}، إلى البطاقة التي دفعت بها.`,
  refundTiming: 'المدة حتى يظهر الاسترداد في كشف الحساب تعتمد على شركة البطاقة.',
  thanksSubject: (n, store) => `شكرًا لشرائك — الطلب #${n} — ${store}`,
  thanks: (n) => `شكرًا لشرائك! استلمنا طلبك (#${n}) وتمت الموافقة على الدفع.`,
  externalInvoice: 'ستُرسل إليك الفاتورة بالبريد الإلكتروني بعد شحن الطلب',
  externalCredit: 'ستُرسل إليك فاتورة دائنة بالبريد الإلكتروني بشكل منفصل.',
};

export const ORDER_EMAIL_WORDS: Record<EmailLang, OrderEmailWords> = { he, en, ar };

/** the language of an order's emails: the order's own (orders.lang), else the store's, else Hebrew */
export function orderEmailLang(orderLang: unknown, storeLang: unknown): EmailLang {
  return isEmailLang(orderLang) ? orderLang : isEmailLang(storeLang) ? storeLang : 'he';
}

/**
 * The store's links in the order's language: the storefront's prefix (/en, /ar) when the order's language is not the store's
 * own and the store's site still has it (else the store's own pages — the order page is shown in the store's own language).
 */
export function emailPrefix(lang: EmailLang, storeLang: unknown, storeLanguages: unknown): string {
  if (lang === orderEmailLang(null, storeLang)) return '';
  return Array.isArray(storeLanguages) && storeLanguages.includes(lang) ? `/${lang}` : '';
}

/** the store's name and address in the order's language (stores.translations, 2.137) — else its own */
export function storeWordsIn(lang: EmailLang, storeLang: unknown, translations: unknown, own: { name: string; address: string }): { name: string; address: string } {
  if (lang === orderEmailLang(null, storeLang)) return own;
  const tr = translations && typeof translations === 'object' ? (translations as Record<string, unknown>)[lang] : null;
  const t = tr && typeof tr === 'object' ? (tr as Record<string, unknown>) : {};
  const pick = (v: unknown, fallback: string) => (typeof v === 'string' && v.trim() ? v.trim() : fallback);
  return { name: pick(t.name, own.name), address: pick(t.address, own.address) };
}
