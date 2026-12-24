/**
 * 2.157.0 — security phase 4, the AI caps (migration 20261224009200, ai_spend_check / ai_spend_alert_claim / ai_cap_set; the
 * database side: tests/sql/security-phase4.check.sql). The gate before every paid AI call (reserveUsage → spendGate):
 *   allowed → on; business_cap / platform_cap → 429 with the Hebrew words; the function missing → fail open (a log, once);
 *   any other failure or a bad answer → 503 (never a free call); each alert due claimed in the database and sent only when the
 *   claim is ours — once. And the admin's cap line and the rule of a typed cap.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { spendGate, sendDueAlerts, estimateUsd, alertText, releaseHold, CAP_MESSAGE, type SpendCheck } from '../src/lib/server/ai/spend';
import { AI_CAP_MESSAGE, aiErrorMessage, videoErrorMessage } from '../src/lib/errors';
import { STOP_CODES, STOP_HE } from '../src/features/store/site-translate';
import { voiceErrorText } from '../src/features/reels/VoicePanel';
import { aiErrorText as storeAiErrorText } from '../src/features/store/AiShort';
import { capLine, capProblem, parseCap, DEFAULT_BUSINESS_CAP, PLATFORM_CAP } from '../src/features/admin/ai-caps';
import { PRICES } from '../src/lib/server/ai/config';

const BIZ = '00000000-0000-4000-8000-0000000000b1';
const check = (o: Partial<SpendCheck> = {}): SpendCheck => ({
  allowed: true, reason: null, month: '2026-12', alert_pct: 80,
  business: { id: BIZ, spent: 3, cap: 20, pct: 15, custom: false }, platform: { spent: 40, cap: 150, pct: 26.7 }, alerts_due: [], ...o,
} as SpendCheck);
function fake(answer: { data?: unknown; error?: { code?: string; message?: string } | null }, claims: Record<string, boolean> = {}) {
  const calls: { fn: string; args: any }[] = [];
  const db: any = {
    rpc: async (fn: string, args: any) => {
      calls.push({ fn, args });
      if (fn === 'ai_spend_check') return { data: answer.data ?? null, error: answer.error ?? null };
      if (fn === 'ai_spend_alert_claim') {
        const k = `${args.p_scope}:${args.p_business}:${args.p_month}:${args.p_level}`;
        const first = !(k in claims); claims[k] = true;
        return { data: first, error: null };
      }
      return { data: null, error: null };
    },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { name: 'קליניקת בדיקה' }, error: null }) }) }) }),
  };
  return { db, calls };
}
const quietly = async <T,>(fn: () => Promise<T>) => {
  const w = console.warn, e = console.error, logs: string[] = [];
  console.warn = (...a: unknown[]) => { logs.push(a.join(' ')); }; console.error = (...a: unknown[]) => { logs.push(a.join(' ')); };
  try { return { out: await fn(), logs }; } finally { console.warn = w; console.error = e; }
};

test('allowed → on; the estimate and the business go to ai_spend_check', async () => {
  const { db, calls } = fake({ data: check() });
  const g = await spendGate(db, BIZ, 0.25);
  assert.equal(g.ok, true); assert.equal(g.denied, undefined);
  assert.deepEqual(calls[0], { fn: 'ai_spend_check', args: { p_business: BIZ, p_estimate_usd: 0.25 } });
  const n = fake({ data: check() });
  await spendGate(n.db, null, -5);
  assert.deepEqual(n.calls[0].args, { p_business: null, p_estimate_usd: 0 }, 'no business (the platform only); never a negative estimate');
});

test('the business\'s cap and the platform\'s cap: 429 with the Hebrew words', async () => {
  const b = await spendGate(fake({ data: check({ allowed: false, reason: 'business_cap' }) }).db, BIZ, 1);
  assert.equal(b.denied?.status, 429);
  assert.deepEqual(await b.denied!.json(), { code: 'business_cap', message: 'נגמרה מכסת ה-AI של העסק לחודש הזה' });
  const p = await spendGate(fake({ data: check({ allowed: false, reason: 'platform_cap' }) }).db, BIZ, 1);
  assert.equal(p.denied?.status, 429);
  assert.deepEqual(await p.denied!.json(), { code: 'platform_cap', message: 'שירות ה-AI עמוס כרגע, נסו שוב מאוחר יותר' });
  assert.equal(CAP_MESSAGE.business_cap, 'נגמרה מכסת ה-AI של העסק לחודש הזה');
});

test('before migration 9200: fail open, with one log line; any other failure or a bad answer: 503, never a free call', async () => {
  const missing = { error: { code: 'PGRST202', message: 'Could not find the function public.ai_spend_check' } };
  const r = await quietly(async () => [await spendGate(fake(missing).db, BIZ, 1), await spendGate(fake({ error: { code: '42883', message: 'function public.ai_spend_check(uuid, numeric) does not exist' } }).db, BIZ, 1)]);
  assert.ok(r.out.every((g) => g.ok && g.failOpen), 'allowed');
  assert.equal(r.logs.filter((l) => /ai_spend_check is missing/.test(l)).length, 1, 'logged once');
  const broken = await quietly(() => spendGate(fake({ error: { code: '57014', message: 'timeout' } }).db, BIZ, 1));
  assert.equal(broken.out.denied?.status, 503);
  // a 42883 of another function (inside ai_spend_check — a broken migration) is not "before 9200": 503, never a free call
  const inner = await quietly(() => spendGate(fake({ error: { code: '42883', message: 'function public.ai_spend_month(date) does not exist' } }).db, BIZ, 1));
  assert.equal(inner.out.denied?.status, 503);
  const vague = await quietly(() => spendGate(fake({ error: { code: '42883', message: 'x' } }).db, BIZ, 1));
  assert.equal(vague.out.denied?.status, 503, 'a 42883 that names no function — not taken as missing');
  const bad = await quietly(() => spendGate(fake({ data: { nonsense: true } }).db, BIZ, 1));
  assert.equal(bad.out.denied?.status, 503);
  const threw = await quietly(() => spendGate({ rpc: async () => { throw new Error('net'); }, from: () => null } as any, BIZ, 1));
  assert.equal(threw.out.denied?.status, 503);
});

test('alerts: each claimed once in the database, sent only when the claim is ours — never twice', async () => {
  const claims: Record<string, boolean> = {};
  const due = check({ alerts_due: [{ scope: 'business', level: 80, business_id: BIZ }, { scope: 'platform', level: 100, business_id: null }] as any });
  const sent: { title: string; body: string; tag: string }[] = [];
  const notify = async (title: string, body: string, tag: string) => { sent.push({ title, body, tag }); };
  const a = fake({ data: due }, claims);
  assert.equal((await spendGate(a.db, BIZ, 1, { notify })).ok, true, 'the alert never blocks the call');
  assert.equal(sent.length, 2);
  assert.deepEqual(a.calls.filter((c) => c.fn === 'ai_spend_alert_claim').map((c) => c.args),
    [{ p_scope: 'business', p_business: BIZ, p_month: '2026-12', p_level: 80 }, { p_scope: 'platform', p_business: null, p_month: '2026-12', p_level: 100 }]);
  // the same alerts due again (another call, another server): the claims are taken — nothing sent
  await spendGate(fake({ data: due }, claims).db, BIZ, 1, { notify });
  assert.equal(sent.length, 2, 'claimed once, sent once');
  assert.match(sent[0].body, /קליניקת בדיקה/); assert.match(sent[0].body, /80%/); assert.match(sent[0].body, /\$3\.00 מתוך \$20\.00/);
  assert.match(sent[1].title, /המערכת/); assert.match(sent[1].body, /נחסמות/);
  assert.equal(sent[0].tag, `ai-cap-business-${BIZ}-2026-12-80`);
  // a refused call still sends the alert it brings (the 100% one)
  const over = check({ allowed: false, reason: 'business_cap', alerts_due: [{ scope: 'business', level: 100, business_id: BIZ }] as any });
  const o = await spendGate(fake({ data: over }, claims).db, BIZ, 1, { notify });
  assert.equal(o.denied?.status, 429); assert.equal(sent.length, 3);
  // a failing claim or send never throws
  const failing = { rpc: async () => ({ data: null, error: { code: 'x' } }), from: () => null } as any;
  assert.equal(await sendDueAlerts(failing, due, notify), 0);
  const boom = await quietly(() => sendDueAlerts(fake({}, {}).db, due, async () => { throw new Error('push'); }));
  assert.equal(boom.out, 0);
});

test('the estimate of a call, in dollars, from the price table', () => {
  assert.equal(estimateUsd('text', 2), 0.1);
  assert.equal(estimateUsd('image', 3), PRICES.falImage * 3);
  assert.ok(estimateUsd('video', 5, { resolution: '720p' }) > 0);
  assert.equal(estimateUsd('render', 1), 0);
  const t = alertText({ scope: 'platform', level: 80, business_id: null } as any, check(), '');
  assert.match(t.body, /כל המערכת/);
});

test('the admin\'s cap: the line, the tone, and the rule of a typed cap (as ai_cap_set)', () => {
  assert.equal(DEFAULT_BUSINESS_CAP, 20); assert.equal(PLATFORM_CAP, 150);
  assert.deepEqual(capLine({ spent: 12.4, cap: 20, pct: 62, custom: false }), { text: '$12.40 מתוך $20.00 (62%)', tone: 'ok',
    parts: { spent: '$12.40', cap: '$20.00', pct: '62%', held: null, custom: false } });
  assert.equal(capLine({ spent: 12.4, cap: 20, pct: 70, custom: false, held: 1.5 }).text, '$12.40 מתוך $20.00 (70%) · $1.50 בקריאות שרצות עכשיו');
  assert.equal(capLine({ spent: 16, cap: 20, pct: 80, custom: false }).tone, 'warn');
  assert.equal(capLine({ spent: 20, cap: 20, pct: 100, custom: false }).tone, 'over');
  assert.match(capLine({ spent: 1, cap: 50, pct: 2, custom: true }).text, /תקרה מיוחדת/);
  assert.equal(parseCap(''), null); assert.equal(parseCap('$35.5'), 35.5); assert.ok(Number.isNaN(parseCap('abc')));
  assert.equal(capProblem(null), null); assert.equal(capProblem(35), null);
  for (const bad of [0, -1, 100_001, Number.NaN]) assert.ok(capProblem(bad), `refused: ${bad}`);
});

test('every paid AI call passes the gate: reserveUsage asks it before the per-user quota; the cap route is the super admin\'s', () => {
  const root = path.join(__dirname, '..');
  const quota = readFileSync(path.join(root, 'src/lib/server/quota.ts'), 'utf8');
  const gate = quota.indexOf('spendGate(sb'), reserve = quota.indexOf("sb.rpc('reserve_usage'");
  assert.ok(gate > 0 && reserve > gate, 'the dollar caps first, then the per-user reservation (which stays)');
  assert.match(readFileSync(path.join(root, 'src/app/api/admin/ai-caps/route.ts'), 'utf8'), /superAdminOnly\(req\)[\s\S]*ai_cap_set/);
  assert.match(readFileSync(path.join(root, 'src/app/api/admin/benchmark/route.ts'), 'utf8'), /spendGate\(adminDb\(\), null/);
  assert.match(readFileSync(path.join(root, 'src/lib/server/ai/ledger.ts'), 'utf8'), /business_id/, 'the ledger row carries its business explicitly');
});

// ---- 2.157.0 fix round: the hold, the lookup, the overview, the words on the screens ---------------------------------------
test('the hold: ai_spend_check holds the estimate (hold_id); releaseHold frees it — best effort, bounded, never throws', async () => {
  const { db, calls } = fake({ data: check({ hold_id: 'h-1' } as any) });
  const g = await spendGate(db, BIZ, 0.05);
  assert.equal(g.ok && g.check?.hold_id, 'h-1');
  await releaseHold(db, 'h-1');
  assert.deepEqual(calls.at(-1), { fn: 'ai_spend_release', args: { p_hold: 'h-1' } });
  await releaseHold(db, null);
  assert.equal(calls.filter((c) => c.fn === 'ai_spend_release').length, 1, 'no hold, no call');
  // a refused check that carried a hold releases it
  const r = fake({ data: check({ allowed: false, reason: 'business_cap', hold_id: 'h-2' } as any) });
  await spendGate(r.db, BIZ, 1);
  assert.deepEqual(r.calls.at(-1), { fn: 'ai_spend_release', args: { p_hold: 'h-2' } });
  // a failing, missing, throwing or hanging release never blocks or throws
  const t0 = Date.now();
  const q = await quietly(async () => {
    await releaseHold({ rpc: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) } as any, 'h');
    await releaseHold({ rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.ai_spend_release' } }) } as any, 'h');
    await releaseHold({ rpc: async () => { throw new Error('net'); } } as any, 'h');
    await releaseHold({ rpc: () => new Promise(() => {}) } as any, 'h');
  });
  assert.ok(Date.now() - t0 < 3_000, 'a hanging release is cut off');
  assert.ok(!q.logs.some((l) => /PGRST202|ai_spend_release is missing/.test(l)), 'a missing function is quiet');
});

test('reserveUsage: holds the estimate, releases it on commit / release / a later refusal; a failing business lookup → 503', async () => {
  const calls: { fn: string; args: any }[] = [];
  let lookupFails = false, reserve: any = { ok: true, id: 'u-1' };
  const db: any = {
    rpc: async (fn: string, args: any) => {
      calls.push({ fn, args });
      if (fn === 'business_for_user') return lookupFails ? { data: null, error: { code: '57014', message: 'timeout' } } : { data: BIZ, error: null };
      if (fn === 'ai_spend_check') return { data: check({ hold_id: `h-${calls.length}` } as any), error: null };
      if (fn === 'reserve_usage') return { data: reserve, error: null };
      return { data: null, error: null };
    },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { is_super_admin: false }, error: null }) }) }) }),
  };
  (globalThis as any).__DP_TEST_QUOTA_DB__ = db; (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
  try {
    const { reserveUsage, commitUsage, releaseUsage } = await import('../src/lib/server/quota');
    const a = await reserveUsage('user-1', 'text', 1, { task: 'content' });
    assert.ok(a.reservation, 'reserved');
    const check1 = calls.find((c) => c.fn === 'ai_spend_check')!;
    assert.deepEqual(check1.args, { p_business: BIZ, p_estimate_usd: estimateUsd('text', 1) }, 'the business and a real estimate (so a hold exists)');
    assert.ok(check1.args.p_estimate_usd > 0);
    await commitUsage(a.reservation!, { status: 'done', costUsd: 0.01 });
    const rel = calls.filter((c) => c.fn === 'ai_spend_release');
    assert.equal(rel.length, 1, 'released once the call is over'); assert.equal(rel[0].args.p_hold, a.reservation!.holdId ?? rel[0].args.p_hold);
    await commitUsage(a.reservation!, { status: 'done', costUsd: 0.01 });
    assert.equal(calls.filter((c) => c.fn === 'ai_spend_release').length, 1, 'never twice');

    const b = await reserveUsage('user-1', 'text', 1, {});
    await releaseUsage(b.reservation!, 'provider_failed');
    assert.equal(calls.filter((c) => c.fn === 'ai_spend_release').length, 2, 'a failed call releases it too');

    reserve = { ok: false, reason: 'quota_exceeded', used: 10, limit: 10 };
    const c = await reserveUsage('user-1', 'text', 1, {});
    assert.equal(c.denied?.status, 429);
    assert.equal(calls.filter((x) => x.fn === 'ai_spend_release').length, 3, 'refused by the per-user quota: the hold goes at once');

    lookupFails = true; const before = calls.filter((x) => x.fn === 'ai_spend_check').length;
    const d = await quietly(() => reserveUsage('user-1', 'text', 1, {}));
    assert.equal(d.out.denied?.status, 503);
    assert.equal((await d.out.denied!.json()).code, 'quota_unavailable');
    assert.equal(calls.filter((x) => x.fn === 'ai_spend_check').length, before, 'the business cap is never skipped: no call at all');
  } finally { delete (globalThis as any).__DP_TEST_QUOTA_DB__; delete (globalThis as any).__DP_TEST_ADMIN_DB__; }
});

test('the admin\'s overview: ONE read (ai_spend_overview) — spent, held, cap per business and for the platform', async () => {
  const calls: string[] = [];
  const db: any = {
    rpc: async (fn: string) => {
      calls.push(fn);
      if (fn === 'ai_spend_overview') return { data: { month: '2026-12', alert_pct: 80, default_cap: 20,
        platform: { spent: 40, held: 0.3, cap: 150, pct: 26.9 }, businesses: [{ id: BIZ, name: 'קליניקת בדיקה', spent: 3, held: 0.1, cap: 20, custom: false, pct: 15.5 }] }, error: null };
      return { data: null, error: null };
    },
  };
  const { readOverview } = await import('../src/lib/server/ai/overview');
  const out = await readOverview(db);
  assert.ok(typeof out === 'object');
  assert.deepEqual(out.businesses[BIZ], { spent: 3, held: 0.1, cap: 20, pct: 15.5, custom: false });
  assert.deepEqual(out.platform, { spent: 40, held: 0.3, cap: 150, pct: 26.9 });
  assert.deepEqual([out.month, out.alertPct, out.defaultCap], ['2026-12', 80, 20]);
  assert.deepEqual(calls, ['ai_spend_overview'], 'one read');
  assert.equal(await readOverview({ rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.ai_spend_overview' } }) } as any), 'missing');
  assert.equal(await readOverview({ rpc: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) } as any), 'error', 'a failure is not "no migration"');
  assert.equal(await readOverview({ rpc: async () => { throw new Error('net'); } } as any), 'error');
  const route = readFileSync(path.join(__dirname, '..', 'src/app/api/admin/ai-caps/route.ts'), 'utf8');
  assert.match(route, /readOverview\(adminDb\(\)\)/);
  assert.doesNotMatch(route, /ai_spend_check/, 'the overview never takes the gate\'s lock');
});

test('the screens show the cap\'s own words (business_cap / platform_cap) — never "failed", never a provider', () => {
  assert.equal(AI_CAP_MESSAGE.business_cap, CAP_MESSAGE.business_cap, 'the screen and the server say the same');
  assert.equal(AI_CAP_MESSAGE.platform_cap, CAP_MESSAGE.platform_cap);
  assert.equal(aiErrorMessage('business_cap'), CAP_MESSAGE.business_cap);
  assert.equal(aiErrorMessage('platform_cap', CAP_MESSAGE.platform_cap), CAP_MESSAGE.platform_cap);
  assert.equal(aiErrorMessage('business_cap', 'AI request failed'), CAP_MESSAGE.business_cap, 'English never shown');
  assert.equal(videoErrorMessage(CAP_MESSAGE.business_cap, 'business_cap').title, CAP_MESSAGE.business_cap);
  const v = voiceErrorText('business_cap', CAP_MESSAGE.business_cap);
  assert.equal(v, CAP_MESSAGE.business_cap); assert.doesNotMatch(v, /ElevenLabs/);
  assert.doesNotMatch(voiceErrorText('platform_cap', CAP_MESSAGE.platform_cap), /ElevenLabs/);
  assert.equal(storeAiErrorText({ code: 'business_cap', message: CAP_MESSAGE.business_cap }), CAP_MESSAGE.business_cap);
  assert.equal(storeAiErrorText({ code: 'platform_cap' }), CAP_MESSAGE.platform_cap);
  for (const c of ['business_cap', 'platform_cap'] as const) {
    assert.ok((STOP_CODES as readonly string[]).includes(c), `${c} stops the translation`);
    assert.match(STOP_HE[c], /[\u0590-\u05FF]/);
  }
  const root = path.join(__dirname, '..');
  const reels = readFileSync(path.join(root, 'src/app/(app)/reels/page.tsx'), 'utf8');
  assert.equal((reels.match(/aiErrorMessage\(e\.code, e\.message\)/g) ?? []).length, 3, 'the script, the ideas and a new scene');
  assert.match(readFileSync(path.join(root, 'src/features/content/AiMediaPanel.tsx'), 'utf8'), /aiErrorMessage\(e\?\.code, e\?\.message\)/);
  assert.match(readFileSync(path.join(root, 'src/features/reels/studio/FixPanel.tsx'), 'utf8'), /aiErrorMessage\(e\.code, e\.message\)/);
  assert.match(readFileSync(path.join(root, 'src/features/catalog/ProductEditor.tsx'), 'utf8'), /const aiErrorText = storeAiErrorText/);
  // the cap line: Hebrew in its own direction, only the amounts isolated
  const panel = readFileSync(path.join(root, 'src/features/admin/BusinessesPanel.tsx'), 'utf8');
  const cap = panel.slice(panel.indexOf('תקרת AI החודש'), panel.indexOf('תקרת AI החודש') + 500);
  assert.doesNotMatch(cap.split('</span>')[0], /<strong dir="ltr"|<span dir="ltr"/, 'no ltr on the Hebrew line');
  assert.match(cap, /<bdi dir="ltr">\{line\.parts\.spent\}<\/bdi> מתוך <bdi dir="ltr">\{line\.parts\.cap\}<\/bdi>/);
});

test('S-1: the ledger row is written before the commit that releases the hold (ai, transcribe, voice, expense scan, render)', () => {
  for (const f of ['src/app/api/ai/route.ts', 'src/app/api/transcribe/route.ts', 'src/app/api/voice/route.ts',
    'src/app/api/finance/expenses/scan/route.ts', 'src/app/api/reel/render/route.ts']) {
    const src = readFileSync(f, 'utf8');
    assert.ok(!/void logGeneration\(/.test(src), `${f}: the ledger is awaited, never fire-and-forget`);
    const commit = src.search(/await commitUsage\(slot[!]?, \{ status: 'done'/);
    assert.ok(commit > 0, f);
    const log = src.lastIndexOf('await log', commit);
    assert.ok(log > 0 && log < commit, `${f}: logGeneration before commitUsage`);
  }
});
