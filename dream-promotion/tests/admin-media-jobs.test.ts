/**
 * Admin media jobs (2.131.0, migration 20261214007800 — lib/server/admin-media-jobs.ts, /api/cron/media-jobs): the timer's worker,
 * with an in-memory database (claim / finish as the migration has them), storage, and a fake Instagram importer (never the network).
 *  - ig_posts: back to the queue with the cursor; done with the counts (added up over the steps, no "scanned"); every file bounded
 *    by the deadline (boundFiles); Meta's rate limit → queued not before 5 / 15 / 60 minutes, the 7th time failed for good; no
 *    Instagram account → failed for good; an account that fails → its error, the others go on; no token in an error
 *  - copy_to_store: the store sizes in <business>/store/<job>/<size>.webp, result_url = the /800 public url; a video, a file of
 *    another business, a path outside its owner's folder, an owner who cannot use the business, a file over 50MB → failed for good
 *    (nothing downloaded); a file missing in storage, a download that takes too long → failed (retried)
 *  - the budget; a job back in the queue does not stop the others; the migration missing (only its codes) → skipped
 *  - the route: CRON_SECRET; the site-import cron has no media part
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { runMediaJobs, shortError, MIN_CLAIM_MS, IG_STALL_MAX, IG_STEP_MS, RATE_LIMIT_MAX, MAX_COPY_BYTES, type MediaDeps } from '../src/lib/server/admin-media-jobs';
import { bodyWithin, type MetaAccount } from '../src/lib/server/meta';
import * as mediaCron from '../src/app/api/cron/media-jobs/route';

const B1 = '11111111-1111-4111-8111-111111111111', B2 = '22222222-2222-4222-8222-222222222222';
const S1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const U1 = 'a0000000-0000-4000-8000-000000000001', U2 = 'a0000000-0000-4000-8000-000000000002';
let seq = 0;
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;

type Row = Record<string, any>;
type File = { type: string; bytes: Uint8Array; size?: number };
function fakeDb(tables: Record<string, Row[]>, files: Map<string, File> = new Map(), o: { claimError?: { code: string; message: string }; hang?: boolean } = {}) {
  const jobs = tables.admin_media_jobs ?? (tables.admin_media_jobs = []);
  const calls: { fn: string; args: any }[] = [];
  const reads: string[] = [];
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
    if (fn === 'admin_media_jobs_claim') {
      if (o.claimError) return { data: null, error: o.claimError };
      // as the migration: due = queued (not before not_before), not one resumed in this very run
      const j = jobs.find((x) => x.status === 'queued' && (!x.not_before || Date.parse(x.not_before) <= Date.now()) && !x.resumed);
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
      j.not_before = a.p_not_before ?? null; j.permanent = a.p_permanent === true;
      if (a.p_status === 'queued') { j.attempts = 0; j.resumed = true; }
      if (a.p_status === 'failed' && a.p_permanent) j.attempts = 3;
      return { data: true, error: null };
    }
    return { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${fn}` } };
  };
  const storage = {
    from: (bucket: string) => ({
      upload: async (path: string, body: Uint8Array, opt: { contentType?: string } = {}) => {
        files.set(`${bucket}/${path}`, { type: opt.contentType ?? '', bytes: body }); return { data: { path }, error: null };
      },
      info: async (path: string) => {
        reads.push(`info:${bucket}/${path}`);
        const f = files.get(`${bucket}/${path}`);
        return f ? { data: { name: path, size: f.size ?? f.bytes.byteLength }, error: null } : { data: null, error: { message: 'Object not found' } };
      },
      download: (path: string, _o?: unknown, p?: { signal?: AbortSignal }) => {
        reads.push(`download:${bucket}/${path}`);
        if (o.hang) return new Promise((res) => p?.signal?.addEventListener('abort', () => res({ data: null, error: { message: 'aborted' } })));
        const f = files.get(`${bucket}/${path}`);
        return Promise.resolve(f ? { data: new Blob([Buffer.from(f.bytes)], { type: f.type }), error: null } : { data: null, error: { message: 'Object not found' } });
      },
      getPublicUrl: (path: string) => ({ data: { publicUrl: `https://sb.test/storage/v1/object/public/${bucket}/${path}` } }),
    }),
  };
  return { db: { from, rpc, storage } as any, jobs, files, calls, reads };
}

const igJob = (extra: Row = {}) => ({ id: uid(), business_id: B1, kind: 'ig_posts', days: null, media_id: null, store_id: null, status: 'queued', attempts: 0, state: {}, result: {}, result_url: null, error: null, ...extra });
const copyJob = (media: string, extra: Row = {}) => ({ id: uid(), business_id: B1, kind: 'copy_to_store', days: null, media_id: media, store_id: S1, status: 'queued', attempts: 0, state: {}, result: {}, result_url: null, error: null, ...extra });
const igAcc = (id: string, business = B1, extra: Row = {}) => ({ id, user_id: U1, business_id: business, provider: 'instagram', status: 'active', ...extra });
const acc = (id: string): MetaAccount => ({ id, provider: 'instagram', externalId: `ext-${id}`, name: null, mode: 'full', token: 'SECRET', businessId: B1, status: 'active' });
const page = (p: Partial<{ added: number; already: number; failed: number; noFile: number; after: string | null; done: boolean }>) => ({
  added: Array.from({ length: p.added ?? 0 }, () => ({})), already: p.already ?? 0, failed: p.failed ?? 0, noFile: p.noFile ?? 0,
  scanned: 0, after: p.after ?? null, done: p.done ?? true,
});
/** a clock that moves only when told */
function clock(start = Date.now()) { let t = start; return { now: () => t, add: (ms: number) => { t += ms; } }; }
const members = new Set([`${U1}:${B1}`]);
const base: Partial<MediaDeps> = { log: () => {}, canUseBusiness: async (u, b) => members.has(`${u}:${b}`) };
const mediaRow = (id: string, extra: Row = {}) => ({ id, business_id: B1, user_id: U1, kind: 'image', storage_path: `${U1}/instagram-posts/ext/${id}.jpg`, ...extra });

test('ig_posts: not finished → back to the queue with the cursor and the counts; the next step goes on from there and ends done', async () => {
  const job = igJob({ days: 30 });
  const { db, jobs } = fakeDb({ social_accounts: [igAcc('acc-1'), igAcc('acc-other', B2)], admin_media_jobs: [job] });
  const c = clock();
  const seen: { user: string; account: string; after: string | null; deadline: number; since: number | null | undefined; bound?: boolean }[] = [];
  const answers = [page({ added: 3, already: 1, after: 'CUR-1', done: false }), page({ added: 2, failed: 1, noFile: 1, done: true })];
  const deps: Partial<MediaDeps> = {
    ...base, now: c.now, metaAccount: async (u, id) => acc(id),
    importPosts: async (u, a, opt) => { seen.push({ user: u, account: a.id, after: opt.after ?? null, deadline: opt.deadline, since: opt.since, bound: opt.boundFiles }); return answers.shift()!; },
  };
  const first = await runMediaJobs(db, { until: c.now() + 60_000, deps });
  assert.deepEqual(first.runs.map((r) => r.status), ['queued']);
  assert.equal(jobs[0].status, 'queued');
  assert.deepEqual(jobs[0].state, { account: 0, accountId: 'acc-1', after: 'CUR-1' });
  assert.deepEqual(jobs[0].result, { added: 3, already: 1, failed: 0, noFile: 0 }, 'the counts — no "scanned"');
  assert.equal(jobs[0].not_before, null);
  assert.equal(jobs[0].attempts, 0, 'progress: the attempts go back to 0');
  assert.equal(seen[0].user, U1, "the account's own user");
  assert.equal(seen[0].account, 'acc-1', "only this business's account");
  assert.equal(seen[0].after, null);
  assert.equal(seen[0].bound, true, 'every file bounded by the deadline');
  assert.equal(seen[0].deadline, c.now() + IG_STEP_MS, 'one step is ~40 seconds at most');
  assert.equal(seen[0].since, c.now() - 30 * 864e5, 'days → since');

  jobs[0].resumed = false; // the next minute
  const second = await runMediaJobs(db, { until: c.now() + 60_000, deps });
  assert.deepEqual(second.runs.map((r) => r.status), ['done']);
  assert.equal(seen[1].after, 'CUR-1', 'resumed from the saved cursor');
  assert.equal(jobs[0].status, 'done');
  assert.deepEqual(jobs[0].result, { added: 5, already: 1, failed: 1, noFile: 1 }, 'the counts of both steps');
  assert.equal(jobs[0].error, null);
});

test('ig_posts: the whole profile (days null) — no since; the deadline between accounts → queued at the next account', async () => {
  const job = igJob();
  const { db, jobs } = fakeDb({ social_accounts: [igAcc('acc-1'), igAcc('acc-2')], admin_media_jobs: [job] });
  const c = clock();
  const seen: (number | null | undefined)[] = [];
  const deps: Partial<MediaDeps> = {
    ...base, now: c.now, metaAccount: async (u, id) => acc(id),
    importPosts: async (u, a, opt) => { seen.push(opt.since); c.add(IG_STEP_MS); return page({ added: 1 }); },
  };
  await runMediaJobs(db, { until: c.now() + 60_000, deps });
  assert.equal(seen[0], null);
  assert.equal(jobs[0].status, 'queued');
  assert.deepEqual(jobs[0].state, { account: 1, accountId: 'acc-2', after: null });
  jobs[0].resumed = false;
  c.add(60_000);
  await runMediaJobs(db, { until: c.now() + 60_000, deps });
  assert.equal(jobs[0].status, 'done');
  assert.deepEqual(jobs[0].result, { added: 2, already: 0, failed: 0, noFile: 0 });
});

test("ig_posts: Meta's rate limit → queued with the same cursor, not before 5 / 15 / 60 minutes; the 7th time → failed for good", async () => {
  const c = clock();
  const limited: Partial<MediaDeps> = { ...base, now: c.now, metaAccount: async (u, id) => acc(id),
    importPosts: async () => { throw new Error('meta_4: Application request limit reached'); } };
  const expect: [number, number][] = [[0, 5], [1, 15], [2, 60], [5, 60]];
  for (const [before, wait] of expect) {
    const job = igJob({ state: { account: 0, accountId: 'acc-1', after: 'CUR-7', ...(before ? { rateLimits: before } : {}) }, result: { added: 6, already: 4, failed: 0, noFile: 0 } });
    const { db, jobs } = fakeDb({ social_accounts: [igAcc('acc-1')], admin_media_jobs: [job] });
    const r = await runMediaJobs(db, { until: c.now() + 60_000, deps: limited });
    assert.deepEqual(r.runs.map((x) => x.status), ['queued']);
    assert.deepEqual(jobs[0].state, { account: 0, accountId: 'acc-1', after: 'CUR-7', rateLimits: before + 1 });
    assert.deepEqual(jobs[0].result, { added: 6, already: 4, failed: 0, noFile: 0 }, 'nothing lost');
    assert.equal(Date.parse(jobs[0].not_before), c.now() + wait * 60_000, `after ${before + 1} → ${wait} minutes`);
    assert.equal(jobs[0].permanent, false);
    assert.match(jobs[0].error, new RegExp(`rate limit.*${wait} minutes`, 'i'));
  }
  const job = igJob({ state: { account: 0, accountId: 'acc-1', after: 'CUR-7', rateLimits: RATE_LIMIT_MAX } });
  const { db, jobs } = fakeDb({ social_accounts: [igAcc('acc-1')], admin_media_jobs: [job] });
  await runMediaJobs(db, { until: c.now() + 60_000, deps: limited });
  assert.equal(jobs[0].status, 'failed');
  assert.equal(jobs[0].permanent, true);
  assert.match(jobs[0].error, /kept limiting/);

  // a step without a rate limit starts the count again
  const ok = igJob({ state: { account: 0, accountId: 'acc-1', after: 'C', rateLimits: 3 } });
  const t = fakeDb({ social_accounts: [igAcc('acc-1')], admin_media_jobs: [ok] });
  await runMediaJobs(t.db, { until: c.now() + 60_000, deps: { ...limited, importPosts: async () => page({ added: 1, after: 'D', done: false }) } });
  assert.deepEqual(t.jobs[0].state, { account: 0, accountId: 'acc-1', after: 'D' });
});

test('ig_posts: no active Instagram account in this business → failed for good (a missing or other-business account does not count)', async () => {
  const job = igJob();
  const { db, jobs } = fakeDb({ social_accounts: [igAcc('acc-x', B2), igAcc('acc-y', B1, { status: 'missing' }), igAcc('acc-z', B1, { provider: 'facebook' })], admin_media_jobs: [job] });
  let called = 0;
  const r = await runMediaJobs(db, { until: Date.now() + 60_000, deps: { ...base, importPosts: async () => { called++; return page({}); } } });
  assert.deepEqual(r.runs.map((x) => x.status), ['failed']);
  assert.match(jobs[0].error, /no active Instagram account/);
  assert.equal(jobs[0].permanent, true);
  assert.equal(called, 0);
});

test('ig_posts: one account fails (not a rate limit) → its short error, the other goes on → done; every account failing → failed (retried), no token in the error', async () => {
  const job = igJob();
  const { db, jobs } = fakeDb({ social_accounts: [igAcc('acc-1'), igAcc('acc-2')], admin_media_jobs: [job] });
  await runMediaJobs(db, { until: Date.now() + 60_000, deps: {
    ...base, metaAccount: async (u, id) => { if (id === 'acc-1') throw new Error('reconnect_required: x'); return acc(id); },
    importPosts: async () => page({ added: 2 }),
  } });
  assert.equal(jobs[0].status, 'done');
  assert.deepEqual(jobs[0].result, { added: 2, already: 0, failed: 0, noFile: 0, errors: ['reconnect_required: x'] });

  const t2 = fakeDb({ social_accounts: [igAcc('acc-1')], admin_media_jobs: [igJob()] });
  await runMediaJobs(t2.db, { until: Date.now() + 60_000, deps: {
    ...base, metaAccount: async (u, id) => acc(id),
    importPosts: async () => { throw new Error('meta_100: bad https://graph.facebook.com/v1/x?access_token=EAAB1234567890 thing'); },
  } });
  assert.equal(t2.jobs[0].status, 'failed');
  assert.equal(t2.jobs[0].permanent, false, 'a retry may help');
  assert.doesNotMatch(t2.jobs[0].error, /EAAB|access_token=E|graph\.facebook/);
  assert.match(t2.jobs[0].error, /meta_100/);
  assert.doesNotMatch(shortError(new Error('x access_token=abc&y=1')), /abc/);
});

test('importPosts per-file bound (bodyWithin): a body that never ends is cut off at the time limit; a normal body is read', async () => {
  const endless = new Response(new ReadableStream({ pull: () => new Promise(() => {}) }));
  const t0 = Date.now();
  await assert.rejects(bodyWithin(endless, 50), /file_timeout/);
  assert.ok(Date.now() - t0 < 2_000);
  const buf = await bodyWithin(new Response(new Uint8Array([1, 2, 3])), 1_000);
  assert.equal(buf.byteLength, 3);
});

async function picture(w: number, h: number) {
  return new Uint8Array(await sharp({ create: { width: w, height: h, channels: 3, background: { r: 200, g: 100, b: 50 } } }).jpeg().toBuffer());
}

test('copy_to_store: the media file (assets, a storage download) → the store sizes as WebP in <business>/store/<job>/, result_url = the /800 url', async () => {
  const M = uid(), row = mediaRow(M);
  const files = new Map<string, File>([[`assets/${row.storage_path}`, { type: 'image/jpeg', bytes: await picture(2000, 1500) }]]);
  const job = copyJob(M, { label: 'before-after-1' });
  const { db, jobs, reads } = fakeDb({ media: [row], admin_media_jobs: [job] }, files);
  const r = await runMediaJobs(db, { until: Date.now() + 60_000, deps: base });
  assert.deepEqual(r.runs.map((x) => x.status), ['done']);
  assert.deepEqual(reads, [`info:assets/${row.storage_path}`, `download:assets/${row.storage_path}`], 'the size first, then the download');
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
});

test('copy_to_store: a small picture → its sizes only, result_url = the biggest (as an upload)', async () => {
  const M = uid(), row = mediaRow(M);
  const files = new Map<string, File>([[`assets/${row.storage_path}`, { type: 'image/jpeg', bytes: await picture(300, 200) }]]);
  const job = copyJob(M);
  const { db, jobs } = fakeDb({ media: [row], admin_media_jobs: [job] }, files);
  await runMediaJobs(db, { until: Date.now() + 60_000, deps: base });
  assert.equal(jobs[0].status, 'done');
  assert.match(jobs[0].result_url, new RegExp(`/store-media/${B1}/store/${job.id}/\\d+\\.webp$`));
});

test('copy_to_store: failed for good — a video, a file of another business, a path outside its owner\'s folder, an owner who cannot use the business, over 50MB; nothing downloaded', async () => {
  const ids = Array.from({ length: 8 }, uid);
  const rows = [
    mediaRow(ids[0], { kind: 'video', storage_path: `${U1}/v.mp4` }),
    mediaRow(ids[1], { business_id: B2 }),
    mediaRow(ids[2], { storage_path: `${U2}/someone-else.jpg` }),             // another user's folder
    mediaRow(ids[3], { storage_path: `${U1}/../${U2}/x.jpg` }),               // a way out
    mediaRow(ids[4], { storage_path: 'no-folder.jpg' }),                       // not <uuid>/...
    mediaRow(ids[5], { storage_path: `assets/${U1}/x.jpg` }),                 // not the pattern
    mediaRow(ids[6], { user_id: U2, storage_path: `${U2}/x.jpg` }),           // U2 cannot use B1
    mediaRow(ids[7]),                                                           // 60MB in storage
  ];
  const files = new Map<string, File>(rows.map((r) => [`assets/${r.storage_path}`, { type: 'image/jpeg', bytes: new Uint8Array([1]), size: r.id === ids[7] ? 60 * 1024 * 1024 : 1 }]));
  const { db, jobs, reads } = fakeDb({ media: rows, admin_media_jobs: ids.map((id) => copyJob(id)) }, files);
  const r = await runMediaJobs(db, { until: Date.now() + 60_000, deps: base });
  assert.equal(r.runs.length, 8);
  assert.ok(jobs.every((j) => j.status === 'failed' && j.permanent === true), JSON.stringify(jobs.map((j) => [j.status, j.permanent, j.error])));
  assert.match(jobs[0].error, /only pictures/);
  assert.match(jobs[1].error, /not found in this business/);
  for (const k of [2, 3, 4, 5]) assert.match(jobs[k].error, /owner's storage folder/);
  assert.match(jobs[6].error, /cannot use this business/);
  assert.match(jobs[7].error, /too big/);
  assert.ok(MAX_COPY_BYTES === 50 * 1024 * 1024);
  assert.deepEqual(reads.filter((x) => x.startsWith('download:')), [], 'nothing downloaded');
  assert.deepEqual(reads, [`info:assets/${rows[7].storage_path}`], 'only the size of the one with a good path and owner');
  assert.equal([...files.keys()].filter((k) => k.startsWith('store-media/')).length, 0, 'nothing written to the store');
});

test('copy_to_store: a file missing in storage, a broken picture, a download that takes too long → failed, retried (not for good)', async () => {
  const G = uid(), X = uid();
  const files = new Map<string, File>([[`assets/${U1}/instagram-posts/ext/${X}.jpg`, { type: 'image/jpeg', bytes: new Uint8Array([1, 2, 3, 4]) }]]);
  const { db, jobs } = fakeDb({ media: [mediaRow(G), mediaRow(X)], admin_media_jobs: [copyJob(G), copyJob(X)] }, files);
  await runMediaJobs(db, { until: Date.now() + 60_000, deps: base });
  assert.match(jobs[0].error, /not found in storage/);
  assert.ok(jobs[1].error);
  assert.ok(jobs.every((j) => j.status === 'failed' && !j.permanent));

  const H = uid(), row = mediaRow(H);
  const slow = fakeDb({ media: [row], admin_media_jobs: [copyJob(H)] },
    new Map([[`assets/${row.storage_path}`, { type: 'image/jpeg', bytes: await picture(100, 100) }]]), { hang: true });
  const t0 = Date.now();
  await runMediaJobs(slow.db, { until: Date.now() + 60_000, deps: { ...base, downloadMs: 50 } });
  assert.ok(Date.now() - t0 < 2_000, 'the download is cut off');
  assert.equal(slow.jobs[0].status, 'failed');
  assert.equal(slow.jobs[0].permanent, false);
  assert.match(slow.jobs[0].error, /too long/);
});

test('the budget: with less than MIN_CLAIM_MS left nothing is claimed; a job back in the queue does not stop the others', async () => {
  const M = uid(), row = mediaRow(M, { kind: 'video' });
  const { db, jobs, calls } = fakeDb({ social_accounts: [igAcc('acc-1')], media: [row], admin_media_jobs: [igJob(), copyJob(M)] });
  const c = clock();
  const r0 = await runMediaJobs(db, { until: c.now() + MIN_CLAIM_MS - 1, deps: { ...base, now: c.now } });
  assert.deepEqual(r0.runs, []);
  assert.equal(calls.length, 0, 'not even a claim');

  let deadline = 0;
  const r1 = await runMediaJobs(db, { until: c.now() + 48_000, deps: {
    ...base, now: c.now, metaAccount: async (u, id) => acc(id),
    importPosts: async (u, a, opt) => { deadline = opt.deadline; c.add(10_000); return page({ after: 'C', done: false }); },
  } });
  assert.equal(deadline, c.now() - 10_000 + 40_000, 'one step is 40 seconds at most');
  assert.deepEqual(r1.runs.map((x) => [x.kind, x.status]), [['ig_posts', 'queued'], ['copy_to_store', 'failed']], 'the copy is done in the same minute');
  assert.equal(calls.filter((x) => x.fn === 'admin_media_jobs_claim').length, 3, 'then the claim finds nothing due');
  assert.equal(jobs[0].status, 'queued');
});

test('the budget with quick jobs: claiming stops once less than MIN_CLAIM_MS is left', async () => {
  const ids = [uid(), uid(), uid()];
  const { db, jobs } = fakeDb({ media: ids.map((id) => mediaRow(id, { kind: 'video' })), admin_media_jobs: ids.map((id) => copyJob(id)) });
  let t = 0;
  const r = await runMediaJobs(db, { until: 50_000, deps: { ...base, now: () => (t += 10_000) } });
  assert.equal(r.runs.length, 1);
  assert.deepEqual(jobs.map((j) => j.status), ['failed', 'queued', 'queued']);
});

test('the migration: only its codes mean "missing" (skipped silently); any other claim error is logged and skipped', async () => {
  for (const code of ['PGRST202', 'PGRST205', '42883', '42P01']) {
    const { db, calls } = fakeDb({}, new Map(), { claimError: { code, message: 'x' } });
    assert.deepEqual(await runMediaJobs(db, { until: Date.now() + 60_000, deps: base }), { skipped: 'migration', runs: [] });
    assert.deepEqual(calls.map((x) => x.fn), ['admin_media_jobs_claim']);
  }
  const logs: string[] = [];
  const { db } = fakeDb({}, new Map(), { claimError: { code: '42501', message: 'permission denied for function admin_media_jobs_claim' } });
  assert.deepEqual(await runMediaJobs(db, { until: Date.now() + 60_000, deps: { ...base, log: (l) => logs.push(l) } }), { skipped: 'error', runs: [] });
  assert.match(logs.join('\n'), /claim failed: permission denied/);
});

test('the route /api/cron/media-jobs: CRON_SECRET; before the migration → ok, skipped', async () => {
  const { db } = fakeDb({}, new Map(), { claimError: { code: 'PGRST202', message: 'Could not find the function public.admin_media_jobs_claim' } });
  const had = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'cron-media-secret';
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
  try {
    assert.equal((await mediaCron.GET(new Request('https://app.test/api/cron/media-jobs'))).status, 403);
    assert.equal((await mediaCron.GET(new Request('https://app.test/api/cron/media-jobs', { headers: { 'x-cron-secret': 'wrong' } }))).status, 403);
    const res = await mediaCron.GET(new Request('https://app.test/api/cron/media-jobs', { headers: { authorization: 'Bearer cron-media-secret' } }));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, skipped: 'migration', runs: [] });
    assert.equal(mediaCron.maxDuration, 60);
  } finally {
    delete (globalThis as any).__DP_TEST_ADMIN_DB__;
    if (had === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = had;
  }
});

test('ig_posts: a step that ends on the same cursor with nothing new, IG_STALL_MAX times in a row → failed for good', async () => {
  const { db, jobs } = fakeDb({ social_accounts: [igAcc('acc-1')], admin_media_jobs: [igJob()] });
  const deps = { ...base, metaAccount: async (_u: string, id: string) => acc(id), importPosts: async () => page({ after: null, done: false }) };
  for (let i = 1; i < IG_STALL_MAX; i++) {
    await runMediaJobs(db, { until: Date.now() + 60_000, deps });
    assert.equal(jobs[0].status, 'queued', `step ${i}: still queued`);
    assert.equal((jobs[0].state as { stalls?: number }).stalls, i);
    jobs[0].not_before = null; jobs[0].resumed = false;
  }
  await runMediaJobs(db, { until: Date.now() + 60_000, deps });
  assert.equal(jobs[0].status, 'failed');
  assert.equal(jobs[0].permanent, true);
  assert.match(String(jobs[0].error), /no progress/);
});
