import { NextResponse } from 'next/server';
import { cronAllowed } from '@/lib/server/secret-check';
import { adminDb } from '@/lib/server/admin';
import { mailEnv, retryMessages, runAi } from '@/lib/server/mail-invoices';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * 2.161.0 — "חשבוניות מהמייל": every 2 minutes (supabase/cron-mail-invoices.sql — pg_cron, x-cron-secret):
 *   1. the mails that did not finish (a passing failure, or left 'processing' after their lease) — again, with fresh links from
 *      Resend (retryMessages — mail_invoice_messages_claim, 3 tries at most);
 *   2. a few files that wait for reading ('pending') — the expense scan's prompt and checks, the business's AI cap (runAi).
 * Until migration 9600 is in the database: { skipped: 'migration' }. No key: { skipped: 'no_key' }.
 */
const RETRY_MS = 22_000;
const RUN_MS = 50_000;
export async function POST(req: Request) { return GET(req); }
export async function GET(req: Request) {
  if (!cronAllowed(req)) return NextResponse.json({ code: 'forbidden' }, { status: 403 });
  const started = Date.now();
  try {
    const db = adminDb();
    const mails = await retryMessages(db, { env: mailEnv(), until: started + RETRY_MS + 20_000 }).catch(() => ({ skipped: 'error', done: 0, stopped: 0 }));
    const r = await runAi(db, { key: process.env.ANTHROPIC_API_KEY, until: started + RUN_MS });
    return NextResponse.json({ ok: true, mails: { done: mails.done, stopped: mails.stopped, ...(mails.skipped ? { skipped: mails.skipped } : {}) },
      ...(r.skipped ? { skipped: r.skipped } : {}), runs: r.runs.map((x) => x.result) });
  } catch (e) {
    console.log(`[mail-invoices] timer stopped ${String((e as any)?.code ?? (e as Error)?.name ?? 'error').slice(0, 40)}`);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
