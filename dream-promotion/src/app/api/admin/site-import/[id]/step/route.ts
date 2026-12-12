import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/server/admin';
import { MINUTE, rateLimited } from '@/lib/server/rate-limit';
import { appOrigin } from '@/lib/server/paylinks';
import { bad, jobById, jobView, migrationReady, noMigration, superAdminOnly } from '@/lib/server/site-import/api';
import { RUN_MS, runJob } from '@/lib/server/site-import/runner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

/** Site import (2.127.0) — one piece of work now, while the screen is open (the cron does the same every minute when it is closed). */
export async function POST(req: Request, ctx: Ctx) {
  const admin = await superAdminOnly(req);
  if (typeof admin !== 'string') return admin;
  const limited = rateLimited(req, 'site-import-step', 20, MINUTE);
  if (limited) return limited;
  const db = adminDb();
  if (!(await migrationReady(db))) return noMigration();
  const id = (await ctx.params).id;
  if (!(await jobById(db, id))) return bad('הייבוא לא נמצא', 404, 'not_found');
  const run = await runJob(db, id, { appOrigin: appOrigin(req), ms: RUN_MS });
  const job = await jobById(db, id);
  return NextResponse.json({ run, job: job ? jobView(job) : null });
}
