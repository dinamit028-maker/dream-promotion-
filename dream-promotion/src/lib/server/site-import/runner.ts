import { randomUUID } from 'node:crypto';
import type { PublicFetchDeps } from '@/lib/server/safe-fetch';
import { CapReached, RetryLater, SiteFetcher } from './fetch';
import { clip, loadJob, type Cursor, type Db, type Job } from './common';
import { scanStep, type StepCtx } from './scan';
import { importStep } from './writer';

/**
 * Site import (2.127.0) — the runner. One call = one piece of work of one job, within a time budget (the step route and the cron
 * have maxDuration 60, so ~40s of work):
 *  - the lease first (site_import_claim — one runner per job; a job that is paused, cancelled, done or not yet due is not taken)
 *  - the scan or the import, by the cursor's stage, until the budget ends; the cursor, the progress and the scan are saved after it
 *  - the site asked to slow down (429 / 503) → the job keeps its status and waits (next_run_at = now + Retry-After, ≤ 10 minutes;
 *    the claim only takes scanning / importing, so a backoff never changes the status)
 *  - 3 failures in a row → "failed" with the reason; a cap of the job (requests / bytes) → "failed"
 *  - every save of the runner is conditional on its lease (lease_token) — a pause, cancel or rescan clears the lease, so a runner
 *    still in the middle of its run can no longer write the job (not its cursor, not over the cancel's message); a status change
 *    (scanned / done / failed) is also conditional on the status it found
 *  - the import asks every few items whether the job is still its own and still running, and stops when not
 *  - a picture is started only when it can finish before the request's hard end (MAX_DURATION_MS)
 *  - the lease is given back at the end, whatever happened
 */
export const RUN_MS = 40_000;
/** the routes' maxDuration (the step route and the cron) */
export const MAX_DURATION_MS = 60_000;
const MAX_FAILS = 3;

export interface RunResult { ran: boolean; jobId: string; status?: Job['status']; done?: boolean; message?: string | null }

export class MigrationMissing extends Error {}

export async function runJob(db: Db, jobId: string, o: { appOrigin: string; ms?: number; deps?: PublicFetchDeps; hardStop?: number }): Promise<RunResult> {
  const ms = o.ms ?? RUN_MS;
  const hardStop = o.hardStop ?? Date.now() + MAX_DURATION_MS;
  const token = randomUUID();
  const { data: got, error } = await db.rpc('site_import_claim', { p_job: jobId, p_token: token, p_seconds: Math.min(900, Math.ceil(ms / 1000) + 90) });
  if (error) {
    if ((error as any).code === 'PGRST202' || /site_import_claim/.test(error.message ?? '')) throw new MigrationMissing(error.message);
    throw new Error(error.message);
  }
  if (!got) return { ran: false, jobId };
  try {
    const job = await loadJob(db, jobId);
    if (!job || (job.status !== 'scanning' && job.status !== 'importing')) return { ran: false, jobId, status: job?.status };
    const from = job.status;
    const cursor: Cursor = job.cursor ?? (from === 'scanning' ? { stage: 'scan', step: 'home' } : { stage: 'import', step: 'plan' });
    const progress = { ...(job.progress ?? {}) } as Record<string, any>;
    const fetcher = new SiteFetcher({ appOrigin: o.appOrigin, budget: { requests: Number(progress.requests ?? 0), bytes: Number(progress.bytes ?? 0) }, deps: o.deps });
    /** still this runner's lease, and still the status it found? */
    const alive = async () => {
      const { data } = await db.from('site_import_jobs').select('status, lease_token').eq('id', job.id).eq('business_id', job.business_id).maybeSingle();
      return !!data && (data as any).status === from && (data as any).lease_token === token;
    };
    const c: StepCtx = { db, job, fetcher, deadline: Date.now() + ms, cursor, hardStop, alive };
    const base = () => ({ ...progress, requests: fetcher.budget.requests, bytes: fetcher.budget.bytes, stage: cursor.stage, step: cursor.step, at: new Date().toISOString() });
    /** a write of the runner — of the job's business, and (for a status change) only while the status is the one it found */
    const save = async (patch: Partial<Job>, cond = false) => {
      let q = db.from('site_import_jobs').update(patch).eq('id', job.id).eq('business_id', job.business_id).eq('lease_token', token);
      if (cond) q = q.eq('status', from);
      const { error: e } = await q;
      if (e) throw new Error(`site_import_jobs: ${e.message}`);
    };
    try {
      const done = cursor.stage === 'scan' ? await scanStep(c) : await importStep(c);
      cursor.fails = 0;
      if (done && cursor.stage === 'scan') {
        await save({ status: 'scanned', scan: job.scan, cursor: null, progress: { ...base(), message: 'הסריקה הסתיימה' }, last_error: null, next_run_at: new Date().toISOString() }, true);
        return { ran: true, jobId, status: 'scanned', done: true };
      }
      if (done) {
        await save({ status: 'done', cursor: null, finished_at: new Date().toISOString(), progress: { ...base(), message: 'הייבוא הסתיים' }, last_error: null }, true);
        return { ran: true, jobId, status: 'done', done: true };
      }
      await save({ cursor, progress: { ...base(), message: null }, last_error: null, next_run_at: new Date().toISOString() });
      return { ran: true, jobId, status: from, done: false };
    } catch (e) {
      if (e instanceof RetryLater) {
        await save({ cursor, progress: { ...base(), message: e.message }, next_run_at: new Date(Date.now() + e.seconds * 1000).toISOString() });
        return { ran: true, jobId, status: from, message: e.message };
      }
      if (e instanceof CapReached) {
        await save({ status: 'failed', cursor, progress: { ...base(), message: e.message }, last_error: clip(e, 1000), finished_at: new Date().toISOString() }, true);
        return { ran: true, jobId, status: 'failed', message: e.message };
      }
      const fails = (cursor.fails ?? 0) + 1;
      cursor.fails = fails;
      const msg = clip(e, 1000);
      if (fails >= MAX_FAILS) {
        await save({ status: 'failed', cursor, attempts: job.attempts + 1, progress: { ...base(), message: msg }, last_error: msg, finished_at: new Date().toISOString() }, true);
        return { ran: true, jobId, status: 'failed', message: msg };
      }
      await save({ cursor, attempts: job.attempts + 1, progress: { ...base(), message: msg }, last_error: msg, next_run_at: new Date(Date.now() + 60_000 * fails).toISOString() });
      return { ran: true, jobId, status: from, message: msg };
    }
  } finally {
    await db.rpc('site_import_release', { p_job: jobId, p_token: token });
  }
}

/** the cron: the due jobs, oldest first, while the time lasts */
export async function runDue(db: Db, o: { appOrigin: string; ms?: number; deps?: PublicFetchDeps; hardStop?: number }): Promise<RunResult[]> {
  const started = Date.now();
  const until = started + (o.ms ?? RUN_MS);
  const { data, error } = await db.from('site_import_jobs').select('id').in('status', ['scanning', 'importing']).lte('next_run_at', new Date().toISOString())
    .order('next_run_at', { ascending: true }).limit(5);
  if (error) throw new MigrationMissing(error.message);
  const out: RunResult[] = [];
  for (const { id } of (data ?? []) as { id: string }[]) {
    const left = until - Date.now();
    if (left < 8_000) break;
    out.push(await runJob(db, id, { ...o, ms: left, hardStop: o.hardStop ?? started + MAX_DURATION_MS }));
  }
  return out;
}
