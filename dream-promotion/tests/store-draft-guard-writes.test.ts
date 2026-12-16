/**
 * 2.133.0 QA — the stale-draft bug is gone, proved on the real writes (saveDraftGuarded / publishGuarded / applyKitGuarded
 * in data.ts) against a fake PostgREST server (supabase-js is the real one, only the network end is faked):
 *  - a draft changed elsewhere after the screen loaded is not overwritten by save, by publish, or by the autosave (= save again);
 *  - a draft that appeared / disappeared, or a site version that changed while the screen had no draft, is a conflict too;
 *  - the normal flow (save, save again, publish) goes through, with the base moving forward each time.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

type Row = { id: string; store_id: string; version: number; status: string; template: string; settings: any; note: string; created_at: string; published_at: string | null };
let rows: Row[] = [];
let writes: string[] = [];
let server: http.Server;
let G: typeof import('../src/features/store/data');
let D: typeof import('../src/features/store/draft-guard');
const S = 'store-1';
const row = (id: string, status: string, settings: any, version = 1): Row => ({ id, store_id: S, version, status, template: 'kit', settings, note: '', created_at: '2026-01-01T00:00:00Z', published_at: status === 'published' ? '2026-01-01T00:00:00Z' : null });

before(async () => {
  server = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c)); req.on('end', () => {
      const u = new URL(req.url!, 'http://x'); const send = (code: number, v: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
      if (u.pathname.endsWith('/rpc/store_publish_theme')) {
        const id = JSON.parse(body).p_version; writes.push(`publish:${id}`);
        for (const r of rows) if (r.status === 'published') r.status = 'archived';
        const t = rows.find((r) => r.id === id); if (t) t.status = 'published';
        return send(200, null);
      }
      if (!u.pathname.endsWith('/store_theme_versions')) return send(404, {});
      const single = String(req.headers.accept).includes('vnd.pgrst.object');
      if (req.method === 'GET') {
        const st = u.searchParams.get('status') ?? ''; const list = st.startsWith('in.') ? st.slice(4, -1).split(',') : [];
        return send(200, rows.filter((r) => !list.length || list.includes(r.status)));
      }
      if (req.method === 'PATCH') {
        const id = (u.searchParams.get('id') ?? '').replace('eq.', ''); const r = rows.find((x) => x.id === id)!; writes.push(`update:${id}`);
        Object.assign(r, JSON.parse(body)); return send(200, single ? r : [r]);
      }
      if (req.method === 'POST') {
        const r = { ...row('new-' + (rows.length + 1), 'draft', {}, rows.length + 1), ...JSON.parse(body) }; rows.push(r); writes.push(`insert:${r.id}`);
        return send(201, single ? r : [r]);
      }
      send(405, {});
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-test-key';
  G = await import('../src/features/store/data');
  D = await import('../src/features/store/draft-guard');
});
after(() => { server.close(); });

const loaded = () => D.baseOf(rows.filter((r) => r.status === 'draft' || r.status === 'published'));
const reset = (r: Row[]) => { rows = r; writes = []; };

test('save: a draft changed elsewhere after the screen loaded is NOT overwritten (the bug)', async () => {
  reset([row('p', 'published', { a: 1 }), row('d', 'draft', { colors: { primary: '#111' } }, 2)]);
  const base = loaded();
  rows[1].settings = { colors: { primary: '#999' }, elsewhere: true }; // another tab / script
  const r = await G.saveDraftGuarded(S, 'kit', { colors: { primary: '#222' } }, base);
  assert.equal(r.ok, false); assert.equal((r as any).conflict, true); assert.equal((r as any).error, D.DRAFT_CONFLICT_HE);
  assert.deepEqual(writes, [], 'nothing written');
  assert.deepEqual(rows[1].settings, { colors: { primary: '#999' }, elsewhere: true });
});

test('autosave (a second save from the same stale screen) is also refused, every time', async () => {
  reset([row('d', 'draft', { x: 1 })]);
  const base = loaded(); rows[0].settings = { x: 2 };
  for (let i = 0; i < 3; i++) assert.equal((await G.saveDraftGuarded(S, 'kit', { x: 3 }, base)).ok, false);
  assert.deepEqual(writes, []); assert.deepEqual(rows[0].settings, { x: 2 });
});

test('publish: a draft changed elsewhere is not published', async () => {
  reset([row('p', 'published', { a: 1 }), row('d', 'draft', { x: 1 }, 2)]);
  const base = loaded(); rows[1].settings = { x: 'other' };
  const r = await G.publishGuarded(S, 'd', base);
  assert.equal(r.ok, false); assert.equal((r as any).conflict, true);
  assert.deepEqual(writes, []); assert.equal(rows[0].status, 'published'); assert.equal(rows[1].status, 'draft');
});

test('a draft that appeared (screen had none) or vanished is a conflict; so is a new site version while there is no draft', async () => {
  reset([row('p', 'published', { a: 1 })]);
  let base = loaded(); rows.push(row('d', 'draft', { y: 1 }, 2));
  assert.equal((await G.saveDraftGuarded(S, 'kit', { z: 1 }, base)).ok, false, 'a draft appeared: no second draft inserted');
  reset([row('p', 'published', { a: 1 }), row('d', 'draft', { y: 1 }, 2)]);
  base = loaded(); rows.splice(1, 1);
  assert.equal((await G.saveDraftGuarded(S, 'kit', { z: 1 }, base)).ok, false, 'the draft was gone');
  reset([row('p', 'published', { a: 1 })]);
  base = loaded(); rows[0].status = 'archived'; rows.push(row('p2', 'published', { a: 2 }, 2));
  assert.equal((await G.saveDraftGuarded(S, 'kit', { z: 1 }, base)).ok, false, 'site version changed');
  assert.deepEqual(writes, []);
});

test('applyKitGuarded: a stale base stops before any write', async () => {
  reset([row('d', 'draft', { x: 1 })]);
  const base = loaded(); rows[0].settings = { x: 2 };
  const r = await G.applyKitGuarded(S, {} as any, {} as any, base);
  assert.equal(r.ok, false); assert.equal((r as any).conflict, true); assert.deepEqual(writes, []);
});

test('normal flow: save (update), autosave again, then publish — all go through, the base follows', async () => {
  reset([row('p', 'published', { a: 1 }), row('d', 'draft', { x: 1 }, 2)]);
  let base = loaded();
  const s1 = await G.saveDraftGuarded(S, 'kit', { x: 2 }, base); assert.ok(s1.ok); base = (s1 as any).base;
  const s2 = await G.saveDraftGuarded(S, 'kit', { x: 3 }, base); assert.ok(s2.ok, 'second save from the new base'); base = (s2 as any).base;
  assert.deepEqual(rows[1].settings, { x: 3 });
  const p = await G.publishGuarded(S, 'd', base); assert.ok(p.ok);
  assert.deepEqual(writes, ['update:d', 'update:d', 'publish:d']);
  assert.equal(rows[1].status, 'published');
  assert.equal((p as any).base.draftId, null, 'no draft after publishing the draft');
});

test('normal flow from no draft: first save inserts a draft; the next save updates that one', async () => {
  reset([row('p', 'published', { a: 1 })]);
  let base = loaded();
  const s1 = await G.saveDraftGuarded(S, 'kit', { x: 1 }, base); assert.ok(s1.ok); base = (s1 as any).base;
  assert.ok(base.draftId);
  const s2 = await G.saveDraftGuarded(S, 'kit', { x: 2 }, base); assert.ok(s2.ok);
  assert.equal(writes.filter((w) => w.startsWith('insert')).length, 1);
  assert.equal(rows.filter((r) => r.status === 'draft').length, 1);
});

test('2.136 review: saving the design keeps settings.i18n — draftOf → an edit → settingsOf → saveDraftGuarded → the row', async () => {
  const { draftOf, settingsOf } = await import('../src/features/store/theme-fields');
  const i18n = {
    en: { announcement: { text: 'Free shipping' }, ctaText: 'Ask us', business: { area: 'Jerusalem' }, sections: { hero: { title: 'Dishes', items: [{ q: 'Why?' }], blocks: { b1: { text: 'Hi' } } } } },
    ar: { sections: { hero: { title: 'أواني' } } },
  };
  reset([row('p', 'published', { colors: { primary: '#111111' }, i18n }), row('d', 'draft', { colors: { primary: '#111111' }, i18n }, 2)]);
  let base = loaded();
  // the editor: the draft as loaded, the owner changes a colour, the screen saves (StoreDesign / StoreVisual)
  const d = draftOf('kit', rows[1].settings);
  const s1 = await G.saveDraftGuarded(S, 'kit', settingsOf({ ...d, colors: { ...d.colors, primary: '#222222' } }), base);
  assert.ok(s1.ok); base = (s1 as any).base;
  assert.deepEqual(rows[1].settings.i18n, i18n, 'the translations are exactly as they were');
  assert.equal(rows[1].settings.colors.primary, '#222222');
  // and again from what was saved (the autosave, undo — a step is a Draft, history.ts keeps drafts as they are)
  const s2 = await G.saveDraftGuarded(S, 'kit', settingsOf(draftOf('kit', rows[1].settings)), base);
  assert.ok(s2.ok);
  assert.deepEqual(rows[1].settings.i18n, i18n);
});
