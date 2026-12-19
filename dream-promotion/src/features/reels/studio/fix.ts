import type { CaptionCue, ReelProject, ReelScene, SceneMotion, SceneSource } from '@/types';
import { roleLabel, type Clip } from './parts';
import { remapScenes, removeScene, type Narr, type SceneMaps } from './scenes';
import { sceneCues } from '../captionImages';

/**
 * "תיקון ריל" (2.144) — fixing a finished reel instead of making a new one, as pure functions (no React, no network):
 * the reel as the AI reads it, the changes it may suggest (checked here — anything else is dropped), each change in plain
 * Hebrew, and whether the video on screen still matches what is set now. tests/reel-fix.test.ts.
 */

const MOTIONS: SceneMotion[] = ['zoom_in', 'zoom_out', 'pan_left', 'pan_right', 'none'];
const MOTION_HE: Record<SceneMotion, string> = { zoom_in: 'התקרבות', zoom_out: 'התרחקות', pan_left: 'תנועה שמאלה', pan_right: 'תנועה ימינה', none: 'בלי תנועה' };

/** one change to the reel; `scene` and `line` count from 0 */
export type FixOp =
  | { op: 'onScreen'; scene: number; text: string }
  | { op: 'voiceover'; scene: number; text: string }
  | { op: 'caption'; scene: number; line: number; text: string }
  | { op: 'seconds'; scene: number; seconds: number }
  | { op: 'motion'; scene: number; motion: SceneMotion }
  | { op: 'move'; scene: number; to: number }
  | { op: 'remove'; scene: number }
  | { op: 'newVisual'; scene: number; videoPrompt: string; visual: string }
  | { op: 'musicVolume'; volume: number }
  | { op: 'musicOff' }
  | { op: 'captions'; enabled?: boolean; position?: 'bottom' | 'middle'; size?: 'md' | 'lg' };

export interface FixScene {
  scene: ReelScene;
  /** the caption lines the reel shows for this scene (edited, else from the narration) */
  lines: CaptionCue[];
  hasNarration: boolean;
  kind: 'video' | 'image' | null;
  /** what the scene is made of — a user's own video never gets an AI picture; a card is drawn from its on-screen line */
  source?: SceneSource;
}

export interface FixReel {
  scenes: FixScene[];
  /** each scene's start and end in the finished video (seconds) */
  times: { start: number; end: number }[];
  music: ReelProject['music'];
  captions: ReelProject['captions'];
  withNarration: boolean;
}

/**
 * Where each scene sits in the finished video. The renderer lets the narration set the pace (its length + 0.4s), and a
 * clip or still its own length otherwise; the result is stretched to the real length of the file, so a jump lands on
 * the scene even when a clip ran a little longer or shorter than planned.
 */
export function sceneTimes(lengths: number[], total?: number): { start: number; end: number }[] {
  const raw = lengths.map((l) => (Number.isFinite(l) && l > 0 ? l : 4));
  const sum = raw.reduce((a, b) => a + b, 0) || 1;
  const k = total && total > 0 ? total / sum : 1;
  let t = 0;
  return raw.map((l) => { const start = t; t += l * k; return { start: round(start), end: round(t) }; });
}
const round = (n: number) => Math.round(n * 100) / 100;

/**
 * A scene's length the way the renderer (reel-render.ts) measures it: with narration — its length + 0.4s (at least the
 * clip, up to 3s); without — the clip's own length when it is a video, else the scene's seconds.
 */
export function plannedLength(sc: ReelScene, narrationSec?: number, clipSec?: number): number {
  const clipLen = clipSec && clipSec > 0 ? clipSec : 0;
  if (narrationSec && narrationSec > 0) return Math.max(narrationSec + 0.4, Math.min(clipLen || 3, 3));
  return clipLen || sc.seconds || 4;
}

/** the scene the video is at */
export function sceneAt(times: { start: number; end: number }[], t: number): number {
  for (let i = times.length - 1; i >= 0; i--) if (t >= times[i].start - 0.01) return i;
  return 0;
}

const clip = (s: unknown, max: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** the on-screen line reaches the video: drawn into a card, or (no narration) as the caption while captions are on */
const onScreenShown = (r: Pick<FixReel, 'withNarration' | 'captions'>, s: FixScene) =>
  s.source === 'graphic' || (!r.withNarration && r.captions?.enabled !== false);
/** a scene's length can be changed only for a still without narration (a clip has its own, narration sets the pace) */
const lengthAdjustable = (s: FixScene) => s.kind === 'image' && !s.hasNarration;

/** the caption lines a scene shows the AI (and a fix may touch) — the rest is too long a summary for one request */
export const FIX_LINES = 12;

/**
 * The reel as the AI reads it: numbered scenes (from 1, the way people talk), their times, and only what is really in
 * the video — the on-screen line where it shows, the narration, the caption lines while captions are on.
 */
export function reelSummary(r: FixReel): string {
  const out: string[] = [];
  r.scenes.forEach((s, i) => {
    const t = r.times[i];
    const what = s.source === 'graphic' ? 'כרטיס עם טקסט' : s.kind === 'image' ? 'תמונה' : s.kind === 'video' ? (s.source === 'user' ? 'וידאו של העסק' : 'וידאו') : 'בלי קליפ';
    out.push(`סצנה ${i + 1} (${roleLabel(s.scene.role, i)}) · שניות ${t?.start ?? 0}–${t?.end ?? 0} · ${what}`
      + `${s.kind === 'image' ? ` · תנועת מצלמה: ${s.scene.motion ?? 'zoom_in'}` : ''}${lengthAdjustable(s) ? ` · אורך ${s.scene.seconds || 4} שנ׳` : ''}`);
    if (onScreenShown(r, s)) out.push(`  ${s.source === 'graphic' ? 'הטקסט על הכרטיס' : 'כיתוב על המסך'}: "${clip(s.scene.onScreen, 160)}"`);
    if (r.withNarration) out.push(`  קריינות: "${clip(s.scene.voiceover, 400)}"${s.hasNarration ? '' : ' (עוד לא הוקראה)'}`);
    out.push(`  מה רואים: ${clip(s.scene.visual, 200) || '—'}`);
    if (r.captions.enabled) s.lines.slice(0, FIX_LINES).forEach((c, k) => out.push(`  כתובית ${k + 1}: "${clip(c.text, 120)}"`));
  });
  out.push(`מוזיקה: ${r.music ? `"${clip(r.music.name, 60)}", עוצמה ${Math.round(r.music.volume * 100)}%` : 'אין'}`);
  out.push(`כתוביות: ${r.captions.enabled ? `פועלות, ${r.captions.position === 'middle' ? 'באמצע' : 'למטה'}, גודל ${r.captions.size === 'md' ? 'בינוני' : 'גדול'}` : 'כבויות'}`);
  return out.join('\n');
}

/**
 * The AI's answer made safe: only the changes above, only scenes and lines that exist, texts trimmed, numbers in range.
 * The model counts scenes and lines from 1 (as in the summary) — turned to 0-based here. Anything else is dropped.
 */
export function cleanFixOps(raw: unknown, r: Pick<FixReel, 'scenes' | 'music'> & Partial<Pick<FixReel, 'withNarration' | 'captions'>>): FixOp[] {
  const list = Array.isArray((raw as any)?.changes) ? (raw as any).changes : [];
  const n = r.scenes.length;
  const sceneOf = (v: unknown) => { const k = Math.round(Number(v)) - 1; return Number.isInteger(k) && k >= 0 && k < n ? k : null; };
  const text = (v: unknown, max: number) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s && s.length <= max ? s : null; };
  const out: FixOp[] = [];
  const seen = new Set<string>();
  const push = (o: FixOp) => { const key = JSON.stringify(o); if (!seen.has(key)) { seen.add(key); out.push(o); } };
  for (const c of list.slice(0, 20)) {
    if (!c || typeof c !== 'object') continue;
    const s = sceneOf(c.scene);
    switch (c.op) {
      // only where the on-screen line reaches the video — anywhere else a change to it would fix nothing
      case 'onScreen': {
        const t = text(c.text, 160);
        if (s !== null && t && onScreenShown({ withNarration: r.withNarration ?? false, captions: r.captions ?? { enabled: true } as FixReel['captions'] }, r.scenes[s])) push({ op: 'onScreen', scene: s, text: t });
        break;
      }
      case 'voiceover': { const t = text(c.text, 600); if (s !== null && t && r.withNarration !== false) push({ op: 'voiceover', scene: s, text: t }); break; }
      case 'caption': {
        const line = Math.round(Number(c.line)) - 1;
        const t = text(c.text, 120);
        if (s !== null && t && r.captions?.enabled !== false && Number.isInteger(line) && line >= 0 && line < Math.min(FIX_LINES, r.scenes[s].lines.length)) push({ op: 'caption', scene: s, line, text: t });
        break;
      }
      case 'seconds': { const v = Math.round(Number(c.seconds)); if (s !== null && lengthAdjustable(r.scenes[s]) && v >= 2 && v <= 30) push({ op: 'seconds', scene: s, seconds: v }); break; }
      // a text card always moves (the renderer zooms it), so "no motion" there would change nothing
      case 'motion': if (s !== null && r.scenes[s].kind === 'image' && MOTIONS.includes(c.motion) && !(c.motion === 'none' && r.scenes[s].source === 'graphic')) push({ op: 'motion', scene: s, motion: c.motion }); break;
      case 'move': { const to = sceneOf(c.to); if (s !== null && to !== null && to !== s) push({ op: 'move', scene: s, to }); break; }
      case 'remove': if (s !== null && n > 1) push({ op: 'remove', scene: s }); break;
      case 'newVisual': {
        const p = text(c.videoPrompt, 900), v = text(c.visual, 200);
        // never instead of the business's own video, and a card is drawn from its text (a fix to the text redraws it)
        if (s !== null && p && v && r.scenes[s].source !== 'user' && r.scenes[s].source !== 'graphic') push({ op: 'newVisual', scene: s, videoPrompt: p, visual: v });
        break;
      }
      case 'musicVolume': { const v = Math.round(Number(c.volume)); if (r.music && v >= 0 && v <= 100) push({ op: 'musicVolume', volume: v }); break; }
      case 'musicOff': if (r.music) push({ op: 'musicOff' }); break;
      case 'captions': {
        const o: FixOp = { op: 'captions' };
        if (typeof c.enabled === 'boolean') o.enabled = c.enabled;
        if (c.position === 'bottom' || c.position === 'middle') o.position = c.position;
        if (c.size === 'md' || c.size === 'lg') o.size = c.size;
        if (Object.keys(o).length > 1) push(o);
        break;
      }
      default: break;
    }
  }
  // at most one move or removal: two of them would count scenes after the first one moved
  let structural = 0;
  const one = out.filter((o) => (o.op === 'move' || o.op === 'remove' ? ++structural <= 1 : true));
  // a scene that goes away takes its other changes with it (they would land on the scene that slides into its place)
  const removed = new Set(one.filter((o) => o.op === 'remove').map((o) => (o as { scene: number }).scene));
  // new narration brings new caption lines: an edit to the old ones would be burned over the new voice
  const renarrated = new Set(one.filter((o) => o.op === 'voiceover').map((o) => (o as { scene: number }).scene));
  return one.filter((o) => o.op === 'remove' || !('scene' in o) || (!removed.has(o.scene) && !(o.op === 'caption' && renarrated.has(o.scene))));
}

/** a change in plain Hebrew, and whether it costs (a new picture or clip, a new narration) */
export function describeFix(o: FixOp, r?: Pick<FixReel, 'scenes'>): { text: string; paid: boolean } {
  const sc = (i: number) => `סצנה ${i + 1}`;
  const src = 'scene' in o ? r?.scenes[o.scene]?.source : undefined;
  switch (o.op) {
    case 'onScreen': return src === 'graphic'
      ? { text: `${sc(o.scene)}: הטקסט על הכרטיס ← "${o.text}" (הכרטיס יצויר מחדש)`, paid: false }
      : { text: `${sc(o.scene)}: הכיתוב על המסך ← "${o.text}"`, paid: false };
    case 'voiceover': return { text: `${sc(o.scene)}: טקסט הקריינות ← "${o.text}" (הקראה מחדש)`, paid: true };
    case 'caption': return { text: `${sc(o.scene)}, כתובית ${o.line + 1} ← "${o.text}"`, paid: false };
    case 'seconds': return { text: `${sc(o.scene)}: אורך ${o.seconds} שניות`, paid: false };
    case 'motion': return { text: `${sc(o.scene)}: ${MOTION_HE[o.motion]}`, paid: false };
    case 'move': return { text: `${sc(o.scene)} עוברת למקום ${o.to + 1}`, paid: false };
    case 'remove': return { text: `מחיקת ${sc(o.scene)}`, paid: false };
    case 'newVisual': return src === 'ai_video'
      ? { text: `${sc(o.scene)}: קליפ וידאו חדש — ${o.visual}`, paid: true }
      : { text: `${sc(o.scene)}: תמונה חדשה — ${o.visual}`, paid: true };
    case 'musicVolume': return { text: `עוצמת המוזיקה ${o.volume}%`, paid: false };
    case 'musicOff': return { text: 'בלי מוזיקה', paid: false };
    case 'captions': return {
      text: ['כתוביות:', o.enabled === false ? 'כבויות' : o.enabled ? 'פועלות' : '', o.position ? (o.position === 'middle' ? 'באמצע' : 'למטה') : '',
        o.size ? (o.size === 'md' ? 'גודל בינוני' : 'גודל גדול') : ''].filter(Boolean).join(' '),
      paid: false,
    };
  }
}

/**
 * What the finished video is made of, as one string: when it differs from the one taken at the last render, the
 * screen says "יש תיקונים שעוד לא נכנסו לסרטון". Only what reaches the file counts (not the post text, not the brief).
 */
/** what a render is made of */
export interface RenderedFrom {
  payload: { url: string; kind: string; seconds?: number; motion?: string; narrationUrl?: string; onScreen?: string; keepAudio?: boolean }[];
  sceneCaps: (CaptionCue[] | null)[]; music: ReelProject['music']; captions: ReelProject['captions']; originalAudio: boolean; withNarration: boolean;
}

/**
 * What an AI suggestion was made against: only what the user (or the AI) changes — the scenes' words, order, source,
 * caption lines, music and captions. Not the times, clip kinds or narration state, which settle by themselves as
 * clips, narration and the video finish.
 */
export function fixKey(r: FixReel): string {
  return JSON.stringify({
    s: r.scenes.map((x) => [x.scene.role, x.scene.onScreen, x.scene.voiceover, x.scene.visual, x.scene.videoPrompt, x.scene.seconds ?? null,
      x.scene.motion ?? null, x.source ?? null, x.lines.slice(0, FIX_LINES).map((c) => c.text)]),
    m: r.music ? [r.music.url, r.music.volume] : null, c: r.captions, n: r.withNarration,
  });
}

export function fixSignature(p: RenderedFrom): string {
  return JSON.stringify({
    s: p.payload.map((x, i) => [x.url, x.kind, x.seconds ?? null, x.motion ?? null, x.narrationUrl ?? null, p.withNarration ? null : (x.onScreen ?? ''),
      x.keepAudio !== false, (p.sceneCaps[i] ?? null)?.map((c) => [c.text, c.start, c.end]) ?? null]),
    m: p.music ? [p.music.url, p.music.volume] : null,
    c: p.captions, a: p.originalAudio,
  });
}

export interface FixApplied {
  scenes: ReelScene[];
  maps: SceneMaps;
  music: ReelProject['music'];
  captions: ReelProject['captions'];
  /** scenes (new numbering) whose narration text changed — to be read again */
  renarrate: number[];
  /** scenes (new numbering) that lost their picture for a new one — to be made again */
  redraw: number[];
}

/**
 * The chosen changes applied to the reel at once, all counted against the reel as it was (the way the summary showed
 * it): first a new picture, then what changes inside a scene, then the one move or removal. A change to a scene that is
 * not there (the reel changed since) is skipped. A caption line edit keeps the scene's other lines as they were burned
 * (`lines`). A new picture drops the scene's clip and own photo — and its captions only when they came from that clip
 * (no narration). New narration text drops the edited caption lines (they would be burned over the new voice). A new
 * text on a card drops the drawn card — it is drawn again, free. Nothing else is touched.
 */
export function applyFix(
  s: { scenes: ReelScene[]; maps: SceneMaps; lines: CaptionCue[][]; music: ReelProject['music']; captions: ReelProject['captions'] },
  ops: FixOp[],
): FixApplied {
  let scenes = s.scenes.map((x) => ({ ...x }));
  const maps: SceneMaps = {
    clips: { ...s.maps.clips }, photos: { ...s.maps.photos }, imageMode: { ...s.maps.imageMode },
    narr: { ...s.maps.narr }, sceneCaps: { ...s.maps.sceneCaps },
  };
  let music = s.music, captions = { ...s.captions };
  const renarrate = new Set<number>(), redraw = new Set<number>();
  const real = ops.filter((o) => !('scene' in o) || (o.scene >= 0 && o.scene < scenes.length && (o.op !== 'move' || o.to < scenes.length)));
  const ordered = [...real.filter((o) => o.op === 'newVisual'), ...real.filter((o) => o.op !== 'newVisual')];
  const dropClip = (i: number) => { delete maps.clips[i]; delete maps.photos[i]; redraw.add(i); };
  for (const o of ordered) {
    switch (o.op) {
      case 'onScreen':
        scenes[o.scene] = { ...scenes[o.scene], onScreen: o.text };
        if (scenes[o.scene].source === 'graphic') dropClip(o.scene);
        break;
      case 'voiceover': scenes[o.scene] = { ...scenes[o.scene], voiceover: o.text }; delete maps.sceneCaps[o.scene]; renarrate.add(o.scene); break;
      case 'seconds': scenes[o.scene] = { ...scenes[o.scene], seconds: o.seconds }; break;
      case 'motion': scenes[o.scene] = { ...scenes[o.scene], motion: o.motion }; break;
      case 'newVisual':
        scenes[o.scene] = { ...scenes[o.scene], videoPrompt: o.videoPrompt, visual: o.visual };
        dropClip(o.scene);
        // captions transcribed from the old clip's own sound belong to it; narration captions stay
        if (!maps.narr[o.scene]?.url) delete maps.sceneCaps[o.scene];
        break;
      case 'caption': {
        const base = maps.sceneCaps[o.scene] ?? s.lines[o.scene] ?? [];
        if (o.line < base.length) maps.sceneCaps[o.scene] = base.map((c, k) => (k === o.line ? { ...c, text: o.text } : { ...c }));
        break;
      }
      case 'musicVolume': if (music) music = { ...music, volume: o.volume / 100 }; break;
      case 'musicOff': music = null; break;
      case 'captions':
        captions = { ...captions, ...(o.enabled !== undefined ? { enabled: o.enabled } : {}), ...(o.position ? { position: o.position } : {}), ...(o.size ? { size: o.size } : {}) };
        break;
      default: break;
    }
  }
  let order: (number | null)[] | null = null;
  const structural = real.find((o) => o.op === 'move' || o.op === 'remove');
  if (structural?.op === 'remove' && scenes.length > 1) {
    const r = removeScene(scenes, structural.scene); scenes = r.scenes; order = r.order;
  } else if (structural?.op === 'move') {
    const idx = scenes.map((_, n) => n);
    idx.splice(structural.scene, 1);
    idx.splice(structural.to, 0, structural.scene);
    scenes = idx.map((k) => scenes[k]); order = idx;
  }
  const out = order ? remapScenes(maps, order) : maps;
  const newOf = (old: number) => (order ? order.indexOf(old) : old);
  const moved = (set: Set<number>) => [...set].map(newOf).filter((k) => k >= 0).sort((a, b) => a - b);
  return { scenes, maps: out, music, captions, renarrate: moved(renarrate), redraw: moved(redraw) };
}

/** what the page passes in to show the fix screen */
export interface FixInput {
  scenes: ReelScene[];
  clips: Record<number, Clip>;
  narr: Record<number, Narr>;
  /** what each scene sends to the renderer (renderPayload) */
  payload: { narrationUrl?: string; cues?: { start: number; end: number; text: string }[]; text?: string; durationSec?: number }[];
  sources: SceneSource[];
  sceneCaps: Record<number, CaptionCue[]>;
  /** real lengths of video clips, by url */
  clipDur: Record<string, number>;
  /** per scene: narration made before the voice or text changed */
  outdated: boolean[];
  withNarration: boolean;
  /** the finished file's length */
  durationSec?: number;
  music: ReelProject['music'];
  captions: ReelProject['captions'];
}

/**
 * The fix screen's view of the reel: each scene's caption lines as the reel burns them (edited, else from the narration),
 * the scenes and where they sit in the file, the scenes that still need a picture, and the scenes whose narration has
 * to be read (again) — missing, or no longer matching its text.
 */
export function fixView(p: FixInput): { reel: FixReel; lines: CaptionCue[][]; missing: number[]; needVoice: number[] } {
  const idx = p.scenes.map((_, i) => i);
  const lines = idx.map((i) => {
    const x = p.payload[i];
    return p.sceneCaps[i] ?? (x?.narrationUrl ? sceneCues(x.cues, x.text, x.durationSec) : []);
  });
  const clipLen = (i: number) => {
    const c = p.clips[i];
    return c?.url && c.kind !== 'image' ? p.clipDur[c.url] : undefined;
  };
  const reel: FixReel = {
    scenes: p.scenes.map((sc, i) => ({
      scene: sc, lines: lines[i], hasNarration: Boolean(p.payload[i]?.narrationUrl),
      kind: p.clips[i]?.url ? p.clips[i]?.kind ?? 'video' : null, source: p.sources[i],
    })),
    times: sceneTimes(p.scenes.map((sc, i) => plannedLength(sc, p.payload[i]?.narrationUrl ? p.payload[i]?.durationSec : undefined, clipLen(i))), p.durationSec),
    music: p.music, captions: p.captions, withNarration: p.withNarration,
  };
  const missing = idx.filter((i) => !p.clips[i]?.url && p.clips[i]?.status !== 'running' && p.clips[i]?.status !== 'queued');
  const needVoice = p.withNarration
    // a narration that was read but not saved is not read again (that would be paid again for a storage problem —
    // the scene card says to sign in and try again); one being read now is not counted twice
    ? idx.filter((i) => !p.narr[i]?.busy && (p.outdated[i] || Boolean(p.scenes[i].voiceover?.trim() && !p.narr[i]?.url)))
    : [];
  return { reel, lines, missing, needVoice };
}
