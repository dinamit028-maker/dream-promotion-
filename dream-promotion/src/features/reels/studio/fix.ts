import type { CaptionCue, ReelProject, ReelScene, SceneMotion } from '@/types';
import { roleLabel } from './parts';
import { remapScenes, removeScene, type SceneMaps } from './scenes';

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

/** a scene's planned length, the way the renderer measures it */
export function plannedLength(sc: ReelScene, narrationSec?: number): number {
  const own = sc.seconds || 4;
  return narrationSec && narrationSec > 0 ? Math.max(narrationSec + 0.4, Math.min(own, 3)) : own;
}

/** the scene the video is at */
export function sceneAt(times: { start: number; end: number }[], t: number): number {
  for (let i = times.length - 1; i >= 0; i--) if (t >= times[i].start - 0.01) return i;
  return 0;
}

const clip = (s: unknown, max: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** The reel as the AI reads it: numbered scenes (from 1, the way people talk), their times, texts and caption lines. */
export function reelSummary(r: FixReel): string {
  const out: string[] = [];
  r.scenes.forEach((s, i) => {
    const t = r.times[i];
    out.push(`סצנה ${i + 1} (${roleLabel(s.scene.role, i)}) · שניות ${t?.start ?? 0}–${t?.end ?? 0} · ${s.kind === 'image' ? 'תמונה' : s.kind === 'video' ? 'וידאו' : 'בלי קליפ'}`
      + `${s.kind === 'image' ? ` · תנועת מצלמה: ${s.scene.motion ?? 'zoom_in'}` : ''} · אורך מתוכנן ${s.scene.seconds || 4} שנ׳`);
    // with narration the captions come from the narration: the on-screen line is not in the video
    if (!r.withNarration) out.push(`  כיתוב על המסך: "${clip(s.scene.onScreen, 160)}"`);
    if (r.withNarration) out.push(`  קריינות: "${clip(s.scene.voiceover, 400)}"${s.hasNarration ? '' : ' (עוד לא הוקראה)'}`);
    out.push(`  מה רואים: ${clip(s.scene.visual, 200) || '—'}`);
    s.lines.slice(0, 20).forEach((c, k) => out.push(`  כתובית ${k + 1}: "${clip(c.text, 120)}"`));
  });
  out.push(`מוזיקה: ${r.music ? `"${clip(r.music.name, 60)}", עוצמה ${Math.round(r.music.volume * 100)}%` : 'אין'}`);
  out.push(`כתוביות: ${r.captions.enabled ? `פועלות, ${r.captions.position === 'middle' ? 'באמצע' : 'למטה'}, גודל ${r.captions.size === 'md' ? 'בינוני' : 'גדול'}` : 'כבויות'}`);
  return out.join('\n');
}

/**
 * The AI's answer made safe: only the changes above, only scenes and lines that exist, texts trimmed, numbers in range.
 * The model counts scenes and lines from 1 (as in the summary) — turned to 0-based here. Anything else is dropped.
 */
export function cleanFixOps(raw: unknown, r: Pick<FixReel, 'scenes' | 'music'> & { withNarration?: boolean }): FixOp[] {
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
      // with narration the on-screen line never reaches the video — a change to it would fix nothing
      case 'onScreen': { const t = text(c.text, 160); if (s !== null && t && !r.withNarration) push({ op: 'onScreen', scene: s, text: t }); break; }
      case 'voiceover': { const t = text(c.text, 600); if (s !== null && t && r.withNarration !== false) push({ op: 'voiceover', scene: s, text: t }); break; }
      case 'caption': {
        const line = Math.round(Number(c.line)) - 1;
        const t = text(c.text, 120);
        if (s !== null && t && Number.isInteger(line) && line >= 0 && line < r.scenes[s].lines.length) push({ op: 'caption', scene: s, line, text: t });
        break;
      }
      case 'seconds': { const v = Math.round(Number(c.seconds)); if (s !== null && v >= 2 && v <= 30) push({ op: 'seconds', scene: s, seconds: v }); break; }
      case 'motion': if (s !== null && MOTIONS.includes(c.motion)) push({ op: 'motion', scene: s, motion: c.motion }); break;
      case 'move': { const to = sceneOf(c.to); if (s !== null && to !== null && to !== s) push({ op: 'move', scene: s, to }); break; }
      case 'remove': if (s !== null && n > 1) push({ op: 'remove', scene: s }); break;
      case 'newVisual': {
        const p = text(c.videoPrompt, 900), v = text(c.visual, 200);
        if (s !== null && p && v) push({ op: 'newVisual', scene: s, videoPrompt: p, visual: v });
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
  // a scene that goes away takes its other changes with it (they would land on the scene that slides into its place)
  const removed = new Set(out.filter((o) => o.op === 'remove').map((o) => (o as { scene: number }).scene));
  const kept = out.filter((o) => o.op === 'remove' || !('scene' in o) || !removed.has(o.scene));
  // at most one move or removal: two of them would count scenes after the first one moved
  let structural = 0;
  return kept.filter((o) => (o.op === 'move' || o.op === 'remove' ? ++structural <= 1 : true));
}

/** a change in plain Hebrew, and whether it costs (a new picture or a new narration) */
export function describeFix(o: FixOp): { text: string; paid: boolean } {
  const sc = (i: number) => `סצנה ${i + 1}`;
  switch (o.op) {
    case 'onScreen': return { text: `${sc(o.scene)}: הכיתוב על המסך ← "${o.text}"`, paid: false };
    case 'voiceover': return { text: `${sc(o.scene)}: טקסט הקריינות ← "${o.text}" (הקראה מחדש)`, paid: true };
    case 'caption': return { text: `${sc(o.scene)}, כתובית ${o.line + 1} ← "${o.text}"`, paid: false };
    case 'seconds': return { text: `${sc(o.scene)}: אורך ${o.seconds} שניות`, paid: false };
    case 'motion': return { text: `${sc(o.scene)}: ${MOTION_HE[o.motion]}`, paid: false };
    case 'move': return { text: `${sc(o.scene)} עוברת למקום ${o.to + 1}`, paid: false };
    case 'remove': return { text: `מחיקת ${sc(o.scene)}`, paid: false };
    case 'newVisual': return { text: `${sc(o.scene)}: תמונה חדשה — ${o.visual}`, paid: true };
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
export function fixSignature(p: {
  payload: { url: string; kind: string; seconds?: number; motion?: string; narrationUrl?: string; onScreen?: string; keepAudio?: boolean }[];
  sceneCaps: (CaptionCue[] | null)[]; music: ReelProject['music']; captions: ReelProject['captions']; originalAudio: boolean; withNarration: boolean;
}): string {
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
 * it): first what changes inside a scene, then the one move or removal. A caption line edit keeps the scene's other
 * lines as they were burned (`lines`). A new picture drops the scene's clip, own photo and the captions transcribed
 * from it — it is made again. Nothing else is touched.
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
  for (const o of ops) {
    switch (o.op) {
      case 'onScreen': scenes[o.scene] = { ...scenes[o.scene], onScreen: o.text }; break;
      case 'voiceover': scenes[o.scene] = { ...scenes[o.scene], voiceover: o.text }; renarrate.add(o.scene); break;
      case 'seconds': scenes[o.scene] = { ...scenes[o.scene], seconds: o.seconds }; break;
      case 'motion': scenes[o.scene] = { ...scenes[o.scene], motion: o.motion }; break;
      case 'newVisual':
        scenes[o.scene] = { ...scenes[o.scene], videoPrompt: o.videoPrompt, visual: o.visual };
        delete maps.clips[o.scene]; delete maps.photos[o.scene]; delete maps.sceneCaps[o.scene];
        redraw.add(o.scene);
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
  const structural = ops.find((o) => o.op === 'move' || o.op === 'remove');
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
