/** 2.157.0 — the words of the restore drill's status on the admin's health tab (backup_restore_status, migration 9200) */
export interface RestoreStatus {
  last_at: string | null; last_ok: boolean | null; last_ok_at: string | null; last_ok_run?: string | null;
  days_since_ok: number | null; checks_365d?: number;
}
const day = (iso: string) => new Date(iso).toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem' });

/** "בדיקת השחזור האחרונה שעברה: 3.12.2026 (לפני 21 ימים)" — a warning when none passed, the last one failed, or 30+ days */
export function drillLine(s: RestoreStatus | null): { text: string; tone: 'ok' | 'warn' } {
  if (!s || !s.last_ok_at) return { text: s?.last_at ? `עוד לא עברה בדיקת שחזור (האחרונה, ${day(s.last_at)}, נכשלה).` : 'עוד לא נעשתה בדיקת שחזור.', tone: 'warn' };
  const n = Number(s.days_since_ok ?? 0);
  const ago = n === 0 ? 'היום' : n === 1 ? 'אתמול' : `לפני ${n} ימים`;
  const failedSince = s.last_ok === false && s.last_at ? ` · הבדיקה האחרונה (${day(s.last_at)}) נכשלה` : '';
  return { text: `בדיקת השחזור האחרונה שעברה: ${day(s.last_ok_at)} (${ago})${failedSince}.`, tone: n >= 30 || failedSince ? 'warn' : 'ok' };
}

/** 2.157.0 — the stored files not copied yet (backup_files_pending): pending, stale (a copy stuck 6+ hours), failed in 7 days */
export interface FilesPending { pending: number; stale: number; running?: number; failed7d: number; oldestPendingAt?: string | null }

/** "כל הקבצים מגובים" / "12 קבצים ממתינים לגיבוי (הוותיק מ-3.12.2026) · 2 תקועים · 1 נכשלו ב-7 ימים" */
export function filesLine(f: FilesPending | null | undefined): { text: string; tone: 'ok' | 'warn' } | null {
  if (!f) return null;
  const parts = [
    f.pending ? `${f.pending === 1 ? 'קובץ אחד ממתין' : `${f.pending} קבצים ממתינים`} לגיבוי${f.oldestPendingAt ? ` (הוותיק מ-${day(f.oldestPendingAt)})` : ''}` : '',
    f.stale ? `${f.stale} תקועים` : '',
    f.failed7d ? `${f.failed7d} נכשלו ב-7 הימים האחרונים` : '',
  ].filter(Boolean);
  if (!parts.length) return { text: 'כל הקבצים מגובים ✓', tone: 'ok' };
  // a few waiting for tonight's run is normal; stuck or failed ones are not
  return { text: `קבצים: ${parts.join(' · ')}.`, tone: f.stale || f.failed7d ? 'warn' : 'ok' };
}

/** the key's problem in Hebrew (never the key) */
export const KEY_PROBLEM_LINE: Record<string, string> = {
  missing: 'מפתח ההצפנה (BACKUP_ENC_KEY) לא מוגדר ב-Vercel — הספרים מגובים בלי הצפנה, והמידע האישי והרפואי והקבצים לא מגובים.',
  invalid: 'מפתח ההצפנה (BACKUP_ENC_KEY) לא תקין (צריך 32 בתים ב-base64) — המידע האישי והרפואי והקבצים לא מגובים.',
  duplicate_id: 'שני מפתחות הצפנה שונים עם אותו מזהה — המידע האישי והרפואי והקבצים לא מגובים עד שמתקנים.',
};
