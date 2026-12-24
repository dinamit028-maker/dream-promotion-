'use client';
import { useEffect, useRef, useState } from 'react';
import { AIService } from '@/lib/services';
import { aiErrorMessage } from '@/lib/errors';
import { Button, Card, Textarea } from '@/components/ui/primitives';
import { AdapterNote, Spinner } from '@/components/ui/feedback';
import { MicButton } from '@/components/ui/MicButton';
import { cx } from '@/lib/utils';
import type { BrandProfile } from '@/types';
import { cleanFixOps, describeFix, fixKey, reelSummary, sceneAt, type FixOp, type FixReel } from './fix';
import { roleLabel } from './parts';

/**
 * "תיקון ריל" (2.144): the finished reel on one side, its scenes in a row — a tap on a scene jumps the video there and
 * opens that scene's tools below (the studio's own SceneCard). Or: say what is wrong, and the AI suggests changes to
 * this same reel, each one ticked or not before anything changes. The video itself changes only on "יצירת הריל המתוקן".
 */
export function FixPanel({
  brand, aiReady, finalUrl, reel, thumbs, selected, onSelect, dirty, missing, missingCost, needVoice, busy, rendering, onApply, onRedraw, onRenarrate,
  onExit, onDuration,
}: {
  brand: BrandProfile; aiReady: boolean | null;
  finalUrl: string;
  reel: FixReel;
  /** each scene's clip (or still) for its thumbnail */
  thumbs: { url?: string; kind?: 'video' | 'image' }[];
  selected: number; onSelect: (i: number) => void;
  /** something changed since the video was made */
  dirty: boolean;
  /** scenes without a picture (a new one was asked for) */
  missing: number[];
  /** what making them is estimated to cost (dollars), 0 = free */
  missingCost: number;
  /** scenes whose narration is missing or no longer matches its text */
  needVoice: number[];
  /** something is being made (a clip, a narration, the video): the reel must not move under it */
  busy: boolean;
  /** the video itself is being made */
  rendering: boolean;
  onApply: (ops: FixOp[]) => void;
  onRedraw: () => void;
  onRenarrate: () => void;
  onExit: () => void;
  /** a scene's video clip reported its real length (the renderer uses it) */
  onDuration: (url: string, sec: number) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [at, setAt] = useState(0);
  const [request, setRequest] = useState('');
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // `of`: the reel as the AI saw it — its scene numbers mean those scenes only
  const [answer, setAnswer] = useState<{ summary: string; unsupported: string; ops: FixOp[]; raw: unknown[]; of: string } | null>(null);
  const [chosen, setChosen] = useState<boolean[]>([]);
  const [stale, setStale] = useState(false);
  const now = fixKey(reel);

  // a different reel (another project) clears an old suggestion
  useEffect(() => { setAnswer(null); setChosen([]); setStale(false); }, [finalUrl]);
  // the reel changed since the suggestion (a scene edited, moved, removed): its numbers no longer point at the same scenes
  useEffect(() => {
    if (answer && answer.of !== now) { setAnswer(null); setChosen([]); setStale(true); }
  }, [answer, now]);

  const jump = (i: number) => {
    onSelect(i);
    const v = video.current;
    if (v && reel.times[i]) {
      v.currentTime = reel.times[i].start + 0.05; v.pause();
      v.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  };

  async function ask() {
    const text = request.trim();
    if (!text) return;
    setAsking(true); setError(null); setAnswer(null); setStale(false);
    const of = now;
    try {
      const r = await AIService.reelFix(brand, { summary: reelSummary(reel), request: text, withNarration: reel.withNarration });
      const ops = cleanFixOps(r, reel);
      const raw = Array.isArray(r?.changes) ? r.changes : [];
      setAnswer({ summary: String(r?.summary ?? '').slice(0, 300), unsupported: String(r?.unsupported ?? '').slice(0, 300), ops, raw, of });
      setChosen(ops.map(() => true));
    } catch (e: any) { setError(aiErrorMessage(e.code, e.message)); }
    finally { setAsking(false); }
  }

  function apply() {
    if (!answer || busy || answer.of !== now) return;
    // checked again against the reel as it is now (a clip that finished can change what a scene accepts)
    const valid = new Set(cleanFixOps({ changes: answer.raw }, reel).map((o) => JSON.stringify(o)));
    const ops = answer.ops.filter((o, k) => chosen[k] && valid.has(JSON.stringify(o)));
    if (!ops.length) return;
    onApply(ops);
    setAnswer(null); setChosen([]); setRequest('');
  }

  const playing = sceneAt(reel.times, at);
  const picked = answer ? answer.ops.filter((_, k) => chosen[k]) : [];

  return (
    <Card className="mb-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <strong className="block font-display text-lg">תיקון הריל</strong>
          <span className="text-sm text-muted">מתקנים את מה שלא טוב בסרטון הזה — בלי ליצור אותו מההתחלה.</span>
        </div>
        <Button size="sm" variant="ghost" onClick={onExit} disabled={rendering}>לכל השלבים</Button>
      </div>

      <div className="mt-4 grid items-start gap-4 sm:grid-cols-[220px_minmax(0,1fr)]">
        <video ref={video} key={finalUrl} src={`${finalUrl}#t=0.1`} preload="metadata" controls playsInline
          aria-label="הריל הנוכחי" onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)}
          className="aspect-9/16 w-full rounded-xl bg-black object-cover" />

        <div className="min-w-0">
          <p className="text-sm font-semibold">הסצנות — לחיצה קופצת לסצנה בסרטון ופותחת את הכלים שלה</p>
          <ul className="mt-2 flex gap-2 overflow-x-auto pb-2" aria-label="סצנות הריל">
            {reel.scenes.map((s, i) => {
              const t = thumbs[i];
              return (
                <li key={i} className="shrink-0">
                  <button type="button" onClick={() => jump(i)} aria-pressed={selected === i}
                    aria-label={`סצנה ${i + 1}: ${roleLabel(s.scene.role, i)}${playing === i ? ' (מתנגנת עכשיו)' : ''}`}
                    className={cx('block w-20 rounded-xl border-2 p-1 text-start', selected === i ? 'border-primary' : 'border-line',
                      playing === i && selected !== i && 'border-dashed')}>
                    {t?.url
                      ? t.kind === 'image'
                        ? <img src={t.url} alt="" className="aspect-9/16 w-full rounded-lg object-cover" />
                        : <video src={`${t.url}#t=0.1`} preload="metadata" muted playsInline aria-hidden className="aspect-9/16 w-full rounded-lg bg-black object-cover"
                          onLoadedMetadata={(e) => { const d = e.currentTarget.duration; if (t.url && Number.isFinite(d) && d > 0) onDuration(t.url, d); }} />
                      : <span className="flex aspect-9/16 w-full items-center justify-center rounded-lg border border-dashed border-line text-xs text-muted">חסר</span>}
                    <span className="mt-1 block truncate text-xs">{i + 1}. {roleLabel(s.scene.role, i)}</span>
                    <span className="block text-xs text-muted"><bdi dir="ltr">{reel.times[i]?.start.toFixed(1)}–{reel.times[i]?.end.toFixed(1)}</bdi> שנ׳</span>
                  </button>
                </li>
              );
            })}
          </ul>

          <div className="mt-3 rounded-2xl bg-surface-2 p-3">
            <label htmlFor="reel-fix-request" className="block text-sm font-semibold">מה לא טוב בסרטון?</label>
            <Textarea id="reel-fix-request" className="mt-2 min-h-20" value={request} maxLength={1500}
              placeholder="למשל: בסצנה 2 כתוב 'מבצה' במקום 'מבצע', והמוזיקה חזקה מדי"
              onChange={(e) => setRequest(e.target.value)} />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <MicButton label="לספר בקול" onText={(t) => setRequest((r) => (r ? `${r} ${t}` : t))} />
              <Button size="sm" variant="primary" onClick={ask} disabled={asking || busy || !request.trim() || aiReady === false}>
                {asking ? <><Spinner />בודק…</> : 'הצעת תיקונים'}
              </Button>
            </div>
            {aiReady === false && <p className="mt-2 text-xs text-muted">ה-AI לא מחובר — אפשר לתקן ידנית בכלים של כל סצנה.</p>}
            {error && <div className="mt-3"><AdapterNote title="לא הצלחנו להציע תיקונים.">{error}</AdapterNote></div>}
            {stale && <p className="mt-2 text-sm" role="status">הריל השתנה מאז ההצעה, ולכן היא בוטלה — בקשו שוב.</p>}

            {answer && (
              <div className="mt-3">
                {answer.summary && <p className="text-sm">{answer.summary}</p>}
                {answer.ops.length === 0
                  ? <p className="mt-2 text-sm text-muted">לא נמצא שינוי שאפשר לעשות בכלים של הריל. נסו לכתוב אחרת, או תקנו ידנית בסצנה.</p>
                  : (
                    <fieldset className="mt-2">
                      <legend className="text-sm font-semibold">התיקונים המוצעים — מסמנים מה לעשות</legend>
                      <ul className="mt-1 grid gap-1">
                        {answer.ops.map((o, k) => {
                          const d = describeFix(o, reel);
                          return (
                            <li key={k}>
                              <label className="flex items-start gap-2 text-sm">
                                <input type="checkbox" className="mt-1" checked={chosen[k] ?? false}
                                  onChange={(e) => setChosen((c) => c.map((v, n) => (n === k ? e.target.checked : v)))} />
                                <span dir="auto">{d.text}{d.paid && <span className="ms-1 text-xs font-semibold text-(--warn,#b45309)">· בתשלום</span>}</span>
                              </label>
                            </li>
                          );
                        })}
                      </ul>
                    </fieldset>
                  )}
                {answer.unsupported && <p className="mt-2 text-xs text-muted" dir="auto">לא נעשה: {answer.unsupported}</p>}
                {answer.ops.length > 0 && busy && <p className="mt-2 text-xs text-muted">אפשר להחיל כשמה שנוצר עכשיו יסתיים.</p>}
                {answer.ops.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" variant="primary" onClick={apply} disabled={!picked.length || busy}>החלת התיקונים שסומנו</Button>
                    <Button size="sm" variant="ghost" onClick={() => { setAnswer(null); setChosen([]); }}>ביטול</Button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {(missing.length > 0 || needVoice.length > 0 || dirty) && (
        <div className="mt-4 grid gap-2">
          {missing.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-(--warn-soft,#fff4e0) p-3 text-sm">
              <span className="flex-1" role="status">
                {missing.length === 1 ? `סצנה ${missing[0] + 1} צריכה תמונה או קליפ חדשים.` : `${missing.length} סצנות צריכות תמונה או קליפ חדשים.`}
                {' '}{missingCost > 0 ? <>עלות משוערת: <bdi dir="ltr">${missingCost.toFixed(2)}</bdi>.</> : 'בלי עלות.'}
              </span>
              <Button size="sm" variant="primary" onClick={onRedraw} disabled={busy}>{busy ? <><Spinner />יוצר…</> : 'יצירת מה שחסר'}</Button>
            </div>
          )}
          {needVoice.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-(--warn-soft,#fff4e0) p-3 text-sm">
              <span className="flex-1" role="status">{needVoice.length === 1 ? `סצנה ${needVoice[0] + 1} צריכה הקראה חדשה.` : `${needVoice.length} סצנות צריכות הקראה חדשה.`}</span>
              <Button size="sm" variant="primary" onClick={onRenarrate} disabled={busy}>{busy ? <><Spinner />מקריא…</> : 'קריינות מחדש'}</Button>
            </div>
          )}
          {dirty && !missing.length && <p className="text-sm font-semibold" role="status">יש תיקונים שעוד לא נכנסו לסרטון — למטה: "יצירת הריל המתוקן".</p>}
        </div>
      )}
    </Card>
  );
}
