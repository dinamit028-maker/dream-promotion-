/**
 * "תיקון ריל" (2.144): a reel that already has a finished video opens on its fix screen, not on the wizard. A scene in the
 * row is chosen (aria-pressed) and its card opens; a (faked) AI answer becomes ticked changes; a change left unticked is
 * not applied; what was applied says the video does not have it yet; "לכל השלבים" brings the wizard back, on the step it would have opened on.
 * No real AI, no network: /api/ai is answered here. Screens saved to FIX_SHOTS=<dir> (default docs/screenshots/2.144.0);
 * axe (WCAG 2.2 A/AA) on the fix screen, phone and computer — node_modules/axe-core (here or in ../storefront) is needed.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_REEL_FIX_PORT ?? 3222);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.FIX_SHOTS ?? path.join(ROOT, 'docs/screenshots/2.144.0');
const BIZ = 'b0000000-0000-4000-8000-000000000001';
const OWNER = 'a0000000-0000-4000-8000-0000000000a1';
const REEL = 'e0000000-0000-4000-8000-0000000000e9';
const PHOTO = 'e0000000-0000-4000-8000-0000000000f1';
const PHONE = { width: 390, height: 844 };
const DESK = { width: 1280, height: 900 };

const narration = (n: number) => ({
  mediaId: `e0000000-0000-4000-8000-00000000010${n}`, url: `https://cdn.test/voice-${n}.mp3`, originalText: `קריינות סצנה ${n}`,
  spokenText: `קריינות סצנה ${n}`, cues: [], durationSec: 4, voiceId: 'v1', style: 'warm', language: 'he',
});
const project = {
  v: 1, brief: 'טיפול פנים לפני החורף', total: 15, res: '720p', seamless: true, draftMode: false, anchorId: null, withNarration: true,
  board: {
    title: 'טיפול פנים לחורף', caption: 'העור שלכם מוכן לחורף?', hashtags: ['#טיפוח'],
    scenes: [
      { role: 'hook', seconds: 5, onScreen: 'העור יבש בחורף?', voiceover: 'קריינות סצנה 1', visual: 'אישה מול מראה', videoPrompt: 'woman at a mirror', source: 'ai_video', motion: 'none' },
      { role: 'solution', seconds: 5, onScreen: 'טיפול לחות עמוק', voiceover: 'קריינות סצנה 2', visual: 'טיפול בקליניקה', videoPrompt: 'facial treatment', source: 'ai_image', motion: 'zoom_out' },
      { role: 'cta', seconds: 5, onScreen: 'קבעו תור', voiceover: '', visual: 'כרטיס', videoPrompt: '', source: 'graphic', motion: 'none' },
    ],
  },
  clips: [
    { url: 'https://cdn.test/still-1.png', kind: 'image', still: 'https://cdn.test/still-1.png' },
    { url: 'https://cdn.test/still-2.png', kind: 'image' },
    { url: 'https://cdn.test/card-3.png', kind: 'image' },
  ],
  photos: [null, null, null], imageMode: [false, true, true],
  narration: [narration(1), narration(2), null],
  voice: { voiceId: 'v1', style: 'warm', language: 'he' },
  music: { mediaId: 'e0000000-0000-4000-8000-0000000002a1', url: 'https://cdn.test/music.mp3', name: 'מוזיקת רקע', volume: 0.8 }, captions: { enabled: true, position: 'bottom', size: 'lg' }, final: { mediaId: 'e0000000-0000-4000-8000-0000000001f0', url: 'https://cdn.test/final.mp4', durationSec: 15, renderedAt: 1 }, updatedAt: 1, sceneCaptions: [null, null, null], originalAudio: true,
};

function seed(): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  return {
    brands: [{ ...base, name: 'SaGabot', onboarded: true, industry: 'קוסמטיקה', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    content: [{ ...base, id: REEL, kind: 'reel', platform: 'Instagram', goal: '', headline: 'טיפול פנים לחורף', caption: 'העור שלכם מוכן לחורף?', hashtags: ['#טיפוח'],
      cta: '', palette: ['#6B3BF5', '#A96BF8'], media_id: null, scenes: null, status: 'draft', date: null, time: null, reel: project }],
    media: [{ ...base, id: PHOTO, url: 'https://cdn.test/library-photo.png', name: 'תמונה מהספרייה', kind: 'image' }],
    register_settings: [], catalog_items: [], employees: [], leads: [], sales: [], documents: [], sale_refunds: [], stock_movements: [],
    register_shifts: [], appointments: [], booking_services: [], ad_drafts: [], pronunciations: [], lead_activities: [], push_subscriptions: [],
  };
}

/** a small PNG of one colour (no image library) */
function png(w: number, h: number, rgb: [number, number, number]): Buffer {
  const crc = (b: Buffer) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (t: string, d: Buffer) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3).map((_, i) => rgb[i % 3])]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}
const COLORS: Record<string, [number, number, number]> = { 'still-1': [200, 120, 80], 'still-2': [80, 140, 200], 'card-3': [120, 60, 200], 'library-photo': [60, 160, 90] };

async function waitForServer(dev: ChildProcess) {
  let out = '';
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`next dev did not start:\n${out}`)), 120_000);
    const on = (b: Buffer) => { out += b.toString(); if (/Ready|ready on|started server/i.test(out)) { clearTimeout(t); resolve(); } };
    dev.stdout?.on('data', on); dev.stderr?.on('data', on);
    dev.on('exit', (c) => { clearTimeout(t); reject(new Error(`next dev exited ${c}\n${out}`)); });
  });
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const axeFile = [path.join(ROOT, 'node_modules/axe-core/axe.min.js'), path.join(ROOT, '../storefront/node_modules/axe-core/axe.min.js')].find((f) => existsSync(f));
  if (!axeFile) throw new Error('axe-core is missing — npm install (here or in ../storefront) and run again');
  const axeSrc = readFileSync(axeFile, 'utf8');
  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'http://sb.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  const results: { name: string; ok: boolean; error?: string }[] = [];
  const browser = await (async () => { await waitForServer(dev); return chromium.launch(); })();
  const fake = new FakeSupabase(seed(), { businessId: BIZ, userId: OWNER, email: 'owner@sagabot.test' });
  const errors: string[] = [];
  const aiCalls: any[] = [];
  // what the faked AI answers for "reelFix": a caption fix on scene 2 (its on-screen text) and the music volume
  const ANSWER = { summary: 'מתקנים את הכיתוב בסצנה 2 ומנמיכים את המוזיקה', unsupported: 'החלפת הקול',
    changes: [{ op: 'caption', scene: 2, line: 1, text: 'טיפול לחות עמוק לחורף' }, { op: 'musicVolume', volume: 20 }] };

  async function open(viewport: { width: number; height: number }, p: string) {
    const ctx = await browser.newContext({ viewport, locale: 'he-IL', timezoneId: 'Asia/Jerusalem' });
    await ctx.addInitScript(([k, v]: string[]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, ['sb-sb-auth-token', JSON.stringify(session(OWNER, 'user@sagabot.test'))]);
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    await ctx.route('http://sb.test/**', async (route: any) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const r = fake.handle(req.method(), req.url(), await req.allHeaders(), req.postData());
      return route.fulfill({ status: r.status, body: r.body ?? '', headers: { ...(r.headers ?? {}), ...cors } });
    });
    await ctx.route('https://cdn.test/**', (r: any) => {
      const name = new URL(r.request().url()).pathname.slice(1).replace(/\.\w+$/, '');
      if (/\.mp3$/.test(r.request().url())) return r.fulfill({ status: 200, body: Buffer.alloc(0), contentType: 'audio/mpeg' });
      if (/\.mp4$/.test(r.request().url())) return r.fulfill({ status: 200, body: Buffer.alloc(0), contentType: 'video/mp4' });
      return r.fulfill({ status: 200, body: png(270, 480, COLORS[name] ?? [180, 180, 180]), contentType: 'image/png' });
    });
    await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: { id: BIZ, name: 'SaGabot', state: 'active' }, businesses: [{ id: BIZ, name: 'SaGabot', state: 'active' }], superAdmin: false, access: 'full' } }));
    await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: false } }));
    await ctx.route(`${BASE}/api/ai`, (r: any) => {
      if (r.request().method() === 'GET') return r.fulfill({ json: { available: true, model: 'test' } });
      const b = JSON.parse(r.request().postData() ?? '{}');
      aiCalls.push(b);
      return b.task === 'reelFix' ? r.fulfill({ json: ANSWER }) : r.fulfill({ status: 400, json: { code: 'unknown_task' } });
    });
    await ctx.route(`${BASE}/api/video`, (r: any) => r.fulfill(r.request().method() === 'GET' ? { json: { available: true } } : { status: 400, json: { error: 'no' } }));
    await ctx.route(`${BASE}/api/voice**`, (r: any) => r.fulfill({ json: { available: true, provider: 'test', usage: null,
      voices: [{ id: 'v1', name: 'נועה', gender: 'female', accent: 'he', preview: '' }] } }));
    await ctx.route(`${BASE}/api/music/**`, (r: any) => r.fulfill({ json: { tracks: [], total: 0 } }));
    ctx.setDefaultTimeout(30_000); ctx.setDefaultNavigationTimeout(180_000);
    const page = await ctx.newPage();
    page.on('pageerror', (e: Error) => errors.push(e.message));
    await page.goto(`${BASE}${p}`, { waitUntil: 'domcontentloaded' });
    return { ctx, page };
  }
  const step = async (name: string, fn: () => Promise<void>) => {
    try { await fn(); results.push({ name, ok: true }); console.log(`ok - ${name}`); }
    catch (e: any) { results.push({ name, ok: false, error: e.message }); console.log(`not ok - ${name}\n  ${String(e.message).split('\n').slice(0, 8).join('\n  ')}`); }
  };
  const shot = async (page: any, name: string) => {
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete));
    await page.waitForTimeout(300);
    writeFileSync(path.join(SHOTS, `${name}.png`), await page.screenshot({ type: 'png', fullPage: true, animations: 'disabled', caret: 'hide', mask: [page.locator('video')] }));
  };
  const axe = async (page: any, name: string) => {
    await page.evaluate(axeSrc);
    const v: string[] = await page.evaluate(`axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }).then(r => r.violations.map(v => v.id + ' (' + v.impact + '): ' + v.help + ' :: ' + v.nodes.slice(0, 3).map(n => n.target.join(' ') + ' <' + n.html.slice(0, 140) + '> ' + (n.any[0] ? n.any[0].message : '')).join(' | ')))`);
    console.log(`axe ${name}: ${v.length} violation(s)`);
    assert.deepEqual(v, [], `axe ${name}`);
  };
  const noHScroll = async (page: any) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, 'horizontal scroll');
  const stored = () => fake.tables.content.find((c) => c.id === REEL)!.reel;
  const stepper = (page: any) => page.getByRole('navigation', { name: 'שלבי יצירת הריל' });
  const open2 = async (viewport: { width: number; height: number }) => {
    const o = await open(viewport, `/reels?id=${REEL}`);
    await o.page.getByRole('heading', { name: 'תיקון הריל' }).or(o.page.locator('strong', { hasText: 'תיקון הריל' })).first().waitFor({ timeout: 120_000 });
    return o;
  };

  try {
    for (const [device, viewport] of [['computer', DESK], ['phone', PHONE]] as const) {
      await step(`${device}: a reel with a final video opens on the fix screen; scene 2 is chosen and its card opens; the AI's changes are ticked`, async () => {
        const { ctx, page } = await open2(viewport);
        assert.equal(await stepper(page).count(), 0, 'no stepper in fix mode');
        assert.ok(await page.getByLabel('הריל הנוכחי').isVisible(), 'the video');
        const scenes = page.getByRole('list', { name: 'סצנות הריל' }).getByRole('button');
        assert.equal(await scenes.count(), 3);
        assert.equal(await scenes.nth(0).getAttribute('aria-pressed'), 'true');
        await shot(page, `fix-${device}-open`);
        await scenes.nth(1).click();
        assert.equal(await scenes.nth(1).getAttribute('aria-pressed'), 'true');
        assert.equal(await scenes.nth(0).getAttribute('aria-pressed'), 'false');
        await page.getByText('טיפול לחות עמוק').first().waitFor();   // scene 2's card
        await page.getByText('קריינות סצנה 2').first().waitFor().catch(() => {});
        await page.getByLabel('מה לא טוב בסרטון?').fill("בסצנה 2 הכיתוב חלש, והמוזיקה חזקה מדי");
        await page.getByRole('button', { name: 'הצעת תיקונים' }).click();
        const boxes = page.getByRole('group', { name: /התיקונים המוצעים/ }).getByRole('checkbox');
        await boxes.first().waitFor();
        assert.equal(await boxes.count(), 2);
        assert.equal(await boxes.nth(0).isChecked(), true); assert.equal(await boxes.nth(1).isChecked(), true);
        await page.getByText('סצנה 2, כתובית 1 ← "טיפול לחות עמוק לחורף"').waitFor();
        await page.getByText('עוצמת המוזיקה 20%').waitFor();
        await page.getByText('לא נעשה: החלפת הקול').waitFor();
        await shot(page, `fix-${device}-answer`);
        await noHScroll(page);
        assert.equal(aiCalls.filter((c) => c.task === 'reelFix').length, device === 'computer' ? 1 : 2);
        const ask = aiCalls.at(-1);
        assert.match(ask.payload.summary, /סצנה 2/); assert.match(ask.payload.summary, /עוצמה 80%/);
        await axe(page, `fix-${device}`);
        await ctx.close();
      });
    }

    await step('an unticked change is not applied; the applied one says the video does not have it yet', async () => {
      const { ctx, page } = await open2(DESK);
      const scenes = page.getByRole('list', { name: 'סצנות הריל' }).getByRole('button');
      await scenes.nth(1).click();
      assert.equal(await page.getByText('יש תיקונים שעוד לא נכנסו לסרטון').count(), 0, 'clean before any change');
      await page.getByLabel('מה לא טוב בסרטון?').fill('תקנו');
      await page.getByRole('button', { name: 'הצעת תיקונים' }).click();
      const boxes = page.getByRole('group', { name: /התיקונים המוצעים/ }).getByRole('checkbox');
      await boxes.nth(1).waitFor();
      await boxes.nth(1).uncheck();   // the music stays as it was
      await page.getByRole('button', { name: 'החלת התיקונים שסומנו' }).click();
      await page.getByText('יש תיקונים שעוד לא נכנסו לסרטון').waitFor();
      await shot(page, 'fix-computer-applied');
      for (let i = 0; i < 60 && !stored().sceneCaptions?.[1]; i++) await new Promise((r) => setTimeout(r, 100));
      assert.equal(stored().sceneCaptions[1][0].text, 'טיפול לחות עמוק לחורף', 'saved');
      assert.equal(stored().music.volume, 0.8, 'the unticked music change was not applied');
      assert.equal(stored().final.url, 'https://cdn.test/final.mp4', 'the final video itself is untouched');
      await page.getByRole('button', { name: 'יצירת הריל המתוקן' }).waitFor();
      await ctx.close();
    });

    await step('"לכל השלבים" brings the stepper back; the wizard shows "תיקון הריל" on steps 4-5', async () => {
      const { ctx, page } = await open2(PHONE);
      await page.getByRole('button', { name: 'לכל השלבים' }).click();
      await stepper(page).waitFor();
      // the wizard opens where it would have before 2.144: everything is done, so the last step, "פרסום"
      assert.equal(await stepper(page).getByRole('button').nth(4).getAttribute('aria-current'), 'step', 'lands on step 5');
      await page.getByRole('button', { name: 'תיקון הריל' }).click();
      await page.getByRole('list', { name: 'סצנות הריל' }).waitFor();
      assert.equal(await stepper(page).count(), 0);
      await ctx.close();
    });

    for (const [device, viewport] of [['computer', DESK], ['phone', PHONE]] as const) {
      await step(`${device}: editing the chosen scene's on-screen text cancels an AI suggestion and says "בקשו שוב"`, async () => {
        const { ctx, page } = await open2(viewport);
        const scenes = page.getByRole('list', { name: 'סצנות הריל' }).getByRole('button');
        await scenes.nth(2).click()   // scene 3 is a card: its text is what the video shows (and what the AI is told), unlike scene 2 whose on-screen text is replaced by captions when there is narration;
        await page.getByLabel('מה לא טוב בסרטון?').fill('הכיתוב חלש');
        await page.getByRole('button', { name: 'הצעת תיקונים' }).click();
        const boxes = page.getByRole('group', { name: /התיקונים המוצעים/ }).getByRole('checkbox');
        await boxes.first().waitFor();
        assert.equal(await page.getByText('הריל השתנה מאז ההצעה').count(), 0, 'no note while the suggestion is valid');
        await page.getByRole('button', { name: /^עריכ(ה|ת הטקסט)$/ }).first().click();
        await page.getByLabel('כיתוב על המסך').fill(`קבעו תור עכשיו (${device})`);   // a different text per device: the first run's edit is autosaved into the shared fake DB
        await page.getByRole('button', { name: 'סיום' }).click();
        await page.getByText('הריל השתנה מאז ההצעה, ולכן היא בוטלה — בקשו שוב').waitFor();
        assert.equal(await boxes.count(), 0, 'the suggestion is gone');
        assert.equal(await page.getByRole('button', { name: 'החלת התיקונים שסומנו' }).count(), 0, 'nothing left to apply');
        await shot(page, `fix-${device}-stale`);
        await noHScroll(page);
        await axe(page, `fix-stale-${device}`);
        await ctx.close();
      });
    }

    await step('a scene whose narration is missing: the banner says which scene and offers "קריינות מחדש"', async () => {
      const row = fake.tables.content.find((c) => c.id === REEL)!;
      const saved = row.reel;
      row.reel = { ...saved, narration: [narration(1), null, null] };   // scene 2 has a voiceover text but no recording
      try {
        for (const [device, viewport] of [['computer', DESK], ['phone', PHONE]] as const) {
          const { ctx, page } = await open2(viewport);
          await page.getByText('סצנה 2 צריכה הקראה חדשה.').waitFor();
          const btn = page.getByRole('button', { name: 'קריינות מחדש' }).first();
          assert.equal(await btn.isVisible(), true);
          assert.equal(await btn.isDisabled(), false);
          await shot(page, `fix-${device}-need-voice`);
          await noHScroll(page);
          await axe(page, `fix-need-voice-${device}`);
          await ctx.close();
        }
      } finally { row.reel = saved; }
    });

    // 2.144.1: while a render runs, the fix screen holds still — and a second render never starts, even from a new copy of the panel.
    const NEW_FINAL = { done: true, mediaId: 'e0000000-0000-4000-8000-0000000001f1', url: 'https://cdn.test/final-2.mp4', durationSec: 15, captionLines: 2 };
    /** hold /api/reel/render until release() — counts the requests */
    const holdRender = async (page: any) => {
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      const hits = { n: 0 };
      await page.route(`${BASE}/api/reel/render`, async (route: any) => {
        hits.n++;
        await gate;
        await route.fulfill({ status: 200, contentType: 'application/x-ndjson', body: `${JSON.stringify({ stage: 'render', pct: 50 })}\n${JSON.stringify(NEW_FINAL)}\n` });
      });
      return { release, hits };
    };
    for (const [device, viewport] of [['computer', DESK], ['phone', PHONE]] as const) {
      await step(`${device}: while the video is being made — "מרנדר…" and disabled, "לכל השלבים" disabled, the scene card inert; released, all of it comes back`, async () => {
        const { ctx, page } = await open2(viewport);
        const { release, hits } = await holdRender(page);
        const renderBtn = page.getByRole('button', { name: /^(יצירת הריל המתוקן|מרנדר…)$/ });
        assert.equal(await renderBtn.isDisabled(), false, 'enabled before the render');
        await page.getByRole('list', { name: 'סצנות הריל' }).getByRole('button').nth(1).click();   // a scene card is open
        const card = page.locator('[inert]');
        assert.equal(await card.count(), 0, 'nothing inert before');
        await renderBtn.click();
        await page.getByRole('button', { name: 'מרנדר…' }).waitFor();
        for (let i = 0; i < 50 && hits.n < 1; i++) await page.waitForTimeout(100);
        assert.equal(hits.n, 1, 'the render request is on its way');
        assert.equal(await page.getByRole('button', { name: 'מרנדר…' }).isDisabled(), true, 'render button disabled');
        assert.equal(await page.getByRole('button', { name: 'לכל השלבים' }).isDisabled(), true, '"לכל השלבים" disabled');
        assert.equal(await card.count(), 1, 'the scene card is inert');
        assert.equal(await card.getByText('טיפול לחות עמוק').count() > 0, true, 'the inert part is the scene card');
        await shot(page, `fix-${device}-rendering`);
        await noHScroll(page);
        await axe(page, `fix-rendering-${device}`);
        assert.equal(hits.n, 1, 'still one render');
        release();
        await page.getByRole('button', { name: 'יצירת הריל המתוקן' }).waitFor();
        assert.equal(await page.getByRole('button', { name: 'לכל השלבים' }).isDisabled(), false, '"לכל השלבים" back');
        assert.equal(await page.locator('[inert]').count(), 0, 'the scene card is back');
        assert.equal(hits.n, 1, 'exactly one render in the end');
        await ctx.close();
      });
    }

    await step('leaving step 4 mid-render and coming back (4→3→4): still "מרנדר…", disabled, and no second render', async () => {
      const { ctx, page } = await open2(DESK);
      const { release, hits } = await holdRender(page);
      await page.getByRole('button', { name: 'לכל השלבים' }).click();
      await stepper(page).waitFor();
      const steps = stepper(page).getByRole('button');
      await steps.nth(3).click();   // step 4: the final reel
      assert.equal(await steps.nth(3).getAttribute('aria-current'), 'step');
      await page.getByRole('button', { name: 'יצירת הריל הסופי מחדש' }).click();
      await page.getByRole('button', { name: 'מרנדר…' }).waitFor();
      for (let i = 0; i < 50 && hits.n < 1; i++) await page.waitForTimeout(100);
      assert.equal(hits.n, 1);
      await steps.nth(2).click();   // step 3: the panel unmounts
      assert.equal(await steps.nth(2).getAttribute('aria-current'), 'step');
      assert.equal(await page.getByRole('button', { name: /יצירת הריל הסופי|מרנדר…/ }).count(), 0, 'the panel is not on step 3');
      await steps.nth(3).click();   // back: a new copy of the panel
      const again = page.getByRole('button', { name: 'מרנדר…' });
      await again.waitFor();
      assert.equal(await again.isDisabled(), true, 'a new copy of the panel is disabled while the render runs');
      await shot(page, 'fix-computer-rendering-wizard-back');
      await axe(page, 'fix-rendering-wizard-back');
      await again.click({ force: true, timeout: 2000 }).catch(() => {});   // a disabled button: nothing is sent
      await page.waitForTimeout(500);
      assert.equal(hits.n, 1, 'no second render in parallel');
      release();
      await page.getByRole('button', { name: 'יצירת הריל הסופי מחדש' }).waitFor();
      assert.equal(hits.n, 1, 'exactly one render in the end');
      await ctx.close();
    });

    // 2.144.2: the wizard's step bar and every step pass axe (WCAG 2.2 A/AA), phone and computer
    for (const [device, viewport] of [['computer', DESK], ['phone', PHONE]] as const) {
      await step(`${device}: axe on the wizard, steps 1-5 (the step bar included): 0 violations`, async () => {
        const { ctx, page } = await open2(viewport);
        await page.getByRole('button', { name: 'לכל השלבים' }).click();
        await stepper(page).waitFor();
        const steps = stepper(page).getByRole('button');
        assert.equal(await steps.count(), 5);
        const found: string[] = [];   // every step is checked, and every finding is reported together
        for (let n = 0; n < 5; n++) {
          await steps.nth(n).click();
          assert.equal(await steps.nth(n).getAttribute('aria-current'), 'step', `on step ${n + 1}`);
          await page.waitForTimeout(500);
          if (!(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth))) found.push(`step ${n + 1}: horizontal scroll`);
          await page.evaluate(axeSrc);
          const v: string[] = await page.evaluate(`axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }).then(r => r.violations.map(v => v.id + ' (' + v.impact + '): ' + v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')))`);
          console.log(`axe wizard-step-${n + 1}-${device}: ${v.length} violation(s)`);
          found.push(...v.map((x) => `step ${n + 1}: ${x}`));
        }
        assert.deepEqual(found, [], `wizard ${device}`);
        await ctx.close();
      });
    }

    await step('nothing broke in the browser', async () => { assert.deepEqual(errors, []); });
  } finally {
    await browser.close().catch(() => {});
    try { process.kill(-dev.pid!, 'SIGTERM'); } catch { /* gone */ }
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`# e2e reel-fix: ${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
