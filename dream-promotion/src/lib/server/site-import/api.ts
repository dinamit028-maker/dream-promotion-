import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/server/admin-auth';
import { isSuperAdmin } from '@/lib/server/business';
import { csvCell } from '@/lib/csv-safe';
import { isUuid } from '@/features/catalog/images';
import type { PublicFetchDeps } from '@/lib/server/safe-fetch';
import { detectPlatform, siteOrigin, type Probe } from '@/features/site-import/detect';
import { wooUrls } from '@/features/site-import/woocommerce';
import { shopifyUrls } from '@/features/site-import/shopify';
import {
  ACTIVE_STATUSES, CONSENT_NOTE_MAX, MIGRATION_7500, SCAN_FRESH_MS, STATE_HE, cleanOptions, type ItemKind, type ItemState, type JobStatus,
} from '@/features/site-import/types';
import { FetchProblem, RetryLater, SiteFetcher } from './fetch';
import { readAll, type Db, type Item, type Job } from './common';

/**
 * Site import (2.127.0) — what the routes of /api/admin/site-import do. The platform owner only (superAdminOnly — requireAdmin and
 * then profiles.is_super_admin, as /api/admin/businesses); the business always from the job, never from the browser after create.
 */
export async function superAdminOnly(req: Request): Promise<string | Response> {
  const r = await requireAdmin(req);
  if (!r.admin) return r.denied ?? NextResponse.json({ code: 'forbidden' }, { status: 403 });
  if (!(await isSuperAdmin(r.admin.id))) return NextResponse.json({ code: 'forbidden', message: 'מנהל-על בלבד' }, { status: 403 });
  return r.admin.id;
}
export const bad = (message: string, status = 400, code = 'bad_request') => NextResponse.json({ code, message }, { status });
export const noMigration = () => bad(MIGRATION_7500, 409, 'migration_missing');

/** is migration 7500 in the database? */
export async function migrationReady(db: Db): Promise<boolean> {
  const { error } = await db.from('site_import_jobs').select('id').limit(1);
  return !error;
}

const JOB_LIST = 'id, platform, source_origin, status, created_at, started_at, finished_at, progress, last_error, consent_note';
/** a job as the screen sees it — never the lease (only `waiting`: a running job whose earlier step still holds it) */
export function jobView(j: Job) {
  const { lease_token: _t, lease_until: _u, cursor, ...rest } = j;
  return { ...rest, stage: cursor?.stage ?? null, step: cursor?.step ?? null, waiting: waitingText(j) };
}
/** "ממתינים לסיום הצעד הקודם" — a running job that no runner can take yet because an earlier run's lease has not ended */
export function waitingText(j: Pick<Job, 'status' | 'lease_until'>, now = Date.now()): string | null {
  if (j.status !== 'scanning' && j.status !== 'importing') return null;
  const left = j.lease_until ? Date.parse(j.lease_until) - now : 0;
  if (!(left > 0)) return null;
  // a working run frees the lease within 60s; a stopped one waits for the lease itself to end (up to ~2 minutes)
  return left > 60_000 ? 'ממתינים שהצעד הקודם יסתיים ברקע — ממשיכים לבד תוך כשתי דקות'
    : `ממתינים שהצעד הקודם יסתיים ברקע — ממשיכים לבד בעוד כ-${Math.ceil(left / 1000)} שניות`;
}

export { isUuid };
/** the store of a business (one per business), and the jobs of it (the caller checks isUuid first — else it is a 400) */
export async function businessJobs(db: Db, businessId: string) {
  const { data: store } = await db.from('stores').select('id, status, slug, currency').eq('business_id', businessId).limit(1).maybeSingle();
  const { data: jobs, error } = await db.from('site_import_jobs').select(JOB_LIST).eq('business_id', businessId).order('created_at', { ascending: false }).limit(20);
  if (error) return null;
  return { store: store ?? null, jobs: jobs ?? [] };
}

/** which platform the site is (a few public requests) */
export async function detect(origin: string, o: { appOrigin: string; deps?: PublicFetchDeps }) {
  const f = new SiteFetcher({ appOrigin: o.appOrigin, budget: { requests: 0, bytes: 0 }, deps: o.deps });
  const probe = async (url: string): Promise<Probe | null> => {
    try {
      const g = await f.get(url, 'json');
      let body: unknown = null;
      try { body = JSON.parse(new TextDecoder().decode(g.bytes)); } catch { /* not JSON */ }
      return { status: g.status, contentType: g.contentType, body };
    } catch (e) { if (e instanceof RetryLater) throw e; return null; }
  };
  const woo = await probe(wooUrls.probe(origin));
  let r = detectPlatform({ woo, shopifyMeta: null, shopifyProducts: null, homeHtml: '' });
  if (r.ok) return { ...r, requests: f.budget.requests };
  const shopifyMeta = await probe(shopifyUrls.meta(origin));
  const shopifyProducts = shopifyMeta && shopifyMeta.status === 200 ? null : await probe(shopifyUrls.probe(origin));
  let homeHtml = '';
  try { homeHtml = (await f.html(`${origin}/`)).text; } catch (e) {
    if (!woo && !shopifyMeta && !shopifyProducts) return { ok: false as const, error: e instanceof FetchProblem ? e.message : 'האתר לא ענה' };
  }
  r = detectPlatform({ woo, shopifyMeta, shopifyProducts, homeHtml });
  return { ...r, requests: f.budget.requests };
}

/** POST — a new job: the consent, the business's store, the address, the platform; then it scans in the background */
export async function createJob(db: Db, admin: string, body: any, o: { appOrigin: string; deps?: PublicFetchDeps }): Promise<Response> {
  if (!(await migrationReady(db))) return noMigration();
  const businessId = typeof body?.businessId === 'string' ? body.businessId : '';
  if (!businessId) return bad('צריך לבחור עסק');
  if (!isUuid(businessId)) return bad('מזהה עסק לא תקין');
  if (body?.consent !== true) return bad('צריך לאשר שבעל האתר הסכים להעתקת התוכן');
  const note = typeof body?.consentNote === 'string' ? body.consentNote.trim() : '';
  if (!note) return bad('צריך לכתוב מי אישר ואיך');
  if (note.length > CONSENT_NOTE_MAX) return bad(`"מי אישר ואיך" — עד ${CONSENT_NOTE_MAX} תווים`);
  const { data: biz } = await db.from('businesses').select('id').eq('id', businessId).maybeSingle();
  if (!biz) return bad('העסק לא נמצא', 404, 'not_found');
  const { data: store } = await db.from('stores').select('id').eq('business_id', businessId).limit(1).maybeSingle();
  if (!store) return bad('לעסק אין עדיין חנות — צריך קודם לפתוח חנות ב"מכירה באתר"');
  const site = siteOrigin(String(body?.url ?? ''));
  if (!site.ok) return bad(site.error);
  const { data: active } = await db.from('site_import_jobs').select('id, status').eq('business_id', businessId).in('status', ACTIVE_STATUSES).limit(1).maybeSingle();
  if (active) return bad('לעסק הזה כבר יש ייבוא פתוח — צריך לסיים או לבטל אותו קודם', 409, 'active_job');
  let found;
  try { found = await detect(site.origin, o); } catch (e) {
    return bad(e instanceof RetryLater ? 'האתר ביקש להאט — נסו שוב בעוד כמה דקות' : 'האתר לא ענה', 502, 'site');
  }
  if (!found.ok) return bad(found.error, 422, 'unsupported');
  const now = new Date().toISOString();
  const row = {
    id: randomUUID(), business_id: businessId, store_id: (store as any).id, platform: found.platform, source_origin: site.origin, status: 'scanning',
    consent_at: now, consent_by: admin, consent_note: note, options: cleanOptions(null), progress: { requests: found.requests, bytes: 0 },
    cursor: { stage: 'scan', step: 'home' }, next_run_at: now, created_by: admin,
  };
  const { data, error } = await db.from('site_import_jobs').insert(row).select('*').single();
  if (error) {
    if ((error as any).code === '23505') return bad('לעסק הזה כבר יש ייבוא פתוח — צריך לסיים או לבטל אותו קודם', 409, 'active_job');
    return bad(error.message, 500, 'db');
  }
  return NextResponse.json({ job: jobView(data as Job) }, { status: 201 });
}

/**
 * counts of the items by kind and state (the progress and the report) — counted by the database (count: 'exact', head: true: no
 * rows come back), never by reading the items: first per kind, then per state only for the kinds that have items
 */
export async function itemCounts(db: Db, job: Job) {
  const count = async (kind: ItemKind, state?: ItemState) => {
    let q = db.from('site_import_items').select('id', { count: 'exact', head: true }).eq('job_id', job.id).eq('business_id', job.business_id).eq('kind', kind);
    if (state) q = q.eq('state', state);
    const { count: n, error } = await q;
    if (error) throw new Error(error.message);
    return n ?? 0;
  };
  const totals = await Promise.all(KINDS.map(async (k) => [k, await count(k)] as const));
  const out: Record<string, Record<string, number>> = {};
  await Promise.all(totals.filter(([, n]) => n > 0).map(async ([k]) => {
    const by = await Promise.all(STATES.map(async (st) => [st, await count(k, st)] as const));
    out[k] = Object.fromEntries(by.filter(([, n]) => n > 0));
  }));
  return out;
}

export const PAGE = 50;
const KINDS: ItemKind[] = ['collection', 'product', 'variant', 'image', 'page', 'page_image', 'setting', 'form', 'redirect'];
const STATES = Object.keys(STATE_HE) as ItemState[];

/** GET [id] — the job, its scan, the counts and a page of its items */
export async function jobDetails(db: Db, job: Job, url: URL) {
  const kind = KINDS.find((k) => k === url.searchParams.get('kind')) ?? null;
  const state = STATES.find((s) => s === url.searchParams.get('state')) ?? null;
  const page = Math.max(0, Math.min(10_000, Number(url.searchParams.get('page')) || 0));
  let q = db.from('site_import_items').select('id, kind, source_id, parent_source_id, source_url, position, state, reason, dest_table, dest_id, attempts, compare, source')
    .eq('job_id', job.id).eq('business_id', job.business_id);
  if (kind) q = q.eq('kind', kind);
  if (state) q = q.eq('state', state);
  q = q.order('kind', { ascending: true }).order('position', { ascending: true }).order('id', { ascending: true });
  const { data } = await (typeof (q as any).range === 'function' ? q.range(page * PAGE, page * PAGE + PAGE) : q.limit(PAGE + 1));
  const list = ((data ?? []) as Item[]);
  const items = list.slice(0, PAGE).map((i) => ({ ...i, name: itemName(i), source: undefined }));
  return { job: jobView(job), counts: await itemCounts(db, job), items, page, more: list.length > PAGE };
}
export function itemName(i: Pick<Item, 'kind' | 'source' | 'source_id'>): string {
  const s = (i.source ?? {}) as Record<string, any>;
  if (i.kind === 'redirect') return `${s.from ?? ''} → ${s.to ?? ''}`;
  if (i.kind === 'image' || i.kind === 'page_image') return String(s.alt || s.src || i.source_id).slice(0, 200);
  if (i.kind === 'setting') return 'פרטי החנות';
  return String(s.name ?? s.title ?? i.source_id).slice(0, 200);
}

/**
 * A pause / cancel / rescan takes the lease from a runner that may be mid-run: only its token is cleared (every save of the
 * runner is conditional on it, so nothing it does later is written). lease_until is not touched — it is the database's, never
 * recomputed from a row read earlier — so no second runner claims the job until it passes (site_import_release does nothing
 * without the token; the lease simply expires). A resume meanwhile waits, and the screen says so (jobView `waiting`).
 */
const DROP_LEASE = { lease_token: null } as const;
const leaseLive = (j: Job) => !!j.lease_until && Date.parse(j.lease_until) > Date.now();

const fresh = (j: Job) => {
  const at = Date.parse(String(j.scan?.scannedAt ?? ''));
  return Number.isFinite(at) && Date.now() - at < SCAN_FRESH_MS;
};

/** PATCH [id] — start / pause / resume / cancel / rescan */
export async function patchJob(db: Db, admin: string, job: Job, body: any): Promise<Response> {
  const action = String(body?.action ?? '');
  const now = new Date().toISOString();
  /** a change only while the job is still in the status it was read in (two tabs, the runner) */
  const change = async (patch: Partial<Job>, from: JobStatus[] = [job.status]) => {
    const { data, error } = await db.from('site_import_jobs').update(patch).eq('id', job.id).eq('business_id', job.business_id).in('status', from).select('*');
    if (error) return bad(error.message, 500, 'db');
    const row = ((data ?? []) as Job[])[0];
    if (!row) return bad('מצב הייבוא השתנה בינתיים — רעננו את הדף', 409, 'changed');
    return NextResponse.json({ job: jobView(row) });
  };
  if (action === 'start') {
    if (body?.confirm !== true) return bad('צריך לאשר את הייבוא');
    if (job.status !== 'scanned') return bad('אפשר להתחיל רק אחרי שהסריקה הסתיימה', 409, 'state');
    if (job.scan?.blocked) return bad('יש בעיה שחוסמת את הייבוא — ראו את הממצאים בסריקה', 409, 'blocked');
    if (!fresh(job)) return bad('הסריקה ישנה מ-24 שעות — צריך לסרוק שוב', 409, 'stale');
    return change({ status: 'importing', options: { ...cleanOptions(body?.options) }, cursor: { stage: 'import', step: 'plan' }, started_at: now, next_run_at: now, last_error: null, attempts: 0,
      progress: { ...(job.progress ?? {}), message: null } });
  }
  if (action === 'pause') {
    if (job.status !== 'scanning' && job.status !== 'importing') return bad('אין מה להשהות', 409, 'state');
    return change({ status: 'paused', ...DROP_LEASE, progress: { ...(job.progress ?? {}), pausedFrom: job.status, message: 'מושהה' } });
  }
  if (action === 'resume') {
    if (job.status !== 'paused') return bad('הייבוא לא מושהה', 409, 'state');
    const to: JobStatus = job.progress?.pausedFrom === 'scanning' || job.cursor?.stage === 'scan' ? 'scanning' : 'importing';
    if (to === 'importing' && !job.cursor) return bad('אין ממה להמשיך — צריך לסרוק שוב', 409, 'state');
    return change({ status: to, next_run_at: now, progress: { ...(job.progress ?? {}), pausedFrom: null, message: null } });
  }
  if (action === 'cancel') {
    if (!ACTIVE_STATUSES.includes(job.status)) return bad('הייבוא כבר הסתיים', 409, 'state');
    return change({ status: 'cancelled', finished_at: now, ...DROP_LEASE, progress: { ...(job.progress ?? {}), message: 'בוטל' } });
  }
  if (action === 'rescan') {
    if (job.status === 'importing') return bad('צריך להשהות את הייבוא קודם', 409, 'state');
    // nothing written to Dream yet (a scan only): the same job, its items cleared
    const scanOnly = job.status === 'scanned' || job.status === 'scanning' || (job.status === 'paused' && job.cursor?.stage !== 'import');
    if (scanOnly) {
      // the same job: never while a runner may still be in its run (it would write its old scan's items and cursor back)
      if (leaseLive(job)) return bad('הסריקה עוד רצה ברגע זה — נסו שוב בעוד כשתי דקות', 409, 'busy');
      const { error } = await db.from('site_import_items').delete().eq('job_id', job.id).eq('business_id', job.business_id);
      if (error) return bad(error.message, 500, 'db');
      return change({ status: 'scanning', scan: null, cursor: { stage: 'scan', step: 'home' }, progress: {}, next_run_at: now, last_error: null, attempts: 0, lease_token: null, lease_until: null },
        ['scanned', 'scanning', 'paused']);
    }
    // the import began (or ended): a new job for the same site; the old one is closed first (one active job per business)
    if (job.status === 'paused') {
      const { error } = await db.from('site_import_jobs').update({ status: 'cancelled', finished_at: now, ...DROP_LEASE }).eq('id', job.id).eq('business_id', job.business_id).eq('status', 'paused');
      if (error) return bad(error.message, 500, 'db');
    }
    const row = {
      id: randomUUID(), business_id: job.business_id, store_id: job.store_id, platform: job.platform, source_origin: job.source_origin, status: 'scanning',
      consent_at: job.consent_at, consent_by: job.consent_by, consent_note: job.consent_note, options: job.options, progress: {},
      cursor: { stage: 'scan', step: 'home' }, next_run_at: now, created_by: admin,
    };
    const { data, error } = await db.from('site_import_jobs').insert(row).select('*').single();
    if (error) return (error as any).code === '23505' ? bad('לעסק הזה כבר יש ייבוא פתוח', 409, 'active_job') : bad(error.message, 500, 'db');
    return NextResponse.json({ job: jobView(data as Job) }, { status: 201 });
  }
  return bad('פעולה לא מוכרת');
}

const KIND_HE: Record<ItemKind, string> = {
  collection: 'קטגוריה', product: 'מוצר', variant: 'וריאנט', image: 'תמונת מוצר', page: 'עמוד', page_image: 'תמונה מעמוד', setting: 'פרטי החנות', form: 'טופס', redirect: 'הפניה',
};
/** the report as CSV (Excel opens Hebrew with the BOM) */
export async function reportCsv(db: Db, job: Job): Promise<string> {
  const rows = await readAll<Item>(() => db.from('site_import_items').select('kind, source_id, source_url, position, state, reason, compare, source')
    .eq('job_id', job.id).eq('business_id', job.business_id).order('kind', { ascending: true }).order('position', { ascending: true }));
  const head = ['סוג', 'שם', 'כתובת במקור', 'מצב', 'הערה', 'השוואה'];
  const lines = rows.map((r) => {
    const cmp = r.compare as Record<string, any> | null;
    const compare = cmp ? (Array.isArray(cmp.mismatches) ? (cmp.mismatches.length ? `לא תואם: ${cmp.mismatches.join(', ')}` : 'תואם') : Array.isArray(cmp.suggestions) ? cmp.suggestions.join(' · ') : cmp.url ?? '') : '';
    return [KIND_HE[r.kind] ?? r.kind, itemName(r), r.source_url ?? '', STATE_HE[r.state] ?? r.state, r.reason ?? '', compare].map(csvCell).join(',');
  });
  return `﻿${[head.map(csvCell).join(','), ...lines].join('\r\n')}\r\n`;
}

/** the job, of any business — the routes are the platform owner's only */
export async function jobById(db: Db, id: string): Promise<Job | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { data } = await db.from('site_import_jobs').select('*').eq('id', id).maybeSingle();
  return (data as Job | null) ?? null;
}
