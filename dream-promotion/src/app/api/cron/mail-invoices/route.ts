import { NextResponse } from 'next/server';
import { cronAllowed } from '@/lib/server/secret-check';
import { adminDb } from '@/lib/server/admin';
import { FILE_BUDGET_MS, LINK_BUDGET_MS, mailEnv, retryLinks, retryMessages, runAi } from '@/lib/server/mail-invoices';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * 2.161.0 — "חשבוניות מהמייל": every 2 minutes (supabase/cron-mail-invoices.sql — pg_cron, x-cron-secret):
 *   1. the mails that did not finish (a passing failure, or left 'processing' after their lease) — again, with fresh links from
 *      Resend (retryMessages — mail_invoice_messages_claim, 3 tries at most);
 *   2. (2.163.0, migration 9800) the links waiting for a download (retryLinks — mail_invoice_links_claim, 3 tries at most);
 *   3. a few files that wait for reading ('pending') — the expense scan's prompt and checks, the business's AI cap (runAi).
 * Until migration 9600 is in the database: { skipped: 'migration' }. No key: { skipped: 'no_key' }.
 */
// the 60 seconds split: the retries START files only in the first ~12 s (each file has FILE_BUDGET_MS = 20 s — so they are done
// by ~32 s, ~20 s in practice); the AI then gets a fixed 25 s, never past 58 s
const RETRY_UNTIL_MS = 12_000 + FILE_BUDGET_MS;
const AI_MS = 25_000;
// the links START only while ~16 s of the first 34 s are left (each has LINK_BUDGET_MS = 18 s)
const LINKS_UNTIL_MS = 16_000 + LINK_BUDGET_MS;
const HARD_END_MS = 58_000;
export async function POST(req: Request) { return GET(req); }
export async function GET(req: Request) {
  if (!cronAllowed(req)) return NextResponse.json({ code: 'forbidden' }, { status: 403 });
  const started = Date.now();
  try {
    const db = adminDb();
    const mails = await retryMessages(db, { env: mailEnv(), until: started + RETRY_UNTIL_MS }).catch(() => ({ skipped: 'error', done: 0, stopped: 0 }));
    const links = await retryLinks(db, { until: started + LINKS_UNTIL_MS }).catch(() => ({ skipped: 'error', done: 0, waiting: 0 }));
    const r = await runAi(db, { key: process.env.ANTHROPIC_API_KEY, until: Math.min(Date.now() + AI_MS, started + HARD_END_MS) });
    return NextResponse.json({ ok: true, mails: { done: mails.done, stopped: mails.stopped, ...(mails.skipped ? { skipped: mails.skipped } : {}) },
      links: { done: links.done, waiting: links.waiting, ...(links.skipped ? { skipped: links.skipped } : {}) },
      ...(r.skipped ? { skipped: r.skipped } : {}), runs: r.runs.map((x) => x.result) });
  } catch (e) {
    console.log(`[mail-invoices] timer stopped ${String((e as any)?.code ?? (e as Error)?.name ?? 'error').slice(0, 40)}`);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
