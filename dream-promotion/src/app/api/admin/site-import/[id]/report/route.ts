import { adminDb } from '@/lib/server/admin';
import { MINUTE, rateLimited } from '@/lib/server/rate-limit';
import { bad, jobById, migrationReady, noMigration, reportCsv, superAdminOnly } from '@/lib/server/site-import/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** Site import (2.127.0) — the report of a job as CSV (every item: what it was, what happened, the comparison). */
export async function GET(req: Request, ctx: Ctx) {
  const admin = await superAdminOnly(req);
  if (typeof admin !== 'string') return admin;
  const limited = rateLimited(req, 'site-import-report', 20, MINUTE);
  if (limited) return limited;
  const db = adminDb();
  if (!(await migrationReady(db))) return noMigration();
  const job = await jobById(db, (await ctx.params).id);
  if (!job) return bad('הייבוא לא נמצא', 404, 'not_found');
  const host = job.source_origin.replace(/^https:\/\//, '').replace(/[^a-z0-9.-]/g, '');
  return new Response(await reportCsv(db, job), { headers: {
    'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="site-import-${host}-${job.created_at.slice(0, 10)}.csv"`, 'cache-control': 'no-store',
  } });
}
