import { NextResponse } from 'next/server';
import { cronAllowed } from '@/lib/server/secret-check';
import { adminDb } from '@/lib/server/admin';
import { backupCron, CRON_DEADLINE_MS } from '@/lib/server/backup';
import { keepUnsavedOriginals } from '@/lib/server/doc-share';
import { replayPending } from '@/lib/server/books';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * 2.119 — the monthly / yearly backups (the accountant's answer 20; lib/server/backup.ts). Vercel Cron, once a day (vercel.json):
 * what is due (the month that ended; in January also the year) is backed up business by business until 45 seconds are used — the
 * rest the next day (the same period returns the same run). Then the copies past their retention go. Protected by CRON_SECRET
 * (Vercel sends "Authorization: Bearer"; Supabase's pg_cron, if ever used, "x-cron-secret"), as the other timers.
 * First (up to 10 seconds): the originals whose PDF was not kept (delivery_originals_unsaved — the save after the answer failed)
 * are rendered again with "מקור" and kept (keepUnsavedOriginals, the accountant's answer 6 נוסף).
 * Then (2.121, up to 8 seconds): the books' sources that did not post are posted again (replayPending → gl_replay_pending, migration
 * 7100) — before the backup, so the night's copy has them; a database without it — skipped.
 * 2.157.0 (migration 20261224009200): the books as before (sealed with BACKUP_ENC_KEY, AES-256-GCM; plain without it); with a
 * valid key also the monthly personal run of each business (sealed only), the stored files (encrypted, small ones a few at a
 * time, the rest the next day) and once a month a restore drill (lib/server/backup.ts). Without a valid key the personal data is
 * never exported — the super admin is told (the daily alert). Never a failure because of the key.
 * The time: everything (the originals and the books' replay included) ends by 45 seconds from the start; the closing steps (the
 * expiry, the alert) are bounded after it (FINALLY_MS each) — well under the function's 60.
 * The answer carries counts only — never a business, a table's content or a path.
 */
const allowed = (req: Request) => cronAllowed(req);
export async function POST(req: Request) { return GET(req); }
export async function GET(req: Request) {
  if (!allowed(req)) return NextResponse.json({ code: 'forbidden' }, { status: 403 });
  try {
    const start = Date.now(), db = adminDb();
    const originals = await keepUnsavedOriginals(db, start + 10_000).catch(() => ({ ready: false, kept: 0, failed: 0, left: 0 }));
    const books = await replayPending(db, Date.now() + 8_000).catch(() => ({ ready: false, posted: 0, failed: 0, skipped: 0, left: null, calls: 0 }));
    // the originals that could not be kept go into the same alert (counts only)
    // 2.157.0: 45 seconds in all (the function may run 60) — the tables, the monthly restore drill and the file copies; the
    // closing steps after it are bounded (backup.ts FINALLY_MS)
    const r = await backupCron(db, Date.now(), start + CRON_DEADLINE_MS, { originalsFailed: originals.failed });
    return NextResponse.json({ ...r, originals, books }, { status: r.ready ? 200 : 503 });
  } catch (e: any) {
    console.error('[cron/backup]', e?.name ?? 'error');
    return NextResponse.json({ code: 'error' }, { status: 500 });
  }
}
