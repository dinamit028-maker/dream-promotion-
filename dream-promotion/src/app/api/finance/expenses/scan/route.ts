import { financeCaller } from '@/lib/server/finance';
import { commitUsage, releaseUsage, reserveUsage, type Reservation } from '@/lib/server/quota';
import { SCAN_MAX_BYTES, SCAN_TYPES, readSupplierDocument, supplierDocPrompt } from '@/lib/server/supplier-doc-reader';
import { logGeneration } from '@/lib/server/ai/ledger';
import { sanitizeExtraction } from '@/features/finance/expenses';
import { israelParts } from '@/lib/il-time';

export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * "✨ קריאה אוטומטית" of a supplier's invoice / receipt (a photo or a PDF) for the expense form.
 * The answer only FILLS THE FORM in the browser: nothing is saved here, every value is checked by sanitizeExtraction
 * (a dealer number must pass its check digit, a date must be real and not in the future, the amounts must add up — or
 * the field stays empty), and the user confirms every field before the expense exists. The file itself is uploaded to
 * the business's private bucket by the browser only when the user saves.
 * Same gates as every money route: the business worked in now, its money open to the caller, never a cashier;
 * counted against the AI quota like every AI call.
 */
const KEY = process.env.ANTHROPIC_API_KEY;
// 2.161.0: the types, the size, the prompt and the call are shared with "חשבוניות מהמייל" (lib/server/supplier-doc-reader.ts) — the same text
const TYPES = SCAN_TYPES;
const MAX_BYTES = SCAN_MAX_BYTES;
const prompt = (today: string) => supplierDocPrompt(today);

export async function POST(req: Request) {
  if (!KEY) return Response.json({ code: 'no_api_key', message: 'הקריאה האוטומטית לא מוגדרת בשרת — ממלאים ידנית.' }, { status: 503 });
  const c = await financeCaller(req, { write: true });
  if (!c.ok) return Response.json(c.body, { status: c.status });
  const form = await req.formData().catch(() => null);
  const file = form?.get('file');
  if (!(file instanceof Blob) || !file.size) return Response.json({ code: 'no_file', message: 'לא התקבל קובץ.' }, { status: 400 });
  if (file.size > MAX_BYTES) return Response.json({ code: 'too_large', message: 'הקובץ גדול מדי לקריאה אוטומטית (עד 8MB) — אפשר לשמור אותו ולמלא ידנית.' }, { status: 413 });
  const mime = file.type;
  if (!TYPES.has(mime)) return Response.json({ code: 'type', message: 'קריאה אוטומטית עובדת על JPEG / PNG / WEBP / PDF. בתמונה מאייפון (HEIC) — מצלמים שוב או ממלאים ידנית.' }, { status: 415 });

  const r = await reserveUsage(c.userId, 'text', 1, { task: 'expense_scan' }, { business: c.businessId });
  if (r.denied) return r.denied;
  let slot: Reservation | null = r.reservation;
  const started = Date.now();
  try {
    const today = israelParts(Date.now()).date;
    const read = await readSupplierDocument({ key: KEY, mime, bytes: new Uint8Array(await file.arrayBuffer()), prompt: prompt(today) });
    const { tin, tout, costUsd: cost } = read;
    // 2.157.0: the ledger row first (ai_spend_check sums ai_generations), then commit — which releases the spend hold; the other
    // order left a moment with neither the hold nor the row, when a parallel call could pass the cap. logGeneration never throws.
    await logGeneration({ userId: c.userId, businessId: c.businessId, contentId: null, type: 'text', provider: 'anthropic', model: read.model, status: 'succeeded',
      inputUnits: tin, outputUnits: tout, estimatedCostUsd: cost, actualCostUsd: cost, latencyMs: Date.now() - started, meta: { task: 'expense_scan', mime } });
    await commitUsage(slot!, { status: 'done', costUsd: cost, meta: { provider: 'anthropic', task: 'expense_scan', tin, tout } });
    slot = null;
    if (read.refused) return Response.json({ code: 'refused', message: 'הקריאה האוטומטית לא זמינה למסמך הזה — ממלאים ידנית.' }, { status: 422 });
    const raw = read.raw;
    if (!raw) return Response.json({ code: 'unreadable', message: 'לא הצלחנו לקרוא את הקובץ — ממלאים ידנית.' }, { status: 422 });
    const { fields, warnings } = sanitizeExtraction(raw, today);
    // only the checked fields go back (and are kept with the expense as "what the AI read")
    return Response.json({ fields, warnings, model: read.model, raw: fields }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e: any) {
    if (slot) await releaseUsage(slot, String(e?.message ?? e));
    return Response.json({ code: e?.status === 429 ? 'rate_limited' : 'ai_error', message: 'הקריאה האוטומטית לא זמינה כרגע — ממלאים ידנית.' }, { status: 502 });
  }
}
