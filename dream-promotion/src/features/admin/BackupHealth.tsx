'use client';
import { useCallback, useEffect, useState } from 'react';
import { authHeaders } from '@/lib/services/http';
import { Button, Card } from '@/components/ui/primitives';
import { Spinner } from '@/components/ui/feedback';
import { cx } from '@/lib/utils';
import { KEY_PROBLEM_LINE, drillLine, filesLine, type FilesPending, type RestoreStatus } from './backup-health';

/**
 * 2.157.0 (migration 20261224009200) — admin → "מצב הספקים": the backups' restore drill. The last drill that passed and how many
 * days ago (backup_restore_status), the stored files not copied yet (backup_files_pending), and "בדיקת שחזור" — the super
 * admin runs it now (/api/admin/backup-restore). Nothing is restored into the database; only counts are shown.
 */
export function BackupHealth() {
  const [data, setData] = useState<{ ready: boolean; message?: string; status?: RestoreStatus; keySet?: boolean; keyProblem?: string; files?: FilesPending | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/admin/backup-restore', { headers: await authHeaders() });
      const j = await r.json().catch(() => null);
      if (r.ok && j) setData(j);
    } catch { /* the card stays empty */ }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function run() {
    if (busy || !window.confirm('להריץ עכשיו בדיקת שחזור? הגיבוי האחרון של כל עסק יורד, נפתח ונבדק (שום דבר לא משוחזר למסד). עד דקה.')) return;
    setBusy(true); setNotice(null);
    try {
      const r = await fetch('/api/admin/backup-restore', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(await authHeaders()) }, body: JSON.stringify({ confirm: true }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.message || j.code || 'הבדיקה לא רצה.');
      setNotice(j.failed
        ? { ok: false, text: `נבדקו ${j.checked} גיבויים — ${j.failed} לא תאמו (${(j.errors ?? []).join(', ')}). הפרטים ב-backup_restore_checks.` }
        : { ok: true, text: j.checked ? `נבדקו ${j.checked} גיבויים — כולם תקינים ✓${j.outOfTime ? ' (לא כולם הספיקו — שוב בפעם הבאה)' : ''}` : 'אין עדיין גיבוי מוכן לבדיקה.' });
      await load();
    } catch (e: any) { setNotice({ ok: false, text: e.message }); }
    finally { setBusy(false); }
  }

  const line = data?.ready ? drillLine(data.status ?? null) : null;
  const files = data?.ready ? filesLine(data.files) : null;
  return (
    <Card className="mb-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>גיבוי ובדיקת שחזור</strong>
        <Button size="sm" variant="ghost" disabled={busy || !data?.ready} onClick={() => void run()}>{busy ? <><Spinner />בודק…</> : 'בדיקת שחזור'}</Button>
      </div>
      {!data && <p className="mt-2 text-sm text-muted">טוען…</p>}
      {data && !data.ready && <p className="mt-2 text-sm text-warn">{data.message}</p>}
      {line && <p className={cx('mt-2 text-sm', line.tone === 'ok' ? 'text-ok' : 'text-warn')}>{line.text}</p>}
      {files && <p className={cx('mt-1 text-sm', files.tone === 'ok' ? 'text-ok' : 'text-warn')} data-testid="backup-files-line">{files.text}</p>}
      {data?.ready && data.keySet === false && <p className="mt-1 text-sm text-warn">{KEY_PROBLEM_LINE[data.keyProblem ?? ''] ?? KEY_PROBLEM_LINE.missing}</p>}
      {notice && <p className={cx('mt-2 text-sm', notice.ok ? 'text-ok' : 'text-warn')} role="status">{notice.text}</p>}
    </Card>
  );
}
