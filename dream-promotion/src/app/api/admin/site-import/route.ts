import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/server/admin';
import { MINUTE, rateLimited } from '@/lib/server/rate-limit';
import { appOrigin } from '@/lib/server/paylinks';
import { bad, businessJobs, createJob, isUuid, migrationReady, noMigration, superAdminOnly } from '@/lib/server/site-import/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Site import (2.127.0, CLAUDE.md "ייבוא אתר") — the jobs of a business (GET ?businessId=), and a new job (POST). Platform owner only. */
export async function GET(req: Request) {
  const admin = await superAdminOnly(req);
  if (typeof admin !== 'string') return admin;
  const limited = rateLimited(req, 'site-import', 120, MINUTE);
  if (limited) return limited;
  const businessId = new URL(req.url).searchParams.get('businessId') ?? '';
  // no business: is the feature ready (migration 7500)? — the tab asks this when it opens
  if (!businessId) return (await migrationReady(adminDb())) ? NextResponse.json({ ready: true }) : noMigration();
  if (!isUuid(businessId)) return bad('מזהה עסק לא תקין');
  const out = await businessJobs(adminDb(), businessId);
  return out ? NextResponse.json(out) : noMigration();
}

export async function POST(req: Request) {
  const admin = await superAdminOnly(req);
  if (typeof admin !== 'string') return admin;
  const limited = rateLimited(req, 'site-import-create', 10, MINUTE);
  if (limited) return limited;
  let body: unknown = null;
  try { body = await req.json(); } catch { return bad('בקשה לא תקינה'); }
  return createJob(adminDb(), admin, body, { appOrigin: appOrigin(req) });
}
