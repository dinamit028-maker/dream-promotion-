import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/server/admin';
import { MEDIA_MS, runMediaJobs } from '@/lib/server/admin-media-jobs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** CRON_SECRET, as /api/cron/site-import (Authorization: Bearer, or x-cron-secret from pg_cron — supabase/cron-media-jobs.sql) */
function allowed(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return req.headers.get('authorization') === `Bearer ${secret}` || req.headers.get('x-cron-secret') === secret;
}

/**
 * Admin media jobs (2.131.0, lib/server/admin-media-jobs.ts — migration 20261214007800) — every minute: the due jobs (an Instagram
 * pull, a copy into the store pictures), within MEDIA_MS of the request. Until 7800 is in the database: { skipped: 'migration' }.
 */
export async function POST(req: Request) { return GET(req); }
export async function GET(req: Request) {
  if (!allowed(req)) return NextResponse.json({ code: 'forbidden' }, { status: 403 });
  try {
    const r = await runMediaJobs(adminDb(), { until: Date.now() + MEDIA_MS });
    return NextResponse.json({ ok: true, ...(r.skipped ? { skipped: r.skipped } : {}), runs: r.runs.map((x) => ({ id: x.id, kind: x.kind, status: x.status })) });
  } catch (e) {
    console.log(`[media-jobs] stopped: ${String((e as Error)?.message ?? e).slice(0, 120)}`);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
