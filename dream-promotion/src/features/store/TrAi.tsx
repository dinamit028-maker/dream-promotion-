'use client';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/primitives';
import { Spinner } from '@/components/ui/feedback';
import { AIService } from '@/lib/services/ai.service';
import { storeGlossary } from './data';
import { cleanText, LANG_IN, type Lang } from './i18n';
import { batchJobs, REJECT_HE, STOP_CODES, STOP_HE, type Job, type RejectCode } from './site-translate';

/** is the AI there (asked once per page load — every tab shares the answer) */
let aiOk: Promise<boolean> | null = null;
export function useAiAvailable(): boolean {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    let alive = true;
    aiOk ??= AIService.available();
    void aiOk.then((v) => { if (alive) setOk(v); });
    return () => { alive = false; };
  }, []);
  return ok;
}

/** one field of a tab: its id in the tab, the key kind of its field (site-translate.ts keyField), its words, limit and the value now */
export interface TabField { id: string; key: string; source: string; max: number; text: boolean; value: string }

/**
 * 2.140: "✨ תרגום" inside a language tab — fills the tab's EMPTY fields (that have words in the default language) with the AI's
 * translation, as values the owner reads and edits; nothing is saved (the screen's own "שמירה" does that, as always). Nothing at
 * all when the AI is not set up, the language is the default one or Hebrew, or no field is empty.
 */
export function TrAiButton({ lang, own, fields, onFill, label }: {
  lang: Lang; own: Lang; fields: readonly TabField[];
  /** the button's words when the language is not clear from around it (a menu: one button per language) */
  label?: string;
  /** id → translation, only for fields that were empty when asked — the screen fills those that are still empty */
  onFill: (values: Record<string, string>) => void;
}) {
  const ok = useAiAvailable();
  // the screen's latest onFill when the answer comes (its state may have moved on while the AI worked)
  const fill = useRef(onFill);
  useEffect(() => { fill.current = onFill; });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  const todo = fields.filter((f) => cleanText(f.source, f.text) && !cleanText(f.value, f.text));
  if (!ok || lang === own || lang === 'he' || (!todo.length && !msg)) return null;

  const run = async () => {
    setBusy(true); setMsg(null);
    const jobs: Job[] = todo.map((f) => ({ key: f.key, unit: 'tab', kind: 'item', label: '', path: f.id, source: cleanText(f.source, f.text), max: f.max, text: f.text }));
    const { batches, tooLong } = batchJobs([{ id: 'tab', kind: 'item', label: '', jobs, filled: 0 }]);
    const glossary = await storeGlossary(lang);
    const values: Record<string, string> = {};
    const problems: string[] = tooLong.length ? [REJECT_HE.too_long] : [];
    for (const b of batches) {
      const a = await AIService.storeTranslate({ lang: lang as Exclude<Lang, 'he'>, source: own, glossary, fields: Object.fromEntries(b.map((j) => [j.key, j.source])) });
      if (!a.ok) {
        problems.push((STOP_CODES as readonly string[]).includes(a.code) ? (STOP_HE[a.code] ?? a.message).split('.')[0] + '.' : 'התרגום לא הצליח — נסו שוב.');
        if ((STOP_CODES as readonly string[]).includes(a.code)) break;
        continue;
      }
      for (const j of b) {
        if (j.key in a.translations) values[j.path] = a.translations[j.key];
        else problems.push(REJECT_HE[(a.rejected[j.key] as RejectCode)] ?? REJECT_HE.empty);
      }
    }
    setBusy(false);
    const n = Object.keys(values).length;
    if (n) fill.current(values);
    const why = [...new Set(problems)].join(' · ');
    setMsg(n ? { tone: problems.length ? 'warn' : 'ok', text: `מולאו ${n} שדות — לקרוא, לתקן אם צריך וללחוץ "שמירה".${why ? ` לא תורגם: ${why}` : ''}` }
      : { tone: 'warn', text: `לא תורגם: ${why || REJECT_HE.empty}` });
  };

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      {todo.length > 0 && (
        <Button variant="soft" size="sm" disabled={busy} onClick={() => void run()} aria-label={label ? undefined : `✨ תרגום השדות הריקים ${LANG_IN[lang]}`}>
          {busy ? <><Spinner /> מתרגם…</> : label ?? '✨ תרגום'}
        </Button>
      )}
      {!msg && todo.length > 0 && <span className="text-xs text-muted">ממלא רק שדות ריקים. שום דבר לא נשמר עד "שמירה".</span>}
      {msg && <span role="status" className={msg.tone === 'ok' ? 'text-xs text-ok' : 'text-xs text-warn'}>{msg.text}</span>}
    </div>
  );
}
