import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/server/admin';
import { appOrigin } from '@/lib/server/paylinks';
import { MAX_DURATION_MS, MigrationMissing, RUN_MS, runDue } from '@/lib/server/site-import/runner';
import { MEDIA_MS, runMediaJobs, type MediaRuns } from '@/lib/server/admin-media-jobs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** CRON_SECRET, as /api/cron/commerce (Authorization: Bearer, or x-cron-secret from pg_cron — supabase/cron-site-import.sql) */
function allowed(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return req.headers.get('authorization') === `Bearer ${secret}` || req.headers.get('x-cron-secret') === secret;
}

/**
 * Every minute: first the admin media jobs (2.131.0, lib/server/admin-media-jobs.ts — at most MEDIA_MS of the request; skipped
 * silently until migration 20261214007800 is in the database), then the site import (2.127.0): the due jobs (scanning / importing)
 * go on with what is left, so the import continues with the screen closed. The whole request stays under maxDuration.
 */
export async function POST(req: Request) { return GET(req); }
export async function GET(req: Request) {
  if (!allowed(req)) return NextResponse.json({ code: 'forbidden' }, { status: 403 });
  const started = Date.now();
  const db = adminDb();
  let media: MediaRuns;
  try { media = await runMediaJobs(db, { until: started + MEDIA_MS }); }
  catch (e) { console.log(`[media-jobs] stopped: ${String((e as Error)?.message ?? e).slice(0, 120)}`); media = { skipped: 'error', runs: [] }; }
  const mediaOut = { ...(media.skipped ? { skipped: media.skipped } : {}), runs: media.runs.map((r) => ({ id: r.id, kind: r.kind, status: r.status })) };
  try {
    const hardStop = started + MAX_DURATION_MS - 5_000;
    const runs = await runDue(db, { appOrigin: appOrigin(req), ms: Math.max(0, Math.min(RUN_MS, hardStop - Date.now())), hardStop });
    return NextResponse.json({ ok: true, runs: runs.map((r) => ({ id: r.jobId, ran: r.ran, status: r.status ?? null, done: r.done ?? false })), media: mediaOut });
  } catch (e) {
    if (e instanceof MigrationMissing) return NextResponse.json({ ok: true, skipped: 'migration', media: mediaOut });
    return NextResponse.json({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 300), media: mediaOut }, { status: 500 });
  }
}
