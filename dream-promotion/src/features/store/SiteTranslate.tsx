'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/primitives';
import { Modal, Spinner } from '@/components/ui/feedback';
import { AIService } from '@/lib/services/ai.service';
import { storeGlossary } from './data';
import { LANG_DIR, LANG_IN, LANG_LABEL, TR_SPECS, type Lang } from './i18n';
import { Notice } from './ui';
import {
  batchJobs, planCounts, runBatches, summarize, TR_KIND_HE, TR_KINDS, type Job, type RunResult, type RunSummary, type Unit,
} from './site-translate';
import { loadSitePlan, saveSiteBatch } from './site-translate-run';
import { useAiAvailable } from './TrAi';

type Phase =
  | { t: 'loading' }
  | { t: 'error'; message: string }
  | { t: 'ready'; units: Unit[]; storeId: string; own: Lang }
  | { t: 'running'; done: number; total: number; stopping: boolean }
  | { t: 'done'; summary: RunSummary[]; stopped: RunResult['stopped']; policies: number; theme: boolean };

/** a field's Hebrew label, for the summary */
function fieldLabel(j: Job): string {
  if (j.kind === 'menu') return `קישור ${Number(j.path) + 1}`;
  if (j.kind === 'theme') return 'טקסט';
  const entity = j.kind === 'policy' ? 'page' : j.kind;
  return (TR_SPECS[entity as keyof typeof TR_SPECS]?.fields.find((f) => f.key === j.path)?.label) ?? j.path;
}

/**
 * 2.140: "✨ תרגום כל האתר" for one of the store's other languages (in "שפות האתר"). The dialog says what will be translated
 * (per kind) and that it uses the business's AI quota; then it runs here, in the browser, request after request — with progress
 * and a stop button. Only empty fields are filled (a second run goes on from where the first stopped and overwrites nothing), and
 * everything is saved through the screens' own paths (site-translate-run.ts). A page is published in the language when it is
 * published in the default one and the language had nothing of it before; a policy never is — the owner checks it and publishes it by hand. The design's texts go into the
 * design's draft (not published).
 */
export function SiteTranslate({ lang, disabled, onDone }: { lang: Exclude<Lang, 'he'>; disabled?: boolean; onDone: () => void | Promise<void> }) {
  const ok = useAiAvailable();
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>({ t: 'loading' });
  const stop = useRef(false);
  const ran = useRef(false);
  const h = useId();
  const running = phase.t === 'running';
  // leaving the screen stops the run (after the request in flight — what was saved stays saved)
  useEffect(() => () => { stop.current = true; }, []);
  // closing or reloading the tab while it runs: the browser asks first
  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [running]);
  if (!ok) return null;

  const plan = async () => {
    setPhase({ t: 'loading' });
    const r = await loadSitePlan(lang);
    setPhase(r.ok ? { t: 'ready', ...r.data } : { t: 'error', message: r.error });
  };
  const start = () => { setOpen(true); stop.current = false; void plan(); };
  // stopping: the run ends after the request in flight; the dialog says so at once
  const askStop = () => { stop.current = true; setPhase((x) => (x.t === 'running' ? { ...x, stopping: true } : x)); };
  const close = () => {
    if (phase.t === 'running') { askStop(); return; }   // Escape / the backdrop while it runs = stop
    setOpen(false);
    if (ran.current) { ran.current = false; void onDone(); }
  };

  const run = async (p: Extract<Phase, { t: 'ready' }>) => {
    const { batches, tooLong } = batchJobs(p.units);
    stop.current = false; ran.current = true;
    setPhase({ t: 'running', done: 0, total: batches.length, stopping: false });
    const glossary = await storeGlossary(lang);
    const result = await runBatches(batches,
      (b) => AIService.storeTranslate({ lang, source: p.own, glossary, fields: Object.fromEntries(b.map((j) => [j.key, j.source])) }),
      (b, got) => saveSiteBatch(p.storeId, lang, b, got),
      { cancelled: () => stop.current, progress: (done) => setPhase({ t: 'running', done, total: batches.length, stopping: stop.current }) });
    const jobs = batches.flat();
    setPhase({
      t: 'done', summary: summarize(p.units, batches, tooLong, result, fieldLabel), stopped: result.stopped,
      policies: new Set(jobs.filter((j) => j.kind === 'policy' && j.key in result.saved).map((j) => j.unit)).size,
      theme: jobs.some((j) => j.kind === 'theme' && j.key in result.saved),
    });
  };

  const name = <bdi lang={lang} dir={LANG_DIR[lang]}>{LANG_LABEL[lang]}</bdi>;
  return (
    <>
      <Button variant="soft" size="sm" disabled={disabled} onClick={start}>✨ תרגום כל האתר — {name}</Button>
      <Modal open={open} onClose={close} labelledBy={h}>
        <h2 id={h} className="mb-3 font-display text-xl font-bold">✨ תרגום כל האתר — {name}</h2>
        {phase.t === 'loading' && <p className="flex items-center gap-2 text-muted"><Spinner /> בודק מה צריך לתרגם…</p>}
        {phase.t === 'error' && <Notice tone="error">{phase.message}</Notice>}
        {phase.t === 'ready' && <Ready p={phase} lang={lang} onRun={() => void run(phase)} onClose={close} />}
        {phase.t === 'running' && (
          <div>
            <p className="mb-2 text-sm" role="status">
              {phase.stopping ? `עוצר אחרי הבקשה הנוכחית… ${phase.done} מתוך ${phase.total} בקשות` : `מתרגם ושומר… ${phase.done} מתוך ${phase.total} בקשות`}
            </p>
            <progress value={phase.done} max={Math.max(1, phase.total)} aria-label="התקדמות התרגום"
              className="mb-4 block h-2 w-full appearance-none overflow-hidden rounded-full bg-surface-2 [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-surface-2 [&::-webkit-progress-value]:bg-primary" />
            <p className="mb-4 text-xs text-muted">כל מה שמתורגם נשמר מיד. אפשר לעצור — הפעלה נוספת תמשיך מאיפה שעצר.</p>
            <div className="flex justify-end">
              <Button variant="ghost" disabled={phase.stopping} onClick={askStop}>{phase.stopping ? 'עוצר…' : 'עצירה'}</Button>
            </div>
          </div>
        )}
        {phase.t === 'done' && <Done p={phase} lang={lang} onAgain={() => void plan()} onClose={close} />}
      </Modal>
    </>
  );
}

function Ready({ p, lang, onRun, onClose }: { p: Extract<Phase, { t: 'ready' }>; lang: Lang; onRun: () => void; onClose: () => void }) {
  const counts = planCounts(p.units);
  const rows = TR_KINDS.filter((k) => counts[k].fields > 0);
  const requests = batchJobs(p.units).batches.length;
  const filled = TR_KINDS.reduce((s, k) => s + counts[k].filled, 0);
  return (
    <div>
      {rows.length ? (
        <>
          <p className="mb-2 text-sm">מה יתורגם {LANG_IN[lang]} (רק מה שמוצג באתר, ורק שדות ריקים):</p>
          <ul className="mb-3 stack-y-1 text-sm">
            {rows.map((k) => (
              <li key={k} className="flex justify-between gap-3 rounded-md bg-surface-2 px-3 py-2">
                <span className="font-semibold">{TR_KIND_HE[k]}</span>
                <span className="tabular-nums text-muted">{k === 'theme' || k === 'store' ? `${counts[k].fields} שדות` : `${counts[k].units} (${counts[k].fields} שדות)`}</span>
              </li>
            ))}
          </ul>
          {filled > 0 && <p className="mb-2 text-xs text-muted">{filled} שדות כבר מתורגמים — הם לא משתנים.</p>}
          <ul className="mb-4 list-disc stack-y-1 ps-5 text-xs text-muted">
            <li>התרגום משתמש במכסת ה-AI של העסק: בערך {requests} בקשות.</li>
            <li>כל מה שמתורגם נשמר מיד. עמוד שמוצג באתר ועוד לא התחילו לתרגם אותו יוצג גם {LANG_IN[lang]}; עמוד שכבר התחילו לתרגם נשאר כמו שהוא — מפרסמים אותו ידנית.</li>
            {counts.policy.fields > 0 && <li>מדיניות מתורגמת אבל לא מתפרסמת {LANG_IN[lang]} — צריך לקרוא ולפרסם ידנית.</li>}
            {counts.theme.fields > 0 && <li>טקסטי העיצוב נשמרים בטיוטת העיצוב — באתר אחרי "פרסום" במסך העיצוב.</li>}
            <li>כדאי לעבור על התרגום: הוא אוטומטי.</li>
          </ul>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>ביטול</Button>
            <Button variant="primary" onClick={onRun}>להתחיל בתרגום</Button>
          </div>
        </>
      ) : (
        <>
          <p className="mb-4 text-sm">אין מה לתרגם: כל מה שמוצג באתר כבר מתורגם {LANG_IN[lang]}{filled ? ` (${filled} שדות)` : ''}.</p>
          <div className="flex justify-end"><Button variant="primary" onClick={onClose}>סגירה</Button></div>
        </>
      )}
    </div>
  );
}

function Done({ p, lang, onAgain, onClose }: { p: Extract<Phase, { t: 'done' }>; lang: Lang; onAgain: () => void; onClose: () => void }) {
  const saved = p.summary.reduce((s, x) => s + x.saved, 0);
  const failed = p.summary.reduce((s, x) => s + x.failed.length, 0);
  return (
    <div>
      {p.stopped && <Notice tone={p.stopped.why === 'cancel' ? 'info' : 'warn'}>{p.stopped.message}</Notice>}
      <p className="mb-2 text-sm font-semibold" role="status">{saved ? `${saved} שדות תורגמו ונשמרו ${LANG_IN[lang]}.` : 'לא נשמר תרגום חדש.'}{failed ? ` ${failed} לא תורגמו.` : ''}</p>
      {p.summary.length > 0 && (
        <ul className="mb-3 stack-y-1 text-sm">
          {p.summary.map((s) => (
            <li key={s.kind} className="rounded-md bg-surface-2 px-3 py-2">
              <span className="font-semibold">{TR_KIND_HE[s.kind]}</span>{': '}
              <span className="tabular-nums">{s.saved} תורגמו · {s.skipped} כבר היו מתורגמים · {s.failed.length} לא תורגמו</span>
            </li>
          ))}
        </ul>
      )}
      {p.policies > 0 && <Notice tone="warn">מדיניות תורגמה — לבדוק ולפרסם ידנית (במסך "עמודים", בלשונית {LANG_IN[lang]}).</Notice>}
      {p.theme && <p className="mb-3 text-xs text-muted">טקסטי העיצוב נשמרו בטיוטת העיצוב — הם באתר אחרי "פרסום" במסך העיצוב.</p>}
      {failed > 0 && (
        <details className="mb-3 rounded-md border border-line p-3 text-sm">
          <summary className="cursor-pointer font-semibold">מה לא תורגם ולמה</summary>
          <ul className="mt-2 stack-y-1 text-xs">
            {p.summary.flatMap((s) => s.failed.map((f, i) => <li key={`${s.kind}-${i}`}><span className="font-semibold">{f.label}</span> — {f.reason}</li>))}
          </ul>
        </details>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {(failed > 0 || p.stopped) && <Button variant="ghost" onClick={onAgain}>להמשיך / לנסות שוב</Button>}
        <Button variant="primary" onClick={onClose}>סגירה</Button>
      </div>
    </div>
  );
}
