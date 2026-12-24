import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import type { SupabaseClient } from '@supabase/supabase-js';
import { israelParts } from '@/lib/il-time';
import { backupKeys, seal, type BackupKey, type KeyProblem } from './backup-crypto';
import { backupFiles, emptyFilesReport, expireFileCopies, type FilesReport } from './backup-files';
import { restoreDrill, restoreDue, type DrillReport } from './backup-restore';

/**
 * 2.119 — the monthly and yearly backups (the accountant's answer 20 of 25.11.2026, docs/ita-registration/CPA_ANSWERS_HE.md: daily,
 * then monthly, then yearly — 7 years; the owner's decision of 26.11.2026: a private Supabase Storage bucket). Daily copies are
 * Supabase's own. Migration 20261126006900 keeps the record and the rules (backup_runs — running → ok / failed, ok → expired only
 * after its keep_until: 12 months for a monthly copy, 7 years for a yearly one, and a monthly copy never before a later yearly one).
 *
 * The timer (/api/cron/backup, daily) backs up what is due: backup_due(today) — every (kind, period, business) with no "ok" copy,
 * oldest first, so a missed month is caught up, not only the last one (a database without it: the month that ended — and in January
 * the year — for every business, by the day in Israel). One file per business and period: backups/<business>/<kind>/<period>/<run>
 * .json.gz — every table of backup_tables(), page by page (keyset — backup_export_after), as JSON, gzipped; its
 * sha256, size and row counts go to backup_run_finish. Never a secret (the database's list leaves out terminal keys, tokens,
 * members and logins; a document's / quote's share token only as its sha256), and nothing of the content in the logs or the alerts — only codes and counts.
 *
 * One business never stops the others: each gets its share of the time (the first of the day — a different one every day — a larger
 * share), a business out of its share stops there (its run stays "running"; the same period returns the same run the next day) and
 * the next business goes on. The clock is checked again before the gzip and the upload. A file above the bucket's limit is not
 * uploaded (the run fails "too_large" and the super admin is told — splitting one business's file needs the database, see STATUS).
 *
 * The super admin is told (a phone notification, and an email to ADMIN_EMAILS when the mail service is set up — no new secret) when a
 * run failed, a business's file could not be made in its whole share of time or was too large, or something due is older than 7 days.
 *
 * The delivered PDFs (bucket delivered-documents) are NOT copied into the backup: their rows (document_delivery_files — the path and
 * the sha256 of each file) are, and the files themselves are never replaced or removed (storage_objects_keep). The accountant's
 * answer "20 נוסף": a backup of attached files is not required.
 *
 * 2.157.0 (security phase 4, migration 20261224009200 — the owner's decision of 24.12.2026: encrypted, kept only in Supabase):
 *   - the books' runs (monthly 12 months / yearly 7 years) stay the books only (backup_tables(), 6900's 33 tables); with
 *     BACKUP_ENC_KEY (32 bytes, base64 — backup-crypto.ts) and the migration their file is the same gzip sealed with AES-256-GCM
 *     (its sha256 is of the sealed file), finished by backup_run_finish_sealed with the key's id; without — plain, as before;
 *   - the personal / medical data (backup_tables_personal()) — ONLY in a monthly "personal" run per business (backup_due_personal,
 *     kept 12 months, never yearly), ONLY sealed with a valid key, finished ONLY by backup_run_finish_sealed. Without a valid key
 *     the personal tables are never exported: the super admin is told instead (the key is missing or invalid — in the daily
 *     backup alert, so at most once a day);
 *   - then the stored files, each as its own sealed copy (backup-files.ts — small ones a few at a time), until the deadline — the
 *     rest the next run — also only with a valid key; their retention (a deleted file's copy kept 12 months, then removed) runs
 *     with or without the key;
 *   - once a month a restore drill (backup-restore.ts — nothing is restored into the database; each kind against its own list);
 *   - the timer's deadline (45 s of the function's 60): every step checks the clock, and the closing work (expiry, the alert) is
 *     bounded by FINALLY_MS each. The timer never fails because of the key.
 */
export type BackupKind = 'monthly' | 'yearly' | 'personal';
export interface DuePeriod { kind: BackupKind; period: string }
export interface DueItem extends DuePeriod { business: string }

/** what is due on this moment's day in Israel: the month that ended, and in January also the year that ended (the fallback; books only) */
export function periodsDue(at: Date | number): DuePeriod[] {
  const [y, m] = israelParts(at).date.split('-').map(Number);
  const prev = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 };
  const due: DuePeriod[] = [{ kind: 'monthly', period: `${prev.y}-${String(prev.m).padStart(2, '0')}` }];
  if (m === 1) due.push({ kind: 'yearly', period: String(y - 1) });
  return due;
}
/** the first day after a period (as backup_period_end) */
export function periodEnd(p: DuePeriod): string {
  if (p.kind === 'yearly') return `${Number(p.period) + 1}-01-01`;
  const [y, m] = p.period.split('-').map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}
/** whole days from a period's end to today (Israel) — "older than 7 days" alerts */
export const daysLate = (p: DuePeriod, today: string) => Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${periodEnd(p)}T12:00:00Z`)) / 864e5);

/** the businesses in the order of today: rotated by the day, so a different one starts (and gets the larger share) every day */
export function rotate<T>(list: T[], today: string): T[] {
  if (!list.length) return list;
  const k = Math.floor(Date.parse(`${today}T12:00:00Z`) / 864e5) % list.length;
  return [...list.slice(k), ...list.slice(0, k)];
}

export const BACKUP_BUCKET = 'backups';
export const BACKUP_FORMAT = 'dream-promotion-backup/1';
/**
 * the largest file uploaded: the bucket allows 500 MB (6900), but the project's global upload limit is 50 MB on Supabase's default
 * settings — so 45 MB unless BACKUP_MAX_BYTES says otherwise (set it after raising the project's limit). A larger file is not split:
 * a run is one object (storage_objects_keep takes only the run's object_path), so the run fails "too_large" and the super admin is told.
 */
export const maxBytes = (env: Record<string, string | undefined> = process.env) => {
  const n = Number(env.BACKUP_MAX_BYTES);
  return Number.isFinite(n) && n > 0 ? n : 45 * 1024 * 1024;
};
/** the JSON of one business's rows, before gzip — above it the export stops (BACKUP_MAX_RAW_BYTES, else 100 MB) — well under the function's memory: rows, the string and gzip together are several times the raw size; a gzip of ~100 MB raw is near the 45 MB file cap anyway */
export const maxRawBytes = (env: Record<string, string | undefined> = process.env) => {
  const n = Number(env.BACKUP_MAX_RAW_BYTES);
  return Number.isFinite(n) && n > 0 ? n : 100 * 1024 * 1024;
};
/** a period refused as too large is not exported again with the same limits; it is told about once a week (Sunday, in Israel) */
export const tooLargeAgain = (lastError: string, caps: { file: number; raw: number }) =>
  /^too_large:/.test(lastError) && (lastError.includes(`(max ${caps.file})`) || lastError.includes(`(max raw ${caps.raw})`));
/** a business that used this much of its share without finishing is "stuck" (told to the super admin) */
export const STUCK_MS = 20_000;
/** the export of 6900: keyset paging only (its backup_export by offset was removed before 6900 ever ran) */
export const KEYSET_FN = 'backup_export_after';

type Outcome = 'ok' | 'failed' | 'busy' | 'out_of_time' | 'too_large';
export interface BackupReport {
  ready: boolean; due: number; ok: number; skipped: number; failed: number; busy: number; outOfTime: boolean; tooLarge: number; tooLargeKnown: number; stuck: number;
  expired: number; expireErrors: number; orphansRemoved: number; lateDue: number; alerted: boolean;
  /** 2.157.0: the run's files were sealed (BACKUP_ENC_KEY and migration 9200); the file copies and the drill (null: not run) */
  encrypted?: boolean; files?: FilesReport | null; drill?: Pick<DrillReport, 'checked' | 'ok' | 'failed' | 'outOfTime'> | null;
  /** 2.157.0: the personal runs due (of the due count) and done ok (of the ok count); why no key ('' — a valid key) */
  personalDue?: number; personalOk?: number; keyProblem?: KeyProblem;
}
export interface BackupAlert { failed: number; tooLarge: number; stuck: number; lateDue: number; oldestLateDays: number; originalsFailed: number;
  /** 2.157.0: file copies that failed / too large to copy, and a restore drill that did not match */
  filesFailed?: number; filesTooLarge?: number; drillFailed?: number;
  /** 2.157.0 (migration 9200 there): no valid BACKUP_ENC_KEY — the personal data and the files are not backed up */
  keyProblem?: Exclude<KeyProblem, ''> }
/** the time kept for the file copies when the run's tables are many (the tables first; the files go on the next run) */
export const FILES_RESERVE_MS = 10_000;
/** the most a monthly drill takes of the timer's time */
export const DRILL_BUDGET_MS = 15_000;
/** the most each closing step (expiry, the alert) may take after the deadline — the timer's 45 s + these stay under its 60 s */
export const FINALLY_MS = 6_000;
/** the timer's own deadline (the route: maxDuration 60) */
export const CRON_DEADLINE_MS = 45_000;
/** a step that may not take more than ms (the rest of it is left — the next run picks it up) */
export async function bounded<T>(ms: number, fn: () => Promise<T>): Promise<T | 'timeout'> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([fn(), new Promise<'timeout'>((resolve) => { t = setTimeout(() => resolve('timeout'), ms); })]);
  } finally { if (t) clearTimeout(t); }
}

const uuidOf = (x: unknown) => (typeof x === 'string' ? x : x && typeof x === 'object' ? String(Object.values(x as Record<string, unknown>)[0] ?? '') : '');
const errCode = (e: any) => String(e?.code ?? e?.statusCode ?? 'error').slice(0, 40);

/**
 * one page of one table (6900's backup_export_after — keyset, in the order of its primary key): p_after = the previous page's `last`
 * exactly (null for the first page). {table, count, total (first page only), more, last, rows}
 */
async function page(db: SupabaseClient, business: string, table: string, after: unknown, limit: number)
  : Promise<{ rows: unknown[]; more: boolean; last: unknown; error?: unknown }> {
  const { data, error } = await db.rpc(KEYSET_FN, { p_business: business, p_table: table, p_after: after ?? null, p_limit: limit });
  if (error || !data || !Array.isArray(data.rows)) return { rows: [], more: false, last: null, error: error ?? 'bad_page' };
  const more = Boolean(data.more) && data.rows.length > 0;
  if (more && (data.last === null || data.last === undefined)) return { rows: [], more: false, last: null, error: 'no_last_key' };
  return { rows: data.rows, more, last: data.last ?? null };
}

/** one business and period: export, gzip, upload (never replacing), finish — or fail the run (its error: a code, never data) */
export async function backupOne(db: SupabaseClient, run: { id: string; object_path: string }, p: DuePeriod, business: string, tables: string[],
  deadline: number, pageSize = 5000, clock: () => number = Date.now, o: { maxBytes?: number; maxRawBytes?: number; key?: BackupKey | null } = {}): Promise<Outcome> {
  const out: Record<string, unknown[]> = {};
  const counts: Record<string, number> = {};
  const rawCap = o.maxRawBytes ?? maxRawBytes(), fileCap = o.maxBytes ?? maxBytes();
  let raw = 0;   // the JSON of the rows so far, in bytes — counted page by page, so a huge business stops before it is all in memory
  const fail = async (why: string) => { await db.rpc('backup_run_fail', { p_run: run.id, p_error: why.slice(0, 500) }); return 'failed' as const; };
  for (const table of tables) {
    const rows: unknown[] = [];
    for (let after: unknown = null; ;) {
      // out of time: nothing uploaded, the run stays "running" — picked up again (6 hours later backup_run_start fails it)
      if (clock() > deadline) return 'out_of_time';
      const pg = await page(db, business, table, after, pageSize);
      if (pg.error) return fail(`export ${table}: ${errCode(pg.error)}`);
      raw += Buffer.byteLength(JSON.stringify(pg.rows));
      if (raw > rawCap) { await fail(`too_large: raw ${raw} bytes (max raw ${rawCap})`); return 'too_large'; }
      rows.push(...pg.rows);
      if (!pg.more) break;
      after = pg.last;
    }
    out[table] = rows;
    counts[table] = rows.length;
  }
  if (clock() > deadline) return 'out_of_time';   // again before the gzip and the upload (the function's own limit is near)
  const gz = gzipSync(Buffer.from(JSON.stringify({ format: BACKUP_FORMAT, kind: p.kind, period: p.period, business_id: business, run_id: run.id,
    made_at: new Date(clock()).toISOString(), tables: out })));
  // 2.157.0: sealed with the key when there is one (the object's path stays the database's — its name ends .json.gz either way)
  const file = o.key ? seal(gz, o.key) : gz;
  if (file.byteLength > fileCap) { await fail(`too_large: ${file.byteLength} bytes (max ${fileCap})`); return 'too_large'; }
  if (clock() > deadline) return 'out_of_time';
  const sha256 = createHash('sha256').update(file).digest('hex');
  const up = await db.storage.from(BACKUP_BUCKET).upload(run.object_path, file, { contentType: o.key ? 'application/octet-stream' : 'application/gzip', upsert: false });
  if (up.error) {
    // the file of this run is there already: another call is writing it, or one stopped after the upload — left alone (never
    // replaced); 6 hours later backup_run_start marks the run failed, and the next day makes a new one (backup_orphans removes it)
    if (/exists|duplicate|409/i.test(`${(up.error as any).statusCode ?? ''} ${up.error.message ?? ''}`)) return 'busy';
    return fail(`upload: ${errCode(up.error)}`);
  }
  const { error } = o.key
    ? await db.rpc('backup_run_finish_sealed', { p_run: run.id, p_sha256: sha256, p_bytes: file.byteLength, p_counts: counts, p_key_id: o.key.id })
    : await db.rpc('backup_run_finish', { p_run: run.id, p_sha256: sha256, p_bytes: file.byteLength, p_counts: counts });
  if (error) return fail(`finish: ${errCode(error)}`);
  return 'ok';
}

/** what is due: backup_due (6900 — every period with no "ok" copy, oldest first); without it — the periods of today, every business */
async function dueItems(db: SupabaseClient, now: Date | number, businesses: string[]): Promise<DueItem[] & { exact?: boolean }> {
  const { data, error } = await db.rpc('backup_due', { p_today: israelParts(now).date });
  if (!error && Array.isArray(data)) {
    return Object.assign((data as any[]).map((x) => ({ kind: x.kind, period: String(x.period), business: uuidOf(x.business_id ?? x.business) }))
      .filter((x) => (x.kind === 'monthly' || x.kind === 'yearly') && x.business), { exact: true });
  }
  return periodsDue(now).flatMap((p) => businesses.map((business) => ({ ...p, business })));
}

/** 2.157.0: the personal runs due (backup_due_personal — the month that ended, each business without one); [] before 9200 */
async function personalDue(db: SupabaseClient, now: Date | number): Promise<DueItem[]> {
  const { data, error } = await db.rpc('backup_due_personal', { p_today: israelParts(now).date });
  if (error || !Array.isArray(data)) return [];
  return (data as any[]).map((x) => ({ kind: 'personal' as const, period: String(x.period), business: uuidOf(x.business_id ?? x.business) }))
    .filter((x) => x.business && /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(x.period));
}

/** the words of the key's problem (never the key) */
export const KEY_PROBLEM_HE: Record<Exclude<KeyProblem, ''>, string> = {
  missing: 'מפתח ההצפנה BACKUP_ENC_KEY לא מוגדר ב-Vercel',
  invalid: 'מפתח ההצפנה BACKUP_ENC_KEY לא תקין (צריך 32 בתים ב-base64)',
  duplicate_id: 'שני מפתחות הצפנה שונים עם אותו מזהה (BACKUP_ENC_KEY / BACKUP_ENC_KEY_PREVIOUS)',
};

/** the alert's text: counts only, no names */
export function alertBody(a: BackupAlert): string {
  const parts = [a.keyProblem ? `${KEY_PROBLEM_HE[a.keyProblem]} — המידע האישי והרפואי והקבצים לא מגובים` : '',
    a.failed ? `${a.failed} גיבויים נכשלו` : '', a.tooLarge ? `${a.tooLarge} קבצים גדולים מדי` : '', a.stuck ? `${a.stuck} עסקים לא הספיקו בזמן` : '',
    a.lateDue ? `${a.lateDue} גיבויים מאחרים (הוותיק — ${a.oldestLateDays} ימים)` : '',
    a.originalsFailed ? `${a.originalsFailed} קובצי מקור שנמסרו לא נשמרו` : '',
    a.filesFailed ? `${a.filesFailed} העתקי קבצים נכשלו` : '', a.filesTooLarge ? `${a.filesTooLarge} קבצים גדולים מדי להעתק` : '',
    a.drillFailed ? `בדיקת השחזור נכשלה ב-${a.drillFailed} גיבויים` : ''].filter(Boolean);
  return `${parts.join(' · ')}. הפרטים ב-backup_runs / backup_files / backup_restore_checks (SQL Editor).`;
}

/** the super admin(s): a phone notification and (when the mail service is set up) an email to ADMIN_EMAILS — counts only, no names */
export async function alertSuperAdmins(db: SupabaseClient, a: BackupAlert, today: string): Promise<void> {
  const body = alertBody(a);
  const { pushToUser } = await import('./push');
  const { data } = await db.from('profiles').select('id').eq('is_super_admin', true);
  const title = a.keyProblem ? 'גיבוי — מפתח ההצפנה חסר או לא תקין' : 'גיבוי חודשי / שנתי — דורש בדיקה';
  for (const p of (data ?? []) as { id: string }[]) await pushToUser(p.id, { title, body, url: '/admin', tag: `backup-${today}` }).catch(() => null);
  const to = (process.env.ADMIN_EMAILS ?? '').split(',').map((e) => e.trim()).filter(Boolean);
  const from = process.env.RESEND_FALLBACK_FROM;
  if (to.length && from) {
    const { sendEmail } = await import('./email');
    for (const t of to) await sendEmail({ from, to: t, subject: `Dream — ${title}`, text: body, html: `<p dir="rtl">${body}</p>`, key: `dp-backup-alert-${today}-${t}` }).catch(() => null);
  }
}

/**
 * The timer's work: the files nobody needs any more (backup_orphans — a failed / expired run's object), every business and period
 * due (each in its share of the time) — its books, then (with a valid key, migration 9200) its personal run — then the copies past
 * their retention — backup_expire first (the database refuses one that must stay), and only then the file is removed from Storage.
 * Then, when something needs a person, the super admin is told.
 */
export async function backupCron(db: SupabaseClient, now: Date | number = Date.now(), deadline = Date.now() + CRON_DEADLINE_MS,
  o: { pageSize?: number; clock?: () => number; maxBytes?: number; maxRawBytes?: number; originalsFailed?: number;
       alert?: (a: BackupAlert, today: string) => Promise<void>;
       /** 2.157.0: the keys (default: BACKUP_ENC_KEY / BACKUP_ENC_KEY_PREVIOUS of the environment); null — none */
       keys?: { key: BackupKey | null; all: BackupKey[]; problem?: KeyProblem } | null;
       /** the most each closing step may take (default FINALLY_MS) */
       finallyMs?: number } = {}): Promise<BackupReport> {
  const clock = o.clock ?? Date.now;
  const today = israelParts(now).date, sunday = israelParts(now).weekday === 0;
  const caps = { file: o.maxBytes ?? maxBytes(), raw: o.maxRawBytes ?? maxRawBytes() };
  const report: BackupReport = { ready: true, due: 0, ok: 0, skipped: 0, failed: 0, busy: 0, outOfTime: false, tooLarge: 0, tooLargeKnown: 0, stuck: 0,
    expired: 0, expireErrors: 0, orphansRemoved: 0, lateDue: 0, alerted: false };
  const [t, b] = await Promise.all([db.rpc('backup_tables'), db.rpc('backup_businesses')]);
  // before migration 20261126006900: nothing to do (and nothing to say but that)
  if (t.error || b.error || !Array.isArray(t.data)) return { ...report, ready: false };
  const tables = (t.data as unknown[]).map(String);
  const businesses = ((b.data ?? []) as unknown[]).map(uuidOf).filter(Boolean);
  // 2.157.0: migration 9200 (backup_tables_personal is one of its functions) and the key — the personal runs and the file copies
  // need both; the books go on either way (sealed with the key, plain without)
  const keys = o.keys === undefined ? backupKeys() : o.keys ?? { key: null, all: [], problem: 'missing' as const };
  const keyProblem: KeyProblem = keys.key ? '' : (keys.problem || 'missing');
  const pt = await db.rpc('backup_tables_personal');
  const nine = !pt.error && Array.isArray(pt.data);
  const personalTables = nine ? (pt.data as unknown[]).map(String) : [];
  let key: BackupKey | null = null;
  if (!keys.key) console.warn(`[backup] no BACKUP_ENC_KEY (${keyProblem})${nine ? ' — the books only (plain); no personal backup, no file copies (their retention still runs); the super admin is told' : ' — a plain backup, no file copies'}`);
  else if (!nine) console.warn('[backup] BACKUP_ENC_KEY is set but migration 20261224009200 is not — a plain backup, no file copies');
  else key = keys.key;
  report.encrypted = Boolean(key);
  report.keyProblem = keyProblem;
  const tablesUntil = key ? deadline - FILES_RESERVE_MS : deadline;
  const finallyMs = o.finallyMs ?? FINALLY_MS;
  const phase = async (name: string, fn: () => Promise<void>, ms?: number) => {
    try { if (ms === undefined) await fn(); else if ((await bounded(ms, fn)) === 'timeout') { report.outOfTime = true; console.warn(`[cron/backup] ${name}: out of time`); } }
    catch (e: any) { console.error(`[cron/backup] ${name}`, e?.name ?? 'error'); }
  };
  let due: DueItem[] & { exact?: boolean } = [];
  const known = new Set<DueItem>();   // refused as too large before, with the same limits — not exported again

  try {
    // a failed / expired run's file that is still there (an upload that stopped half way, a removal that failed): backup_expire first
    // (idempotent — "changed: false" the second time; a failed run is refused, and its file may go anyway), then the file; a removal
    // that fails is tried again the next day (it is still listed)
    await phase('orphans', async () => {
      const orph = await db.rpc('backup_orphans');
      if (orph.error || !Array.isArray(orph.data)) return;
      for (const x of orph.data as { id?: string; status?: string; object_path?: string }[]) {
        if (clock() > deadline) { report.outOfTime = true; break; }
        if (!x?.object_path) continue;
        if (x.id && x.status !== 'failed') { const e = await db.rpc('backup_expire', { p_run: x.id }); if (e.error) continue; }
        const rm = await db.storage.from(BACKUP_BUCKET).remove([x.object_path]);
        if (!rm.error) report.orphansRemoved++;
      }
    });

    // the books (as before), then — only with a valid key and 9200 — the personal runs (never without the key: not even plain)
    const books = await dueItems(db, now, businesses);
    const personal = key ? await personalDue(db, now) : [];
    due = Object.assign([...books, ...personal], { exact: books.exact });
    report.due = due.length;
    report.personalDue = personal.length;
    const byBusiness = new Map<string, DueItem[]>();
    for (const d of due) byBusiness.set(d.business, [...(byBusiness.get(d.business) ?? []), d]);
    const order = rotate([...byBusiness.keys()], today);
    for (let i = 0; i < order.length; i++) {
      const left = tablesUntil - clock();
      if (left <= 0) { report.outOfTime = true; break; }
      // the share of time: what is left over the businesses left; the first of the day gets at least 30 s (when there is so much)
      const share = i === 0 ? Math.max(left / (order.length - i), Math.min(left, 30_000)) : left / (order.length - i);
      const began = clock(), until = Math.min(tablesUntil, began + share);
      for (const item of byBusiness.get(order[i])!) {
        if (clock() > until) { report.outOfTime = true; break; }
        const isPersonal = item.kind === 'personal';
        if (isPersonal && !key) continue;   // never: the personal tables are exported only to be sealed
        // the last run of this period refused it as too large with the same limits: not exported again (told once a week)
        const { data: last } = await db.from('backup_runs').select('status, error').eq('kind', item.kind).eq('period', item.period).eq('business_id', item.business)
          .order('started_at', { ascending: false }).limit(1).maybeSingle();
        if ((last as any)?.status === 'failed' && tooLargeAgain(String((last as any)?.error ?? ''), caps)) { report.tooLargeKnown++; known.add(item); continue; }
        const { data: run, error } = await db.rpc('backup_run_start', { p_kind: item.kind, p_period: item.period, p_business: item.business });
        if (error || !run?.id) { report.failed++; console.error('[cron/backup] start', item.kind, item.period, errCode(error)); continue; }
        if (run.status === 'ok') { report.skipped++; continue; }
        let r: Outcome;
        try {
          r = await backupOne(db, run, item, item.business, isPersonal ? personalTables : tables, until, o.pageSize, clock,
            { maxBytes: caps.file, maxRawBytes: caps.raw, key });
        } catch (e: any) {
          // one business's exception (a bad row, a RangeError) never stops the others — a real out-of-memory kills the function; the raw cap keeps it away: its run fails, the next one goes on
          r = 'failed';
          await db.rpc('backup_run_fail', { p_run: run.id, p_error: `exception: ${String(e?.name ?? 'error').slice(0, 60)}` }).then(() => null, () => null);
        }
        if (r === 'out_of_time') {
          report.outOfTime = true;
          if (clock() - began >= STUCK_MS) report.stuck++;   // it had a real share and still did not finish
          break;                                              // this business stops here; the next one goes on
        }
        if (r === 'ok') { report.ok++; if (isPersonal) report.personalOk = (report.personalOk ?? 0) + 1; }
        else if (r === 'busy') report.busy++;
        else if (r === 'too_large') { report.tooLarge++; console.error('[cron/backup] a file too large', item.kind, item.period); }
        else { report.failed++; console.error('[cron/backup] a run failed', item.kind, item.period); }
      }
    }
    // 2.157.0 — with the key only: once a month the restore drill (in its own share of time)
    if (key) {
      await phase('drill', async () => {
        const st = await db.rpc('backup_restore_status');
        if (st.error || !restoreDue(st.data as any, typeof now === 'number' ? now : now.getTime())) return;
        if (deadline - clock() < 5_000) return;
        const d = await restoreDrill(db, { keys: keys.all, deadline: Math.min(deadline, clock() + DRILL_BUDGET_MS), clock });
        report.drill = { checked: d.checked, ok: d.ok, failed: d.failed, outOfTime: d.outOfTime };
      });
    }
    // the stored files' copies. Their retention (the copies whose file is gone — kept 12 more months, then expired and removed)
    // needs no key, so it runs whenever 9200 is there — a purged client's copies go on time even with the key missing; only the
    // copying needs the key. Each step is bounded by the time left (what is not done — the next run).
    if (nine) {
      const files = emptyFilesReport();
      report.files = files;
      const left = () => Math.max(1_000, Math.min(CRON_DEADLINE_MS, deadline - clock()));
      await phase('files-expire', async () => { await expireFileCopies(db, deadline, clock, files); }, left());
      if (key) await phase('files', async () => { await backupFiles(db, rotate(businesses, today), key!, deadline - 1_000, clock, files); }, left());
      if (files.outOfTime) report.outOfTime = true;
    }
  } finally {
    // whatever happened above: the expiry, and the alert — each bounded (the function's own limit is near)
    await phase('expire', async () => {
      if (clock() > deadline) return;
      const { data: list, error } = await db.rpc('backup_expirable');
      if (error || !Array.isArray(list)) return;
      for (const x of list as { id: string; object_path: string }[]) {
        if (clock() > deadline) { report.outOfTime = true; break; }
        const e = await db.rpc('backup_expire', { p_run: x.id });
        if (e.error) { report.expireErrors++; continue; }
        const rm = await db.storage.from(BACKUP_BUCKET).remove([x.object_path]);
        if (rm.error) { report.expireErrors++; console.error('[cron/backup] remove an expired copy', errCode(rm.error)); continue; }
        report.expired++;
      }
    }, finallyMs);
    await phase('alert', async () => {
      // what is still due and older than 7 days (backup_due again — what this run did not finish); only by backup_due (the fallback
      // list holds periods that may be "ok" already); a period known to be too large is in the weekly line, not every day
      const stillDue: DueItem[] = !due.exact ? [] : report.ok
        ? [...await dueItems(db, now, businesses), ...(key ? await personalDue(db, now) : [])] : due;
      const isKnown = (d: DueItem) => [...known].some((k) => k.kind === d.kind && k.period === d.period && k.business === d.business);
      const lateNow = stillDue.filter((d) => daysLate(d, today) > 7 && !isKnown(d));
      report.lateDue = lateNow.length;
      const tooLarge = report.tooLarge + (sunday ? report.tooLargeKnown : 0);
      const originalsFailed = o.originalsFailed ?? 0;
      const filesFailed = report.files?.failed ?? 0, filesTooLarge = sunday ? report.files?.tooLarge ?? 0 : 0, drillFailed = report.drill?.failed ?? 0;
      // no valid key while 9200 is there: the personal data and the files are not backed up — told every day (the timer runs
      // once a day; the email's key is of the day, so a second run that day sends no second email)
      const keyAlert = nine && keyProblem ? keyProblem : null;
      if (report.failed || tooLarge || report.stuck || report.lateDue || originalsFailed || filesFailed || filesTooLarge || drillFailed || keyAlert) {
        const a: BackupAlert = { failed: report.failed, tooLarge, stuck: report.stuck, lateDue: report.lateDue,
          oldestLateDays: lateNow.reduce((m, d) => Math.max(m, daysLate(d, today)), 0), originalsFailed,
          ...(filesFailed ? { filesFailed } : {}), ...(filesTooLarge ? { filesTooLarge } : {}), ...(drillFailed ? { drillFailed } : {}),
          ...(keyAlert ? { keyProblem: keyAlert } : {}) };
        await (o.alert ?? ((x, d) => alertSuperAdmins(db, x, d)))(a, today);
        report.alerted = true;
      }
    }, finallyMs);
  }
  return report;
}
