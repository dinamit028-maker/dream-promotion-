import { docFromSale } from '@/features/documents/documents';
import { ag, sh, vatOfGross } from '@/features/finance/vat';
import { financeError } from '@/features/finance/rows';
import type { NewDoc } from '@/features/finance/compose';
import type { Sale } from '@/features/register/money';
import { planRefund, type RefundRequest, type RefundPlan, REFUND_ERROR_HE } from '@/features/register/refunds';
import type { Refund } from '@/features/register/money';
import { EXTERNAL_INVOICE_SENTENCE, ORDER_EMAIL_WORDS, type EmailLang, type OrderEmailWords } from './order-email-words';

/**
 * Dream Commerce stage 4 (2.57.0): what happens to a paid order on the dashboard's server — the rules only (no database,
 * no network), so the tests run them as they are. The server (src/lib/server/commerce.ts) reads, calls these, and writes.
 *   VAT       the business's rate (register_settings), through vat.ts only; an exempt business: 0
 *   document  docFromSale of the sale row (320 licensed / 400 exempt) — the register's own way
 *   failures  a refusal the business has to fix (details, closed books, a type not allowed) → "blocked", with the Hebrew
 *             reason; anything else (network, a timeout) → tried again by the cron
 */
export interface VatSettings { businessType: 'exempt' | 'licensed'; vatRate: number }
export const toVatSettings = (r: any): VatSettings => ({
  businessType: r?.business_type === 'exempt' ? 'exempt' : 'licensed', vatRate: Number(r?.vat_rate ?? 18),
});

/** the VAT inside an order's total (₪ in, ₪ out) */
export function orderVat(total: number, s: VatSettings): { rate: number; amount: number } {
  const rate = s.businessType === 'licensed' ? Number(s.vatRate) || 0 : 0;
  return { rate, amount: sh(vatOfGross(ag(total), rate)) };
}

/** a sales row as the register reads it */
export const saleFromRow = (r: any): Sale => ({
  id: r.id, leadId: r.lead_id ?? null, appointmentId: r.appointment_id ?? null, customerName: r.customer_name ?? '', customerPhone: r.customer_phone ?? '',
  items: Array.isArray(r.items) ? r.items : [], subtotal: Number(r.subtotal), discount: Number(r.discount ?? 0), total: Number(r.total),
  vatRate: Number(r.vat_rate ?? 0), vatAmount: Number(r.vat_amount ?? 0), method: r.method, status: r.status, note: r.note ?? '',
  paidAt: r.paid_at ?? null, createdAt: r.created_at, payments: Array.isArray(r.payments) ? r.payments : [],
  billingName: r.billing_name ?? '', customerDealer: r.customer_dealer ?? '', customerStreet: r.customer_street ?? '', customerCity: r.customer_city ?? '',
});

/** the document of an online sale: the register's docFromSale, with the customer's email (the document goes to her) */
export function orderDocument(sale: Sale, o: { licensed: boolean; docDate: string; email?: string }): NewDoc {
  return { ...docFromSale(sale, { licensed: o.licensed, docDate: o.docDate, issuedBy: 'אתר' }), customerEmail: (o.email ?? '').slice(0, 120) };
}

/** a refusal of the database that only the business can fix: the document waits ("blocked") until it does */
const BLOCKING = /business_details_missing|doc_type_not_allowed|period_locked|totals:|lines:|payments:|names are text|paid but the document|42501|row-level security|not allowed|23514|22023/;
export function documentFailure(e: unknown): { blocked: boolean; reason: string } {
  const m = `${(e as any)?.message ?? e ?? ''} ${(e as any)?.code ?? ''} ${(e as any)?.details ?? ''}`;
  if (BLOCKING.test(m)) return { blocked: true, reason: financeError(e) };
  return { blocked: false, reason: 'תקלה זמנית — ננסה שוב בעוד כמה דקות.' };
}

/**
 * A refund from the order's page: the register's planRefund (all, items or a sum; items carry the sale's discount), on
 * the card it was paid with. The money goes back through the payment company's own screen — the owner confirms it was
 * done there ("ההחזר בוצע בממשק של חברת הסליקה"); nothing is recorded without that.
 */
export function planOrderRefund(sale: Sale, prior: Refund[], req: RefundRequest,
  o: { confirmed: boolean; restock?: boolean; reason?: string; employeeName?: string }): { ok: true; refund: RefundPlan } | { ok: false; error: string } {
  if (!o.confirmed) return { ok: false, error: 'צריך לאשר שההחזר בוצע בממשק של חברת הסליקה.' };
  const p = planRefund(sale, prior, req, { method: 'card', restock: o.restock, reason: o.reason, employeeName: o.employeeName });
  return p.ok ? p : { ok: false, error: REFUND_ERROR_HE[p.error] };
}

// ---- the customer's emails --------------------------------------------------------------------------------------------------
/** every value from the database goes through esc() (also numbers and dates) */
export const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const money = (n: number, currency = 'ILS') => `${currency === 'ILS' ? '₪' : `${currency} `}${Number(n).toLocaleString('he-IL', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

export type EmailKind = 'order_confirmation' | 'order_ready' | 'order_shipped' | 'order_refunded';
export interface EmailStore { name: string; phone: string; email: string; address: string; pickupNote: string; baseUrl: string | null }
export interface EmailOrder {
  number: number; isTest: boolean; currency: string; subtotal: number; discount: number; shipping: number; total: number;
  customerName: string; deliveryMethod: 'pickup' | 'delivery'; address: Record<string, string>;
  lines: { name: string; variantLabel: string; qty: number; lineTotal: number; unitPrice?: number }[];
  trackingNumber: string; trackingUrl: string;
  /** 2.128 (migration 7700): the invoice is issued outside (יש חשבונית) — the emails carry no document and no link to one */
  invoiceExternal?: boolean;
}
export interface Email { subject: string; html: string; text: string }

/**
 * A service email (confirmation, ready, shipped, refund): no advertising in it, ever (stage 5 adds marketing, with consent).
 * The confirmation carries the seller's details and the link to the returns policy — the disclosure of a distance sale
 * (NEEDS_LEGAL_VERIFICATION: the exact content is the lawyer's). A test order says so in the subject and on top.
 * 2.139: in the order's language (`x.lang` — orderEmailLang; Hebrew when not given): the words from order-email-words.ts only,
 * `lang` / `dir` on the html. Hebrew is the text of before, byte for byte.
 */
export function orderEmail(kind: EmailKind, s: EmailStore, o: EmailOrder, x: { orderUrl: string | null; refundAmount?: number; lang?: EmailLang }): Email {
  const lang = x.lang ?? 'he';
  const w = ORDER_EMAIL_WORDS[lang];
  if (o.invoiceExternal && !o.isTest) return externalOrderEmail(kind, s, o, x, lang);
  const test = o.isTest ? w.testTag : '';
  const hi = w.hi(o.customerName);
  const link = x.orderUrl ? w.viewOrderDoc(x.orderUrl) : '';
  const seller = sellerOf(w, s, lang);
  const policies = s.baseUrl ? w.policies(`${s.baseUrl}/policies/returns`) : '';
  let subject: string; let lines: string[];
  switch (kind) {
    case 'order_confirmation': {
      subject = w.confirmSubject(o.number, s.name, test);
      const items = o.lines.map((l) => `${l.name}${l.variantLabel ? ` — ${l.variantLabel}` : ''} × ${l.qty} · ${money(l.lineTotal, o.currency)}`);
      const sums = [
        o.discount > 0 ? w.discount(money(o.discount, o.currency)) : '',
        o.deliveryMethod === 'delivery' ? w.shipping(o.shipping > 0 ? money(o.shipping, o.currency) : w.free) : w.pickupSelf,
        w.totalPaid(money(o.total, o.currency)),
      ].filter(Boolean);
      lines = [hi, w.confirmed(o.number, test), '', ...items, '', ...sums, whereOf(w, s, o), '', link, '', w.seller(seller), policies];
      break;
    }
    case 'order_ready':
      subject = w.readySubject(o.number, s.name, test);
      lines = [hi, w.ready(o.number), s.pickupNote || s.address, '', link, '', w.seller(seller)];
      break;
    case 'order_shipped':
      subject = w.shippedSubject(o.number, s.name, test);
      lines = [hi, w.shipped(o.number), o.trackingNumber ? w.trackingNo(ltr(o.trackingNumber, lang)) : '', o.trackingUrl ? w.trackingAt(o.trackingUrl) : '',
        '', link, '', w.seller(seller)];
      break;
    case 'order_refunded':
      subject = w.refundSubject(o.number, s.name, test);
      lines = [hi, w.refunded(money(x.refundAmount ?? 0, o.currency), o.number), w.refundTiming, '', link, '', w.seller(seller)];
      break;
  }
  return emailOf(subject, lines, lang);
}
/**
 * 2.139 (QA): a left-to-right value (a phone, an email, a tracking number) inside a line in another language than Hebrew — kept
 * whole (an Arabic line showed "03-0000012" as "0000012-03"): in the text between U+2066 / U+2069 (LRI / PDI), in the html as
 * <bdi dir="ltr"> (emailOf). Hebrew: the value as it was — the Hebrew emails stay byte-identical to 2.138.
 */
const LRI = '\u2066', PDI = '\u2069';
// a web address is never wrapped: linkify makes it a link of its own (and an isolate inside an href would break it)
const ltr = (v: string, lang: EmailLang) => (lang === 'he' || !v || /^https?:\/\//i.test(v) ? v : `${LRI}${v}${PDI}`);
/** the seller's details on one line */
const sellerOf = (w: OrderEmailWords, s: EmailStore, lang: EmailLang) =>
  [s.name, s.phone && w.phone(ltr(s.phone, lang)), s.email && w.email(ltr(s.email, lang)), s.address].filter(Boolean).join(' · ');
/** where the order goes: the delivery address, or where it is picked up */
function whereOf(w: OrderEmailWords, s: EmailStore, o: EmailOrder): string {
  return o.deliveryMethod === 'delivery'
    ? w.shipTo([o.address.street, o.address.house, o.address.apartment && w.apartment(o.address.apartment), o.address.city].filter(Boolean).join(' '))
    : w.pickupAt(s.pickupNote || s.address || w.pickupLater);
}
/** the lines of an email as its text and its HTML (every value escaped; an https address becomes a link) */
function emailOf(subject: string, lines: string[], lang: EmailLang = 'he'): Email {
  const kept = lines.filter((l, i, a) => l !== '' || (i > 0 && a[i - 1] !== ''));
  const text = kept.join('\n').trim();
  const html = `<!doctype html><html lang="${lang}" dir="${ORDER_EMAIL_WORDS[lang].dir}"><body style="font-family:Arial,sans-serif;line-height:1.6;color:#111">`
    + kept.map((l) => (l === '' ? '<br>' : `<p style="margin:0">${lang === 'he' ? linkify(l) : isolates(linkify(l))}</p>`)).join('') + `</body></html>`;
  return { subject: subject.slice(0, 200), html, text };
}

/** LRI … PDI (ltr(), only in a language other than Hebrew) → <bdi dir="ltr"> in the html; nothing else changes. Never run on a
 *  Hebrew email (emailOf): it stays byte-identical even when a name carries those characters */
const isolates = (html: string) => html.replace(/\u2066([^\u2066\u2069]*)\u2069/g, '<bdi dir="ltr">$1</bdi>');

/** the owner's sentence (12.12.2026) — from order-email-words.ts (2.139: with its English and Arabic) */
export { EXTERNAL_INVOICE_SENTENCE };

/**
 * 2.128: the customer's emails of an order whose invoice is issued outside (יש חשבונית). "תודה שקנית": the products, their quantities
 * and prices, the delivery or pickup, the total — and NO document and no link to one (there is none in Dream), with the owner's
 * sentence. "ready" / "shipped" are the same as for every order, except the link reads "לצפייה בהזמנה" (no document there).
 * 2.139: in the order's language, the 'יש חשבונית' sentence too.
 */
function externalOrderEmail(kind: EmailKind, s: EmailStore, o: EmailOrder, x: { orderUrl: string | null; refundAmount?: number }, lang: EmailLang): Email {
  const w = ORDER_EMAIL_WORDS[lang];
  const hi = w.hi(o.customerName);
  const link = x.orderUrl ? w.viewOrder(x.orderUrl) : '';
  const seller = sellerOf(w, s, lang);
  const policies = s.baseUrl ? w.policies(`${s.baseUrl}/policies/returns`) : '';
  switch (kind) {
    case 'order_confirmation': {
      const items = o.lines.map((l) => `${l.name}${l.variantLabel ? ` — ${l.variantLabel}` : ''} × ${l.qty}`
        + `${l.unitPrice != null ? ` · ${w.perUnit(money(l.unitPrice, o.currency))}` : ''} · ${money(l.lineTotal, o.currency)}`);
      const sums = [
        w.subtotal(money(o.subtotal, o.currency)),
        o.discount > 0 ? w.discount(money(o.discount, o.currency)) : '',
        o.deliveryMethod === 'delivery' ? w.shipping(o.shipping > 0 ? money(o.shipping, o.currency) : w.free) : w.pickupSelf,
        w.totalPaid(money(o.total, o.currency)),
      ].filter(Boolean);
      return emailOf(w.thanksSubject(o.number, s.name), [hi, w.thanks(o.number), '',
        ...items, '', ...sums, whereOf(w, s, o), '', w.externalInvoice, '', link, '', w.seller(seller), policies], lang);
    }
    case 'order_ready':
      return emailOf(w.readySubject(o.number, s.name, ''), [hi, w.ready(o.number), s.pickupNote || s.address, '', link, '', w.seller(seller)], lang);
    case 'order_shipped':
      return emailOf(w.shippedSubject(o.number, s.name, ''), [hi, w.shipped(o.number), o.trackingNumber ? w.trackingNo(ltr(o.trackingNumber, lang)) : '',
        o.trackingUrl ? w.trackingAt(o.trackingUrl) : '', '', link, '', w.seller(seller)], lang);
    case 'order_refunded':
      return emailOf(w.refundSubject(o.number, s.name, ''), [hi, w.refunded(money(x.refundAmount ?? 0, o.currency), o.number),
        w.refundTiming, w.externalCredit, '', link, '', w.seller(seller)], lang);
  }
}

// ---- 2.128: the business's copy of an order (email_outbox kind 'order_owner_copy') -------------------------------------------------
/** what order_owner_copy(order) answers (migration 7700) — everything the business needs to issue the invoice in יש חשבונית */
export interface OwnerCopy {
  id: string; number: number; test: boolean; invoiceExternal: boolean; currency: string; createdAt: string; paidAt: string | null; status: string;
  customer: { name: string; email: string; phone: string };
  deliveryMethod: 'pickup' | 'delivery'; address: { city: string; street: string; house: string; apartment: string }; notes: string;
  lines: { name: string; variant: string; sku: string; qty: number; unitPrice: number; lineTotal: number }[];
  subtotal: number; discount: number; coupon: string; shipping: number; total: number;
  payment: { provider: string; method: string; methodLabel: string; transactionId: string };
  externalInvoiceNumber: string; store: { id: string; name: string; email: string; phone: string };
}
const txt = (v: unknown) => (v == null ? '' : String(v));
const n0 = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
export function toOwnerCopy(j: any): OwnerCopy | null {
  if (!j || typeof j !== 'object' || !j.id) return null;
  const a = j.address ?? {};
  return {
    id: txt(j.id), number: n0(j.number), test: j.test === true, invoiceExternal: j.invoiceExternal === true, currency: txt(j.currency) || 'ILS',
    createdAt: txt(j.createdAt), paidAt: j.paidAt ? txt(j.paidAt) : null, status: txt(j.status),
    customer: { name: txt(j.customer?.name), email: txt(j.customer?.email), phone: txt(j.customer?.phone) },
    deliveryMethod: j.deliveryMethod === 'delivery' ? 'delivery' : 'pickup',
    address: { city: txt(a.city), street: txt(a.street), house: txt(a.house), apartment: txt(a.apartment) }, notes: txt(j.notes),
    lines: (Array.isArray(j.lines) ? j.lines : []).map((l: any) => ({ name: txt(l?.name), variant: txt(l?.variant), sku: txt(l?.sku), qty: n0(l?.qty),
      unitPrice: n0(l?.unitPrice), lineTotal: n0(l?.lineTotal) })),
    subtotal: n0(j.subtotal), discount: n0(j.discount), coupon: txt(j.coupon), shipping: n0(j.shipping), total: n0(j.total),
    payment: { provider: txt(j.payment?.provider), method: txt(j.payment?.method), methodLabel: txt(j.payment?.methodLabel), transactionId: txt(j.payment?.transactionId) },
    externalInvoiceNumber: txt(j.externalInvoiceNumber), store: { id: txt(j.store?.id), name: txt(j.store?.name), email: txt(j.store?.email), phone: txt(j.store?.phone) },
  };
}
/** a moment in Israel's time, "12.12.2026, 14:05" */
const whenIL = (iso: string | null) => (iso ? new Date(iso).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', dateStyle: 'short', timeStyle: 'short' }) : '');

/**
 * The business's copy of an order whose invoice is issued in יש חשבונית: the customer (name, email, phone, address), the products
 * and their prices, the shipping fee (₪0 when none), the total paid, the way it was paid and the payment company's transaction
 * number — what the invoice there needs. Never a card number or a key (the database sends none). Every value is escaped (emailOf).
 * A test order of a store whose setting is on (to try the email) says so at the top: nothing to issue.
 */
export function ownerCopyEmail(c: OwnerCopy, x: { orderUrl?: string | null } = {}): Email {
  const m = (v: number) => money(v, c.currency);
  const addr = c.deliveryMethod === 'delivery'
    ? `כתובת למשלוח: ${[c.address.street, c.address.house, c.address.apartment && `דירה ${c.address.apartment}`, c.address.city].filter(Boolean).join(' ') || '—'}`
    : 'איסוף עצמי';
  const lines = [
    c.test ? 'הזמנת בדיקה: לא חויב כסף — אין להפיק לה חשבונית. ככה ייראה ההעתק של הזמנה אמיתית.'
      : "הזמנה חדשה מהאתר שולמה. החשבונית שלה מופקת ב'יש חשבונית' — המערכת לא הפיקה לה שום מסמך.",
    '',
    `מספר הזמנה: #${c.number}`,
    c.paidAt ? `שולם ב: ${whenIL(c.paidAt)}` : '',
    '',
    'פרטי הלקוח:',
    `שם: ${c.customer.name}`,
    `אימייל: ${c.customer.email}`,
    `טלפון: ${c.customer.phone}`,
    addr,
    c.notes ? `הערה של הלקוח: ${c.notes}` : '',
    '',
    'מוצרים:',
    ...c.lines.map((l) => `${l.name}${l.variant ? ` — ${l.variant}` : ''}${l.sku ? ` (מק״ט ${l.sku})` : ''} × ${l.qty} · ${m(l.unitPrice)} ליחידה · ${m(l.lineTotal)}`),
    '',
    `סכום המוצרים: ${m(c.subtotal)}`,
    c.discount > 0 ? `הנחה${c.coupon ? ` (קופון ${c.coupon})` : ''}: −${m(c.discount)}` : '',
    `דמי משלוח: ${m(c.shipping)}`,
    `סה״כ ששולם: ${m(c.total)}`,
    '',
    `אמצעי תשלום: ${c.payment.methodLabel || 'כרטיס אשראי'}`,
    `מספר עסקה ב-PayPlus: ${c.payment.transactionId || '—'}`,
    '',
    ...(c.test ? [] : ["מה עושים עכשיו: מפיקים חשבונית ב'יש חשבונית' עם הפרטים האלה, ושולחים אותה ללקוח אחרי שההזמנה נשלחה.",
      `ואז רושמים את מספר החשבונית בהזמנה — בשדה "מספר חשבונית ב'יש חשבונית'".`]),
    x.orderUrl ? `ההזמנה במערכת: ${x.orderUrl}` : '',
  ];
  const subject = c.test ? `העתק הזמנה #${c.number} (בדיקה — לא להפיק חשבונית) — ${c.store.name}`
    : `העתק הזמנה #${c.number} — להפקת חשבונית ב'יש חשבונית' — ${c.store.name}`;
  return emailOf(subject, lines);
}
/** a line with one https address in it: the address becomes a link (both escaped) */
export function linkify(line: string): string {
  // 2.139: a link stops at a directional isolate (U+2066–U+2069) — never part of an address
  const m = /https:\/\/[^\s<>"'\u2066-\u2069]+/.exec(line);
  if (!m) return esc(line);
  return `${esc(line.slice(0, m.index))}<a href="${esc(m[0])}">${esc(m[0])}</a>${esc(line.slice(m.index + m[0].length))}`;
}

/** the "from" of an email: the store's verified domain, else the platform's sending address (env), else none (it waits) */
export function emailFrom(storeName: string, domain: { domain: string; status: string; fromName: string } | null, fallback: string | undefined): string | null {
  const name = (domain?.fromName || storeName).replace(/["<>\r\n]/g, '').slice(0, 60) || 'החנות';
  if (domain && domain.status === 'verified') return `${name} <orders@${domain.domain}>`;
  const f = (fallback ?? '').trim();
  if (/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(f)) return `${name} <${f}>`;
  return null;
}

/** the owner's phone notification of an alert (store_alerts_claim) */
export interface StoreAlert { id: number; business: string; order: string; kind: string; body: string; number: number; total: number; name: string; test: boolean }
export function alertPush(a: StoreAlert): { title: string; body: string; url: string; tag: string } {
  const n = `#${a.number}`;
  const title = {
    new_order: `🛍️ הזמנה חדשה באתר ${n} · ${money(a.total)}`,
    late_payment: `⚠️ הזמנה ${n}: התשלום הגיע באיחור`,
    document_blocked: `⚠️ הזמנה ${n}: המסמך לא הופק`,
    request: `↩️ הזמנה ${n}: בקשה מהלקוח`,
    email_failed: `✉️ הזמנה ${n}: מייל לא נשלח`,
  }[a.kind] ?? `הזמנה ${n}`;
  return { title: a.test ? `${title} (בדיקה)` : title, body: [a.name, a.body].filter(Boolean).join(' · ').slice(0, 180),
    url: `/store/orders/${a.order}`, tag: `order-${a.order}-${a.kind}` };
}

// ---- the store's sending domain (Resend) -------------------------------------------------------------------------------------
/** "Shop.co.il " → "shop.co.il"; a sub-domain is fine (mail.shop.co.il). Null when it is not a domain. */
export function emailDomainOf(raw: string): string | null {
  const d = raw.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, '');
  return d.length <= 200 && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(d) && /\.[a-z]{2,}$/.test(d) ? d : null;
}
/** Resend's word → ours: only "verified" sends from the store's own domain */
export const emailDomainStatus = (s: string): 'pending' | 'verified' | 'failed' => (s === 'verified' ? 'verified' : s === 'failed' ? 'failed' : 'pending');
export const EMAIL_DOMAIN_HE: Record<'pending' | 'verified' | 'failed', string> = {
  pending: 'ממתין לרשומות DNS', verified: 'מאומת — המיילים יוצאים מהדומיין של החנות', failed: 'האימות נכשל — בודקים את הרשומות ומנסים שוב',
};

/** "תעודת ליקוט": what to pick and where it goes — no prices (it travels with the parcel). Every value through esc(). */
export function packingSlip(storeName: string, o: { number: number; customerName: string; customerPhone: string; deliveryMethod: 'pickup' | 'delivery';
  address: Record<string, string>; notes: string; createdAt: string }, lines: { name: string; variantLabel: string; sku: string; qty: number }[]): string {
  const addr = o.deliveryMethod === 'delivery'
    ? [o.address.street, o.address.house, o.address.apartment && `דירה ${o.address.apartment}`, o.address.city].filter(Boolean).join(' ')
    : 'איסוף עצמי';
  const day = new Date(o.createdAt).toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem' });
  const rows = lines.map((l) => `<tr><td>${esc(l.qty)}</td><td>${esc(l.name)}${l.variantLabel ? ` — ${esc(l.variantLabel)}` : ''}</td><td dir="ltr">${esc(l.sku)}</td><td>☐</td></tr>`).join('');
  return `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><title>תעודת ליקוט #${esc(o.number)}</title>`
    + `<style>body{font-family:Arial,sans-serif;padding:24px}table{width:100%;border-collapse:collapse;margin-top:16px}td,th{border:1px solid #999;padding:6px;text-align:start}</style></head><body>`
    + `<h1>${esc(storeName)} · הזמנה #${esc(o.number)}</h1><p>${esc(day)}</p>`
    + `<p><strong>${esc(o.customerName)}</strong> · <span dir="ltr">${esc(o.customerPhone)}</span><br>${esc(addr)}</p>`
    + (o.notes ? `<p>הערה: ${esc(o.notes)}</p>` : '')
    + `<table><thead><tr><th>כמות</th><th>מוצר</th><th>מק״ט</th><th>נלקט</th></tr></thead><tbody>${rows}</tbody></table>`
    + `</body></html>`;
}
