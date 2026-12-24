/**
 * 2.157.0 — security phase 4, the backups (migration 20261224009200; the database side: tests/sql/security-phase4.check.sql):
 *   - the encryption: AES-256-GCM, the header (magic, version, key id, IV) authenticated with the content, the key id, a changed
 *     byte / a wrong key never opens; scripts/backup-decrypt.mjs opens the same file
 *   - the books (backup_tables) monthly and yearly as before — plain without a key, sealed with one
 *   - the personal / medical data (backup_tables_personal) ONLY in a sealed monthly "personal" run (backup_due_personal,
 *     backup_run_finish_sealed — backup_run_finish refuses it); without a valid key never exported, and the super admin is told
 *     (missing / invalid / two keys with one id) in the daily alert
 *   - without BACKUP_ENC_KEY (or before the migration): the books as before — plain gzip, backup_run_finish, no file copies
 *   - with it: the run's file sealed, backup_run_finish_sealed with the key id; the stored files copied (small ones 4 at a time;
 *     start → download → seal → upload → finish with both sha-256s; a failure → backup_file_fail), in the time there is, resumed
 *   - the timer's deadline: 45 s; the drill skips a file too large for the time left; the closing steps are bounded
 *   - expiry: backup_file_expire before the object is removed; orphans removed
 *   - the restore drill: sha-256, opens, parses, its kind's tables exactly, row counts and a few file copies — recorded; a
 *     changed file fails it; monthly; the admin card's pending files (backup_files_pending)
 * Demo data only.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { fakeDb } from './fakedb';
import { MAGIC, backupKeys, header, isSealed, keyIdOf, open, parseKey, readHeader, seal, type BackupKey } from '../src/lib/server/backup-crypto';
import { alertBody, backupCron, bounded, CRON_DEADLINE_MS, FINALLY_MS, type BackupAlert } from '../src/lib/server/backup';
import { backupFiles, copyTimeFor, emptyFilesReport, expireFileCopies, FILE_PARALLEL, MAX_FILE_BYTES, SMALL_FILE_BYTES } from '../src/lib/server/backup-files';
import { checkFile, checkRun, drillTimeFor, restoreDrill, restoreDue } from '../src/lib/server/backup-restore';
import { drillLine, filesLine, KEY_PROBLEM_LINE } from '../src/features/admin/backup-health';

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const KEY_B64 = Buffer.alloc(32, 7).toString('base64');
const KEY: BackupKey = { id: keyIdOf(Buffer.alloc(32, 7)), key: Buffer.alloc(32, 7) };
const OTHER: BackupKey = { id: keyIdOf(Buffer.alloc(32, 9)), key: Buffer.alloc(32, 9) };
const B1 = 'b1000000-0000-4000-8000-000000000157', B2 = 'b2000000-0000-4000-8000-000000000157';

// ---- the encryption ---------------------------------------------------------------------------------------------------------
test('seal / open: AES-256-GCM round trip, the header layout, the key id; a changed byte, header or key never opens', () => {
  const plain = Buffer.from('{"demo":"תוכן לבדיקה"}');
  const iv = Buffer.alloc(12, 3);
  const file = seal(plain, KEY, iv);
  assert.deepEqual(file.subarray(0, 4), MAGIC, 'magic "DPBK"');
  assert.equal(file[4], 1, 'version 1');
  assert.equal(file[5], KEY.id.length);
  assert.equal(file.subarray(6, 6 + KEY.id.length).toString('ascii'), KEY.id);
  assert.deepEqual(file.subarray(6 + KEY.id.length, 18 + KEY.id.length), iv, 'the IV after the key id');
  assert.equal(file.length, 6 + KEY.id.length + 12 + plain.length + 16, 'header + ciphertext (same length) + a 16-byte tag');
  assert.deepEqual(header(KEY.id, iv), file.subarray(0, 18 + KEY.id.length));
  assert.ok(!file.includes(plain), 'the content is not in the file');
  assert.deepEqual(readHeader(file)?.keyId, KEY.id);
  assert.deepEqual(open(file, [OTHER, KEY]).plain, plain, 'the key the header names, among several');
  assert.equal(KEY.id, createHash('sha256').update(KEY.key).digest('hex').slice(0, 8), 'the key id: the first 8 hex of its sha-256');

  const a = seal(plain, KEY), b = seal(plain, KEY);
  assert.notDeepEqual(a, b, 'a random IV for every file');
  for (const at of [file.length - 1, 20, 6]) {   // the tag, the ciphertext, the key id (header = additional data)
    const bad = Buffer.from(file); bad[at] ^= 1;
    assert.throws(() => open(bad, [KEY]), Error, `a changed byte at ${at} does not open`);
  }
  const iv2 = Buffer.from(file); iv2[6 + KEY.id.length] ^= 1;
  assert.throws(() => open(iv2, [KEY]), 'a changed IV does not open');
  assert.throws(() => open(file, [OTHER]), /backup_key_unknown/, 'a key that is not the one named');
  assert.throws(() => open(file, [{ id: KEY.id, key: OTHER.key }]), 'the right id, the wrong key');
  assert.throws(() => open(gzipSync(plain), [KEY]), /backup_not_sealed/);
  assert.equal(isSealed(gzipSync(plain)), false);
});

test('the key from the environment: 32 bytes of base64 only; its id (or BACKUP_ENC_KEY_ID); previous keys open old files', () => {
  assert.equal(parseKey(KEY_B64)?.length, 32);
  assert.equal(parseKey(Buffer.alloc(31).toString('base64')), null, '31 bytes');
  assert.equal(parseKey(Buffer.alloc(33).toString('base64')), null, '33 bytes');
  assert.equal(parseKey('not base64 !!'), null);
  assert.deepEqual(backupKeys({}).problem, 'missing');
  assert.deepEqual(backupKeys({ BACKUP_ENC_KEY: 'short' }).problem, 'invalid');
  const k = backupKeys({ BACKUP_ENC_KEY: KEY_B64 });
  assert.equal(k.key?.id, KEY.id); assert.equal(k.problem, '');
  assert.equal(backupKeys({ BACKUP_ENC_KEY: KEY_B64, BACKUP_ENC_KEY_ID: 'dp-2026' }).key?.id, 'dp-2026');
  assert.equal(backupKeys({ BACKUP_ENC_KEY: KEY_B64, BACKUP_ENC_KEY_ID: 'bad id!' }).key?.id, KEY.id, 'an id out of the rule — the hash');
  const r = backupKeys({ BACKUP_ENC_KEY: KEY_B64, BACKUP_ENC_KEY_PREVIOUS: `${OTHER.key.toString('base64')}, old-1:${Buffer.alloc(32, 1).toString('base64')}` });
  assert.deepEqual(r.all.map((x) => x.id), [KEY.id, OTHER.id, 'old-1']);
  assert.deepEqual(open(seal(Buffer.from('x'), OTHER), r.all).plain.toString(), 'x', 'an old file opens after a rotation');
  // two different keys with one id: no key at all (a file would open with the wrong one) — the super admin is told
  const dup = backupKeys({ BACKUP_ENC_KEY: KEY_B64, BACKUP_ENC_KEY_ID: 'k1', BACKUP_ENC_KEY_PREVIOUS: `k1:${OTHER.key.toString('base64')}` });
  assert.deepEqual([dup.key, dup.all, dup.problem], [null, [], 'duplicate_id']);
  const dup2 = backupKeys({ BACKUP_ENC_KEY: KEY_B64, BACKUP_ENC_KEY_PREVIOUS: `a:${OTHER.key.toString('base64')}, a:${Buffer.alloc(32, 1).toString('base64')}` });
  assert.equal(dup2.problem, 'duplicate_id', 'two previous keys with one id');
  const same = backupKeys({ BACKUP_ENC_KEY: KEY_B64, BACKUP_ENC_KEY_PREVIOUS: KEY_B64 });
  assert.deepEqual([same.problem, same.all.length], ['', 1], 'the same key twice is the same key — once');
  assert.match(KEY_PROBLEM_LINE.duplicate_id, /מזהה/);
});

test('scripts/backup-decrypt.mjs opens the same format (key from the environment), checks the sha-256, gunzips a run', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dp-bk-'));
  const json = JSON.stringify({ format: 'dream-promotion-backup/1', tables: { documents: [{ id: 1 }] } });
  const file = seal(gzipSync(Buffer.from(json)), KEY);
  writeFileSync(path.join(dir, 'run.json.gz'), file);
  const script = path.join(__dirname, '..', 'scripts', 'backup-decrypt.mjs');
  const out = execFileSync(process.execPath, [script, path.join(dir, 'run.json.gz'), path.join(dir, 'run.json'), '--gunzip', '--sha256', sha(file)],
    { env: { ...process.env, BACKUP_ENC_KEY: KEY_B64 }, encoding: 'utf8' });
  assert.equal(readFileSync(path.join(dir, 'run.json'), 'utf8'), json);
  assert.match(out, new RegExp(`opened with key ${KEY.id}`));
  assert.ok(!out.includes(KEY_B64) && !out.includes('documents'), 'never the key or the content in what it prints');
  const fail = (args: string[], env: Record<string, string>) => {
    try { execFileSync(process.execPath, [script, ...args], { env: { ...process.env, ...env }, encoding: 'utf8', stdio: 'pipe' }); return ''; }
    catch (e: any) { return String(e.stderr); }
  };
  assert.match(fail([path.join(dir, 'run.json.gz'), path.join(dir, 'x'), '--sha256', 'a'.repeat(64)], { BACKUP_ENC_KEY: KEY_B64 }), /sha256 mismatch/);
  assert.match(fail([path.join(dir, 'run.json.gz'), path.join(dir, 'x')], { BACKUP_ENC_KEY: OTHER.key.toString('base64') }), /sealed with key/);
  assert.match(fail([path.join(dir, 'run.json.gz'), path.join(dir, 'x')], { BACKUP_ENC_KEY: '' }), /BACKUP_ENC_KEY is not set[\s\S]*read -s BACKUP_ENC_KEY/);
  assert.match(fail([path.join(dir, 'run.json.gz'), path.join(dir, 'x')], { BACKUP_ENC_KEY: KEY_B64, BACKUP_ENC_KEY_ID: 'k1', BACKUP_ENC_KEY_PREVIOUS: `k1:${OTHER.key.toString('base64')}` }), /two different keys/);
  // the key never on the command line: the script and the runbook read it with `read -s`
  const src = readFileSync(script, 'utf8'), doc = readFileSync(path.join(__dirname, '..', 'docs', 'BACKUP_RESTORE_HE.md'), 'utf8');
  for (const t of [src, doc]) {
    assert.match(t, /read -s BACKUP_ENC_KEY; export BACKUP_ENC_KEY/);
    assert.doesNotMatch(t, /BACKUP_ENC_KEY='[^']*' node/, 'never KEY=... node on the command line');
  }
  assert.match(doc, /12 חודשים, ואז נמחק/); assert.match(doc, /7 שנים/); assert.match(doc, /אף פעם לא בגיבוי השנתי/);
});

// ---- a database of the tests: runs (6900) + file copies (9200), and a Storage that never replaces a file ----------------------
type Files = Map<string, Uint8Array>;
function world(o: { migration?: boolean; failDownload?: string; sources?: { bucket: string; name: string; bytes: Uint8Array; size?: number }[] } = {}) {
  const runs: any[] = [], copies: any[] = [], checks: any[] = [], calls: string[] = [];
  const store: Files = new Map();
  const sources = (o.sources ?? []).map((s) => ({ ...s, id: randomUUID(), etag: `e-${s.name.length}` }));
  for (const s of sources) store.set(`${s.bucket}/${s.name}`, s.bytes);
  const rowsOf = (b: string, t: string) => (t === 'documents' ? [{ id: `${b}-1`, business_id: b }, { id: `${b}-2`, business_id: b }] : t === 'leads' ? [{ id: `${b}-l`, business_id: b }] : []);
  const nine = o.migration !== false;
  const BOOKS = ['documents'], PERSONAL = ['leads'];
  const fits = (kind: string, counts: Record<string, number>) => {
    const own = kind === 'personal' ? PERSONAL : BOOKS;
    if (Object.keys(counts ?? {}).some((t) => !own.includes(t))) throw Object.assign(new Error('backup_counts_scope'), { code: '22023' });
  };
  const rpc: Record<string, (a: any) => any> = {
    backup_tables: () => BOOKS,
    backup_businesses: () => [B1, B2],
    backup_run_start: (a: any) => {
      const r = runs.find((x) => x.kind === a.p_kind && x.period === a.p_period && x.business_id === a.p_business && ['running', 'ok'].includes(x.status));
      if (r) return { id: r.id, object_path: r.object_path, status: r.status, created: false };
      const id = randomUUID(); const n = { id, kind: a.p_kind, period: a.p_period, business_id: a.p_business, status: 'running', object_path: `${a.p_business}/${a.p_kind}/${a.p_period}/${id}.json.gz` };
      runs.push(n); return { id, object_path: n.object_path, status: 'running', created: true };
    },
    backup_export_after: (a: any) => ({ rows: a.p_after ? [] : rowsOf(a.p_business, a.p_table), more: false, last: null }),
    backup_run_finish: (a: any) => {
      calls.push('finish');
      const r = runs.find((x) => x.id === a.p_run);
      if (r.kind === 'personal') throw Object.assign(new Error('backup_personal_sealed_only'), { code: '22023' });
      fits(r.kind, a.p_counts);
      Object.assign(r, { status: 'ok', sha256: a.p_sha256, bytes: a.p_bytes, row_counts: a.p_counts, encrypted: null, key_id: null, finished_at: new Date().toISOString() }); return { status: 'ok' };
    },
    backup_run_fail: (a: any) => { Object.assign(runs.find((x) => x.id === a.p_run), { status: 'failed', error: a.p_error }); return { status: 'failed' }; },
    backup_expirable: () => [],
    backup_orphans: () => [],
  };
  if (nine) Object.assign(rpc, {
    backup_tables_personal: () => PERSONAL,
    backup_due_personal: () => [B1, B2].filter((b) => !runs.some((x) => x.kind === 'personal' && x.period === '2026-11' && x.business_id === b && x.status === 'ok'))
      .map((b) => ({ kind: 'personal', period: '2026-11', business_id: b, running: runs.some((x) => x.kind === 'personal' && x.business_id === b && x.status === 'running') })),
    backup_files_pending: () => ({ business_id: null, pending: 3, oldest_pending_at: '2026-12-20T10:00:00Z', stale: 1, running: 0, failed_7d: 2 }),
    backup_run_finish_sealed: (a: any) => {
      calls.push(a.p_counts?.leads !== undefined ? 'finish_sealed personal' : 'finish_sealed');
      const r = runs.find((x) => x.id === a.p_run);
      fits(r.kind, a.p_counts);
      if (!store.has(`backups/${r.object_path}`)) throw new Error('backup_file_missing');
      Object.assign(r, { status: 'ok', sha256: a.p_sha256, bytes: a.p_bytes, row_counts: a.p_counts, encrypted: true, key_id: a.p_key_id, finished_at: new Date().toISOString() });
      return { status: 'ok', encrypted: true };
    },
    backup_file_buckets: () => ['client-files', 'form101-files', 'attendance-files', 'delivered-documents', 'finance-files'],
    backup_files_due: (a: any) => sources.filter((s) => s.name.startsWith(`${a.p_business}/`) && store.has(`${s.bucket}/${s.name}`)
      && !copies.some((c) => c.source_name === s.name && c.source_id === s.id && ['running', 'ok'].includes(c.status)))
      .slice(0, a.p_limit).map((s) => ({ bucket: s.bucket, name: s.name, source_id: s.id, etag: s.etag, bytes: String(s.size ?? s.bytes.byteLength) })),
    backup_file_start: (a: any) => {
      calls.push(`start ${a.p_name}`);
      const s = sources.find((x) => x.bucket === a.p_bucket && x.name === a.p_name);
      if (!s || !store.has(`${s.bucket}/${s.name}`)) throw Object.assign(new Error('backup_file_missing'), { code: 'P0002' });
      const live = copies.find((c) => c.source_name === s.name && c.source_id === s.id && ['running', 'ok'].includes(c.status));
      if (live) return { id: live.id, object_path: live.object_path, status: live.status, created: false };
      const id = randomUUID(); const c = { id, business_id: a.p_business, source_bucket: s.bucket, source_name: s.name, source_id: s.id, status: 'running', object_path: `${a.p_business}/files/${s.bucket}/${id}.enc` };
      copies.push(c); return { id, object_path: c.object_path, status: 'running', created: true };
    },
    backup_file_finish: (a: any) => {
      const c = copies.find((x) => x.id === a.p_id);
      if (!store.has(`backups/${c.object_path}`)) throw new Error('backup_file_missing');
      Object.assign(c, { status: 'ok', sha256: a.p_sha256, bytes: a.p_bytes, key_id: a.p_key_id, source_sha256: a.p_source_sha256, finished_at: new Date().toISOString() });
      return { id: c.id, status: 'ok' };
    },
    backup_file_fail: (a: any) => { const c = copies.find((x) => x.id === a.p_id); Object.assign(c, { status: 'failed', error: a.p_error }); return { status: 'failed' }; },
    backup_files_mark_gone: () => { let n = 0; for (const c of copies) if (c.status === 'ok' && !c.gone && !store.has(`${c.source_bucket}/${c.source_name}`)) { c.gone = true; n++; } return n; },
    backup_files_expirable: () => copies.filter((c) => c.status === 'ok' && c.old).map((c) => ({ id: c.id, object_path: c.object_path })),
    backup_file_expire: (a: any) => { const c = copies.find((x) => x.id === a.p_id); if (!c.old) throw new Error('backup_retention'); calls.push(`expire ${c.id}`); c.status = 'expired'; return { changed: true }; },
    backup_file_orphans: () => copies.filter((c) => ['failed', 'expired'].includes(c.status) && store.has(`backups/${c.object_path}`)).map((c) => ({ id: c.id, object_path: c.object_path })),
    backup_restore_status: () => {
      const okd = checks.filter((c) => c.ok);
      const last = checks[checks.length - 1];
      return { last_at: last?.at ?? null, last_ok: last?.ok ?? null, last_ok_at: okd[okd.length - 1]?.at ?? null, days_since_ok: okd.length ? 0 : null, checks_365d: checks.length };
    },
    backup_restore_check_add: (a: any) => { checks.push({ run: a.p_run, ok: a.p_ok, details: a.p_details, by: a.p_by, error: a.p_error, at: new Date().toISOString() }); return { id: randomUUID() }; },
  });
  const db: any = fakeDb({ backup_runs: runs, backup_files: copies }, { rpc });
  db.storage = {
    from: (bucket: string) => ({
      upload: async (key: string, body: Uint8Array, opt: { upsert?: boolean; contentType?: string }) => {
        calls.push(`upload ${bucket}/${key} ${opt.contentType}`);
        assert.equal(opt.upsert, false, 'never replaced');
        if (store.has(`${bucket}/${key}`)) return { data: null, error: { statusCode: '409', message: 'The resource already exists' } };
        store.set(`${bucket}/${key}`, new Uint8Array(body)); return { data: { path: key }, error: null };
      },
      download: async (key: string) => {
        if (o.failDownload && key.endsWith(o.failDownload)) return { data: null, error: { statusCode: '500', message: 'down' } };
        const f = store.get(`${bucket}/${key}`);
        return f ? { data: new Blob([Buffer.from(f)]), error: null } : { data: null, error: { statusCode: '404', message: 'Object not found' } };
      },
      remove: async (keys: string[]) => { for (const k of keys) { calls.push(`remove ${bucket}/${k}`); store.delete(`${bucket}/${k}`); } return { data: keys, error: null }; },
    }),
  };
  return { db, runs, copies, checks, calls, store, sources };
}
const AT = new Date('2026-11-30T22:30:00Z');   // 1.12.2026 00:30 in Israel — November is due
const quiet = async <T,>(fn: () => Promise<T>): Promise<{ out: T; warned: string[] }> => {
  const warned: string[] = []; const w = console.warn, e = console.error;
  console.warn = (...a: unknown[]) => { warned.push(a.join(' ')); }; console.error = () => {};
  try { return { out: await fn(), warned }; } finally { console.warn = w; console.error = e; }
};

test('without BACKUP_ENC_KEY: the books only — plain gzip, backup_run_finish; the personal tables NEVER exported; the super admin told', async () => {
  const x = world({ sources: [{ bucket: 'client-files', name: `${B1}/lead/photo.jpg`, bytes: Buffer.from('jpeg') }] });
  // S-3: copies made earlier (when the key was there) — one of a purged client's file (gone now), one past its 12 months
  x.copies.push({ id: 'purged', business_id: B1, status: 'ok', source_bucket: 'client-files', source_name: `${B1}/lead/purged.jpg`, object_path: `${B1}/files/client-files/purged.enc` });
  x.copies.push({ id: 'aged', business_id: B1, status: 'ok', old: true, source_bucket: 'client-files', source_name: `${B1}/lead/aged.jpg`, object_path: `${B1}/files/client-files/aged.enc` });
  x.store.set(`backups/${B1}/files/client-files/aged.enc`, new Uint8Array([1]));
  x.store.set(`client-files/${B1}/lead/aged.jpg`, new Uint8Array([3]));
  const alerts: BackupAlert[] = [];
  const { out: r, warned } = await quiet(() => backupCron(x.db, AT, Date.now() + 30_000, { keys: null, alert: async (a) => { alerts.push(a); } }));
  assert.equal(r.ok, 2); assert.equal(r.encrypted, false);
  assert.equal(r.files?.copied, 0, 'no file copied without the key');
  // the retention needs no key: a deleted file's copy is marked (kept 12 more months), one past them expired and removed
  assert.equal(x.copies.find((c) => c.id === 'purged')!.gone, true, 'backup_files_mark_gone ran without the key');
  assert.equal(r.files?.markedGone, 1);
  assert.equal(x.copies.find((c) => c.id === 'aged')!.status, 'expired'); assert.equal(r.files?.expired, 1);
  assert.ok(!x.store.has(`backups/${B1}/files/client-files/aged.enc`), 'its object removed — on time, key or not');
  assert.deepEqual([r.personalDue, r.personalOk ?? 0, r.keyProblem], [0, 0, 'missing']);
  assert.ok(warned.some((w) => w.startsWith('[backup] no BACKUP_ENC_KEY')));
  assert.deepEqual(x.calls.filter((c) => c.startsWith('finish')), ['finish', 'finish'], 'backup_run_finish, never the sealed one');
  assert.ok(x.runs.every((q) => q.kind === 'monthly'), 'no personal run at all');
  for (const run of x.runs) assert.deepEqual(Object.keys(run.row_counts), ['documents'], 'the books only — never leads');
  // the alert: the key is missing — the personal data and the files are not backed up (once a day: the daily alert)
  assert.equal(alerts.length, 1); assert.equal(alerts[0].keyProblem, 'missing'); assert.equal(r.alerted, true);
  assert.match(alertBody(alerts[0]), /לא מוגדר[\s\S]*המידע האישי והרפואי והקבצים לא מגובים/);
  assert.ok(!x.calls.some((c) => c.startsWith('start ')), 'no file copy started');
  for (const run of x.runs) {
    const file = x.store.get(`backups/${run.object_path}`)!;
    assert.equal(isSealed(file), false);
    assert.equal(JSON.parse(gunzipSync(file).toString()).run_id, run.id, 'a plain .json.gz as before');
    assert.equal(run.sha256, sha(file));
  }
  assert.ok(x.calls.some((c) => c.endsWith('application/gzip')));
});

test('an invalid key (or two keys with one id): the same — the books plain, no personal run, and an alert (not only a log line)', async () => {
  for (const problem of ['invalid', 'duplicate_id'] as const) {
    const x = world();
    const alerts: BackupAlert[] = [];
    const { out: r } = await quiet(() => backupCron(x.db, AT, Date.now() + 30_000, { keys: { key: null, all: [], problem }, alert: async (a) => { alerts.push(a); } }));
    assert.equal(r.ok, 2, problem); assert.equal(r.keyProblem, problem);
    assert.ok(x.runs.every((q) => q.kind !== 'personal'), `${problem}: never the personal tables`);
    assert.deepEqual(alerts.map((a) => a.keyProblem), [problem]);
    assert.match(alertBody(alerts[0]), /המידע האישי והרפואי והקבצים לא מגובים/);
  }
  // from the environment: a key of 31 bytes is "invalid", and it alerts
  const x = world(); const alerts: BackupAlert[] = [];
  const old = process.env.BACKUP_ENC_KEY; process.env.BACKUP_ENC_KEY = Buffer.alloc(31, 1).toString('base64');
  try { await quiet(() => backupCron(x.db, AT, Date.now() + 30_000, { alert: async (a) => { alerts.push(a); } })); }
  finally { if (old === undefined) delete process.env.BACKUP_ENC_KEY; else process.env.BACKUP_ENC_KEY = old; }
  assert.equal(alerts[0]?.keyProblem, 'invalid');
  // a valid key: no key alert (nothing else wrong — no alert at all)
  const y = world(); const none: BackupAlert[] = [];
  await quiet(() => backupCron(y.db, AT, Date.now() + 30_000, { keys: { key: KEY, all: [KEY] }, alert: async (a) => { none.push(a); } }));
  assert.deepEqual(none, []);
  // before migration 9200 there is no personal backup to miss: no key alert (the old timer as it was)
  const z = world({ migration: false }); const pre: BackupAlert[] = [];
  await quiet(() => backupCron(z.db, AT, Date.now() + 30_000, { keys: null, alert: async (a) => { pre.push(a); } }));
  assert.deepEqual(pre, []);
});

test('a key, but migration 9200 is not there: still the plain backup (never a sealed file nobody records)', async () => {
  const x = world({ migration: false });
  const { out: r, warned } = await quiet(() => backupCron(x.db, AT, Date.now() + 30_000, { keys: { key: KEY, all: [KEY] } }));
  assert.equal(r.ok, 2); assert.equal(r.encrypted, false);
  assert.ok(warned.some((w) => /migration 20261224009200 is not/.test(w)));
  assert.ok(x.runs.every((q) => !isSealed(x.store.get(`backups/${q.object_path}`)!)));
});

test('with the key: the run sealed + backup_run_finish_sealed (key id); every stored file copied, sealed, both sha-256s recorded', async () => {
  const photo = Buffer.from('jpeg of a demo client'), pdf = Buffer.from('%PDF demo declaration');
  const x = world({ sources: [
    { bucket: 'client-files', name: `${B1}/lead-1/photo.jpg`, bytes: photo },
    { bucket: 'form101-files', name: `${B1}/emp-1/req/f.pdf`, bytes: pdf },
    { bucket: 'client-files', name: `${B2}/lead-2/decl.pdf`, bytes: Buffer.from('b2 file') },
    { bucket: 'finance-files', name: `${B2}/huge.pdf`, bytes: Buffer.from('x'), size: MAX_FILE_BYTES + 1 },
  ] });
  const { out: r } = await quiet(() => backupCron(x.db, AT, Date.now() + 30_000, { keys: { key: KEY, all: [KEY] } }));
  assert.equal(r.ok, 4, 'the books of 2 businesses + their personal runs'); assert.equal(r.encrypted, true);
  assert.deepEqual([r.personalDue, r.personalOk, r.keyProblem], [2, 2, '']);
  assert.deepEqual(x.calls.filter((c) => c.startsWith('finish')).sort(), ['finish_sealed', 'finish_sealed', 'finish_sealed personal', 'finish_sealed personal']);
  assert.ok(!x.calls.includes('finish'), 'never backup_run_finish with the key (it refuses a personal run)');
  for (const run of x.runs) {
    const file = x.store.get(`backups/${run.object_path}`)!;
    assert.equal(run.key_id, KEY.id); assert.equal(run.sha256, sha(file), 'the sha-256 of the sealed file');
    const j = JSON.parse(gunzipSync(open(file, [KEY]).plain).toString());
    assert.equal(j.run_id, run.id);
    if (run.kind === 'personal') {
      assert.equal(run.period, '2026-11', 'monthly only');
      assert.deepEqual(run.row_counts, { leads: 1 }); assert.deepEqual(Object.keys(j.tables), ['leads'], 'the personal tables only');
    } else {
      assert.deepEqual(run.row_counts, { documents: 2 }); assert.deepEqual(Object.keys(j.tables), ['documents'], 'the books only');
    }
  }
  assert.ok(!x.runs.some((q) => q.kind === 'yearly' && q.row_counts?.leads !== undefined), 'never a personal table in a yearly run');
  assert.equal(r.files?.copied, 3); assert.equal(r.files?.tooLarge, 1, 'a file over the cap is counted, never started');
  assert.ok(!x.calls.some((c) => c.includes('huge.pdf')));
  for (const c of x.copies) {
    assert.equal(c.status, 'ok');
    const obj = x.store.get(`backups/${c.object_path}`)!;
    assert.match(c.object_path, new RegExp(`^${c.business_id}/files/${c.source_bucket}/[0-9a-f-]{36}\\.enc$`), 'the database\'s path');
    assert.equal(c.sha256, sha(obj)); assert.equal(c.key_id, KEY.id);
    const plain = open(obj, [KEY]).plain;
    assert.equal(c.source_sha256, sha(plain));
    assert.deepEqual(plain, Buffer.from(x.store.get(`${c.source_bucket}/${c.source_name}`)!), 'the file itself, opened');
    assert.ok(!Buffer.from(obj).includes(plain), 'never in the clear');
  }
  const again = await quiet(() => backupCron(x.db, AT, Date.now() + 30_000, { keys: { key: KEY, all: [KEY] } }));
  assert.equal(again.out.files?.copied, 0, 'nothing copied twice');
  assert.equal(x.calls.filter((c) => c.startsWith('upload backups/') && c.includes('/files/')).length, 3);
});

test('the file loop: a failure is backup_file_fail (a code, never a name), the time budget stops it, the next run goes on', async () => {
  const names = Array.from({ length: 6 }, (_, i) => `${B1}/lead/secret-name-${i}.jpg`);
  const x = world({ failDownload: 'secret-name-0.jpg', sources: names.map((name) => ({ bucket: 'client-files', name, bytes: Buffer.from(name) })) });
  // the clock: each call moves it on; the deadline after a few files
  let t = 0; const clock = () => t++;
  // (a copy is reckoned at copyTimeFor — 1.5 s and more; the deadline here leaves room for a few)
  const r1 = await quiet(() => backupFiles(x.db, [B1], KEY, copyTimeFor(0) + 6, clock, emptyFilesReport(), { parallel: 1 }));
  assert.equal(r1.out.outOfTime, true);
  assert.ok(r1.out.copied >= 1 && r1.out.copied < 5, `stopped part way (${r1.out.copied})`);
  const failed = x.copies.find((c) => c.status === 'failed')!;
  assert.match(failed.error, /^download: /); assert.ok(!failed.error.includes('secret'), 'no file name in the error');
  const r2 = await quiet(() => backupFiles(x.db, [B1], KEY, 1e15, () => 0));
  assert.equal(x.copies.filter((c) => c.status === 'ok').length, 5, 'the rest the next run');
  assert.equal(r2.out.failed, 1, 'the failed one is tried again once in a run (and fails again), never in a loop');
  assert.equal(x.calls.filter((c) => c === `start ${names[0]}`).length, 2);
});

test('small files are copied 4 at a time (never more), a large one alone; the clock is read before each batch', async () => {
  const BIG = 6 * 1024 * 1024;
  const sources = [
    ...Array.from({ length: 9 }, (_, i) => ({ bucket: 'client-files', name: `${B1}/lead/p-${i}.jpg`, bytes: Buffer.from(`p${i}`) })),
    { bucket: 'client-files', name: `${B1}/lead/scan.pdf`, bytes: Buffer.from('big scan'), size: BIG },
  ];
  const x = world({ sources });
  let now = 0, max = 0, bigWith = -1;
  const from = x.db.storage.from;
  x.db.storage.from = (bucket: string) => {
    const b = from(bucket);
    return { ...b, download: async (key: string) => {
      now++; max = Math.max(max, now);
      if (key.endsWith('scan.pdf')) bigWith = now;
      await new Promise((r) => setTimeout(r, 5));
      try { return await b.download(key); } finally { now--; }
    } };
  };
  const reads: number[] = [];
  const r = await quiet(() => backupFiles(x.db, [B1], KEY, 1e15, () => { reads.push(1); return 0; }));
  assert.equal(FILE_PARALLEL, 4);
  assert.equal(r.out.copied, 10);
  assert.equal(max, 4, 'four small files at once, never more');
  assert.equal(bigWith, 1, 'a large file alone');
  assert.ok(reads.length >= 4, 'the clock before each batch (9 small in 3 batches + the large one)');
  // out of time between batches: the batch that started finishes, no new one starts
  const y = world({ sources: sources.slice(0, 9) });
  let t = 0;
  const r2 = await quiet(() => backupFiles(y.db, [B1], KEY, copyTimeFor(2) + 2, () => t++));
  assert.equal(r2.out.outOfTime, true); assert.equal(r2.out.copied, 4, 'one batch of four, then the deadline');
});

test('file copies expire only through backup_file_expire, then the object; orphans (failed / expired) are removed', async () => {
  const x = world({ sources: [{ bucket: 'client-files', name: `${B1}/lead/a.jpg`, bytes: Buffer.from('a') }] });
  await quiet(() => backupFiles(x.db, [B1], KEY, 1e15, () => 0));
  const c = x.copies[0];
  x.copies.push({ id: 'young', business_id: B1, status: 'ok', object_path: `${B1}/files/client-files/young.enc` });
  x.store.set(`backups/${B1}/files/client-files/young.enc`, new Uint8Array([1]));
  x.copies.push({ id: 'dead', business_id: B1, status: 'failed', object_path: `${B1}/files/client-files/dead.enc` });
  x.store.set(`backups/${B1}/files/client-files/dead.enc`, new Uint8Array([2]));
  c.old = true;
  const r = await expireFileCopies(x.db, 1e15, () => 0, emptyFilesReport());
  assert.equal(r.expired, 1); assert.equal(c.status, 'expired');
  const i = x.calls.indexOf(`expire ${c.id}`), j = x.calls.indexOf(`remove backups/${c.object_path}`);
  assert.ok(i >= 0 && j > i, 'the database first, then the object');
  assert.ok(x.store.has(`backups/${B1}/files/client-files/young.enc`), 'a copy that must stay — untouched');
  assert.ok(!x.store.has(`backups/${B1}/files/client-files/dead.enc`), 'a failed copy\'s object removed');
  assert.equal(r.orphansRemoved, 1, 'the failed one (the expired one\'s object went with it)');
});

test('the restore drill: the latest ok run of each business + file copies — sha-256, opens, parses, counts; recorded; a change fails it', async () => {
  const x = world({ sources: [{ bucket: 'client-files', name: `${B1}/lead/a.jpg`, bytes: Buffer.from('a') }, { bucket: 'client-files', name: `${B1}/lead/b.jpg`, bytes: Buffer.from('b') }] });
  await quiet(() => backupCron(x.db, AT, Date.now() + 30_000, { keys: { key: KEY, all: [KEY] } }));
  x.checks.length = 0;
  const d = await restoreDrill(x.db, { keys: [KEY], by: 'super-1', files: 2 });
  assert.equal(d.checked, 4, 'the books and the personal run of each business'); assert.equal(d.ok, 4); assert.equal(d.failed, 0);
  assert.equal(x.checks.length, 4);
  const runOf = (c: any) => x.runs.find((q) => q.id === c.run)!;
  const b1 = x.checks.filter((c) => runOf(c).business_id === B1);
  const books1 = b1.find((c) => runOf(c).kind === 'monthly'), pers1 = b1.find((c) => runOf(c).kind === 'personal');
  assert.deepEqual([books1.ok, books1.by, books1.details.sha256_ok, books1.details.counts_ok, books1.details.scope_ok, books1.details.rows], [true, 'super-1', true, true, true, 2]);
  assert.deepEqual([pers1.ok, pers1.details.scope_ok, pers1.details.rows, pers1.details.kind], [true, true, 1, 'personal']);
  assert.equal(b1.reduce((n, c) => n + c.details.files_checked, 0), 2, 'the file copies once per business');
  assert.equal(b1.reduce((n, c) => n + c.details.files_ok, 0), 2);
  assert.ok(!JSON.stringify(x.checks).includes('a.jpg') && !JSON.stringify(x.checks).includes(`${B1}-1`), 'counts and hashes only — no names, no rows');

  // a changed byte: the sha-256 no longer matches; changed counts: counts_mismatch; a changed file copy: file_copy_mismatch
  const run1 = x.runs.find((q) => q.business_id === B1 && q.kind === 'monthly')!, run2 = x.runs.find((q) => q.business_id === B2 && q.kind === 'monthly')!;
  const f = Buffer.from(x.store.get(`backups/${run1.object_path}`)!); f[f.length - 1] ^= 1; x.store.set(`backups/${run1.object_path}`, f);
  run2.row_counts = { ...run2.row_counts, documents: 3 };
  const d2 = await restoreDrill(x.db, { keys: [KEY], files: 2 });
  assert.equal(d2.failed, 2);
  assert.deepEqual(d2.runs.map((q) => q.error).sort(), ['', '', 'counts_mismatch', 'sha256_mismatch'], 'the personal runs still fine');
  run1.sha256 = sha(f);   // recorded as it is now: it is then the tag that refuses it
  assert.equal((await restoreDrill(x.db, { keys: [KEY], files: 0 })).runs.find((q) => q.run === run1.id)?.error, 'decrypt_failed');
  assert.equal((await restoreDrill(x.db, { keys: [OTHER], files: 0 })).runs.find((q) => q.run === run2.id)?.error, 'key_unknown');
  run2.row_counts = { documents: 2 };
  const copy = x.copies[0]; const obj = Buffer.from(x.store.get(`backups/${copy.object_path}`)!); obj[obj.length - 2] ^= 1; x.store.set(`backups/${copy.object_path}`, obj);
  copy.sha256 = sha(obj);
  run1.sha256 = sha(seal(Buffer.from('x'), KEY));   // run1 stays broken; check B2 is still fine and B1's files are not reached
  const d3 = await restoreDrill(x.db, { keys: [KEY], files: 2 });
  assert.equal(d3.runs.find((q) => q.run === run2.id)?.ok, true);
  // before the migration: nothing
  assert.equal((await restoreDrill(fakeDb({}) as any, { keys: [KEY] })).ready, false);
});

test('a file copy that was changed fails the drill of its business (file_copy_mismatch)', async () => {
  const x = world({ sources: [{ bucket: 'client-files', name: `${B1}/lead/a.jpg`, bytes: Buffer.from('a') }] });
  await quiet(() => backupCron(x.db, AT, Date.now() + 30_000, { keys: { key: KEY, all: [KEY] } }));
  const copy = x.copies[0];
  const forged = seal(Buffer.from('not the file'), KEY); x.store.set(`backups/${copy.object_path}`, forged); copy.sha256 = sha(forged);
  const d = await restoreDrill(x.db, { keys: [KEY], files: 3 });
  const b1 = d.runs.find((q) => q.business === B1)!;
  assert.deepEqual([b1.ok, b1.error, b1.files], [false, 'file_copy_mismatch', { checked: 1, ok: 0 }]);
});

test('the drill runs from the timer once a month (and at most once a day while none passed); the screen\'s words', async () => {
  const now = Date.parse('2026-12-24T10:00:00Z');
  assert.equal(restoreDue({ days_since_ok: null, last_at: null }, now), true, 'never — due');
  assert.equal(restoreDue({ days_since_ok: 29, last_at: '2026-11-25T10:00:00Z' }, now), false);
  assert.equal(restoreDue({ days_since_ok: 30, last_at: '2026-11-24T10:00:00Z' }, now), true);
  assert.equal(restoreDue({ days_since_ok: null, last_at: '2026-12-24T01:00:00Z' }, now), false, 'a failed drill this morning — not again today');
  assert.equal(restoreDue(null, now), false);
  const x = world();
  const first = await quiet(() => backupCron(x.db, AT, Date.now() + 30_000, { keys: { key: KEY, all: [KEY] } }));
  assert.deepEqual(first.out.drill, { checked: 4, ok: 4, failed: 0, outOfTime: false }, 'never drilled: the runs just made are checked');
  assert.equal(x.checks.length, 4);
  const second = await quiet(() => backupCron(x.db, new Date('2026-12-01T22:30:00Z'), Date.now() + 30_000, { keys: { key: KEY, all: [KEY] } }));
  assert.equal(second.out.drill, undefined, 'one passed — not again this month');
  assert.equal(x.checks.length, 4);
  const none = await quiet(() => backupCron(world().db, AT, Date.now() + 30_000, { keys: null }));
  assert.equal(none.out.drill, undefined, 'without the key — no drill from the timer');

  assert.equal(drillLine(null).tone, 'warn');
  assert.match(drillLine({ last_at: '2026-12-03T10:00:00Z', last_ok: true, last_ok_at: '2026-12-03T10:00:00Z', days_since_ok: 21 }).text, /לפני 21 ימים/);
  assert.equal(drillLine({ last_at: '2026-12-03T10:00:00Z', last_ok: true, last_ok_at: '2026-12-03T10:00:00Z', days_since_ok: 21 }).tone, 'ok');
  assert.equal(drillLine({ last_at: '2026-11-03T10:00:00Z', last_ok: true, last_ok_at: '2026-11-03T10:00:00Z', days_since_ok: 51 }).tone, 'warn');
  assert.match(drillLine({ last_at: '2026-12-20T10:00:00Z', last_ok: false, last_ok_at: '2026-12-03T10:00:00Z', days_since_ok: 21 }).text, /נכשלה/);
});

test('the drill per kind: a books run is checked against backup_tables(), a personal one against backup_tables_personal()', async () => {
  const x = world();
  await quiet(() => backupCron(x.db, AT, Date.now() + 30_000, { keys: { key: KEY, all: [KEY] } }));
  const books = x.runs.find((q) => q.kind === 'monthly' && q.business_id === B1)!, pers = x.runs.find((q) => q.kind === 'personal' && q.business_id === B1)!;
  const BOOKS = ['documents'], PERSONAL = ['leads'];
  assert.equal((await checkRun(x.db, books, [KEY], { tables: BOOKS })).ok, true);
  assert.equal((await checkRun(x.db, pers, [KEY], { tables: PERSONAL })).ok, true);
  // a books file that holds a personal table (or the other way): wrong_scope — never "ok"
  const w1 = await checkRun(x.db, books, [KEY], { tables: PERSONAL });
  assert.deepEqual([w1.ok, w1.error], [false, 'wrong_scope']);
  const w2 = await checkRun(x.db, pers, [KEY], { tables: BOOKS });
  assert.deepEqual([w2.ok, w2.error], [false, 'wrong_scope']);
  // a table of its kind missing from the file
  const m = await checkRun(x.db, books, [KEY], { tables: ['documents', 'payments'] });
  assert.deepEqual([m.ok, m.error, m.details.tables_missing], [false, 'tables_missing', 1]);
  // a personal run that is not sealed — refused (personal data is never kept in the clear)
  const plain = gzipSync(Buffer.from(JSON.stringify({ run_id: pers.id, business_id: B1, tables: { leads: [{}] } })));
  x.store.set(`backups/${pers.object_path}`, plain);
  const ns = await checkRun(x.db, { ...pers, sha256: sha(plain), encrypted: null }, [KEY], { tables: PERSONAL });
  assert.equal(ns.error, 'not_sealed');
});

test('the deadline inside the drill: a file too large for the time left is skipped (not recorded); the clock between steps', async () => {
  const x = world();
  await quiet(() => backupCron(x.db, AT, Date.now() + 30_000, { keys: { key: KEY, all: [KEY] } }));
  x.checks.length = 0;
  const run = x.runs.find((q) => q.kind === 'monthly' && q.business_id === B1)!;
  assert.ok(drillTimeFor(50 * 1024 * 1024) > 10_000, 'a 50 MB file needs more than 10 s');
  const late = await checkRun(x.db, { ...run, bytes: 50 * 1024 * 1024 }, [KEY], { tables: ['documents'], deadline: 5_000, clock: () => 0 });
  assert.deepEqual([late.ok, late.error, late.outOfTime], [false, 'out_of_time', true]);
  // the clock moves past the deadline after the download: stopped there
  let t = 0;
  const mid = await checkRun(x.db, run, [KEY], { tables: ['documents'], deadline: 1_200, clock: () => (t++ ? 5_000 : 0) });
  assert.equal(mid.error, 'out_of_time');
  // in the drill: all four runs "too large" for the time left — none recorded, all skipped
  for (const q of x.runs) q.bytes = 50 * 1024 * 1024;
  const d = await restoreDrill(x.db, { keys: [KEY], deadline: 5_000, clock: () => 0 });
  assert.deepEqual([d.checked, d.skipped, d.outOfTime, x.checks.length], [0, 4, true, 0]);
});

test('I-2: a file is started only when the time left exceeds what it is reckoned to take; the drill\'s file check likewise', async () => {
  const BIG = 20 * 1024 * 1024;
  assert.ok(copyTimeFor(BIG) > 8_000 && copyTimeFor(BIG) < 12_000, `a 20 MB copy is reckoned ~10 s (${copyTimeFor(BIG)})`);
  assert.ok(copyTimeFor(1024) < 2_000);
  const sources = [{ bucket: 'client-files', name: `${B1}/lead/scan.pdf`, bytes: Buffer.from('big scan'), size: BIG }];
  // 5 s left: the large file is not started (no backup_file_start, no download) — out of time, the next run takes it
  const x = world({ sources });
  const r = await quiet(() => backupFiles(x.db, [B1], KEY, 5_000, () => 0));
  assert.deepEqual([r.out.copied, r.out.outOfTime], [0, true]);
  assert.ok(!x.calls.some((c) => c.startsWith('start ')), 'never started in the last seconds');
  // 20 s left: it is copied
  const r2 = await quiet(() => backupFiles(x.db, [B1], KEY, 20_000, () => 0));
  assert.deepEqual([r2.out.copied, r2.out.outOfTime], [1, false]);
  // small files are reckoned by the largest of the batch
  assert.ok(copyTimeFor(SMALL_FILE_BYTES) < 4_000, 'a batch of small files fits in a few seconds');

  // the drill: a file copy too large for the time left — not downloaded, 'out_of_time' (not a failure)
  const y = world({ sources: [{ bucket: 'client-files', name: `${B1}/lead/a.jpg`, bytes: Buffer.from('a') }] });
  await quiet(() => backupFiles(y.db, [B1], KEY, 1e15, () => 0));
  const copy = y.copies[0];
  let downloads = 0;
  const from = y.db.storage.from;
  y.db.storage.from = (b: string) => { const s2 = from(b); return { ...s2, download: async (k: string) => { downloads++; return s2.download(k); } }; };
  assert.equal(await checkFile(y.db, { ...copy, bytes: 50 * 1024 * 1024 }, [KEY], { deadline: 5_000, clock: () => 0 }), 'out_of_time');
  assert.equal(downloads, 0);
  assert.equal(await checkFile(y.db, copy, [KEY], { deadline: 5_000, clock: () => 0 }), true, 'a small one fits and is checked');
  assert.equal(downloads, 1);
});

test('I-2: the whole files phase is bounded — a copy that hangs never holds the timer past its deadline', async () => {
  const x = world({ sources: [{ bucket: 'client-files', name: `${B1}/lead/a.jpg`, bytes: Buffer.from('a') }] });
  const rpc = x.db.rpc.bind(x.db);
  let started = 0;
  x.db.rpc = (fn: string, a?: any) => (fn === 'backup_file_start' ? (started++, new Promise(() => {})) : rpc(fn, a));   // hangs for ever
  const began = Date.now();
  const { out: r } = await quiet(() => backupCron(x.db, AT, Date.now() + 4_000, { keys: { key: KEY, all: [KEY] }, finallyMs: 200, alert: async () => {} }));
  const took = Date.now() - began;
  assert.equal(started, 1, 'the copy did start (and hang)');
  assert.ok(took < 7_000, `returned in ${took} ms`);
  assert.equal(r.outOfTime, true);
});

test('the timer\'s budget: 45 s of its 60; each closing step is bounded (a hanging alert never holds the function)', async () => {
  assert.equal(CRON_DEADLINE_MS, 45_000);
  assert.ok(CRON_DEADLINE_MS + 2 * FINALLY_MS < 60_000, 'the closing steps fit in the function\'s 60 s');
  const route = readFileSync(path.join(__dirname, '..', 'src/app/api/cron/backup/route.ts'), 'utf8');
  assert.match(route, /maxDuration = 60/); assert.match(route, /CRON_DEADLINE_MS/);
  assert.equal(await bounded(20, () => new Promise(() => {})), 'timeout');
  assert.equal(await bounded(1_000, async () => 7), 7);
  const x = world();
  const t0 = Date.now();
  const { out: r } = await quiet(() => backupCron(x.db, AT, Date.now() + 30_000, { keys: null, finallyMs: 50, alert: () => new Promise(() => {}) }));
  assert.ok(Date.now() - t0 < 2_000, 'the hanging alert was cut off');
  assert.equal(r.outOfTime, true, 'and it says so');
});

test('the admin card: the files still waiting (backup_files_pending) — pending / stale / failed in 7 days', async () => {
  assert.equal(filesLine(null), null);
  const l = filesLine({ pending: 3, stale: 1, running: 0, failed7d: 2, oldestPendingAt: '2026-12-20T10:00:00Z' })!;
  assert.match(l.text, /3/); assert.match(l.text, /2/); assert.equal(l.tone, 'warn');
  assert.equal(filesLine({ pending: 0, stale: 0, running: 0, failed7d: 0, oldestPendingAt: null })!.tone, 'ok');
  const x = world();
  const { data } = await x.db.rpc('backup_files_pending', {});
  assert.deepEqual([data.pending, data.stale, data.failed_7d], [3, 1, 2]);
  const route = readFileSync(path.join(__dirname, '..', 'src/app/api/admin/backup-restore/route.ts'), 'utf8');
  assert.match(route, /backup_files_pending/);
  assert.match(route, /fnMissing\(st\.error, 'backup_restore_status'\)/, 'only "missing" is "before the migration" — any other error is an error');
  assert.match(readFileSync(path.join(__dirname, '..', 'src/features/admin/BackupHealth.tsx'), 'utf8'), /data-testid="backup-files-line"/);
});

test('the drill route is the super admin\'s only, and asks for a confirmation', async () => {
  const src = readFileSync(path.join(__dirname, '..', 'src/app/api/admin/backup-restore/route.ts'), 'utf8');
  assert.match(src, /superAdminOnly\(req\)/);
  assert.match(src, /confirm !== true/);
  assert.match(readFileSync(path.join(__dirname, '..', 'src/app/(app)/admin/page.tsx'), 'utf8'), /tab === 'health' && superAdmin && <BackupHealth \/>/);
  assert.match(readFileSync(path.join(__dirname, '..', 'src/features/admin/BackupHealth.tsx'), 'utf8'), /בדיקת שחזור/);
});
