import type { SupabaseClient } from '@supabase/supabase-js';
import { canUseBusiness } from '@/lib/server/business';
import { importPosts, isRateLimited, metaAccount, type MetaAccount } from '@/lib/server/meta';
import { PictureError, storePictureFromBytes } from '@/lib/server/site-import/pictures';

/**
 * Admin media jobs (2.131.0, migration 20261214007800 — admin_media_jobs, service_role only): work the platform owner asks for in
 * the SQL Editor, done by its own every-minute timer (/api/cron/media-jobs, supabase/cron-media-jobs.sql), inside a fixed budget.
 *   ig_posts       the business's active Instagram accounts' posts and reels → its media library — the same importer as the
 *                  "משיכת פוסטים ורילס" button (importPosts / metaAccount, lib/server/meta.ts; boundFiles — every file ends by the
 *                  deadline), ~40 seconds a step at most. Not finished → back to the queue with the cursor (state {account,
 *                  accountId, after}) and the counts so far (result: added / already / noFile / failed). Meta limiting us → back
 *                  to the queue not before 5 / 15 / 60 minutes (state.rateLimits); the 7th time → failed for good.
 *   copy_to_store  one media-library picture → a store picture: the same sizes, folder and address as an upload
 *                  (storePictureFromBytes — site-import/pictures.ts). The file must be in the uploader's own folder of the
 *                  private 'assets' bucket, and the uploader must be able to use the job's business; its size is checked in
 *                  storage before the download (50MB), and the download has 20 seconds. result_url = the /800 url.
 * Jobs are claimed one at a time, and only while enough of the budget is left to finish one — a claimed job is always finished.
 * A failure that a retry cannot fix is permanent (p_permanent). Errors are short and per job (never a token).
 * The migration not in the database → skipped, nothing else changes.
 */
type Db = SupabaseClient;

export interface MediaJob {
  id: string; business_id: string; kind: 'ig_posts' | 'copy_to_store'; days: number | null; media_id: string | null;
  store_id: string | null; status: string; attempts: number; state: Record<string, unknown> | null; result: Record<string, unknown> | null;
}
type ImportResult = Awaited<ReturnType<typeof importPosts>>;
export interface MediaDeps {
  metaAccount: (userId: string, accountId: string) => Promise<MetaAccount>;
  importPosts: (userId: string, acc: MetaAccount, opts: { after?: string | null; deadline: number; since?: number | null; boundFiles?: boolean }) => Promise<Pick<ImportResult, 'already' | 'noFile' | 'failed' | 'after' | 'done'> & { added: unknown[] }>;
  canUseBusiness: (userId: string, businessId: string) => Promise<boolean>;
  now: () => number;
  log: (line: string) => void;
  /** the download's time limit (DOWNLOAD_MS) */
  downloadMs: number;
}

/** the media timer's whole request (its maxDuration is 60) */
export const MEDIA_MS = 50_000;
/** one Instagram step at most */
export const IG_STEP_MS = 40_000;
/** a job is claimed only with this much of the budget left — a copy's whole download (DOWNLOAD_MS) plus the sizes and the
 *  finish, so a claimed job always ends inside the request */
export const MIN_CLAIM_MS = 35_000;
/** an Instagram step that ends on the same cursor with nothing new, this many times in a row (a file that never fits the
 *  step) → failed for good, instead of running every minute for ever */
export const IG_STALL_MAX = 3;
/** a file bigger than this is not copied */
export const MAX_COPY_BYTES = 50 * 1024 * 1024;
/** the download of the file to copy */
export const DOWNLOAD_MS = 20_000;
/** Meta's rate limit: wait this long (minutes) after the 1st, 2nd, 3rd and later times; after RATE_LIMIT_MAX times — failed */
export const RATE_LIMIT_WAIT_MIN = [5, 15, 60] as const;
export const RATE_LIMIT_MAX = 6;
/** a media file's place in 'assets': <the uploader's id>/<path> */
export const ASSET_PATH = /^[0-9a-f-]{36}\/[\w./-]+$/;
const MAX_JOBS = 20;
const DEFAULT_DEPS: MediaDeps = { metaAccount, importPosts, canUseBusiness, now: () => Date.now(), log: (l) => console.log(l), downloadMs: DOWNLOAD_MS };

export interface MediaRun { id: string; kind: string; status: 'done' | 'failed' | 'queued'; error?: string }
export interface MediaRuns { skipped?: 'migration' | 'error'; runs: MediaRun[] }

/** a short error, without anything that looks like a token or a link with one */
export function shortError(e: unknown): string {
  const m = String((e as Error)?.message ?? e ?? 'error');
  return m.replace(/access_token=[^&\s]+/gi, 'access_token=…').replace(/https?:\/\/\S+/g, '<link>').replace(/\b[A-Za-z0-9_-]{60,}\b/g, '…')
    .replace(/\s+/g, ' ').trim().slice(0, 300) || 'error';
}

/** the codes of "this function / table is not in the database" — only these mean the migration is missing */
const MISSING = new Set(['PGRST202', 'PGRST205', '42883', '42P01']);

interface Finish {
  status: 'done' | 'failed' | 'queued'; state?: Record<string, unknown>; result?: Record<string, unknown>; url?: string; error?: string;
  notBefore?: string; permanent?: boolean;
}
const fail = (error: string, permanent = false): Finish => ({ status: 'failed', error, ...(permanent ? { permanent } : {}) });

/** claims and finishes due jobs until `until` (a time, ms) is too close */
export async function runMediaJobs(db: Db, o: { until: number; deps?: Partial<MediaDeps> }): Promise<MediaRuns> {
  const d: MediaDeps = { ...DEFAULT_DEPS, ...o.deps };
  const runs: MediaRun[] = [];
  while (runs.length < MAX_JOBS && o.until - d.now() >= MIN_CLAIM_MS) {
    const { data, error } = await db.rpc('admin_media_jobs_claim', { p_limit: 1 });
    if (error) {
      if (MISSING.has(String(error.code ?? ''))) return { skipped: 'migration', runs };
      d.log(`[media-jobs] claim failed: ${shortError(error.message)}`);
      return { skipped: 'error', runs };
    }
    const job = ((data ?? []) as MediaJob[])[0];
    if (!job) break;
    let out: Finish;
    try {
      out = job.kind === 'ig_posts' ? await igStep(db, job, o.until, d)
        : job.kind === 'copy_to_store' ? await copyStep(db, job, d)
        : fail('unknown job kind', true);
    } catch (e) {
      out = fail(shortError(e));
    }
    const { error: fe } = await db.rpc('admin_media_jobs_finish', {
      p_id: job.id, p_status: out.status, p_state: out.state ?? null, p_result: out.result ?? null, p_result_url: out.url ?? null,
      p_error: out.error ?? null, p_not_before: out.notBefore ?? null, p_permanent: out.permanent ?? false,
    });
    if (fe) d.log(`[media-jobs] finish failed for job ${job.id}: ${shortError(fe.message)}`);
    d.log(`[media-jobs] job ${job.id} ${job.kind} → ${out.status}${out.permanent ? ' (permanent)' : ''}`);
    runs.push({ id: job.id, kind: job.kind, status: out.status, ...(out.error ? { error: out.error } : {}) });
  }
  return { runs };
}

// ---------------------------------------------------------------------------------------------------- ig_posts --
const COUNTS = ['added', 'already', 'failed', 'noFile'] as const;
type Counts = Record<(typeof COUNTS)[number], number>;

async function igStep(db: Db, job: MediaJob, until: number, d: MediaDeps): Promise<Finish> {
  const { data: accs, error } = await db.from('social_accounts').select('id, user_id').eq('business_id', job.business_id)
    .eq('provider', 'instagram').eq('status', 'active').order('created_at');
  if (error) return fail('the Instagram accounts could not be read');
  const list = ((accs ?? []) as { id: string; user_id: string }[]).filter((a) => a.user_id);
  if (!list.length) return fail('no active Instagram account is connected to this business', true);

  const prev = job.result ?? {};
  const total = Object.fromEntries(COUNTS.map((k) => [k, Math.max(0, Number(prev[k]) || 0)])) as Counts;
  const errors: string[] = Array.isArray(prev.errors) ? (prev.errors as unknown[]).map(String).slice(0, 10) : [];
  const st = job.state ?? {};
  const rateLimits = Math.max(0, Math.trunc(Number(st.rateLimits) || 0));
  const stalls = Math.max(0, Math.trunc(Number(st.stalls) || 0));
  // the account by its id (the list may have changed since), else by its place; a cursor only for the same account
  const savedAfter = typeof st.after === 'string' ? st.after : null;
  const byId = typeof st.accountId === 'string' ? list.findIndex((a) => a.id === st.accountId) : -1;
  let idx: number, after: string | null;
  if (byId >= 0) { idx = byId; after = savedAfter; }
  else { idx = Math.max(0, Math.min(list.length, Math.trunc(Number(st.account) || 0))); after = typeof st.accountId === 'string' ? null : savedAfter; }
  const deadline = Math.min(d.now() + IG_STEP_MS, until);
  const since = job.days ? d.now() - job.days * 864e5 : null;
  // a step that ends without Meta limiting us starts the rate-limit count again
  const at = (i: number, a: string | null, limits = 0) => ({ account: i, accountId: list[i]?.id ?? null, after: a, ...(limits ? { rateLimits: limits } : {}) });
  const counts = () => ({ ...total, ...(errors.length ? { errors } : {}) });

  while (idx < list.length) {
    const a = list[idx];
    try {
      const r = await d.importPosts(a.user_id, await d.metaAccount(a.user_id, a.id), { after, deadline, since, boundFiles: true });
      total.added += r.added.length; total.already += r.already; total.noFile += r.noFile; total.failed += r.failed;
      if (!r.done) {
        // the same cursor and nothing new: a file that never fits the step — after IG_STALL_MAX times, stop for good
        const stuck = (r.after ?? null) === after && r.added.length === 0;
        const n = stuck ? stalls + 1 : 0;
        if (n >= IG_STALL_MAX) {
          return { status: 'failed', permanent: true, state: at(idx, after), result: counts(),
            error: `no progress in ${IG_STALL_MAX} steps in a row (a file that takes too long) — stopped; ask again later` };
        }
        return { status: 'queued', state: { ...at(idx, r.after ?? null), ...(n ? { stalls: n } : {}) }, result: counts() };
      }
    } catch (e) {
      const msg = shortError(e);
      if (isRateLimited(msg)) {
        // Meta is limiting us: keep everything saved and the cursor, wait, then go on — or stop for good after too many times
        const n = rateLimits + 1;
        if (n > RATE_LIMIT_MAX) {
          return { status: 'failed', permanent: true, state: at(idx, after, n), result: counts(),
            error: `Meta kept limiting the requests (${RATE_LIMIT_MAX} times in a row) — stopped; ask again later` };
        }
        const wait = RATE_LIMIT_WAIT_MIN[Math.min(n, RATE_LIMIT_WAIT_MIN.length) - 1];
        return { status: 'queued', state: at(idx, after, n), result: counts(), notBefore: new Date(d.now() + wait * 60_000).toISOString(),
          error: `Meta rate limit — continuing in ${wait} minutes` };
      }
      if (errors.length < 10) errors.push(msg.slice(0, 160));
    }
    idx++; after = null;
    if (idx < list.length && d.now() >= deadline) return { status: 'queued', state: at(idx, null), result: counts() };
  }
  // every account failed and nothing came in: a failure (the claim retries it), from the start
  const any = total.added + total.already + total.noFile + total.failed;
  if (any === 0 && errors.length >= list.length) return { status: 'failed', state: {}, result: {}, error: errors[0] };
  return { status: 'done', state: at(list.length, null), result: counts() };
}

// ----------------------------------------------------------------------------------------------- copy_to_store --
/** a promise, or an error after `ms` (the error first, so it wins the race; then the abort of `ctrl`) */
async function within<T>(p: PromiseLike<T>, ms: number, ctrl: AbortController): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, rej) => { timer = setTimeout(() => { rej(new Error('download_timeout')); ctrl.abort(); }, ms); });
  try { return await Promise.race([Promise.resolve(p), late]); } finally { clearTimeout(timer); }
}

async function copyStep(db: Db, job: MediaJob, d: MediaDeps): Promise<Finish> {
  if (!job.media_id || !job.store_id) return fail('a copy needs a media file and a store', true);
  const { data: m } = await db.from('media').select('id, business_id, user_id, kind, storage_path').eq('id', job.media_id)
    .eq('business_id', job.business_id).maybeSingle();
  if (!m) return fail('the media file was not found in this business', true);
  const media = m as { kind?: string; storage_path?: string | null; user_id?: string | null };
  if (media.kind !== 'image') return fail('only pictures can be copied to the store', true);
  // the file must be in its uploader's own folder (as /api/media/imported), and the uploader must be able to use this business
  const path = String(media.storage_path ?? ''), owner = String(media.user_id ?? '');
  if (!owner || !ASSET_PATH.test(path) || path.includes('..') || !path.startsWith(`${owner}/`)) return fail('the media file is not in its owner\'s storage folder', true);
  if (!(await d.canUseBusiness(owner, job.business_id))) return fail('the media file\'s owner cannot use this business', true);

  const storage = db.storage.from('assets');
  const { data: info, error: ie } = await storage.info(path);
  if (ie || !info) return fail('the media file was not found in storage');
  const size = Number((info as { size?: number }).size ?? 0);
  if (size > MAX_COPY_BYTES) return fail('the media file is too big to copy (over 50MB)', true);

  const ctrl = new AbortController();
  let blob: Blob | null;
  try {
    const { data, error } = await within(storage.download(path, undefined, { signal: ctrl.signal }), d.downloadMs, ctrl);
    if (error || !data) return fail('the media file was not found in storage');
    blob = data;
  } catch (e) {
    return fail(/download_timeout/.test(String((e as Error)?.message)) ? 'the download took too long — will try again' : 'the media file could not be downloaded');
  }
  if (blob.size > MAX_COPY_BYTES) return fail('the media file is too big to copy (over 50MB)', true);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  try {
    const pic = await storePictureFromBytes(db, { business: job.business_id, uploadId: job.id, bytes });
    if (!/^https:\/\//.test(pic.url)) return fail('the store picture has no valid address');
    return { status: 'done', url: pic.url, result: { folder: pic.folder, sizes: pic.sizes, width: pic.width, height: pic.height } };
  } catch (e) {
    return fail(e instanceof PictureError ? shortError(e) : 'the picture could not be copied');
  }
}
