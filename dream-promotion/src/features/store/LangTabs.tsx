'use client';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { cx } from '@/lib/utils';
import { Pill } from '@/components/ui/primitives';
import { Switch } from '@/features/catalog/PublishSwitch';
import {
  LANG_DIR, LANG_IN, LANG_LABEL, MISSING_TR_HE, tabKey, TR_SPECS, TR_STATUS, trFlag, trStatus, trValue, type Lang, type TrEntity, type TrLang, type TrStatus,
} from './i18n';
import { TrAiButton } from './TrAi';
import { fillEmpty } from './site-translate';

/**
 * 2.137: the translations of one thing (a product, a collection, a page, the store's details) into the site's other languages.
 * A store with no other language gets nothing at all (null — the screen is exactly as before). Otherwise a tab for each of its
 * languages; in a tab: the default language's text, read only, above each field (for reference), the fields with the language's
 * lang and dir, and a chip "מתורגם / חלקי / חסר". The values live in the screen's own draft and are saved by its own "שמירה".
 */
export function LangTabs({ languages, own, title = 'שפות נוספות באתר', level = 3, current, children }: {
  languages: readonly Lang[]; own: Lang; title?: string;
  /** 2.138: the tab open at first (the visual editor: the language its frame shows) — else the first */
  current?: Lang;
  /** the heading's level: 3 beside the screen's sections (Block / Section), 4 inside one */
  level?: 3 | 4;
  /** a status chip for each tab; the panel of a language */
  children: (lang: Lang) => { status?: TrStatus; panel: ReactNode };
}) {
  const [active, setActive] = useState<Lang | null>(null);
  const base = useId();
  if (!languages.length) return null;
  const cur = active && languages.includes(active) ? active : current && languages.includes(current) ? current : languages[0];
  const tabs = languages.map((l) => ({ lang: l, ...children(l) }));
  const id = (l: Lang, k: 'tab' | 'panel') => `${base}-${k}-${l}`;
  const Heading = level === 4 ? 'h4' : 'h3';
  return (
    <section className="mb-5 rounded-lg border border-line bg-surface p-4 sm:p-6" aria-labelledby={`${base}-h`}>
      <Heading id={`${base}-h`} className="text-lg font-extrabold">{title}</Heading>
      <p className="mt-0.5 mb-3 text-sm text-muted">{MISSING_TR_HE} שפת ברירת המחדל: <span lang={own} dir={LANG_DIR[own]}>{LANG_LABEL[own]}</span>.</p>
      {/* named "שפה — <title>": a screen with two of these tells them apart */}
      <div role="tablist" aria-label={`שפה — ${title}`} className="mb-4 flex flex-wrap gap-2">
        {tabs.map((t) => (
          <button key={t.lang} type="button" role="tab" id={id(t.lang, 'tab')} aria-selected={t.lang === cur} aria-controls={id(t.lang, 'panel')}
            tabIndex={t.lang === cur ? 0 : -1}
            onKeyDown={(e) => {
              const next = tabKey(languages, t.lang, e.key);
              if (!next) return;
              e.preventDefault();
              setActive(next);
              document.getElementById(id(next, 'tab'))?.focus();
            }}
            onClick={() => setActive(t.lang)}
            className={cx('inline-flex min-h-11 items-center gap-2 rounded-full border-[1.5px] px-4 text-sm font-semibold',
              t.lang === cur ? 'border-primary bg-primary-soft text-primary-text' : 'border-transparent bg-surface-2 hover:border-line')}>
            <span lang={t.lang} dir={LANG_DIR[t.lang]}>{LANG_LABEL[t.lang]}</span>
            {t.status && <span className="text-xs font-bold">· {TR_STATUS[t.status].label}</span>}
          </button>
        ))}
      </div>
      {tabs.map((t) => (
        <div key={t.lang} role="tabpanel" id={id(t.lang, 'panel')} aria-labelledby={id(t.lang, 'tab')} hidden={t.lang !== cur}>
          {t.lang === cur && t.panel}
        </div>
      ))}
    </section>
  );
}

/** the chip of one entity in one language */
export function TrChip({ status, missing }: { status: TrStatus; missing?: string[] }) {
  const s = TR_STATUS[status];
  return (
    <p className="mb-3 flex flex-wrap items-center gap-2 text-sm">
      <Pill tone={s.tone}>{s.label}</Pill>
      {status === 'partial' && missing && missing.length > 0 && <span className="text-xs text-muted">חסר: {missing.join(', ')}</span>}
    </p>
  );
}

/**
 * The fields of one language (TR_SPECS of the entity), each with the default language's text above it (read only). `values` is
 * that language's part of the translation; onChange gets it back whole. A page also gets "פורסם בשפה הזו" (`published`).
 */
export function TrFields({ entity, lang, own, base, values, onChange, publishNote, skip = [] }: {
  entity: TrEntity; lang: Lang; own: Lang; base: Record<string, string>; values: TrLang | undefined; onChange: (v: TrLang) => void;
  /** under the "published" switch of a page (e.g. that the page itself is not on the site) */
  publishNote?: ReactNode;
  /** fields this screen does not show (e.g. the store's SEO title before migration 7400) */
  skip?: readonly string[];
}) {
  const uid = useId();
  const tr = { [lang]: values ?? {} };
  const st = trStatus(entity, base, tr, lang);
  const set = (k: string, v: string | boolean) => onChange({ ...(values ?? {}), [k]: v });
  // 2.140: "✨ תרגום" fills only what is still empty when its answer comes (the latest values, not the ones of the click)
  const latest = useRef(values);
  useEffect(() => { latest.current = values; });
  const shown = TR_SPECS[entity].fields.filter((f) => !skip.includes(f.key));
  return (
    <div>
      <TrChip status={st.status} missing={st.fields} />
      <TrAiButton lang={lang} own={own}
        fields={shown.map((f) => ({ id: f.key, key: `${entity}.${f.key}`, source: base[f.key] ?? '', max: f.max, text: Boolean(f.text), value: trValue(tr, lang, f.key) }))}
        onFill={(got) => onChange(fillEmpty(latest.current ?? {}, got))} />
      {shown.map((f) => (
        <TrInput key={f.key} id={`${uid}-${f.key}`} field={f} lang={lang} own={own} base={base[f.key] ?? ''} value={trValue(tr, lang, f.key)}
          onChange={(v) => set(f.key, v)} tall={f.key === 'body'} />
      ))}
      {(TR_SPECS[entity].bools ?? []).includes('published') && (
        <>
          <label className="flex min-h-11 items-center justify-between gap-3">
            <span className="text-sm font-semibold">פורסם בשפה הזו</span>
            <Switch on={trFlag(tr, lang, 'published')} onClick={() => set('published', !trFlag(tr, lang, 'published'))} label={`פורסם ${LANG_IN[lang]}`} />
          </label>
          {publishNote}
        </>
      )}
    </div>
  );
}

/**
 * One translated field: its label with the language, the default language's text above it (read only, for reference), the input
 * with the language's lang / dir and length, and a counter. TrFields and the design's translations (ThemeTr) draw it the same.
 */
export function TrInput({ id, field, lang, own, base, value, onChange, tall = false }: {
  id: string; field: { label: string; max: number; text?: boolean }; lang: Lang; own: Lang; base: string; value: string; onChange: (v: string) => void;
  /** a page's body: a tall box, each line in its own direction */
  tall?: boolean;
}) {
  const common = { id, value, lang, dir: LANG_DIR[lang], maxLength: field.max, 'aria-describedby': base ? `${id}-ref` : undefined,
    onChange: (e: { target: { value: string } }) => onChange(e.target.value),
    className: 'w-full rounded-md border-[1.5px] border-line bg-surface px-4 py-3 text-[15px] leading-relaxed' };
  return (
    <div className="mb-4">
      <label htmlFor={id} className="mb-1 block text-sm font-semibold text-ink-2">{field.label} — <span lang={lang} dir={LANG_DIR[lang]}>{LANG_LABEL[lang]}</span></label>
      {base && (
        <p id={`${id}-ref`} className="mb-2 max-h-32 overflow-y-auto whitespace-pre-line rounded-md bg-surface-2 px-3 py-2 text-xs text-muted">
          <span className="font-semibold">{LANG_IN[own]}: </span><bdi lang={own} dir={LANG_DIR[own]}>{base}</bdi>
        </p>
      )}
      {field.text
        ? <textarea {...common} rows={tall ? 12 : field.max > 400 ? 5 : 2} className={cx(common.className, tall && '[unicode-bidi:plaintext]')} />
        : <input type="text" {...common} />}
      <span className="mt-1 block text-xs text-muted tabular-nums">{[...value].length}/{field.max.toLocaleString('he-IL')}</span>
    </div>
  );
}
