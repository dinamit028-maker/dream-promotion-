/**
 * Site import (2.127.0) — an in-memory stand-in for the service-role Supabase client, closer to the database than fakedb.ts:
 * column defaults, the unique keys the importer relies on (23505), the items' business trigger, site_import_claim / _release
 * with the migration's rules, ordering / range, insert|update|upsert(...).select(), and store-media storage whose list() returns
 * the files' metadata (mimetype, size) as Supabase does. Every write is recorded (`log`) so a test can check business_id on each.
 */
import { randomUUID } from 'node:crypto';

type Row = Record<string, any>;
type Err = { code: string; message: string } | null;
export interface Write { table: string; op: 'insert' | 'update' | 'upsert' | 'delete'; row: Row; raw: Row }
/** a fault to inject before a write (once it returns an error, the write fails) */
export type Fault = (table: string, op: Write['op'], raw: Row) => Err;

const now = () => new Date().toISOString();
const DEFAULTS: Record<string, () => Row> = {
  site_import_jobs: () => ({ status: 'scanning', options: {}, scan: null, progress: {}, cursor: null, lease_until: null, lease_token: null, next_run_at: now(), attempts: 0,
    last_error: null, created_by: null, created_at: now(), updated_at: now(), started_at: null, finished_at: null, consent_note: '' }),
  site_import_items: () => ({ parent_source_id: null, source_url: null, position: 0, source: {}, plan: null, state: 'pending', reason: null, dest_table: null, dest_id: null,
    attempts: 0, compare: null, created_at: now(), updated_at: now() }),
  site_import_links: () => ({ state: 'creating', applied: {}, first_job_id: null, last_job_id: null, created_at: now(), updated_at: now() }),
  catalog_items: () => ({ stock_qty: null, publish_online: false, active: true, sort: 0, created_at: now() }),
  catalog_variants: () => ({ option1: null, option2: null, option3: null, stock_qty: null, created_at: now() }),
  catalog_media: () => ({ variant_id: null, created_at: now() }),
  store_redirects: () => ({ auto: false, created_at: now() }),
  store_pages: () => ({ published: false, created_at: now() }),
  catalog_collections: () => ({ publish_online: false, created_at: now() }),
};
const ACTIVE = ['scanning', 'scanned', 'importing', 'paused'];
/** unique keys: [columns, partial-index condition] */
const UNIQUE: Record<string, [string[], ((r: Row) => boolean)?][]> = {
  site_import_jobs: [[['business_id'], (r) => ACTIVE.includes(r.status)]],
  site_import_items: [[['job_id', 'kind', 'source_id']]],
  site_import_links: [[['business_id', 'source_origin', 'kind', 'source_id']]],
  catalog_items: [[['business_id', 'slug'], (r) => r.slug != null]],
  catalog_collections: [[['business_id', 'slug']]],
  catalog_options: [[['item_id', 'position']]],
  catalog_variants: [[['item_id', 'option1', 'option2', 'option3']]],
  catalog_collection_items: [[['collection_id', 'item_id']]],
  store_pages: [[['store_id', 'kind', 'slug']]],
  store_redirects: [[['store_id', 'from_path']]],
};

/** a read: the table, the columns asked for, and how many rows came back (a head count returns none) */
export interface Read { table: string; cols: string; rows: number; head: boolean }
/** tables whose select(cols) returns only those columns (as PostgREST does), so a too-narrow select shows in a test */
const PROJECTED = new Set(['site_import_items']);

export function siteImportDb(tables: Record<string, Row[]>, o: { users?: Record<string, string> } = {}) {
  const log: Write[] = [];
  const reads: Read[] = [];
  const faults: Fault[] = [];
  const fault = (table: string, op: Write['op'], raw: Row): Err => { for (const f of faults) { const e = f(table, op, raw); if (e) return e; } return null; };
  const files = new Map<string, { type: string; size: number }>();
  const uniqueError = (table: string, r: Row, rows: Row[], self?: Row): Err => {
    for (const [cols, when] of UNIQUE[table] ?? []) {
      if (when && !when(r)) continue;
      const hit = rows.find((x) => x !== self && (!when || when(x)) && cols.every((c) => (x[c] ?? null) === (r[c] ?? null)));
      if (hit) return { code: '23505', message: `duplicate key value violates unique constraint "${table}_${cols.join('_')}"` };
    }
    return null;
  };
  const trigger = (table: string, r: Row): Err => {
    if (table === 'site_import_items') {
      const job = (tables.site_import_jobs ?? []).find((j) => j.id === r.job_id);
      if (!job) return { code: '23503', message: 'no such job' };
      if (r.business_id == null) r.business_id = job.business_id;
      else if (r.business_id !== job.business_id) return { code: '23514', message: 'an item is of its job\'s business' };
    }
    if (table === 'site_import_jobs' && !(tables.stores ?? []).some((s) => s.id === r.store_id && s.business_id === r.business_id)) return { code: '23514', message: 'the store is not of this business' };
    return null;
  };

  const from = (table: string) => {
    tables[table] ||= [];
    const filters: ((r: Row) => boolean)[] = [];
    const orders: [string, boolean][] = [];
    let op: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select';
    let payload: any = null; let conflict = ['id']; let ignoreDup = false;
    let single = false, maybe = false, lim = Infinity, rng: [number, number] | null = null;
    let cols = '*'; let counted = false, head = false;
    const q: any = {
      select(c?: string, opt: { count?: string; head?: boolean } = {}) { if (op === 'select') { cols = c ?? '*'; counted = !!opt.count; head = !!opt.head; } return q; },
      eq(k: string, v: any) { filters.push((r) => r[k] === v); return q; },
      neq(k: string, v: any) { filters.push((r) => r[k] !== v); return q; },
      is(k: string, v: any) { filters.push((r) => (r[k] ?? null) === v); return q; },
      in(k: string, v: any[]) { filters.push((r) => v.includes(r[k])); return q; },
      lt(k: string, v: any) { filters.push((r) => r[k] < v); return q; },
      lte(k: string, v: any) { filters.push((r) => r[k] <= v); return q; },
      gt(k: string, v: any) { filters.push((r) => r[k] > v); return q; },
      gte(k: string, v: any) { filters.push((r) => r[k] >= v); return q; },
      order(k: string, opt: { ascending?: boolean } = {}) { orders.push([k, opt.ascending !== false]); return q; },
      limit(n: number) { lim = n; return q; },
      range(a: number, b: number) { rng = [a, b]; return q; },
      single() { single = true; return q; }, maybeSingle() { maybe = true; return q; },
      insert(p: any) { op = 'insert'; payload = p; return q; },
      upsert(p: any, opt: { onConflict?: string; ignoreDuplicates?: boolean } = {}) { op = 'upsert'; payload = p; conflict = (opt.onConflict ?? 'id').split(','); ignoreDup = !!opt.ignoreDuplicates; return q; },
      update(p: any) { op = 'update'; payload = p; return q; },
      delete() { op = 'delete'; return q; },
      then(res: any, rej: any) { return Promise.resolve().then(run).then(res, rej); },
    };
    const project = (r: Row) => {
      if (op !== 'select' || !PROJECTED.has(table) || cols.trim() === '*') return r;
      return Object.fromEntries(cols.split(',').map((x) => x.trim()).filter(Boolean).map((k) => [k, r[k]]));
    };
    const out = (list: Row[]) => {
      const copy = list.map((r) => structuredClone(project(r)));
      if (op === 'select') reads.push({ table, cols, rows: head ? 0 : copy.length, head });
      if (single) return copy[0] ? { data: copy[0], error: null } : { data: null, error: { code: 'PGRST116', message: 'no rows' } };
      if (maybe) return { data: copy[0] ?? null, error: null };
      return { data: copy, error: null };
    };
    const add = (r0: Row): Row | { code: string; message: string } => {
      const fe = fault(table, 'insert', r0);
      if (fe) return fe;
      const r = { ...(DEFAULTS[table]?.() ?? {}), id: randomUUID(), ...structuredClone(r0) };
      if (r.id == null) r.id = randomUUID();
      const e = trigger(table, r) ?? uniqueError(table, r, tables[table]);
      if (e) return e;
      tables[table].push(r); log.push({ table, op: 'insert', row: r, raw: r0 });
      return r;
    };
    const run = () => {
      const rows = tables[table];
      if (op === 'insert') {
        const made: Row[] = [];
        for (const r0 of Array.isArray(payload) ? payload : [payload]) {
          const r = add(r0);
          if ('code' in r && 'message' in r && !('id' in r)) return { data: null, error: r as Err };
          made.push(r as Row);
        }
        return out(made);
      }
      if (op === 'upsert') {
        const made: Row[] = [];
        // as Postgres: one statement may not touch the same conflict key twice (ON CONFLICT DO UPDATE … a second time)
        if (Array.isArray(payload) && !ignoreDup) {
          const keys = payload.map((r0: Row) => JSON.stringify(conflict.map((k) => r0[k] ?? null)));
          if (new Set(keys).size !== keys.length) return { data: null, error: { message: 'ON CONFLICT DO UPDATE command cannot affect row a second time', code: '21000' } as Err };
        }
        for (const r0 of Array.isArray(payload) ? payload : [payload]) {
          const same = rows.find((x) => conflict.every((k) => (x[k] ?? null) === (r0[k] ?? null)));
          if (same) {
            if (ignoreDup) continue;
            const { id: _id, ...rest } = r0;
            Object.assign(same, structuredClone(rest), { updated_at: now() }); log.push({ table, op: 'upsert', row: same, raw: r0 }); made.push(same);
          } else {
            const r = add(r0);
            if (!('id' in r)) return { data: null, error: r as Err };
            made.push(r as Row);
          }
        }
        return out(made);
      }
      let hit = rows.filter((r) => filters.every((f) => f(r)));
      if (op === 'update') {
        if (hit.length) { const fe = fault(table, 'update', payload); if (fe) return { data: null, error: fe }; }
        for (const r of hit) {
          const next = { ...r, ...structuredClone(payload) };
          if (table === 'site_import_items' && (next.business_id !== r.business_id || next.job_id !== r.job_id)) return { data: null, error: { code: '23514', message: 'immutable' } };
          if (table === 'site_import_jobs' && (next.business_id !== r.business_id || next.store_id !== r.store_id)) return { data: null, error: { code: '23514', message: 'immutable' } };
          const e = uniqueError(table, next, rows, r);
          if (e) return { data: null, error: e };
        }
        for (const r of hit) { Object.assign(r, structuredClone(payload)); if ('updated_at' in r) r.updated_at = now(); log.push({ table, op: 'update', row: r, raw: payload }); }
        return out(hit);
      }
      if (op === 'delete') { tables[table] = rows.filter((r) => !hit.includes(r)); hit.forEach((r) => log.push({ table, op: 'delete', row: r, raw: {} })); return out(hit); }
      if (head) { reads.push({ table, cols, rows: 0, head: true }); return { data: null, count: hit.length, error: null }; }
      const total = hit.length;
      if (orders.length) hit = [...hit].sort((a, b) => { for (const [k, asc] of orders) { const x = a[k] ?? null, y = b[k] ?? null; if (x === y) continue; const c = x === null ? 1 : y === null ? -1 : x < y ? -1 : 1; return asc ? c : -c; } return 0; });
      if (rng) hit = hit.slice(rng[0], rng[1] + 1);
      const r: any = out(hit.slice(0, lim));
      return counted ? { ...r, count: total } : r;
    };
    return q;
  };

  const rpc = async (fn: string, a: any) => {
    const jobs = tables.site_import_jobs ?? [];
    if (fn === 'site_import_claim') {
      const j = jobs.find((x) => x.id === a.p_job);
      const t = Date.now();
      const ok = !!j && ['scanning', 'importing'].includes(j.status) && Date.parse(j.next_run_at) <= t
        && (j.lease_until == null || Date.parse(j.lease_until) <= t || j.lease_token === a.p_token);
      if (ok) { j!.lease_token = a.p_token; j!.lease_until = new Date(t + a.p_seconds * 1000).toISOString(); }
      return { data: ok, error: null };
    }
    if (fn === 'site_import_release') {
      const j = jobs.find((x) => x.id === a.p_job && x.lease_token === a.p_token);
      if (j) { j.lease_token = null; j.lease_until = null; }
      return { data: !!j, error: null };
    }
    return { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${fn}` } };
  };

  const storage = {
    from: (bucket: string) => ({
      upload: async (path: string, body: Uint8Array, opt: { contentType?: string; upsert?: boolean } = {}) => {
        const key = `${bucket}/${path}`;
        if (files.has(key) && !opt.upsert) return { data: null, error: { message: 'The resource already exists' } };
        files.set(key, { type: opt.contentType ?? 'application/octet-stream', size: body.byteLength });
        return { data: { path }, error: null };
      },
      list: async (folder: string) => {
        const pre = `${bucket}/${folder}/`;
        const data = [...files].filter(([k]) => k.startsWith(pre) && !k.slice(pre.length).includes('/'))
          .map(([k, f]) => ({ name: k.slice(pre.length), metadata: { mimetype: f.type, size: f.size } }));
        return { data, error: null };
      },
      remove: async (paths: string[]) => { paths.forEach((p) => files.delete(`${bucket}/${p}`)); return { data: [], error: null }; },
      getPublicUrl: (path: string) => ({ data: { publicUrl: `https://sb.test/storage/v1/object/public/${bucket}/${path}` } }),
    }),
  };
  const users = o.users ?? {};
  const auth = { getUser: async (t: string) => ({ data: { user: users[t] ? { id: t, email: users[t] } : null } }) };
  return { from, rpc, storage, auth, log, reads, files, faults };
}
