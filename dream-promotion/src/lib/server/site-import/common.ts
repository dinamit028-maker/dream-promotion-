import type { SupabaseClient } from '@supabase/supabase-js';
import type { Finding, ItemKind, ItemState, JobStatus, Platform } from '@/features/site-import/types';

/**
 * Site import (2.127.0) — the job and its items as the server keeps them (migration 20261213007500). Every read and write of the
 * importer filters by the job's business (never the admin's current one): every select / update has .eq('business_id', job.business_id),
 * every insert sets business_id = job.business_id.
 */
export type Db = SupabaseClient;
export interface Job {
  id: string; business_id: string; store_id: string; platform: Platform; source_origin: string; status: JobStatus;
  consent_at: string; consent_by: string; consent_note: string; options: Record<string, unknown>; scan: Record<string, any> | null;
  progress: Record<string, any>; cursor: Cursor | null; lease_until: string | null; lease_token: string | null; next_run_at: string;
  attempts: number; last_error: string | null; created_by: string | null; created_at: string; updated_at: string;
  started_at: string | null; finished_at: string | null;
}
export interface Cursor {
  stage: 'scan' | 'import';
  step: string;
  page?: number;
  /** an index into a list of the step (a variable product, a collection) and a sub-index */
  i?: number; j?: number;
  /** the products whose variations are still to read (Woo); the collections whose members are still to read (Shopify) */
  variable?: string[]; colls?: [string, string][];
  since?: string | null; mode?: 'page' | 'since'; lastFirst?: string | null;
  pos?: number; products?: number; pages?: number;
  findings?: Finding[]; currencies?: string[];
  /** where the plan step got to (its writes are in batches) */
  planAt?: number;
  /** calls in a row in which the plan step wrote nothing */
  planStalls?: number;
  /** consecutive failed requests */
  fails?: number;
}
export interface Item {
  id: string; job_id: string; business_id: string; kind: ItemKind; source_id: string; parent_source_id: string | null; source_url: string | null;
  position: number; source: Record<string, any>; plan: Record<string, any> | null; state: ItemState; reason: string | null;
  dest_table: string | null; dest_id: string | null; attempts: number; compare: Record<string, any> | null;
}

/** the importer acts as the admin who started the job (user_id / created_by of every row it writes) */
export const actor = (job: Job) => job.created_by ?? job.consent_by;

/** every row of a query, page by page (PostgREST answers at most 1000) */
export async function readAll<T>(make: () => any, page = 1000): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += page) {
    let q = make();
    if (typeof q.range !== 'function') { const { data, error } = await q; if (error) throw new Error(error.message); return (data ?? []) as T[]; }
    q = q.range(from, from + page - 1);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < page) return out;
  }
}

export async function loadJob(db: Db, id: string): Promise<Job | null> {
  const { data } = await db.from('site_import_jobs').select('*').eq('id', id).maybeSingle();
  return (data as Job | null) ?? null;
}
/** an update of the job — of its business only */
export async function saveJob(db: Db, job: Job, patch: Partial<Job>) {
  const { error } = await db.from('site_import_jobs').update(patch).eq('id', job.id).eq('business_id', job.business_id);
  if (error) throw new Error(`site_import_jobs: ${error.message}`);
  Object.assign(job, patch);
}
export async function jobItems(db: Db, job: Job, kinds?: ItemKind[]): Promise<Item[]> {
  return readAll<Item>(() => {
    let q = db.from('site_import_items').select('*').eq('job_id', job.id).eq('business_id', job.business_id);
    if (kinds) q = q.in('kind', kinds);
    return q.order('position', { ascending: true }).order('id', { ascending: true });
  });
}
export async function saveItem(db: Db, job: Job, id: string, patch: Partial<Item>) {
  const { error } = await db.from('site_import_items').update(patch).eq('id', id).eq('job_id', job.id).eq('business_id', job.business_id);
  if (error) throw new Error(`site_import_items: ${error.message}`);
}
/** add or refresh items of the job (once per kind + source id) */
export async function upsertItems(db: Db, job: Job, input: Partial<Item>[]) {
  // one row per (kind, source_id): Postgres refuses an upsert that touches the same row twice — the last one wins
  const byKey = new Map<string, Partial<Item>>();
  for (const r of input) { const k = `${r.kind}|${r.source_id}`; byKey.delete(k); byKey.set(k, r); }
  const rows = [...byKey.values()];
  for (let i = 0; i < rows.length; i += 200) {
    const batch = rows.slice(i, i + 200).map((r) => ({ ...r, job_id: job.id, business_id: job.business_id }));
    const { error } = await db.from('site_import_items').upsert(batch, { onConflict: 'job_id,kind,source_id' });
    if (error) throw new Error(`site_import_items: ${error.message}`);
  }
}
/** the error text the database keeps (≤ 1000 / ≤ 500) */
export const clip = (s: unknown, n: number) => String((s as any)?.message ?? s ?? '').slice(0, n) || null;
