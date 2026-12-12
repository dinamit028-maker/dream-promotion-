/**
 * 2.128 (migration 20261214007700): "חשבוניות במערכת חיצונית (יש חשבונית)" and real selling per store, on its own production
 * PayPlus terminal — the dashboard's pure rules (no database, no network; the tests run them as they are). The database decides
 * every one of them again (store_live_state / store_external_invoices_set / store_live_confirm / store_live_off /
 * order_external_invoice_set / external_invoice_due); these give the screens their words before anything is sent.
 *
 * External invoices: Dream only KEEPS the number the staff type in by hand. There is no connection, no API and no file exchange
 * with יש חשבונית (CLAUDE.md: "לא מחברים ספקי חשבוניות חיצוניים") — the invoice is issued there, by a person.
 *
 * Until the migration is in the database every one of the new functions / columns is missing: missingRpc() tells it apart from a
 * real refusal, and the screens then show nothing new (everything as before).
 */

/**
 * The exact text the owner confirms. Identical to the database's store_live_ack_text() (the migration) — the database refuses any
 * other text ('live_ack'); tests/external-invoices.test.ts compares the two. The apostrophe is U+0027.
 */
export const LIVE_ACK_HE = "אני מאשר/ת: החשבוניות להזמנות מהאתר מופקות ידנית ב'יש חשבונית' — המערכת לא מפיקה להן שום מסמך. כל הזמנה תחייב את הקונה באמת. עליי להפיק חשבונית לכל הזמנה ולרשום את המספר שלה.";

/** the name of the external system, as the screens and the emails say it */
export const EXTERNAL_SYSTEM_HE = "יש חשבונית";
/** what an external order's document reads as, everywhere (the orders, the report, the money screens) */
export const EXTERNAL_DOC_LABEL = "מופק ב'יש חשבונית'";

/**
 * Is this error "the function / table / column is not in the database yet" (the migration did not run) — and not a refusal?
 * PostgREST: PGRST202 (no such function), PGRST205 (no such table), PGRST204 (no such column in the cache); Postgres: 42883
 * (undefined function), 42P01 (undefined table), 42703 (undefined column).
 */
export function missingRpc(e: unknown): boolean {
  if (!e) return false;
  const x = e as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown };
  const code = String(x.code ?? '');
  if (/^(PGRST20[2-5]|42883|42P01|42703)$/.test(code)) return true;
  const m = `${String(x.message ?? '')} ${String(x.details ?? '')}`;
  return /Could not find the (function|table)|schema cache|does not exist/i.test(m) && !/permission denied/i.test(m);
}

// ---- the store's state (store_live_state) ------------------------------------------------------------------------------------
export interface LiveTerminal { connected: boolean; hint: string; connectedAt: string | null; verifiedAt: string | null }
export interface LiveState {
  storeId: string | null;
  /** the platform's allow-list (commerce_live_stores — only the platform's owner adds a row, in the SQL Editor) */
  granted: boolean;
  /** "חשבוניות במערכת חיצונית (יש חשבונית)" */
  external: boolean; externalSetAt: string | null;
  /** the owner's confirmation of real selling */
  confirmedAt: string | null; confirmedBy: string | null;
  /** allow-list + setting + confirmation + a verified production terminal: real orders now */
  open: boolean;
  /** role owner with full access (never a super admin who is not the owner) */
  isOwner: boolean; canWrite: boolean;
  terminal: LiveTerminal;
  /** the database's own text (store_live_ack_text) — shown as it is */
  ackText: string;
}
const s = (v: unknown) => (typeof v === 'string' ? v : '');
const sn = (v: unknown) => (typeof v === 'string' && v ? v : null);
export function toLiveState(j: any): LiveState {
  const t = j?.terminal ?? {};
  return {
    storeId: sn(j?.storeId), granted: j?.granted === true, external: j?.external === true, externalSetAt: sn(j?.externalSetAt),
    confirmedAt: sn(j?.confirmedAt), confirmedBy: sn(j?.confirmedBy), open: j?.open === true, isOwner: j?.isOwner === true, canWrite: j?.canWrite === true,
    terminal: { connected: t.connected === true, hint: s(t.hint).slice(0, 8), connectedAt: sn(t.connectedAt), verifiedAt: sn(t.verifiedAt) },
    ackText: s(j?.ackText),
  };
}

/** the conditions of real selling, in order — what the confirmation screen and the "מכירה אמיתית" block list */
export type LiveCondition = 'granted' | 'external' | 'terminal' | 'verified';
export const LIVE_CONDITION_HE: Record<LiveCondition, string> = {
  granted: 'מכירה אמיתית נפתחה לחנות הזו (אישור של מפעיל המערכת)',
  external: '"חשבוניות במערכת חיצונית (יש חשבונית)" מופעל',
  terminal: 'מסוף אמיתי (Production) של PayPlus מחובר',
  verified: 'המסוף האמיתי עבר "בדיקת חיבור"',
};
export function liveConditions(st: LiveState): { id: LiveCondition; ok: boolean; text: string }[] {
  const ok: Record<LiveCondition, boolean> = {
    granted: st.granted, external: st.external, terminal: st.terminal.connected, verified: st.terminal.connected && Boolean(st.terminal.verifiedAt),
  };
  return (Object.keys(LIVE_CONDITION_HE) as LiveCondition[]).map((id) => ({ id, ok: ok[id], text: LIVE_CONDITION_HE[id] }));
}
/** may the owner confirm now (the database checks the same, in this order) */
export const liveConfirmable = (st: LiveState) => st.isOwner && st.canWrite && liveConditions(st).every((c) => c.ok) && !st.confirmedAt;

/** where real selling stands — one line for the block */
export function liveStatus(st: LiveState): { text: string; tone: 'ok' | 'warn' | 'default' } {
  if (st.open) return { text: 'פעילה — כל הזמנה מחייבת באמת', tone: 'ok' };
  if (st.confirmedAt) return { text: 'אושרה, אבל לא פתוחה כרגע — הקונים לא יכולים לשלם', tone: 'warn' };
  if (st.granted) return { text: 'עוד לא אושרה — האתר במצב בדיקה', tone: 'default' };
  return { text: 'סגורה', tone: 'default' };
}

// ---- the database's refusals, in Hebrew ------------------------------------------------------------------------------------------
export const LIVE_REFUSAL_HE: Record<string, string> = {
  store_owner_only: 'רק הבעלים של העסק (בעלות מלאה) יכולים לעשות את זה.',
  live_not_granted: 'מכירה אמיתית לחנות הזו עוד לא נפתחה על ידי מפעיל המערכת.',
  live_needs_external: 'קודם מפעילים "חשבוניות במערכת חיצונית (יש חשבונית)".',
  live_terminal_unverified: 'צריך מסוף אמיתי מחובר שעבר "בדיקת חיבור".',
  live_ack: 'נוסח האישור לא תואם לנוסח במערכת. רעננו את העמוד ונסו שוב.',
  store_missing: 'לעסק עוד אין חנות.',
  external_invoices: 'בחרו להפעיל או לכבות.',
  order_not_external: "החשבונית של ההזמנה הזו מופקת במערכת — לא ב'יש חשבונית'.",
  order_not_paid: 'אפשר לרשום מספר חשבונית רק להזמנה ששולמה.',
  external_number: 'מספר החשבונית: 1 עד 40 תווים, בלי תווים מיוחדים.',
  sale_invoiced_externally: "החשבונית של ההזמנה הזו מופקת ב'יש חשבונית' — לא מפיקים לה מסמך כאן.",
  live_pending_orders: 'יש הזמנות אמיתיות שעוד מחכות לתשלום. אפשר להסיר את המסוף אחרי שהן נסגרות (עד 24 שעות).',
  not_allowed: 'אין הרשאה לפעולה הזו (הרשאת צפייה בלבד?).',
};
/** the code before the colon of the database's message ("store_owner_only: …"), or the permission refusal */
export function liveErrorCode(e: unknown): string {
  const x = e as { code?: unknown; message?: unknown };
  const m = String(x?.message ?? e ?? '');
  const head = /^([a-z_]+):/.exec(m.trim())?.[1];
  if (head && LIVE_REFUSAL_HE[head]) return head;
  for (const k of Object.keys(LIVE_REFUSAL_HE)) if (new RegExp(`\\b${k}\\b`).test(m)) return k;
  if (String(x?.code ?? '') === '42501' || /not allowed|permission denied|row-level security/i.test(m)) return 'not_allowed';
  return '';
}
export function liveError(e: unknown, general = 'משהו השתבש. נסו שוב.'): string {
  const c = liveErrorCode(e);
  return c ? LIVE_REFUSAL_HE[c] : general;
}

// ---- an order whose invoice is issued outside -----------------------------------------------------------------------------------
export interface ExternalOrderFacts {
  invoiceExternal: boolean; isTest: boolean; externalInvoiceNumber: string; paymentStatus: string; fulfillmentStatus: string; deliveryMethod: string;
}
/**
 * The reminder "נשלחו ועוד אין מספר חשבונית" — the same rule as the database's external_invoice_due(orders) (migration 7700):
 * external, not a test, no number yet, paid or partly refunded, and on its way — shipped / delivered, or ready for pickup.
 */
export function externalInvoiceDue(o: ExternalOrderFacts): boolean {
  return o.invoiceExternal && !o.isTest && o.externalInvoiceNumber === '' && ['paid', 'partially_refunded'].includes(o.paymentStatus)
    && (['shipped', 'delivered'].includes(o.fulfillmentStatus) || (o.deliveryMethod === 'pickup' && o.fulfillmentStatus === 'ready'));
}
/** paid (or refunded) and still no number — the pill on the list ("חסר מספר חשבונית"), shipped or not */
export const needsExternalNumber = (o: ExternalOrderFacts) =>
  o.invoiceExternal && !o.isTest && o.externalInvoiceNumber === '' && ['paid', 'partially_refunded'].includes(o.paymentStatus);
/** "מסמך: מופק ב'יש חשבונית'" (+ the number, or that it is missing) */
export function orderDocLabel(o: Pick<ExternalOrderFacts, 'invoiceExternal' | 'externalInvoiceNumber'>): string | null {
  if (!o.invoiceExternal) return null;
  return `מסמך: ${EXTERNAL_DOC_LABEL}${o.externalInvoiceNumber ? ` · ${o.externalInvoiceNumber}` : ' — חסר מספר'}`;
}
/** the number as typed: trimmed, 1–40 characters, no control characters (as order_external_invoice_set checks it again) */
export function externalNumberError(raw: string): string | null {
  const n = raw.trim();
  // eslint-disable-next-line no-control-regex
  if (n.length < 1 || n.length > 40 || /[\u0000-\u001f\u007f]/.test(n)) return LIVE_REFUSAL_HE.external_number;
  return null;
}
