import { NextResponse } from 'next/server';
import { cronAllowed } from '@/lib/server/secret-check';
import { adminDb } from '@/lib/server/admin';
import { runAi } from '@/lib/server/mail-invoices';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * 2.161.0 — "חשבוניות מהמייל": every 2 minutes (supabase/cron-mail-invoices.sql — pg_cron, x-cron-secret) a few files of the mail
 * that wait for reading ('pending') are read by the AI — the expense scan's prompt and checks, the business's AI quota
 * (lib/server/mail-invoices.ts runAi). Until migration 9600 is in the database: { skipped: 'migration' }. No key: { skipped: 'no_key' }.
 */
const RUN_MS = 25_000;
export async function POST(req: Request) { return GET(req); }
export async function GET(req: Request) {
  if (!cronAllowed(req)) return NextResponse.json({ code: 'forbidden' }, { status: 403 });
  try {
    const r = await runAi(adminDb(), { key: process.env.ANTHROPIC_API_KEY, until: Date.now() + RUN_MS });
    return NextResponse.json({ ok: true, ...(r.skipped ? { skipped: r.skipped } : {}), runs: r.runs.map((x) => x.result) });
  } catch (e) {
    console.log(`[mail-invoices] timer stopped ${String((e as any)?.code ?? (e as Error)?.name ?? 'error').slice(0, 40)}`);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
