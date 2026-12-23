import { NextResponse } from 'next/server';
import { cronAllowed } from '@/lib/server/secret-check';
import { adminDb } from '@/lib/server/admin';
import { appOrigin } from '@/lib/server/paylinks';
import { MigrationMissing, RUN_MS, runDue } from '@/lib/server/site-import/runner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** CRON_SECRET, as /api/cron/commerce (Authorization: Bearer, or x-cron-secret from pg_cron — supabase/cron-site-import.sql) */
const allowed = (req: Request) => cronAllowed(req);

/** Site import (2.127.0) — every minute: the due jobs (scanning / importing) go on, so the import continues with the screen closed. */
export async function POST(req: Request) { return GET(req); }
export async function GET(req: Request) {
  if (!allowed(req)) return NextResponse.json({ code: 'forbidden' }, { status: 403 });
  try {
    const runs = await runDue(adminDb(), { appOrigin: appOrigin(req), ms: RUN_MS });
    return NextResponse.json({ ok: true, runs: runs.map((r) => ({ id: r.jobId, ran: r.ran, status: r.status ?? null, done: r.done ?? false })) });
  } catch (e) {
    if (e instanceof MigrationMissing) return NextResponse.json({ ok: true, skipped: 'migration' });
    return NextResponse.json({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 300) }, { status: 500 });
  }
}
