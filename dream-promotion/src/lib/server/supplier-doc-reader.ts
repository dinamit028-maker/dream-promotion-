import Anthropic from '@anthropic-ai/sdk';
import { PRICES, SCAN_MODEL } from './ai/config';
import { EXPENSE_CATEGORIES, SUPPLIER_DOC_TYPES } from '@/features/finance/expenses';

/**
 * Reading ONE supplier document (an invoice / receipt — a photo or a PDF) with the model: the prompt and the call, shared by
 * "✨ קריאה אוטומטית" of the expense form (/api/finance/expenses/scan) and "חשבוניות מהמייל" (2.161.0, /api/cron/mail-invoices).
 * Moved here from the scan route unchanged: the scan's prompt (no extra keys) is the same text, byte for byte
 * (tests/mail-invoices.test.ts keeps a copy). The answer is checked by the caller with sanitizeExtraction (expenses.ts); the quota,
 * the ledger row and the commit stay in each caller (the ledger row before the commit — S-1).
 */
export const SCAN_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf']);
export const SCAN_MAX_BYTES = 8 * 1024 * 1024;

/** a key the caller asks besides the expense's (the mail: the currency, a category of its own list) — one line of the JSON shape */
export interface ExtraKey { key: string; shape: string; note: string }

export const supplierDocPrompt = (today: string, extra: ExtraKey[] = []) => `You read ONE Israeli supplier document (invoice, receipt, tax invoice-receipt or credit note) for a small business's bookkeeping.
Answer with ONLY a JSON object with exactly these keys. Use null for anything you cannot read with certainty — never guess, never calculate a value that is not printed:
{
  "supplierName": string | null,
  "supplierDealer": string | null,      // the supplier's 9-digit dealer / company number (עוסק מורשה / ח.פ), digits only
  "supplierDocType": ${SUPPLIER_DOC_TYPES.map((t) => `"${t.id}"`).join(' | ')} | null,   // חשבונית מס / חשבונית מס-קבלה / קבלה / חשבונית עסקה / זיכוי / other
  "supplierDocNumber": string | null,
  "allocationNumber": string | null,    // "מספר הקצאה", only if printed
  "docDate": "YYYY-MM-DD" | null,       // dates in Israel are printed day first (DD/MM/YYYY)
  "amountBeforeVat": number | null,
  "vatAmount": number | null,
  "total": number | null,               // the total to pay, including VAT, in shekels as printed
  "category": ${EXPENSE_CATEGORIES.map((c) => `"${c.id}"`).join(' | ')} | null,
  "description": string | null${extra.length ? ',' : ''}          // a few Hebrew words: what was bought
${extra.map((x, i) => `  "${x.key}": ${x.shape}${i < extra.length - 1 ? ',' : ''}   // ${x.note}\n`).join('')}}
Today is ${today}.`;

/**
 * tests only: the provider's HTTP replaced by a fake (__DP_TEST_AI_FETCH__, as /api/ai) — never in production or on Vercel, and
 * only as the global's own property
 */
const testFetch = (): { fetch?: any } => {
  if (process.env.NODE_ENV === 'production' || process.env.VERCEL) return {};
  if (!Object.hasOwn(globalThis, '__DP_TEST_AI_FETCH__')) return {};
  const f = (globalThis as any).__DP_TEST_AI_FETCH__;
  return typeof f === 'function' ? { fetch: f } : {};
};

export interface ReadAnswer {
  /** the model's JSON (unchecked — the caller runs sanitizeExtraction), null when there was none */
  raw: Record<string, unknown> | null;
  refused: boolean; model: string; tin: number; tout: number; costUsd: number;
}
/**
 * one call of the model on the file (base64 of its bytes). Throws what the SDK throws (the caller releases the quota).
 * timeoutMs / maxRetries — the scan's 50 s and 1 unless asked (the mail's timer: the time it has left, and no retry)
 */
export async function readSupplierDocument(o: { key: string; mime: string; bytes: Uint8Array; prompt: string; timeoutMs?: number; maxRetries?: number }): Promise<ReadAnswer> {
  const data = Buffer.from(o.bytes).toString('base64');
  const source = o.mime === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
    : { type: 'image', source: { type: 'base64', media_type: o.mime, data } };
  const params = { model: SCAN_MODEL, max_tokens: 16000, messages: [{ role: 'user', content: [source, { type: 'text', text: o.prompt }] }] };
  const client = new Anthropic({ apiKey: o.key, timeout: o.timeoutMs ?? 50_000, maxRetries: o.maxRetries ?? 1, ...testFetch() });
  let res: any;
  try {
    // a request the model declines is re-run on a fallback model chosen by the API (server-side fallbacks)
    res = await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } as any);
  } catch (e) {
    if (!(e instanceof Anthropic.BadRequestError)) throw e;
    res = await client.messages.create(params as any); // an account without that option: the plain request
  }
  const tin = res.usage?.input_tokens ?? 0, tout = res.usage?.output_tokens ?? 0;
  const costUsd = (tin * PRICES.anthropicScanIn + tout * PRICES.anthropicScanOut) / 1e6;
  const model = String(res.model ?? SCAN_MODEL);
  if (res.stop_reason === 'refusal') return { raw: null, refused: true, model, tin, tout, costUsd };
  const text = (res.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n');
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  let raw: unknown = null;
  try { raw = start >= 0 && end > start ? JSON.parse(text.slice(start, end + 1)) : null; } catch { raw = null; }
  return { raw: raw && typeof raw === 'object' ? raw as Record<string, unknown> : null, refused: false, model, tin, tout, costUsd };
}
