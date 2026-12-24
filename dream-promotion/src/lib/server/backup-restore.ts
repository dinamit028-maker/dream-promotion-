import type { SupabaseClient } from '@supabase/supabase-js';
import { gunzipSync } from 'node:zlib';
import { isSealed, open, sha256hex, type BackupKey } from './backup-crypto';

/**
 * 2.157.0 (migration 20261224009200, תקנה 18) — the restore drill: nothing is restored into the database. For the latest "ok"
 * run of each business and of each kind — the books (monthly / yearly, backup_tables()) and the personal data (backup_tables_
 * personal()) — it downloads the file from `backups`, checks the sha-256 recorded at the time, opens it (the key its header
 * names), gunzips and parses it, checks that it holds exactly its kind's tables (wrong_scope / tables_missing), and compares
 * every table's row count with the counts recorded (backup_runs.row_counts); plus a few random file copies of the same business
 * (the sealed object's sha-256, then the file's own after opening). One record per run in backup_restore_checks
 * (backup_restore_check_add) — counts and hashes only, never content, names or paths.
 * The clock is checked before each step, and a run whose file is too large for the time left is skipped (not recorded — the
 * next drill takes it), so the drill never runs past its deadline.
 *
 * The super admin runs it from admin → "מצב הספקים" ("בדיקת שחזור", /api/admin/backup-restore), and the backup timer once a
 * month (restoreDue). docs/BACKUP_RESTORE_HE.md — the manual restore.
 */
export interface DrillRun { run: string; business: string | null; ok: boolean; error: string; tables: number; rows: number; files: { checked: number; ok: number } }
export interface DrillReport { ready: boolean; runs: DrillRun[]; checked: number; ok: number; failed: number; outOfTime: boolean;
  /** runs left for the next drill: their file was too large for the time left, or the time ran out on the way */
  skipped?: number }

type RunRow = { id: string; business_id: string | null; kind: string; period: string; object_path: string; sha256: string | null;
  bytes?: number | string | null; row_counts: Record<string, number> | null; encrypted: boolean | null; key_id: string | null; finished_at: string | null };
/** the tables of each kind (the database's lists): a books run — backup_tables(); a personal run — backup_tables_personal() */
export interface KindTables { books: string[]; personal: string[] }
export const kindGroup = (kind: string): keyof KindTables => (kind === 'personal' ? 'personal' : 'books');
/** what the drill reckons it can download, open and read in a millisecond (5 MB/s), plus a second for the rest */
export const DRILL_BYTES_PER_MS = 5_000;
export const DRILL_OVERHEAD_MS = 1_000;
export const drillTimeFor = (bytes: number) => DRILL_OVERHEAD_MS + Math.ceil(Math.max(0, bytes) / DRILL_BYTES_PER_MS);
type FileRow = { id: string; object_path: string; sha256: string | null; source_sha256: string | null; key_id: string | null; bytes?: number | string | null };

export const DRILL_FILES = 3;
export const DRILL_EVERY_DAYS = 30;
const BUCKET = 'backups';
// only our own codes, else the error's class — a parser's message can quote the content
const code = (e: any) => {
  const m = String(e?.message ?? '');
  const c = /^(backup_[a-z_]+|download_[A-Za-z0-9]+)$/.test(m) ? m : String(e?.code && /^[A-Za-z0-9_]{1,40}$/.test(String(e.code)) ? e.code : e?.name ?? 'error');
  return c.slice(0, 60) || 'error';
};

async function bytesOf(db: SupabaseClient, path: string): Promise<Buffer> {
  const dl = await db.storage.from(BUCKET).download(path);
  if (dl.error || !dl.data) throw new Error(`download_${String((dl.error as any)?.statusCode ?? 'error')}`);
  return Buffer.from(await dl.data.arrayBuffer());
}

/** one run's file, checked: sha-256 as recorded, opened, parsed, its kind's tables exactly, each table's count as recorded.
 *  `o.tables` — the kind's list (without it: the counts only); `o.deadline` / `o.clock` — 'out_of_time' (not a failure: nothing
 *  is recorded) when the time is up before a step, or the file is too large for the time left. */
export async function checkRun(db: SupabaseClient, r: RunRow, keys: BackupKey[], o: { tables?: string[]; deadline?: number; clock?: () => number } = {})
  : Promise<{ ok: boolean; error: string; tables: number; rows: number; details: Record<string, unknown>; outOfTime?: boolean }> {
  const details: Record<string, unknown> = { kind: r.kind, period: r.period, encrypted: r.encrypted === true, key_id: r.key_id ?? null };
  const clock = o.clock ?? Date.now, deadline = o.deadline ?? Infinity;
  const late = () => ({ ok: false, error: 'out_of_time', tables: 0, rows: 0, details, outOfTime: true });
  try {
    const bytes = Number(r.bytes ?? 0) || 0;
    if (clock() + drillTimeFor(bytes) > deadline) return late();
    const file = await bytesOf(db, r.object_path);
    if (clock() > deadline) return late();
    const sha = sha256hex(file);
    details.sha256_ok = sha === r.sha256;
    if (sha !== r.sha256) return { ok: false, error: 'sha256_mismatch', tables: 0, rows: 0, details };
    if (r.encrypted && !isSealed(file)) return { ok: false, error: 'not_sealed', tables: 0, rows: 0, details };
    if (r.kind === 'personal' && !isSealed(file)) return { ok: false, error: 'not_sealed', tables: 0, rows: 0, details };
    let gz: Buffer;
    try { gz = isSealed(file) ? open(file, keys).plain : file; }
    catch (e: any) { return { ok: false, error: e?.message === 'backup_key_unknown' ? 'key_unknown' : 'decrypt_failed', tables: 0, rows: 0, details }; }
    if (clock() > deadline) return late();
    let raw: Buffer;
    try { raw = gunzipSync(gz); } catch { return { ok: false, error: 'gunzip_failed', tables: 0, rows: 0, details }; }
    if (clock() > deadline) return late();
    let j: any;
    try { j = JSON.parse(raw.toString('utf8')); } catch { return { ok: false, error: 'parse_failed', tables: 0, rows: 0, details }; }
    details.parsed = true;
    if (j?.run_id !== r.id || (r.business_id && j?.business_id !== r.business_id)) return { ok: false, error: 'wrong_file', tables: 0, rows: 0, details };
    const expected = r.row_counts ?? {};
    const tables = (j?.tables ?? {}) as Record<string, unknown[]>;
    // the kind's tables, exactly: none of another kind (a books file never holds personal data), none of its own missing
    if (o.tables) {
      const allowed = new Set(o.tables);
      const extra = [...new Set([...Object.keys(tables), ...Object.keys(expected)])].filter((t) => !allowed.has(t));
      const missing = o.tables.filter((t) => !(t in tables) || !(t in expected));
      details.scope_ok = extra.length === 0 && missing.length === 0;
      if (extra.length) { details.tables_extra = extra.length; return { ok: false, error: 'wrong_scope', tables: 0, rows: 0, details }; }
      if (missing.length) { details.tables_missing = missing.length; return { ok: false, error: 'tables_missing', tables: 0, rows: 0, details }; }
    }
    const off: string[] = [];
    let rows = 0;
    for (const [t, n] of Object.entries(expected)) {
      const got = Array.isArray(tables[t]) ? tables[t].length : -1;
      rows += Math.max(got, 0);
      if (got !== Number(n)) off.push(t);
    }
    details.tables = Object.keys(expected).length; details.rows = rows; details.counts_ok = off.length === 0;
    if (off.length) { details.counts_off = off.slice(0, 50); return { ok: false, error: 'counts_mismatch', tables: Object.keys(expected).length, rows, details }; }
    return { ok: true, error: '', tables: Object.keys(expected).length, rows, details };
  } catch (e: any) {
    return { ok: false, error: code(e), tables: 0, rows: 0, details };
  }
}

/** one file copy, checked: the sealed object's sha-256, opened, then the file's own sha-256 as it was copied.
 *  'out_of_time' (not checked, not a failure) when the copy is too large for the time left (drillTimeFor), as checkRun. */
export async function checkFile(db: SupabaseClient, f: FileRow, keys: BackupKey[], o: { deadline?: number; clock?: () => number } = {})
  : Promise<boolean | 'out_of_time'> {
  const clock = o.clock ?? Date.now, deadline = o.deadline ?? Infinity;
  if (clock() + drillTimeFor(Number(f.bytes ?? 0) || 0) > deadline) return 'out_of_time';
  try {
    const file = await bytesOf(db, f.object_path);
    if (sha256hex(file) !== f.sha256) return false;
    const { plain } = open(file, keys);
    return !f.source_sha256 || sha256hex(plain) === f.source_sha256;
  } catch { return false; }
}

const pick = <T,>(list: T[], n: number, rnd: () => number) => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, n);
};

/** the kinds' lists from the database (null — before migration 9200, or a failure: the drill does not run blind) */
export async function kindTables(db: SupabaseClient): Promise<KindTables | null> {
  const [b, p] = await Promise.all([db.rpc('backup_tables'), db.rpc('backup_tables_personal')]);
  if (b.error || p.error || !Array.isArray(b.data) || !Array.isArray(p.data)) return null;
  return { books: (b.data as unknown[]).map(String), personal: (p.data as unknown[]).map(String) };
}

/** the drill: every business's latest ok run of each kind (+ a few file copies), recorded one by one, until the deadline */
export async function restoreDrill(db: SupabaseClient, o: { by?: string | null; keys: BackupKey[]; deadline?: number; clock?: () => number;
  files?: number; random?: () => number } ): Promise<DrillReport> {
  const clock = o.clock ?? Date.now, deadline = o.deadline ?? clock() + 45_000, rnd = o.random ?? Math.random;
  const report: DrillReport = { ready: true, runs: [], checked: 0, ok: 0, failed: 0, outOfTime: false, skipped: 0 };
  const st = await db.rpc('backup_restore_status');
  if (st.error) return { ...report, ready: false };   // before migration 9200
  const lists = await kindTables(db);
  if (!lists) { console.error('[backup/restore] the tables of each kind'); return { ...report, ready: false }; }
  const { data, error } = await db.from('backup_runs').select('id, business_id, kind, period, object_path, sha256, bytes, row_counts, encrypted, key_id, finished_at')
    .eq('status', 'ok').order('finished_at', { ascending: false }).limit(2000);
  if (error) { console.error('[backup/restore] runs', code(error)); return { ...report, ready: false }; }
  // the latest of each business and kind group (books / personal)
  const latest = new Map<string, RunRow>();
  for (const r of (data ?? []) as RunRow[]) { const k = `${r.business_id ?? '-'}|${kindGroup(r.kind)}`; if (!latest.has(k)) latest.set(k, r); }
  const filesDone = new Set<string>();   // the file copies of a business — once per drill
  const list = [...latest.values()];
  for (let i = 0; i < list.length; i++) {
    const r = list[i];
    if (clock() > deadline) { report.outOfTime = true; report.skipped! += list.length - i; break; }
    const res = await checkRun(db, r, o.keys, { tables: lists[kindGroup(r.kind)], deadline, clock });
    // out of time, or a file too large for the time left: not a failure — nothing recorded, the next drill takes it
    if (res.outOfTime) { report.outOfTime = true; report.skipped!++; continue; }
    // a few random file copies of the same business (only when the run itself opened, once per business)
    let checked = 0, fine = 0;
    if (r.business_id && res.ok && !filesDone.has(r.business_id) && (o.files ?? DRILL_FILES) > 0) {
      filesDone.add(r.business_id);
      const { data: fs } = await db.from('backup_files').select('id, object_path, sha256, source_sha256, key_id, bytes').eq('business_id', r.business_id).eq('status', 'ok')
        .order('finished_at', { ascending: false }).limit(200);
      for (const f of pick((fs ?? []) as FileRow[], o.files ?? DRILL_FILES, rnd)) {
        if (clock() > deadline) { report.outOfTime = true; break; }
        const out = await checkFile(db, f, o.keys, { deadline, clock });
        if (out === 'out_of_time') { report.outOfTime = true; break; }   // the copies checked so far are recorded with the run
        checked++; if (out) fine++;
      }
    }
    const ok = res.ok && fine === checked;
    const error = res.ok && !ok ? 'file_copy_mismatch' : res.error;
    const add = await db.rpc('backup_restore_check_add', { p_run: r.id, p_ok: ok, p_details: { ...res.details, files_checked: checked, files_ok: fine },
      p_by: o.by ?? null, p_error: error });
    if (add.error) console.error('[backup/restore] record', code(add.error));
    report.runs.push({ run: r.id, business: r.business_id, ok, error, tables: res.tables, rows: res.rows, files: { checked, ok: fine } });
    report.checked++; if (ok) report.ok++; else report.failed++;
  }
  return report;
}

/** the timer runs a drill when none passed in DRILL_EVERY_DAYS days — and, while none passes, at most once a day */
export function restoreDue(status: { days_since_ok?: number | null; last_at?: string | null } | null, now: number): boolean {
  if (!status) return false;
  const since = status.days_since_ok;
  if (since != null && since < DRILL_EVERY_DAYS) return false;
  const last = status.last_at ? Date.parse(status.last_at) : NaN;
  return !(Number.isFinite(last) && now - last < 20 * 3600_000);
}
