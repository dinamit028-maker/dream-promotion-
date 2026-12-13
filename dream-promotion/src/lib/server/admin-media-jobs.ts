import type { SupabaseClient } from '@supabase/supabase-js';
import { importPosts, isRateLimited, metaAccount, type MetaAccount } from '@/lib/server/meta';
import { PictureError, storePictureFromBytes } from '@/lib/server/site-import/pictures';

/**
 * Admin media jobs (2.131.0, migration 20261214007800 — admin_media_jobs, service_role only): work the platform owner asks for in
 * the SQL Editor, done by the every-minute timer (/api/cron/site-import) before the site import, inside a fixed budget.
 *   ig_posts       the business's active Instagram accounts' posts and reels → its media library — the same importer as the
 *                  "משיכת פוסטים ורילס" button (importPosts / metaAccount, lib/server/meta.ts), ~40 seconds a step at most. Not
 *                  finished → back to the queue with the cursor (state {account, accountId, after}) and the counts so far (result).
 *                  Meta limiting us → back to the queue, the cursor kept (the SQL's 'queued' sets attempts to 0).
 *   copy_to_store  one media-library picture (the private 'assets' bucket, a storage download) → a store picture: the same
 *                  sizes, folder and address as an upload (storePictureFromBytes — site-import/pictures.ts). result_url = the /800 url.
 * Jobs are claimed one at a time, and only while enough of the budget is left to finish one — a claimed job is always finished.
 * Errors are short and per job (never a token). The migration not in the database → skipped, nothing else changes.
 */
type Db = SupabaseClient;

export interface MediaJob {
  id: string; business_id: string; kind: 'ig_posts' | 'copy_to_store'; days: number | null; media_id: string | null;
  store_id: string | null; status: string; attempts: number; state: Record<string, unknown> | null; result: Record<string, unknown> | null;
}
type ImportResult = Awaited<ReturnType<typeof importPosts>>;
export interface MediaDeps {
  metaAccount: (userId: string, accountId: string) => Promise<MetaAccount>;
  importPosts: (userId: string, acc: MetaAccount, opts: { after?: string | null; deadline: number; since?: number | null }) => Promise<Pick<ImportResult, 'already' | 'noFile' | 'failed' | 'scanned' | 'after' | 'done'> & { added: unknown[] }>;
  now: () => number;
  log: (line: string) => void;
}
const DEFAULT_DEPS: MediaDeps = { metaAccount, importPosts, now: () => Date.now(), log: (l) => console.log(l) };

/** the whole media part of one timer request (from the request's start) */
export const MEDIA_MS = 25_000;
/** one Instagram step at most */
export const IG_STEP_MS = 40_000;
/** a job is claimed only with this much of the budget left */
export const MIN_CLAIM_MS = 12_000;
/** a file bigger than this is not copied */
export const MAX_COPY_BYTES = 50 * 1024 * 1024;
const MAX_JOBS = 10;

export interface MediaRun { id: string; kind: string; status: 'done' | 'failed' | 'queued'; error?: string }
export interface MediaRuns { skipped?: 'migration' | 'error'; runs: MediaRun[] }

/** a short error, without anything that looks like a token or a link with one */
export function shortError(e: unknown): string {
  const m = String((e as Error)?.message ?? e ?? 'error');
  return m.replace(/access_token=[^&\s]+/gi, 'access_token=…').replace(/https?:\/\/\S+/g, '<link>').replace(/\b[A-Za-z0-9_-]{60,}\b/g, '…')
    .replace(/\s+/g, ' ').trim().slice(0, 300) || 'error';
}

const missing = (err: { code?: string; message?: string }) =>
  err.code === 'PGRST202' || err.code === '42883' || err.code === '42P01' || err.code === 'PGRST205' || /admin_media_jobs/.test(err.message ?? '');

/** claims and finishes due jobs until `until` (a time, ms) is too close */
export async function runMediaJobs(db: Db, o: { until: number; deps?: Partial<MediaDeps> }): Promise<MediaRuns> {
  const d: MediaDeps = { ...DEFAULT_DEPS, ...o.deps };
  const runs: MediaRun[] = [];
  while (runs.length < MAX_JOBS && o.until - d.now() >= MIN_CLAIM_MS) {
    const { data, error } = await db.rpc('admin_media_jobs_claim', { p_limit: 1 });
    if (error) {
      if (missing(error)) return { skipped: 'migration', runs };
      d.log(`[media-jobs] claim failed: ${shortError(error.message)}`);
      return { skipped: 'error', runs };
    }
    const job = ((data ?? []) as MediaJob[])[0];
    if (!job) break;
    let out: Finish;
    try {
      out = job.kind === 'ig_posts' ? await igStep(db, job, o.until, d)
        : job.kind === 'copy_to_store' ? await copyStep(db, job)
        : { status: 'failed', error: 'unknown job kind' };
    } catch (e) {
      out = { status: 'failed', error: shortError(e) };
    }
    const { error: fe } = await db.rpc('admin_media_jobs_finish', {
      p_id: job.id, p_status: out.status, p_state: out.state ?? null, p_result: out.result ?? null, p_result_url: out.url ?? null,
      p_error: out.error ?? null,
    });
    if (fe) d.log(`[media-jobs] finish failed for job ${job.id}: ${shortError(fe.message)}`);
    d.log(`[media-jobs] job ${job.id} ${job.kind} → ${out.status}`);
    runs.push({ id: job.id, kind: job.kind, status: out.status, ...(out.error ? { error: out.error } : {}) });
    // back in the queue (out of time, or Meta limiting us): the claim would hand it straight back — it goes on next minute
    if (out.status === 'queued') break;
  }
  return { runs };
}

interface Finish { status: 'done' | 'failed' | 'queued'; state?: Record<string, unknown>; result?: Record<string, unknown>; url?: string; error?: string }

// ---------------------------------------------------------------------------------------------------- ig_posts --
const COUNTS = ['scanned', 'added', 'already', 'failed', 'noFile'] as const;
type Counts = Record<(typeof COUNTS)[number], number>;

async function igStep(db: Db, job: MediaJob, until: number, d: MediaDeps): Promise<Finish> {
  const { data: accs, error } = await db.from('social_accounts').select('id, user_id').eq('business_id', job.business_id)
    .eq('provider', 'instagram').eq('status', 'active').order('created_at');
  if (error) return { status: 'failed', error: 'the Instagram accounts could not be read' };
  const list = ((accs ?? []) as { id: string; user_id: string }[]).filter((a) => a.user_id);
  if (!list.length) return { status: 'failed', error: 'no active Instagram account is connected to this business' };

  const prev = job.result ?? {};
  const total = Object.fromEntries(COUNTS.map((k) => [k, Math.max(0, Number(prev[k]) || 0)])) as Counts;
  const errors: string[] = Array.isArray(prev.errors) ? (prev.errors as unknown[]).map(String).slice(0, 10) : [];
  const st = job.state ?? {};
  // the account by its id (the list may have changed since), else by its place; a cursor only for the same account
  const savedAfter = typeof st.after === 'string' ? st.after : null;
  const byId = typeof st.accountId === 'string' ? list.findIndex((a) => a.id === st.accountId) : -1;
  let idx: number, after: string | null;
  if (byId >= 0) { idx = byId; after = savedAfter; }
  else { idx = Math.max(0, Math.min(list.length, Math.trunc(Number(st.account) || 0))); after = typeof st.accountId === 'string' ? null : savedAfter; }
  const deadline = Math.min(d.now() + IG_STEP_MS, until);
  const since = job.days ? d.now() - job.days * 864e5 : null;
  const at = (i: number, a: string | null) => ({ account: i, accountId: list[i]?.id ?? null, after: a });
  const counts = () => ({ ...total, ...(errors.length ? { errors } : {}) });

  while (idx < list.length) {
    const a = list[idx];
    try {
      const r = await d.importPosts(a.user_id, await d.metaAccount(a.user_id, a.id), { after, deadline, since });
      total.added += r.added.length; total.already += r.already; total.noFile += r.noFile; total.failed += r.failed; total.scanned += r.scanned;
      if (!r.done) return { status: 'queued', state: at(idx, r.after ?? null), result: counts() };
    } catch (e) {
      const msg = shortError(e);
      // Meta is limiting us: keep everything saved and the cursor, go on next minute
      if (isRateLimited(msg)) return { status: 'queued', state: at(idx, after), result: counts(), error: 'Meta rate limit — continuing next minute' };
      if (errors.length < 10) errors.push(msg.slice(0, 160));
    }
    idx++; after = null;
    if (idx < list.length && d.now() >= deadline) return { status: 'queued', state: at(idx, null), result: counts() };
  }
  // every account failed and nothing was read: a failure (the claim retries it), from the start
  if (total.scanned === 0 && errors.length >= list.length) return { status: 'failed', state: {}, result: {}, error: errors[0] };
  return { status: 'done', state: at(list.length, null), result: counts() };
}

// ----------------------------------------------------------------------------------------------- copy_to_store --
async function copyStep(db: Db, job: MediaJob): Promise<Finish> {
  if (!job.media_id || !job.store_id) return { status: 'failed', error: 'a copy needs a media file and a store' };
  const { data: m } = await db.from('media').select('id, business_id, kind, storage_path').eq('id', job.media_id)
    .eq('business_id', job.business_id).maybeSingle();
  if (!m) return { status: 'failed', error: 'the media file was not found in this business' };
  const media = m as { kind?: string; storage_path?: string | null };
  if (media.kind !== 'image') return { status: 'failed', error: 'only pictures can be copied to the store' };
  const path = String(media.storage_path ?? '').replace(/^assets\//, '');
  if (!path || path.includes('..')) return { status: 'failed', error: 'the media file is not in storage' };
  const { data: blob, error } = await db.storage.from('assets').download(path);
  if (error || !blob) return { status: 'failed', error: 'the media file was not found in storage' };
  if (blob.size > MAX_COPY_BYTES) return { status: 'failed', error: 'the media file is too big to copy' };
  const bytes = new Uint8Array(await blob.arrayBuffer());
  try {
    const pic = await storePictureFromBytes(db, { business: job.business_id, uploadId: job.id, bytes });
    if (!/^https:\/\//.test(pic.url)) return { status: 'failed', error: 'the store picture has no valid address' };
    return { status: 'done', url: pic.url, result: { folder: pic.folder, sizes: pic.sizes, width: pic.width, height: pic.height } };
  } catch (e) {
    return { status: 'failed', error: e instanceof PictureError ? shortError(e) : 'the picture could not be copied' };
  }
}
