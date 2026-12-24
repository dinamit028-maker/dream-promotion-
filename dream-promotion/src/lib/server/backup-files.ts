import type { SupabaseClient } from '@supabase/supabase-js';
import { seal, sha256hex, type BackupKey } from './backup-crypto';

/**
 * 2.157.0 (migration 20261224009200) — the encrypted copies of the stored files: client photos and signed declarations
 * (client-files), form 101 (form101-files), sick notes (attendance-files), delivered documents, expense files (finance-files).
 * Each copy is one object in the private bucket `backups`, at the path the database gives (backups/<business>/files/<bucket>/
 * <copy id>.enc) — never replaced (upsert: false; storage_objects_keep takes only the path of a running copy).
 *
 *   per business (a different one first every day): backup_files_due (oldest first) → for each file backup_file_start →
 *   download → seal (backup-crypto.ts) → upload → backup_file_finish (the sha-256 of the sealed object and of the file as it
 *   was) — or backup_file_fail. Small files (up to SMALL_FILE_BYTES) FILE_PARALLEL at a time, a large one alone; the clock is
 *   read before each batch, and a batch starts only when the time left is more than it is reckoned to take (copyTimeFor —
 *   a large file is never started in the last seconds). Until the deadline; the rest the next run (the database knows what is left — a copy stuck in
 *   "running" for 6 hours is due again).
 *   Then the copies whose file is gone (backup_files_mark_gone — kept 12 more months), the ones past that (backup_files_expirable
 *   → backup_file_expire, and only then the object is removed), and the objects of failed / expired copies (backup_file_orphans).
 *
 * Never in a log or an error: a file's name, a client, the content — only codes and counts.
 */
export interface FilesReport {
  copied: number; failed: number; busy: number; tooLarge: number; markedGone: number; expired: number; expireErrors: number;
  orphansRemoved: number; outOfTime: boolean; ready: boolean;
}
export const emptyFilesReport = (): FilesReport => ({ copied: 0, failed: 0, busy: 0, tooLarge: 0, markedGone: 0, expired: 0, expireErrors: 0,
  orphansRemoved: 0, outOfTime: false, ready: true });

export const BACKUP_BUCKET = 'backups';
/** files asked for at once (backup_files_due) */
export const FILE_BATCH = 25;
/** the largest file copied (a stored file over it is counted, not copied — the super admin is told) */
export const MAX_FILE_BYTES = 45 * 1024 * 1024;

const code = (e: any) => String(e?.code ?? e?.statusCode ?? e?.name ?? 'error').replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 40) || 'error';
type Due = { bucket: string; name: string; source_id?: string; etag?: string; bytes?: string | number | null };

/** one file: start, download, seal, upload, finish — 'ok' / 'failed' / 'busy' (another call has it) / 'skip' (done or gone) */
export async function copyOne(db: SupabaseClient, business: string, f: Due, key: BackupKey): Promise<'ok' | 'failed' | 'busy' | 'skip'> {
  const { data: start, error } = await db.rpc('backup_file_start', { p_business: business, p_bucket: f.bucket, p_name: f.name });
  if (error || !start?.id) {
    // the file went between the list and now (backup_file_missing) — nothing to copy
    if (/missing|P0002/i.test(`${(error as any)?.code ?? ''} ${(error as any)?.message ?? ''}`)) return 'skip';
    console.error('[backup/files] start', code(error));
    return 'failed';
  }
  if (start.status === 'ok') return 'skip';
  if (!start.created) return 'busy';   // a running copy of another call (backup_files_due leaves those out)
  const fail = async (why: string) => { await db.rpc('backup_file_fail', { p_id: start.id, p_error: why.slice(0, 500) }).then(() => null, () => null); return 'failed' as const; };
  try {
    const dl = await db.storage.from(f.bucket).download(f.name);
    if (dl.error || !dl.data) return fail(`download: ${code(dl.error)}`);
    const plain = Buffer.from(await dl.data.arrayBuffer());
    if (plain.byteLength > MAX_FILE_BYTES) return fail(`too_large: ${plain.byteLength} bytes (max ${MAX_FILE_BYTES})`);
    const sealed = seal(plain, key);
    const up = await db.storage.from(BACKUP_BUCKET).upload(start.object_path, sealed, { contentType: 'application/octet-stream', upsert: false });
    if (up.error) {
      // an object already at this copy's path: left alone (never replaced); 6 hours later the copy fails and the next run
      // copies the file again (backup_file_orphans removes the object then)
      if (/exists|duplicate|409/i.test(`${(up.error as any).statusCode ?? ''} ${up.error.message ?? ''}`)) return 'busy';
      return fail(`upload: ${code(up.error)}`);
    }
    const fin = await db.rpc('backup_file_finish', { p_id: start.id, p_sha256: sha256hex(sealed), p_bytes: sealed.byteLength, p_key_id: key.id,
      p_source_sha256: sha256hex(plain) });
    if (fin.error) return fail(`finish: ${code(fin.error)}`);
    return 'ok';
  } catch (e: any) {
    return fail(`exception: ${code(e)}`);
  }
}

/** small files are copied this many at a time (each its own start → download → seal → upload → finish) */
export const FILE_PARALLEL = 4;
/** a file up to this size is "small" (copied alongside others); a larger one goes alone, so a batch stays within memory and time */
export const SMALL_FILE_BYTES = 5 * 1024 * 1024;
/** what a copy is reckoned to take: download, seal and upload at about 2.5 MB/s, plus 1.5 seconds for the four calls. A file is
 *  started only when the time left is more than that — a large file never starts in the last seconds and runs past the
 *  function's limit (60 s); a small batch is reckoned by its largest file (they run side by side). Size unknown = small. */
export const COPY_BYTES_PER_MS = 2_500;
export const COPY_OVERHEAD_MS = 1_500;
export const copyTimeFor = (bytes: number) => COPY_OVERHEAD_MS + Math.ceil(Math.max(0, Number(bytes) || 0) / COPY_BYTES_PER_MS);

/** every business's files due, in the time there is: small files FILE_PARALLEL at a time, a large one alone */
export async function backupFiles(db: SupabaseClient, businesses: string[], key: BackupKey, deadline: number, clock: () => number = Date.now,
  r: FilesReport = emptyFilesReport(), o: { parallel?: number } = {}): Promise<FilesReport> {
  const parallel = Math.max(1, Math.min(8, o.parallel ?? FILE_PARALLEL));
  const tally = (out: Awaited<ReturnType<typeof copyOne>>) => {
    if (out === 'ok') r.copied++;
    else if (out === 'failed') r.failed++;
    else if (out === 'busy') r.busy++;
  };
  for (const business of businesses) {
    const seen = new Set<string>();   // tried in this run (a failed copy is due again — never twice in one run)
    const id = (f: Due) => `${f.bucket}\n${f.name}\n${f.source_id ?? ''}\n${f.etag ?? ''}`;
    for (;;) {
      if (clock() > deadline) { r.outOfTime = true; return r; }
      // skipped files stay at the head of the list (oldest first), so ask past them
      const limit = Math.min(5000, seen.size + FILE_BATCH);
      const { data, error } = await db.rpc('backup_files_due', { p_business: business, p_limit: limit });
      if (error || !Array.isArray(data)) { console.error('[backup/files] due', code(error)); break; }
      const fresh = (data as Due[]).filter((f) => f && typeof f.bucket === 'string' && typeof f.name === 'string' && !seen.has(id(f)));
      if (!fresh.length) break;
      for (let i = 0; i < fresh.length;) {
        if (clock() > deadline) { r.outOfTime = true; return r; }
        // the next batch: up to `parallel` small files, or one large file alone
        const batch: Due[] = [];
        while (i < fresh.length && batch.length < parallel) {
          const f = fresh[i];
          const big = Number(f.bytes) > SMALL_FILE_BYTES;
          if (big && batch.length) break;   // a large one waits for its own turn
          i++;
          seen.add(id(f));
          // too large to copy: known from Storage's size — not started (else it would fail again every run)
          if (Number(f.bytes) > MAX_FILE_BYTES) { r.tooLarge++; continue; }
          batch.push(f);
          if (big) break;
        }
        if (!batch.length) continue;
        // not started unless it fits in the time left (the rest — the next run; the database knows what is left)
        const need = copyTimeFor(Math.max(...batch.map((f) => Number(f.bytes) || 0)));
        if (clock() + need > deadline) { r.outOfTime = true; return r; }
        const outs = await Promise.all(batch.map((f) => copyOne(db, business, f, key).catch(() => 'failed' as const)));
        outs.forEach(tally);
      }
      if ((data as Due[]).length < limit || limit >= 5000) break;   // the whole list was there (or as far as one run looks)
    }
  }
  return r;
}

/** the copies whose file is gone, those past their 12 months, and the objects of failed / expired copies */
export async function expireFileCopies(db: SupabaseClient, deadline: number, clock: () => number = Date.now, r: FilesReport = emptyFilesReport()): Promise<FilesReport> {
  const gone = await db.rpc('backup_files_mark_gone', { p_limit: 1000 });
  if (!gone.error) r.markedGone += Number(gone.data) || 0;
  const { data: list, error } = await db.rpc('backup_files_expirable');
  if (!error && Array.isArray(list)) {
    for (const x of list as { id: string; object_path: string }[]) {
      if (clock() > deadline) { r.outOfTime = true; return r; }
      // the database first (it refuses a copy that must stay); only then the object
      const e = await db.rpc('backup_file_expire', { p_id: x.id });
      if (e.error) { r.expireErrors++; continue; }
      const rm = await db.storage.from(BACKUP_BUCKET).remove([x.object_path]);
      if (rm.error) { r.expireErrors++; continue; }
      r.expired++;
    }
  }
  const orph = await db.rpc('backup_file_orphans');
  if (!orph.error && Array.isArray(orph.data)) {
    for (const x of orph.data as { object_path?: string }[]) {
      if (clock() > deadline) { r.outOfTime = true; return r; }
      if (!x?.object_path) continue;
      const rm = await db.storage.from(BACKUP_BUCKET).remove([x.object_path]);
      if (!rm.error) r.orphansRemoved++;
    }
  }
  return r;
}
