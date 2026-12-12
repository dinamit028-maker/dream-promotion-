import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/server/admin';
import { MINUTE, rateLimited } from '@/lib/server/rate-limit';
import { bad, jobById, jobDetails, migrationReady, noMigration, patchJob, superAdminOnly } from '@/lib/server/site-import/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** Site import (2.127.0) — a job: its scan, progress and a page of its items (GET ?kind=&state=&page=); start / pause / resume / cancel / rescan (PATCH). */
export async function GET(req: Request, ctx: Ctx) {
  const admin = await superAdminOnly(req);
  if (typeof admin !== 'string') return admin;
  const limited = rateLimited(req, 'site-import', 120, MINUTE);
  if (limited) return limited;
  const db = adminDb();
  if (!(await migrationReady(db))) return noMigration();
  const job = await jobById(db, (await ctx.params).id);
  if (!job) return bad('הייבוא לא נמצא', 404, 'not_found');
  return NextResponse.json(await jobDetails(db, job, new URL(req.url)));
}

export async function PATCH(req: Request, ctx: Ctx) {
  const admin = await superAdminOnly(req);
  if (typeof admin !== 'string') return admin;
  const limited = rateLimited(req, 'site-import-change', 30, MINUTE);
  if (limited) return limited;
  const db = adminDb();
  if (!(await migrationReady(db))) return noMigration();
  const job = await jobById(db, (await ctx.params).id);
  if (!job) return bad('הייבוא לא נמצא', 404, 'not_found');
  let body: unknown = null;
  try { body = await req.json(); } catch { return bad('בקשה לא תקינה'); }
  return patchJob(db, admin, job, body);
}
