import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/server/admin';
import { superAdminOnly } from '@/lib/server/admin-auth';
import { MINUTE, rateLimited } from '@/lib/server/rate-limit';
import { backupKeys } from '@/lib/server/backup-crypto';
import { restoreDrill } from '@/lib/server/backup-restore';
import { fnMissing } from '@/lib/server/fn-missing';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * 2.157.0 (migration 20261224009200) — the restore drill, the super admin only (superAdminOnly). Nothing is restored into the
 * database: the latest ok backup of each business and kind is downloaded, opened, checked (sha-256, parses, its kind's tables,
 * row counts) and recorded (backup_restore_checks), with a few random file copies (lib/server/backup-restore.ts).
 *   GET   → backup_restore_status(): {last_at, last_ok, last_ok_at, days_since_ok, checks_365d} + whether a key is set (and its
 *           problem) + the files not copied yet (backup_files_pending(): pending, stale, running, failed_7d, oldest_pending_at)
 *   POST  { confirm: true } → run it now (about 45 seconds at most; what is left — the next drill)
 * The answer: counts and codes only — never a business's data, a name or a path. Before the migration: { ready: false }; any
 * other database failure — 500 (never "not installed").
 */
const NO_MIGRATION = 'צריך להריץ את מיגרציה 20261224009200 (גיבוי מוצפן ובדיקת שחזור).';
const n = (x: unknown) => (Number.isFinite(Number(x)) ? Number(x) : 0);

export async function GET(req: Request) {
  const gate = await superAdminOnly(req);
  if (typeof gate !== 'string') return gate;
  const keys = backupKeys();
  const key = { keySet: Boolean(keys.key), keyProblem: keys.problem };
  const db = adminDb();
  const [st, fp] = await Promise.all([db.rpc('backup_restore_status'), db.rpc('backup_files_pending', { p_business: null })]);
  if (st.error) {
    if (fnMissing(st.error, 'backup_restore_status')) return NextResponse.json({ ready: false, message: NO_MIGRATION, ...key });
    console.error('[admin/backup-restore] status', String((st.error as { code?: string }).code ?? 'error').slice(0, 40));
    return NextResponse.json({ code: 'db', message: 'לא הצלחנו לקרוא את מצב הגיבוי. נסו שוב.' }, { status: 500 });
  }
  const p = fp.error ? null : (fp.data ?? null) as Record<string, unknown> | null;
  if (fp.error) console.error('[admin/backup-restore] pending', String((fp.error as { code?: string }).code ?? 'error').slice(0, 40));
  const files = p ? { pending: n(p.pending), stale: n(p.stale), running: n(p.running), failed7d: n(p.failed_7d),
    oldestPendingAt: typeof p.oldest_pending_at === 'string' ? p.oldest_pending_at : null } : null;
  return NextResponse.json({ ready: true, status: st.data, ...key, files }, { headers: { 'cache-control': 'no-store' } });
}

export async function POST(req: Request) {
  const gate = await superAdminOnly(req);
  if (typeof gate !== 'string') return gate;
  const body = await req.json().catch(() => ({}));
  if (body?.confirm !== true) return NextResponse.json({ code: 'confirm_required', message: 'נא לאשר את בדיקת השחזור.' }, { status: 400 });
  const limited = rateLimited(req, 'admin-restore-drill', 3, 10 * MINUTE);
  if (limited) return limited;
  const r = await restoreDrill(adminDb(), { by: gate, keys: backupKeys().all, deadline: Date.now() + 45_000 });
  if (!r.ready) return NextResponse.json({ code: 'not_ready', message: NO_MIGRATION }, { status: 409 });
  const { data } = await adminDb().rpc('backup_restore_status');
  return NextResponse.json({ checked: r.checked, ok: r.ok, failed: r.failed, outOfTime: r.outOfTime,
    errors: [...new Set(r.runs.filter((x) => !x.ok).map((x) => x.error))].slice(0, 10), status: data ?? null });
}
