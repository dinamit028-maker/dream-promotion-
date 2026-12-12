import { NextResponse } from 'next/server';
import { adminFromRequest } from '@/lib/server/admin-auth';
import { isSuperAdmin } from '@/lib/server/business';

export const runtime = 'nodejs';

/** Is the signed-in user an admin, and the platform owner? (shows or hides the admin screens; every admin API checks again) */
export async function GET(req: Request) {
  const a = await adminFromRequest(req);
  return NextResponse.json({ admin: Boolean(a), superAdmin: a ? await isSuperAdmin(a.id) : false });
}
