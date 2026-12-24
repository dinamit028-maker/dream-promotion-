import { NextResponse } from 'next/server';
import { adminDb } from './admin';
import { bearerOf, rememberVerified } from './jwt-claims';
import { isSuperAdmin } from './business';

/**
 * Admins are the super admin (profiles.is_super_admin) and the emails in ADMIN_EMAILS (comma
 * separated), checked on the server for every admin request — the browser cannot make itself an admin.
 */
export function adminEmails(): string[] {
  return (process.env.ADMIN_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
}

export async function adminFromRequest(req: Request): Promise<{ id: string; email: string } | null> {
  const token = bearerOf(req.headers.get('authorization'));
  if (!token) return null;
  try {
    const { data } = await adminDb().auth.getUser(token);
    const email = data.user?.email?.toLowerCase();
    if (!data.user || !email) return null;
    rememberVerified(token, data.user.id);
    // the platform owner (profiles.is_super_admin — never settable from the browser; 2.156.0: with the two-step rule,
    // checked against this very token) or ADMIN_EMAILS
    if (!adminEmails().includes(email) && !(await isSuperAdmin(data.user.id, token))) return null;
    return { id: data.user.id, email };
  } catch { return null; }
}

/** For admin routes: the admin, or a ready 403. */
export async function requireAdmin(req: Request) {
  const a = await adminFromRequest(req);
  return a ? { admin: a } : { denied: NextResponse.json({ code: 'forbidden', message: 'admins only' }, { status: 403 }) };
}

/**
 * 2.154.0: the platform owner only (profiles.is_super_admin) — an ADMIN_EMAILS admin is refused. The id, or a ready 403.
 * For what shows every business's data or spends the platform's money (admin/costs, admin/benchmark).
 */
export async function superAdminOnly(req: Request): Promise<string | Response> {
  const r = await requireAdmin(req);
  if (!r.admin) return r.denied ?? NextResponse.json({ code: 'forbidden' }, { status: 403 });
  if (!(await isSuperAdmin(r.admin.id, bearerOf(req.headers.get('authorization'))))) return NextResponse.json({ code: 'forbidden', message: 'מנהל-על בלבד' }, { status: 403 });
  return r.admin.id;
}
