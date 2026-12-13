/**
 * Admin media jobs (2.131.0, migration 20261214007800 — lib/server/admin-media-jobs.ts): the timer's worker, with an in-memory
 * database (the claim / finish functions as the migration has them), storage, and a fake Instagram importer (never the network).
 *  - ig_posts: back to the queue with the cursor; done with the counts (added up over the steps); Meta's rate limit keeps the
 *    cursor; no Instagram account → failed; an account that fails → its error, the others go on
 *  - copy_to_store: the store sizes in <business>/store/<job>/<size>.webp, result_url = the /800 public url; a video → failed;
 *    a file missing in storage → failed; a file of another business is never read
 *  - the budget: no claim with too little time left; the migration missing → skipped (and the cron still answers)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { runMediaJobs, shortError, MIN_CLAIM_MS, IG_STEP_MS, type MediaDeps } from '../src/lib/server/admin-media-jobs';
import type { MetaAccount } from '../src/lib/server/meta';

const B1 = '11111111-1111-4111-8111-111111111111', B2 = '22222222-2222-4222-8222-222222222222';
const S1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const U1 = 'a0000000-0000-4000-8000-000000000001';
let seq = 0;
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;

type Row = Record<string, any>;
function fakeDb(tables: Record<string, Row[]>, files: Map<string, { type: string; bytes: Uint8Array }> = new Map(), o: { missing?: boolean } = {}) {
  const jobs = tables.admin_media_jobs ?? (tables.admin_media_jobs = []);
  const calls: { fn: string; args: any }[] = [];
  const from = (table: string) => {
    const filters: [string, unknown][] = [];
    const q: any = {
      select: () => q, order: () => q,
      eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
      rows: () => (tables[table] ?? []).filter((r) => filters.every(([c, v]) => r[c] === v)),
      maybeSingle: async () => ({ data: q.rows()[0] ?? null, error: null }),
      then: (res: any, rej: any) => Promise.resolve({ data: q.rows(), error: null }).then(res, rej),
    };
    return q;
  };
  const rpc = async (fn: string, a: any) => {
    calls.push({ fn, args: a });
    if (o.missing) return { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${fn}` } };
    if (fn === 'admin_media_jobs_claim') {
      const j = jobs.find((x) => x.status === 'queued');
      if (!j) return { data: [], error: null };
      j.status = 'running'; j.attempts += 1;
      return { data: [{ ...j }], error: null };
    }
    if (fn === 'admin_media_jobs_finish') {
      const j = jobs.find((x) => x.id === a.p_id && x.status === 'running');
      if (!j) return { data: false, error: null };
      if (a.p_status === 'queued' && j.kind !== 'ig_posts') return { data: null, error: { code: '22023', message: 'only ig' } };
      if (a.p_status === 'done' && j.kind === 'copy_to_store' && !a.p_result_url) return { data: null, error: { code: '22023', message: 'url' } };
      j.status = a.p_status; j.state = a.p_state ?? j.state; j.result = a.p_result ?? j.result; j.result_url = a.p_result_url ?? j.result_url;
      j.error = a.p_status === 'done' ? null : (a.p_error ?? j.error);
      if (a.p_status === 'queued') j.attempts = 0;
      return { data: true, error: null };
    }
    return { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${fn}` } };
  };
  const storage = {
    from: (bucket: string) => ({
      upload: async (path: string, body: Uint8Array, opt: { contentType?: string } = {}) => {
        files.set(`${bucket}/${path}`, { type: opt.contentType ?? '', bytes: body }); return { data: { path }, error: null };
      },
      download: async (path: string) => {
        const f = files.get(`${bucket}/${path}`);
        return f ? { data: new Blob([Buffer.from(f.bytes)], { type: f.type }), error: null } : { data: null, error: { message: 'Object not found' } };
      },
      getPublicUrl: (path: string) => ({ data: { publicUrl: `https://sb.test/storage/v1/object/public/${bucket}/${path}` } }),
    }),
  };
  return { db: { from, rpc, storage } as any, jobs, files, calls };
}

const igJob = (extra: Row = {}) => ({ id: uid(), business_id: B1, kind: 'ig_posts', days: null, media_id: null, store_id: null, status: 'queued', attempts: 0, state: {}, result: {}, result_url: null, error: null, ...extra });
const copyJob = (media: string, extra: Row = {}) => ({ id: uid(), business_id: B1, kind: 'copy_to_store', days: null, media_id: media, store_id: S1, status: 'queued', attempts: 0, state: {}, result: {}, result_url: null, error: null, ...extra });
const igAcc = (id: string, business = B1, extra: Row = {}) => ({ id, user_id: U1, business_id: business, provider: 'instagram', status: 'active', ...extra });
const acc = (id: string): MetaAccount => ({ id, provider: 'instagram', externalId: `ext-${id}`, name: null, mode: 'full', token: 'SECRET', businessId: B1, status: 'active' });
const page = (p: Partial<{ added: number; already: number; failed: number; noFile: number; scanned: number; after: string | null; done: boolean }>) => ({
  added: Array.from({ length: p.added ?? 0 }, () => ({})), already: p.already ?? 0, failed: p.failed ?? 0, noFile: p.noFile ?? 0,
  scanned: p.scanned ?? 0, after: p.after ?? null, done: p.done ?? true,
});
/** a clock that moves only when told */
function clock(start = 1_000_000) { let t = start; return { now: () => t, add: (ms: number) => { t += ms; } }; }
const quiet = { log: () => {} };

test('ig_posts: not finished → back to the queue with the cursor and the counts; the next step goes on from there and ends done', async () => {
  const job = igJob({ days: 30 });
  const { db, jobs } = fakeDb({ social_accounts: [igAcc('acc-1'), igAcc('acc-other', B2)], admin_media_jobs: [job] });
  const c = clock();
  const seen: { user: string; account: string; after: string | null; deadline: number; since: number | null | undefined }[] = [];
  const answers = [page({ added: 3, already: 1, scanned: 4, after: 'CUR-1', done: false }), page({ added: 2, failed: 1, noFile: 1, scanned: 4, done: true })];
  const deps: Partial<MediaDeps> = {
    ...quiet, now: c.now,
    metaAccount: async (u, id) => acc(id),
    importPosts: async (u, a, opt) => { seen.push({ user: u, account: a.id, after: opt.after ?? null, deadline: opt.deadline, since: opt.since }); return answers.shift()!; },
  };
  const first = await runMediaJobs(db, { until: c.now() + 60_000, deps });
  assert.deepEqual(first.runs.map((r) => r.status), ['queued']);
  assert.equal(jobs[0].status, 'queued');
  assert.deepEqual(jobs[0].state, { account: 0, accountId: 'acc-1', after: 'CUR-1' });
  assert.deepEqual(jobs[0].result, { scanned: 4, added: 3, already: 1, failed: 0, noFile: 0 });
  assert.equal(jobs[0].attempts, 0, 'progress: the attempts go back to 0');
  assert.equal(seen[0].user, U1, "the account's own user");
  assert.equal(seen[0].account, 'acc-1', "only this business's account");
  assert.equal(seen[0].after, null);
  assert.equal(seen[0].deadline, c.now() + IG_STEP_MS, 'one step is ~40 seconds at most');
  assert.equal(seen[0].since, c.now() - 30 * 864e5, 'days → since');

  const second = await runMediaJobs(db, { until: c.now() + 60_000, deps });
  assert.deepEqual(second.runs.map((r) => r.status), ['done']);
  assert.equal(seen[1].after, 'CUR-1', 'resumed from the saved cursor');
  assert.equal(jobs[0].status, 'done');
  assert.deepEqual(jobs[0].result, { scanned: 8, added: 5, already: 1, failed: 1, noFile: 1 }, 'the counts of both steps');
  assert.equal(jobs[0].error, null);
});

test('ig_posts: the whole profile (days null) — no since; several accounts in turn; the deadline between accounts → queued at the next account', async () => {
  const job = igJob();
  const { db, jobs } = fakeDb({ social_accounts: [igAcc('acc-1'), igAcc('acc-2')], admin_media_jobs: [job] });
  const c = clock();
  const seen: (number | null | undefined)[] = [];
  const deps: Partial<MediaDeps> = {
    ...quiet, now: c.now, metaAccount: async (u, id) => acc(id),
    importPosts: async (u, a, opt) => { seen.push(opt.since); c.add(IG_STEP_MS); return page({ added: 1, scanned: 1 }); },
  };
  await runMediaJobs(db, { until: c.now() + 60_000, deps });
  assert.equal(seen[0], null);
  assert.equal(jobs[0].status, 'queued');
  assert.deepEqual(jobs[0].state, { account: 1, accountId: 'acc-2', after: null });
  c.add(60_000);
  await runMediaJobs(db, { until: c.now() + 60_000, deps });
  assert.equal(jobs[0].status, 'done');
  assert.deepEqual(jobs[0].result, { scanned: 2, added: 2, already: 0, failed: 0, noFile: 0 });
});

test("ig_posts: Meta's rate limit → back to the queue with the same cursor, nothing lost; the error is said", async () => {
  const job = igJob({ state: { account: 0, accountId: 'acc-1', after: 'CUR-7' }, result: { scanned: 10, added: 6, already: 4, failed: 0, noFile: 0 } });
  const { db, jobs } = fakeDb({ social_accounts: [igAcc('acc-1')], admin_media_jobs: [job] });
  const c = clock();
  const r = await runMediaJobs(db, { until: c.now() + 60_000, deps: {
    ...quiet, now: c.now, metaAccount: async (u, id) => acc(id),
    importPosts: async () => { throw new Error('meta_4: Application request limit reached'); },
  } });
  assert.deepEqual(r.runs.map((x) => x.status), ['queued']);
  assert.equal(jobs[0].status, 'queued');
  assert.deepEqual(jobs[0].state, { account: 0, accountId: 'acc-1', after: 'CUR-7' });
  assert.deepEqual(jobs[0].result, { scanned: 10, added: 6, already: 4, failed: 0, noFile: 0 });
  assert.match(jobs[0].error, /rate limit/i);
  assert.equal(r.runs.length, 1, 'the same job is not taken again in this minute');
});

test('ig_posts: no active Instagram account in this business → failed with a clear error (a missing or other-business account does not count)', async () => {
  const job = igJob();
  const { db, jobs } = fakeDb({ social_accounts: [igAcc('acc-x', B2), igAcc('acc-y', B1, { status: 'missing' }), igAcc('acc-z', B1, { provider: 'facebook' })], admin_media_jobs: [job] });
  let called = 0;
  const r = await runMediaJobs(db, { until: Date.now() + 60_000, deps: { ...quiet, importPosts: async () => { called++; return page({}); } } });
  assert.deepEqual(r.runs.map((x) => x.status), ['failed']);
  assert.equal(jobs[0].status, 'failed');
  assert.match(jobs[0].error, /no active Instagram account/);
  assert.equal(called, 0);
});

test('ig_posts: one account fails (not a rate limit) → its short error, the other goes on → done; every account failing → failed, no token in the error', async () => {
  const job = igJob();
  const { db, jobs } = fakeDb({ social_accounts: [igAcc('acc-1'), igAcc('acc-2')], admin_media_jobs: [job] });
  await runMediaJobs(db, { until: Date.now() + 60_000, deps: {
    ...quiet, metaAccount: async (u, id) => { if (id === 'acc-1') throw new Error('reconnect_required: x'); return acc(id); },
    importPosts: async () => page({ added: 2, scanned: 2 }),
  } });
  assert.equal(jobs[0].status, 'done');
  assert.deepEqual(jobs[0].result, { scanned: 2, added: 2, already: 0, failed: 0, noFile: 0, errors: ['reconnect_required: x'] });

  const job2 = igJob();
  const t2 = fakeDb({ social_accounts: [igAcc('acc-1')], admin_media_jobs: [job2] });
  await runMediaJobs(t2.db, { until: Date.now() + 60_000, deps: {
    ...quiet, metaAccount: async (u, id) => acc(id),
    importPosts: async () => { throw new Error('meta_100: bad https://graph.facebook.com/v1/x?access_token=EAAB1234567890 thing'); },
  } });
  assert.equal(t2.jobs[0].status, 'failed');
  assert.doesNotMatch(t2.jobs[0].error, /EAAB|access_token=E|graph\.facebook/);
  assert.match(t2.jobs[0].error, /meta_100/);
  assert.doesNotMatch(shortError(new Error('x access_token=abc&y=1')), /abc/);
});

async function picture(w: number, h: number) {
  return new Uint8Array(await sharp({ create: { width: w, height: h, channels: 3, background: { r: 200, g: 100, b: 50 } } }).jpeg().toBuffer());
}

test('copy_to_store: the media file (assets, a storage download) → the store sizes as WebP in <business>/store/<job>/, result_url = the /800 url', async () => {
  const M = uid();
  const files = new Map([[`assets/${U1}/instagram-posts/ext/1.jpg`, { type: 'image/jpeg', bytes: await picture(2000, 1500) }]]);
  const job = copyJob(M, { label: 'before-after-1' });
  const { db, jobs } = fakeDb({ media: [{ id: M, business_id: B1, kind: 'image', storage_path: `${U1}/instagram-posts/ext/1.jpg` }], admin_media_jobs: [job] }, files);
  const r = await runMediaJobs(db, { until: Date.now() + 60_000, deps: quiet });
  assert.deepEqual(r.runs.map((x) => x.status), ['done']);
  const folder = `${B1}/store/${job.id}`;
  for (const s of [400, 800, 1600]) {
    const f = files.get(`store-media/${folder}/${s}.webp`);
    assert.ok(f, `the ${s} size`);
    assert.equal(f!.type, 'image/webp');
    const meta = await sharp(Buffer.from(f!.bytes)).metadata();
    assert.equal(meta.format, 'webp');
    assert.ok(Math.max(meta.width!, meta.height!) <= s);
  }
  assert.equal(jobs[0].status, 'done');
  assert.equal(jobs[0].result_url, `https://sb.test/storage/v1/object/public/store-media/${folder}/800.webp`);
  assert.deepEqual(jobs[0].result.sizes, [400, 800, 1600]);
  assert.equal(jobs[0].result.folder, folder);
});

test('copy_to_store: a small picture → its sizes only, result_url = the biggest (as an upload)', async () => {
  const M = uid();
  const files = new Map([[`assets/${U1}/m/small.jpg`, { type: 'image/jpeg', bytes: await picture(300, 200) }]]);
  const job = copyJob(M);
  const { db, jobs } = fakeDb({ media: [{ id: M, business_id: B1, kind: 'image', storage_path: `${U1}/m/small.jpg` }], admin_media_jobs: [job] }, files);
  await runMediaJobs(db, { until: Date.now() + 60_000, deps: quiet });
  assert.equal(jobs[0].status, 'done');
  assert.match(jobs[0].result_url, new RegExp(`/store-media/${B1}/store/${job.id}/\\d+\\.webp$`));
});

test('copy_to_store: a video → failed (only pictures); a file missing in storage → failed; a file of another business is not read', async () => {
  const V = uid(), G = uid(), O = uid(), X = uid();
  const files = new Map([[`assets/${U1}/v.mp4`, { type: 'video/mp4', bytes: new Uint8Array([1, 2, 3]) }],
    [`assets/${U1}/other.jpg`, { type: 'image/jpeg', bytes: await picture(500, 500) }],
    [`assets/${U1}/broken.jpg`, { type: 'image/jpeg', bytes: new Uint8Array([1, 2, 3, 4]) }]]);
  const { db, jobs } = fakeDb({
    media: [{ id: V, business_id: B1, kind: 'video', storage_path: `${U1}/v.mp4` }, { id: G, business_id: B1, kind: 'image', storage_path: `${U1}/gone.jpg` },
      { id: O, business_id: B2, kind: 'image', storage_path: `${U1}/other.jpg` }, { id: X, business_id: B1, kind: 'image', storage_path: `${U1}/broken.jpg` }],
    admin_media_jobs: [copyJob(V), copyJob(G), copyJob(O), copyJob(X)],
  }, files);
  const r = await runMediaJobs(db, { until: Date.now() + 60_000, deps: quiet });
  assert.deepEqual(r.runs.map((x) => x.status), ['failed', 'failed', 'failed', 'failed']);
  assert.match(jobs[0].error, /only pictures/);
  assert.match(jobs[1].error, /not found in storage/);
  assert.match(jobs[2].error, /not found in this business/);
  assert.ok(jobs[3].error, 'a broken picture: its reason');
  assert.equal([...files.keys()].filter((k) => k.startsWith('store-media/')).length, 0, 'nothing written to the store');
  assert.ok(jobs.every((j) => j.result_url == null));
});

test('the budget: with less than MIN_CLAIM_MS left nothing is claimed; a long step stops the claiming', async () => {
  const { db, jobs, calls } = fakeDb({ social_accounts: [igAcc('acc-1')], admin_media_jobs: [igJob(), igJob({ business_id: B2 })] });
  const c = clock();
  const r0 = await runMediaJobs(db, { until: c.now() + MIN_CLAIM_MS - 1, deps: { ...quiet, now: c.now } });
  assert.deepEqual(r0.runs, []);
  assert.equal(calls.length, 0, 'not even a claim');
  assert.ok(jobs.every((j) => j.status === 'queued'));

  let deadline = 0;
  const r1 = await runMediaJobs(db, { until: c.now() + 25_000, deps: {
    ...quiet, now: c.now, metaAccount: async (u, id) => acc(id),
    importPosts: async (u, a, opt) => { deadline = opt.deadline; c.add(20_000); return page({ scanned: 1, after: 'C', done: false }); },
  } });
  assert.equal(r1.runs.length, 1, 'one job, then too little time for another');
  assert.equal(deadline, c.now() - 20_000 + 25_000, 'the step ends with the budget (shorter than 40 seconds)');
  assert.equal(calls.filter((x) => x.fn === 'admin_media_jobs_claim').length, 1);
  assert.equal(jobs[1].status, 'queued', 'the second job was never claimed');
});

test('the budget with quick jobs: claiming stops once less than MIN_CLAIM_MS is left', async () => {
  const V1 = uid(), V2 = uid(), V3 = uid();
  const { db, jobs } = fakeDb({ media: [V1, V2, V3].map((id) => ({ id, business_id: B1, kind: 'video', storage_path: 'x.mp4' })),
    admin_media_jobs: [copyJob(V1), copyJob(V2), copyJob(V3)] });
  let t = 0;
  const r = await runMediaJobs(db, { until: 25_000, deps: { ...quiet, now: () => (t += 10_000) } });
  assert.equal(r.runs.length, 1);
  assert.deepEqual(jobs.map((j) => j.status), ['failed', 'queued', 'queued']);
});

test('the migration not in the database → skipped silently, nothing else called', async () => {
  const { db, calls } = fakeDb({}, new Map(), { missing: true });
  const r = await runMediaJobs(db, { until: Date.now() + 60_000, deps: quiet });
  assert.deepEqual(r, { skipped: 'migration', runs: [] });
  assert.deepEqual(calls.map((x) => x.fn), ['admin_media_jobs_claim']);
});
