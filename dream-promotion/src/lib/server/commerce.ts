import { adminDb } from './admin';
import { businessOpen } from './business';
import { notifyManagers } from './notify';
import { emailConfigured, sendEmail } from './email';
import { orderRef } from './order-link';
import { sendPaylinkEmail } from './paylink-mail';
import { dashboardOrigin, sendReminderEmail } from './reminders';
import { documentRow } from '@/features/finance/rows';
import { creditForRefund, isRefundReceipt, refundLeft, refundReceiptForRefund, toDoc } from '@/features/documents/documents';
import { refundReceiptError } from '@/features/finance/rows';
import { entityOf } from '@/features/finance/rules';
import { toRefund } from '@/features/register/refunds';
import { israelParts } from '@/lib/il-time';
import {
  alertPush, documentFailure, emailFrom, orderDocument, orderEmail, orderVat, ownerCopyEmail, saleFromRow, toOwnerCopy, toVatSettings,
  type EmailKind, type StoreAlert,
} from '@/features/store/commerce';
import { missingRpc } from '@/features/store/live';
import { emailPrefix, orderEmailLang, storeWordsIn } from '@/features/store/order-email-words';
import type { RefundPlan } from '@/features/register/refunds';

/**
 * Dream Commerce stage 4 on the dashboard's server (service role — no row-level security, so every read and write names
 * the order's own business). Called by /api/commerce/finalize (the storefront, right after a real payment; the owner's
 * "נסו שוב") and by /api/cron/commerce (every 2 minutes: what was missed). Each step is safe to run twice:
 *   1. the sale      commerce_record_sale (VAT from vat.ts at the business's rate) — the sale's id is the order's
 *   2. the document  the register's docFromSale, inserted with idempotency_key sale:<order id> — the same key as the money
 *                    screen's "a paid sale without a document", so the two never make two documents
 *   3. alerts        the owners' phones; 4. emails  the customer (Resend), "sent" only with Resend's id
 * 2.128 (migration 7700): an order whose invoice is issued outside ("חשבוניות במערכת חיצונית (יש חשבונית)", orders.invoice_external)
 * gets steps 1, 3 and 4 only — the sale, the stock and the customer as every order — and NEVER a document here: issueOrderDocument
 * is not called for it (and refuses it itself), and the database's b_documents_external_sale refuses such a document anyway
 * ('sale_invoiced_externally', before the numbering runs — no number is used). The business gets its own copy by email
 * (kind 'order_owner_copy') to issue the invoice in יש חשבונית by hand. Dream does not talk to יש חשבונית at all.
 */
type Db = ReturnType<typeof adminDb>;
const today = () => israelParts(Date.now()).date;

async function settingsOf(db: Db, businessId: string) {
  const { data } = await db.from('register_settings').select('business_type, vat_rate').eq('business_id', businessId).maybeSingle();
  return toVatSettings(data);
}

export type FinalizeResult = { order: string; sale: 'recorded' | 'already' | 'skipped' | 'error'; document: 'issued' | 'blocked' | 'waiting' | 'none' | 'external'; error?: string };

export async function finalizeOrder(orderId: string): Promise<FinalizeResult> {
  const db = adminDb();
  const { data: o } = await db.from('orders').select('*').eq('id', orderId).maybeSingle();
  if (!o || o.is_test || !['paid', 'partially_refunded', 'refunded'].includes(o.payment_status)) return { order: orderId, sale: 'skipped', document: 'none' };
  const settings = await settingsOf(db, o.business_id);
  let sale: FinalizeResult['sale'] = 'already';
  if (!o.sale_id) {
    const vat = orderVat(Number(o.total), settings);
    const { data, error } = await db.rpc('commerce_record_sale', { p_order: o.id, p_vat_rate: vat.rate, p_vat_amount: vat.amount });
    if (error) { console.error('[commerce] record sale', o.id, error.message); return { order: o.id, sale: 'error', document: 'waiting', error: error.message }; }
    sale = (data as any)?.result === 'ok' ? 'recorded' : 'already';
  }
  const { data: fresh } = await db.from('orders').select('id, business_id, sale_id, document_status, customer_email, invoice_external').eq('id', o.id).maybeSingle();
  if (!fresh?.sale_id) return { order: o.id, sale: 'error', document: 'waiting' };
  // 2.128: the invoice is issued in יש חשבונית — the sale is recorded (stock, customer), and no document is ever issued here
  if (o.invoice_external === true || (fresh as { invoice_external?: boolean }).invoice_external === true) return { order: o.id, sale, document: 'external' };
  if (fresh.document_status !== 'pending') return { order: o.id, sale, document: fresh.document_status === 'issued' ? 'issued' : fresh.document_status === 'blocked' ? 'blocked' : 'none' };
  // a locked business issues nothing (the order stays "שולם — מסמך ממתין" until it is open again)
  if (!(await businessOpen(fresh.business_id))) return { order: o.id, sale, document: 'waiting', error: 'business_locked' };
  return { order: o.id, sale, ...(await issueOrderDocument(db, fresh, settings.businessType === 'licensed')) };
}

async function issueOrderDocument(db: Db, o: { id: string; business_id: string; sale_id: string; customer_email: string; invoice_external?: boolean }, licensed: boolean)
  : Promise<{ document: FinalizeResult['document']; error?: string }> {
  // 2.128: never for an order whose invoice is issued outside (finalizeOrder checks first and passes the fresh row with invoice_external; this is the second lock, the database the third)
  if (o.invoice_external === true) return { document: 'external' };
  const key = `sale:${o.sale_id}`;
  const done = async (docId: string) => {
    const { error } = await db.rpc('order_document_done', { p_order: o.id, p_document: docId, p_error: '' });
    return error ? { document: 'waiting' as const, error: error.message } : { document: 'issued' as const };
  };
  // issued already (by an earlier run whose answer was lost, or by hand in the money screen)
  const { data: had } = await db.from('documents').select('id').eq('business_id', o.business_id).eq('idempotency_key', key).maybeSingle();
  if (had) return done(had.id);
  const { data: s } = await db.from('sales').select('*').eq('id', o.sale_id).eq('business_id', o.business_id).maybeSingle();
  if (!s) return { document: 'waiting', error: 'sale not found' };
  const sale = saleFromRow(s);
  const doc = orderDocument(sale, { licensed, docDate: today(), email: o.customer_email });
  const row = {
    ...documentRow(doc, { userId: s.user_id, idempotencyKey: key, vatRate: doc.lines[0]?.vatRate ?? 0, saleId: sale.id, leadId: sale.leadId, source: 'pos' }),
    business_id: o.business_id,
  };
  const ins = await db.from('documents').insert(row).select('id').single();
  if (!ins.error && ins.data) return done(ins.data.id);
  const m = `${ins.error?.message ?? ''} ${ins.error?.details ?? ''}`;
  // 2.128: the database refused it — the order's invoice is issued in יש חשבונית (b_documents_external_sale, before any number
  // was used). Nothing to retry and nothing "blocked": the order needs no document here.
  if (/sale_invoiced_externally/.test(m)) return { document: 'external' };
  if (ins.error?.code === '23505' && /idempotency/.test(m)) {
    const { data: again } = await db.from('documents').select('id').eq('business_id', o.business_id).eq('idempotency_key', key).maybeSingle();
    if (again) return done(again.id);
  }
  const f = documentFailure(ins.error);
  if (!f.blocked) { console.error('[commerce] document', o.id, ins.error?.message); return { document: 'waiting', error: f.reason }; }
  await db.rpc('order_document_done', { p_order: o.id, p_document: null, p_error: f.reason });
  return { document: 'blocked', error: f.reason };
}

/** live orders still to finish (the cron), until the deadline */
export async function finalizePending(deadline: number): Promise<FinalizeResult[]> {
  const db = adminDb();
  const { data } = await db.rpc('commerce_pending', { p_limit: 20 });
  const out: FinalizeResult[] = [];
  for (const id of (Array.isArray(data) ? data : []) as string[]) {
    if (Date.now() > deadline) break;
    out.push(await finalizeOrder(id));
  }
  return out;
}

/** the alerts not yet on the owners' phones */
export async function pushStoreAlerts(): Promise<number> {
  const { data } = await adminDb().rpc('store_alerts_claim', { p_limit: 20 });
  let sent = 0;
  for (const a of (Array.isArray(data) ? data : []) as StoreAlert[]) sent += (await notifyManagers(a.business, alertPush(a))).sent;
  return sent;
}

/** https://<the store's domain> — its primary domain that the storefront served, else any of its live ones */
export async function storeBaseUrl(storeId: string): Promise<string | null> {
  const { data } = await adminDb().from('store_domains').select('domain, is_primary, status').eq('store_id', storeId).eq('status', 'active');
  const list = (data ?? []) as { domain: string; is_primary: boolean }[];
  const d = list.find((x) => x.is_primary) ?? list[0];
  return d ? `https://${d.domain}` : null;
}

/** the emails waiting in the outbox (nothing is taken while Resend is not set up: they wait, they do not fail) */
export async function sendQueuedEmails(): Promise<{ sent: number; failed: number }> {
  if (!emailConfigured()) return { sent: 0, failed: 0 };
  const db = adminDb();
  const { data } = await db.rpc('email_outbox_claim', { p_limit: 20 });
  let sent = 0, failed = 0;
  for (const e of (Array.isArray(data) ? data : []) as any[]) {
    const r = await sendOne(db, e).catch((err) => ({ error: String(err?.message ?? err).slice(0, 200), final: false }));
    if ('id' in r) { sent++; await db.rpc('email_outbox_done', { p_id: e.id, p_provider_id: r.id, p_error: '', p_final: false }); }
    else { failed++; await db.rpc('email_outbox_done', { p_id: e.id, p_provider_id: '', p_error: r.error, p_final: r.final }); }
  }
  return { sent, failed };
}

type OutboxRow = { id: string; order_id: string; store_id: string; business_id: string; kind: EmailKind | 'payment_link' | 'debt_reminder' | 'order_owner_copy'; ref: string;
                   to_email: string; request_id?: string | null; reminder_id?: string | null };
async function sendOne(db: Db, e: OutboxRow) {
  // a payment link's email (migration 4300): no order — its own text and link
  if (e.kind === 'payment_link') return sendPaylinkEmail(db, e);
  // a debt reminder's email (migration 4400): asked again just before it goes (a payment stops it)
  if (e.kind === 'debt_reminder') return sendReminderEmail(db, e);
  // 2.128 (migration 7700): the business's own copy of an order whose invoice is issued in יש חשבונית — never the customer's text
  if (e.kind === 'order_owner_copy') return sendOwnerCopy(db, e);
  // 2.139: shopper_name / languages / translations come with migration 20261216007900 — a database without them (a column that
  // does not exist) is read again without them: the email goes out in Hebrew, as before, never a failure
  const linesOf = (cols: string) => db.from('order_lines').select(cols).eq('order_id', e.order_id).order('position');
  const storeOf = (cols: string) => db.from('stores').select(cols).eq('id', e.store_id).eq('business_id', e.business_id).maybeSingle();
  const [{ data: o }, l1, s1, { data: dom }] = await Promise.all([
    db.from('orders').select('*').eq('id', e.order_id).eq('business_id', e.business_id).maybeSingle(),
    linesOf('name, shopper_name, variant_label, qty, unit_price, line_total, position'),
    storeOf('name, phone, email, address, pickup_note, lang, languages, translations'),
    db.from('store_email_domains').select('domain, status, from_name').eq('store_id', e.store_id).maybeSingle(),
  ]);
  // only a missing column is read again; any other error (network, timeout) — retried later, in the same language
  const noColumn = (err: { code?: string; message?: string } | null) => !!err && (err.code === '42703' || err.code === 'PGRST204' || /does not exist|schema cache/.test(String(err.message ?? '')));
  for (const r of [l1, s1]) if (r.error && !noColumn(r.error)) return { error: 'read failed', final: false };
  const { data: lines } = l1.error ? await linesOf('name, variant_label, qty, unit_price, line_total, position') : l1;
  const { data: st0 } = s1.error ? await storeOf('name, phone, email, address, pickup_note') : s1;
  const st = st0 as any;
  if (!o || !st) return { error: 'order or store not found', final: true };
  const from = emailFrom(st.name, dom ? { domain: dom.domain, status: dom.status, fromName: dom.from_name ?? '' } : null, process.env.RESEND_FALLBACK_FROM);
  if (!from) return { error: 'אין דומיין שליחה מאומת לחנות (מגדירים ב"מכירה באתר")', final: true };
  let refundAmount: number | undefined;
  if (e.kind === 'order_refunded') {
    const { data: r } = await db.from('sale_refunds').select('amount').eq('id', e.ref).eq('business_id', e.business_id).maybeSingle();
    refundAmount = Number(r?.amount ?? 0);
  }
  // 2.139: in the order's language (orders.lang; null = the store's): its words, the store's name and address in it, the site's
  // pages in it (/en, /ar while the site has it), and each line's name as the shopper saw it (shopper_name, else the stored name)
  const lang = l1.error || s1.error ? 'he' : orderEmailLang(o.lang, st.lang);   // before 7900: Hebrew, exactly as before
  const own = storeWordsIn(lang, st.lang, st.translations, { name: st.name, address: st.address ?? '' });
  const home = await storeBaseUrl(e.store_id);
  const baseUrl = home ? `${home}${emailPrefix(lang, st.lang, st.languages)}` : home;
  const ref = orderRef(o.id);
  const mail = orderEmail(e.kind,
    { name: own.name, phone: st.phone ?? '', email: st.email ?? '', address: own.address, pickupNote: st.pickup_note ?? '', baseUrl },
    {
      number: Number(o.number), isTest: Boolean(o.is_test), currency: o.currency ?? 'ILS', subtotal: Number(o.subtotal), discount: Number(o.discount),
      shipping: Number(o.shipping), total: Number(o.total), customerName: o.customer_name, deliveryMethod: o.delivery_method,
      address: (o.address ?? {}) as Record<string, string>,
      lines: ((lines ?? []) as any[]).map((l) => ({ name: (l1.error ? '' : l.shopper_name) || l.name, variantLabel: l.variant_label ?? '', qty: Number(l.qty), lineTotal: Number(l.line_total),
        ...(l.unit_price != null ? { unitPrice: Number(l.unit_price) } : {}) })),
      trackingNumber: o.tracking_number ?? '', trackingUrl: o.tracking_url ?? '',
      invoiceExternal: o.invoice_external === true,
    },
    { orderUrl: baseUrl && ref ? `${baseUrl}/orders/${ref}` : null, refundAmount, lang });
  return sendEmail({ from, to: e.to_email, subject: mail.subject, html: mail.html, text: mail.text, replyTo: st.email || undefined, key: `dp-email-${e.id}` });
}

/** the dashboard's own page of an order (for the business's copy) — APP_URL / Vercel's production address, as the reminders' link */
function dashboardOrderUrl(orderId: string): string | null {
  const base = dashboardOrigin();
  return base ? `${base}/store/orders/${orderId}` : null;
}

/**
 * 2.128: the business's copy (order_owner_copy) — from the database's own answer about the order of THIS outbox row's business,
 * to the address the database chose (the store's email, else the owner's). No customer reply-to: it is the business's own mail.
 */
async function sendOwnerCopy(db: Db, e: OutboxRow) {
  const [{ data: raw, error }, { data: st }, { data: dom }] = await Promise.all([
    db.rpc('order_owner_copy', { p_order: e.order_id }),
    db.from('stores').select('name, email').eq('id', e.store_id).eq('business_id', e.business_id).maybeSingle(),
    db.from('store_email_domains').select('domain, status, from_name').eq('store_id', e.store_id).maybeSingle(),
  ]);
  if (error) return { error: missingRpc(error) ? 'order_owner_copy missing (migration 7700)' : 'order_owner_copy failed', final: missingRpc(error) };
  const copy = toOwnerCopy(raw);
  if (!copy || !st || copy.store.id !== e.store_id) return { error: 'order or store not found', final: true };
  const from = emailFrom(st.name, dom ? { domain: dom.domain, status: dom.status, fromName: dom.from_name ?? '' } : null, process.env.RESEND_FALLBACK_FROM);
  if (!from) return { error: 'אין דומיין שליחה מאומת לחנות (מגדירים ב"מכירה באתר")', final: true };
  const mail = ownerCopyEmail(copy, { orderUrl: dashboardOrderUrl(copy.id) });
  return sendEmail({ from, to: e.to_email, subject: mail.subject, html: mail.html, text: mail.text, key: `dp-email-${e.id}` });
}

/**
 * A refund recorded from the order's page (the money already went back in the payment company's screen). The database's
 * own triggers check the ceiling under a lock, write the ledger, restock, and update the order. A licensed business's
 * invoice gets its credit invoice (330) on the key refund:<id>, as the register does. 2.118 (the accountant's answer 15): an
 * exempt dealer's receipt gets a refund receipt (a 400 below zero, with the refund — its money out and stock are the refund's)
 * on the same key; to the card it was paid with — its kind as the receipt's card payment, else regular (one online charge).
 * Until migration 6800 is in the database it is refused: the refund stays recorded, `credit` says why (never an error).
 */
export async function recordOrderRefund(businessId: string, userId: string, saleId: string, plan: RefundPlan)
  : Promise<{ ok: true; refundId: string; credit: 'issued' | 'refund_issued' | 'not_required' | 'external' | string; receipt?: boolean } | { ok: false; error: unknown }> {
  const db = adminDb();
  const id = crypto.randomUUID();
  const { error } = await db.from('sale_refunds').insert({
    id, user_id: userId, business_id: businessId, sale_id: saleId, amount: plan.amount, vat_amount: plan.vatAmount, method: plan.method,
    items: plan.items, restock: plan.restock, reason: plan.reason, employee_name: plan.employeeName,
  });
  if (error) return { ok: false, error };
  // 2.128: an order whose invoice was issued in יש חשבונית — its credit invoice is issued there too; nothing is issued here (before
  // migration 7700 the column is missing: every sale as before)
  const ext = await db.from('orders').select('id').eq('business_id', businessId).eq('sale_id', saleId).eq('invoice_external', true).limit(1);
  if (!ext.error && Array.isArray(ext.data) && ext.data.length > 0) return { ok: true, refundId: id, credit: 'external' };
  const [{ data: s }, { data: docs }] = await Promise.all([
    db.from('sales').select('*').eq('id', saleId).eq('business_id', businessId).maybeSingle(),
    db.from('documents').select('*').eq('business_id', businessId).eq('sale_id', saleId).in('doc_type', [320, 305, 400]).order('issued_at'),
  ]);
  const all = ((docs ?? []) as any[]).map(toDoc);
  const tax = all.find((d) => d.docType === 320 || d.docType === 305);
  const receipt = all.find((d) => d.docType === 400 && !isRefundReceipt(d));
  if (!s || (!tax && !receipt)) return { ok: true, refundId: id, credit: 'not_required' };
  const sale = saleFromRow(s);
  if (!tax && receipt) {
    // the accountant's answer 15 is an exempt dealer's: a nonprofit's receipt gets nothing (an open question — the database refuses it)
    const { data: rs } = await db.from('register_settings').select('entity_type, business_type').eq('business_id', businessId).maybeSingle();
    if (entityOf(rs?.entity_type, rs?.business_type) !== 'exempt_dealer') return { ok: true, refundId: id, credit: 'not_required' };
    const { data: r } = await db.from('sale_refunds').select('*').eq('id', id).maybeSingle();
    const refund = toRefund(r ?? { id, sale_id: saleId, amount: plan.amount, vat_amount: 0, method: plan.method, items: plan.items });
    if (Math.round(refundLeft(receipt, all) * 100) < Math.round(refund.amount * 100)) return { ok: true, refundId: id, receipt: true, credit: 'על הקבלה כבר הוחזר כמעט הכול.' };
    const back = refundReceiptForRefund(receipt, refund, sale, today());
    const row = {
      ...documentRow(back, { userId, idempotencyKey: `refund:${id}`, vatRate: 0, saleId, leadId: sale.leadId, refundId: id, source: 'refund' }),
      business_id: businessId,
    };
    const ins = await db.from('documents').insert(row).select('id').single();
    if (ins.error) return { ok: true, refundId: id, receipt: true, credit: refundReceiptError(ins.error) };
    return { ok: true, refundId: id, receipt: true, credit: 'refund_issued' };
  }
  const orig = tax!;
  const { data: r } = await db.from('sale_refunds').select('*').eq('id', id).maybeSingle();
  const refund = toRefund(r ?? { id, sale_id: saleId, amount: plan.amount, vat_amount: plan.vatAmount, items: plan.items });
  const credit = creditForRefund(orig, refund, sale, today());
  const row = {
    ...documentRow(credit, { userId, idempotencyKey: `refund:${id}`, vatRate: credit.lines[0]?.vatRate ?? 0, saleId, leadId: sale.leadId, refundId: id }),
    business_id: businessId,
  };
  const ins = await db.from('documents').insert(row).select('id').single();
  if (ins.error) return { ok: true, refundId: id, credit: documentFailure(ins.error).reason };
  return { ok: true, refundId: id, credit: 'issued' };
}
