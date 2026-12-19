/**
 * "תיקון ריל" (2.144, studio/fix.ts): where each scene sits in the finished video, the reel as the AI reads it, the AI's
 * changes made safe (only real scenes / lines, numbers in range, one move or removal), the changes applied to the reel
 * without losing what each scene already has, and whether the file still matches what is set now.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reelFixPrompt } from '../src/lib/services/prompts';
import {
  applyFix, cleanFixOps, describeFix, fixKey, fixSignature, fixView, plannedLength, reelSummary, sceneAt, sceneTimes, type FixReel,
} from '../src/features/reels/studio/fix';
import type { CaptionCue, ReelScene } from '../src/types';

const sc = (onScreen: string, extra: Partial<ReelScene> = {}): ReelScene => ({ role: 'hook', seconds: 5, onScreen, voiceover: `v-${onScreen}`, visual: `vis-${onScreen}`, videoPrompt: '', ...extra } as ReelScene);
const cue = (text: string, start = 0, end = 1): CaptionCue => ({ text, start, end });
const music = { mediaId: 'm', url: 'https://x/m.mp3', name: 'שיר', volume: 0.3 };
const captions = { enabled: true, position: 'bottom' as const, size: 'lg' as const };

const reel = (): FixReel => ({
  scenes: [
    { scene: sc('אחת'), lines: [cue('שלום'), cue('מבצה גדול', 1, 2)], hasNarration: true, kind: 'video' },
    { scene: sc('שתיים', { motion: 'zoom_in' }), lines: [], hasNarration: false, kind: 'image' },
    { scene: sc('שלוש'), lines: [cue('סוף')], hasNarration: true, kind: 'video' },
  ],
  times: sceneTimes([5, 4, 6], 30),
  music, captions, withNarration: true,
});

test('scene times are stretched to the real length of the file, and the playing scene is found', () => {
  const t = sceneTimes([5, 5], 20);
  assert.deepEqual(t, [{ start: 0, end: 10 }, { start: 10, end: 20 }]);
  assert.deepEqual(sceneTimes([2, 0, NaN]), [{ start: 0, end: 2 }, { start: 2, end: 6 }, { start: 6, end: 10 }]);
  assert.equal(sceneAt(t, 0), 0);
  assert.equal(sceneAt(t, 9.9), 0);
  assert.equal(sceneAt(t, 10), 1);
  assert.equal(sceneAt(t, 99), 1);
});

test('planned length follows the renderer: narration sets the pace, else the scene\'s own seconds', () => {
  assert.equal(plannedLength(sc('a', { seconds: 8 })), 8);
  assert.equal(plannedLength(sc('a', { seconds: 8 }), 5), 5.4);
  assert.equal(plannedLength(sc('a', { seconds: 8 }), 1), 3);
  assert.equal(plannedLength(sc('a', { seconds: 0 })), 4);
});

test('the summary numbers scenes and lines from 1, with what the reel shows', () => {
  const s = reelSummary(reel());
  assert.match(s, /סצנה 1 .*שניות 0–10/);
  assert.match(s, /כתובית 2: "מבצה גדול"/);
  assert.match(s, /סצנה 2 .*תמונה .*zoom_in/);
  assert.match(s, /מוזיקה: "שיר", עוצמה 30%/);
  assert.match(s, /כתוביות: פועלות, למטה, גודל גדול/);
  const p = reelFixPrompt({ name: 'העסק' } as any, { summary: s, request: 'תקנו את המבצע' });
  assert.match(p, /תקנו את המבצע/);
  assert.match(p, /"changes"/);
});

test('the AI\'s changes: only real scenes and lines, numbers in range, 1-based turned 0-based', () => {
  const r = reel();
  const ops = cleanFixOps({ changes: [
    { op: 'caption', scene: 1, line: 2, text: 'מבצע גדול' },
    { op: 'caption', scene: 2, line: 1, text: 'אין שורה כזו' },
    { op: 'onScreen', scene: 9, text: 'אין סצנה כזו' },
    { op: 'onScreen', scene: 3, text: 'x'.repeat(161) },
    { op: 'seconds', scene: 2, seconds: 1 },
    { op: 'seconds', scene: 2, seconds: 6.4 },
    { op: 'motion', scene: 2, motion: 'spin' },
    { op: 'musicVolume', volume: 15 },
    { op: 'captions', position: 'middle', size: 'huge' },
    { op: 'captions' },
    { op: 'delete_everything' },
    { op: 'caption', scene: 1, line: 2, text: 'מבצע גדול' },
  ] }, r);
  assert.deepEqual(ops, [
    { op: 'caption', scene: 0, line: 1, text: 'מבצע גדול' },
    { op: 'seconds', scene: 1, seconds: 6 },
    { op: 'musicVolume', volume: 15 },
    { op: 'captions', position: 'middle' },
  ]);
  assert.deepEqual(cleanFixOps(null, r), []);
  assert.deepEqual(cleanFixOps({ changes: [{ op: 'musicOff' }] }, { ...r, music: null }), []);
});

test('one move or removal at most, and a removed scene takes its other changes with it', () => {
  const ops = cleanFixOps({ changes: [
    { op: 'onScreen', scene: 2, text: 'לא יישאר' },
    { op: 'remove', scene: 2 },
    { op: 'move', scene: 1, to: 3 },
    { op: 'onScreen', scene: 1, text: 'נשאר' },
  ] }, { ...reel(), withNarration: false });
  assert.deepEqual(ops, [{ op: 'remove', scene: 1 }, { op: 'onScreen', scene: 0, text: 'נשאר' }]);
  assert.deepEqual(cleanFixOps({ changes: [{ op: 'remove', scene: 1 }] }, { scenes: [reel().scenes[0]], music: null }), []);
});

test('with narration the on-screen line is not in the video: not shown to the AI, not offered, not accepted', () => {
  const withN = reel();
  assert.doesNotMatch(reelSummary(withN), /כיתוב על המסך/);
  assert.match(reelSummary({ ...withN, withNarration: false }), /כיתוב על המסך: "אחת"/);
  assert.deepEqual(cleanFixOps({ changes: [{ op: 'onScreen', scene: 1, text: 'x' }] }, withN), []);
  assert.deepEqual(cleanFixOps({ changes: [{ op: 'voiceover', scene: 1, text: 'x' }] }, { ...withN, withNarration: false }), []);
  const b = { name: 'העסק' } as any;
  // the op stays listed (a text card is drawn from it), but only for scenes the summary shows it for
  assert.match(reelFixPrompt(b, { summary: '', request: 'x', withNarration: true }), /"op":"onScreen".*רק לסצנה שברשימה מופיע לה/);
  assert.match(reelFixPrompt(b, { summary: '', request: 'x', withNarration: true }), /"op":"voiceover"/);
  assert.match(reelFixPrompt(b, { summary: '', request: 'x', withNarration: false }), /"op":"onScreen"/);
  assert.doesNotMatch(reelFixPrompt(b, { summary: '', request: 'x', withNarration: false }), /"op":"voiceover"/);
});

test('paid changes are marked', () => {
  assert.equal(describeFix({ op: 'voiceover', scene: 0, text: 'x' }).paid, true);
  assert.equal(describeFix({ op: 'newVisual', scene: 0, videoPrompt: 'p', visual: 'v' }).paid, true);
  assert.equal(describeFix({ op: 'onScreen', scene: 0, text: 'x' }).paid, false);
  assert.match(describeFix({ op: 'caption', scene: 1, line: 0, text: 'x' }).text, /סצנה 2, כתובית 1/);
});

const state = () => ({
  scenes: [sc('a'), sc('b'), sc('c')],
  maps: {
    clips: { 0: { status: 'done', url: 'https://x/a.mp4', kind: 'video' }, 1: { status: 'done', url: 'https://x/b.png', kind: 'image' }, 2: { status: 'done', url: 'https://x/c.mp4', kind: 'video' } } as any,
    photos: { 1: 'p1' } as Record<number, string | null>,
    imageMode: { 1: true },
    narr: { 0: { url: 'https://x/n0.mp3' }, 2: { url: 'https://x/n2.mp3' } } as any,
    sceneCaps: { 2: [cue('ערוך')] } as Record<number, CaptionCue[]>,
  },
  lines: [[cue('שלום'), cue('מבצה')], [], [cue('ערוך')]],
  music, captions,
});

test('changes inside scenes: texts, a caption line (the others kept), music and captions', () => {
  const r = applyFix(state(), [
    { op: 'onScreen', scene: 0, text: 'חדש' },
    { op: 'voiceover', scene: 2, text: 'קריינות חדשה' },
    { op: 'caption', scene: 0, line: 1, text: 'מבצע' },
    { op: 'musicVolume', volume: 10 },
    { op: 'captions', size: 'md' },
  ]);
  assert.equal(r.scenes[0].onScreen, 'חדש');
  assert.equal(r.scenes[2].voiceover, 'קריינות חדשה');
  assert.deepEqual(r.maps.sceneCaps[0], [cue('שלום'), cue('מבצה'.replace('ה', 'ע'))]);
  // read again: the edited lines were of the old words, so they go (the new narration makes its own)
  assert.equal(r.maps.sceneCaps[2], undefined);
  assert.equal(r.music?.volume, 0.1);
  assert.deepEqual(r.captions, { ...captions, size: 'md' });
  assert.deepEqual(r.renarrate, [2]);
  assert.deepEqual(r.redraw, []);
  // what was there is not changed in place
  assert.equal(state().scenes[0].onScreen, 'a');
});

test('a new picture drops the scene\'s clip, own photo and its captions — nothing else', () => {
  const r = applyFix(state(), [{ op: 'newVisual', scene: 1, videoPrompt: 'a woman smiling', visual: 'אישה מחייכת' }]);
  assert.equal(r.maps.clips[1], undefined);
  assert.equal(r.maps.photos[1], undefined);
  assert.ok(r.maps.clips[0] && r.maps.clips[2]);
  assert.equal(r.scenes[1].videoPrompt, 'a woman smiling');
  assert.deepEqual(r.redraw, [1]);
});

test('a move or a removal carries each scene\'s clip, narration and captions with it, counted on the reel as it was', () => {
  const m = applyFix(state(), [{ op: 'move', scene: 2, to: 0 }, { op: 'onScreen', scene: 2, text: 'הועבר' }]);
  assert.deepEqual(m.scenes.map((x) => x.onScreen), ['הועבר', 'a', 'b']);
  assert.equal(m.maps.clips[0].url, 'https://x/c.mp4');
  assert.equal(m.maps.narr[0].url, 'https://x/n2.mp3');
  assert.deepEqual(m.maps.sceneCaps[0], [cue('ערוך')]);
  assert.equal(m.maps.photos[2], 'p1');

  const v = applyFix(state(), [{ op: 'voiceover', scene: 2, text: 'x' }, { op: 'remove', scene: 0 }]);
  assert.deepEqual(v.scenes.map((x) => x.onScreen), ['b', 'c']);
  assert.equal(v.maps.clips[1].url, 'https://x/c.mp4');
  assert.deepEqual(v.renarrate, [1]);
  assert.equal(applyFix({ ...state(), scenes: [sc('a')] }, [{ op: 'remove', scene: 0 }]).scenes.length, 1);
  assert.equal(applyFix(state(), [{ op: 'musicOff' }]).music, null);
});

test('the signature changes with what reaches the file, and only with that', () => {
  const base = {
    payload: [{ url: 'https://x/a.mp4', kind: 'video', seconds: 5, narrationUrl: 'https://x/n.mp3', onScreen: 'a' }],
    sceneCaps: [null], music, captions, originalAudio: true, withNarration: true,
  };
  const s0 = fixSignature(base);
  assert.equal(fixSignature({ ...base }), s0);
  // with narration, the on-screen line is not burned — changing it does not make the file outdated
  assert.equal(fixSignature({ ...base, payload: [{ ...base.payload[0], onScreen: 'b' }] }), s0);
  assert.notEqual(fixSignature({ ...base, withNarration: false, payload: [{ ...base.payload[0], onScreen: 'b' }] }), fixSignature({ ...base, withNarration: false }));
  assert.notEqual(fixSignature({ ...base, sceneCaps: [[cue('x')]] }), s0);
  assert.notEqual(fixSignature({ ...base, music: { ...music, volume: 0.5 } }), s0);
  assert.notEqual(fixSignature({ ...base, captions: { ...captions, enabled: false } }), s0);
  assert.notEqual(fixSignature({ ...base, payload: [{ ...base.payload[0], url: 'https://x/b.mp4' }] }), s0);
});

test('ops that would land nowhere or do nothing are dropped before they reach the reel', () => {
  const r = reel();
  // with narration the length follows the voice, and a video has no camera move
  assert.deepEqual(cleanFixOps({ changes: [{ op: 'seconds', scene: 1, seconds: 6 }] }, r), []);
  assert.deepEqual(cleanFixOps({ changes: [{ op: 'seconds', scene: 2, seconds: 6 }] }, r), [{ op: 'seconds', scene: 1, seconds: 6 }]);
  assert.deepEqual(cleanFixOps({ changes: [{ op: 'motion', scene: 1, motion: 'spin' }] }, r), []);
  // a caption line of a scene whose narration is rewritten — that narration makes new lines
  assert.deepEqual(cleanFixOps({ changes: [{ op: 'voiceover', scene: 1, text: 'x' }, { op: 'caption', scene: 1, line: 1, text: 'y' }] }, r),
    [{ op: 'voiceover', scene: 0, text: 'x' }]);
  // no new picture for the business's own video or a text card
  const own: FixReel = { ...r, scenes: r.scenes.map((x, i) => ({ ...x, source: i === 0 ? 'user' : i === 1 ? 'graphic' : 'ai_video' })) };
  const ops = cleanFixOps({ changes: [1, 2, 3].map((scene) => ({ op: 'newVisual', scene, videoPrompt: 'p', visual: 'v' })) }, own);
  assert.deepEqual(ops.map((o: any) => o.scene), [2]);
  assert.match(describeFix(ops[0], own).text, /קליפ וידאו חדש/);
  // a second structural change is dropped; ops on the removed scene go with it
  assert.deepEqual(cleanFixOps({ changes: [{ op: 'remove', scene: 1 }, { op: 'move', scene: 2, to: 1 }, { op: 'onScreen', scene: 1, text: 'x' }] }, { ...r, withNarration: false }),
    [{ op: 'remove', scene: 0 }]);
});

test('a text card: its text is in the video even with narration, and changing it redraws the card', () => {
  const card: FixReel = { ...reel(), scenes: reel().scenes.map((x, i) => (i === 1 ? { ...x, source: 'graphic' as const } : x)) };
  assert.match(reelSummary(card), /הטקסט על הכרטיס: "שתיים"/);
  assert.deepEqual(cleanFixOps({ changes: [{ op: 'onScreen', scene: 2, text: 'מבצע' }] }, card), [{ op: 'onScreen', scene: 1, text: 'מבצע' }]);
  assert.match(describeFix({ op: 'onScreen', scene: 1, text: 'מבצע' }, card).text, /יצויר מחדש/);
  const st = state();
  st.scenes[1] = sc('b', { source: 'graphic' } as any);
  const r = applyFix(st, [{ op: 'onScreen', scene: 1, text: 'מבצע' }]);
  assert.equal(r.scenes[1].onScreen, 'מבצע');
  assert.equal(r.maps.clips[1], undefined);
  assert.deepEqual(r.redraw, [1]);
});

test('applying: ops on scenes that are gone are skipped; a new picture keeps narration lines', () => {
  const r = applyFix(state(), [{ op: 'onScreen', scene: 7, text: 'x' }, { op: 'move', scene: 0, to: 9 }, { op: 'caption', scene: 5, line: 0, text: 'x' }]);
  assert.deepEqual(r.scenes.map((x) => x.onScreen), ['a', 'b', 'c']);
  assert.deepEqual(r.renarrate, []);
  // scene 2 has narration and edited lines: a new picture does not touch the words
  const n = applyFix(state(), [{ op: 'newVisual', scene: 2, videoPrompt: 'p', visual: 'v' }]);
  assert.deepEqual(n.maps.sceneCaps[2], [cue('ערוך')]);
  assert.deepEqual(n.redraw, [2]);
});

test('planned length uses the real clip length the renderer uses', () => {
  assert.equal(plannedLength(sc('a', { seconds: 8 }), undefined, 6.2), 6.2);
  assert.equal(plannedLength(sc('a', { seconds: 8 }), 5, 2), 5.4);
  assert.equal(plannedLength(sc('a', { seconds: 8 }), 1, 2), 2);
});

test('a suggestion stays valid while times, clip kinds and narration settle; any word change invalidates it', () => {
  const r = reel();
  const k = fixKey(r);
  assert.equal(fixKey({ ...r, times: sceneTimes([5.04, 4, 6], 31) }), k);
  assert.equal(fixKey({ ...r, scenes: r.scenes.map((x, i) => (i === 1 ? { ...x, kind: null, hasNarration: true } : x)) }), k);
  assert.notEqual(fixKey({ ...r, scenes: r.scenes.map((x, i) => (i === 1 ? { ...x, scene: { ...x.scene, onScreen: 'אחר' } } : x)) }), k);
  assert.notEqual(fixKey({ ...r, scenes: [r.scenes[1], r.scenes[0], r.scenes[2]] }), k);
  assert.notEqual(fixKey({ ...r, music: null }), k);
});

test('"no motion" on a text card is not offered (the card always moves)', () => {
  const card: FixReel = { ...reel(), scenes: reel().scenes.map((x, i) => (i === 1 ? { ...x, source: 'graphic' as const } : x)) };
  assert.deepEqual(cleanFixOps({ changes: [{ op: 'motion', scene: 2, motion: 'none' }] }, card), []);
  assert.deepEqual(cleanFixOps({ changes: [{ op: 'motion', scene: 2, motion: 'pan_left' }] }, card), [{ op: 'motion', scene: 1, motion: 'pan_left' }]);
});

test('the fix screen\'s view: lines as burned, real clip lengths, what needs a picture, what needs reading', () => {
  const scenes = [sc('a', { seconds: 5 }), sc('b', { seconds: 6 }), sc('c', { seconds: 4 }), sc('d', { voiceover: '' })];
  const base = () => ({
    scenes,
    clips: {} as any, narr: {} as any, payload: [{}, {}, {}, {}], sources: ['ai_video', 'user', 'ai_video', 'graphic'] as any,
    sceneCaps: {}, clipDur: {}, outdated: [false, false, false, false], withNarration: true, music, captions,
  });
  const v = fixView({
    scenes,
    clips: { 0: { status: 'done', url: 'https://x/a.mp4', kind: 'video' }, 1: { status: 'done', url: 'https://x/b.mp4', kind: 'video' }, 2: { status: 'running' } } as any,
    narr: { 0: { url: 'https://x/n0.mp3', persisted: true, durationSec: 4 }, 1: { url: 'blob:n1' }, 2: { busy: true } } as any,
    payload: [{ narrationUrl: 'https://x/n0.mp3', text: 'שלום לכולם', durationSec: 4 }, {}, {}, {}],
    sources: ['ai_video', 'user', 'ai_video', 'graphic'],
    sceneCaps: { 1: [cue('ערוך')] },
    clipDur: { 'https://x/b.mp4': 2.5 },
    outdated: [true, false, false, false],
    withNarration: true, durationSec: undefined, music, captions,
  });
  // narration lines from the narration; edited lines win; none otherwise
  assert.ok(v.lines[0].length > 0);
  assert.deepEqual(v.lines[1], [cue('ערוך')]);
  assert.deepEqual(v.lines[2], []);
  assert.deepEqual(v.reel.scenes.map((x) => x.kind), ['video', 'video', null, null]);
  assert.equal(v.reel.scenes[1].source, 'user');
  // scene 1: narration 4s → 4.4; scene 2: no narration, real clip length 2.5 (not its 6 seconds)
  assert.deepEqual(v.reel.times.slice(0, 2), [{ start: 0, end: 4.4 }, { start: 4.4, end: 6.9 }]);
  // scene 3 is being made; scene 4 has nothing
  assert.deepEqual(v.missing, [3]);
  // scene 1 outdated; scene 2 read but not saved — not read (and paid) again; scene 3 busy; scene 4 has no text
  assert.deepEqual(v.needVoice, [0]);
  // an outdated narration being read right now is not counted twice; a failed one (no file) and one never read are
  const again = fixView({ ...base(), narr: { 0: { url: 'https://x/n0.mp3', persisted: true, busy: true }, 1: { error: 'x' } } as any, outdated: [true, false, false, false] });
  assert.deepEqual(again.needVoice, [1, 2]);
  assert.deepEqual(fixView({ ...({} as any), scenes, clips: {}, narr: {}, payload: [], sources: [], sceneCaps: {}, clipDur: {}, outdated: [], withNarration: false, music: null, captions }).needVoice, []);
});
