'use client';
import { useEffect, useId, useRef } from 'react';
import { LangTabs, TrChip, TrInput } from './LangTabs';
import { type Lang } from './i18n';
import { BLOCKS } from './builder-registry';
import { SECTION_DEFS, type Draft, type Section } from './theme-fields';
import {
  blockTrFields, blockTrValue, GLOBAL_TR, globalBase, globalTrValue, listTrFields, rowTrValue, sectionTrFields, sectionTrValue, setBlockTr,
  setGlobalTr, setRowTr, setSectionTr, statusOf, themeSectionCount, type GlobalTrKey,
} from './theme-i18n';
import { TrAiButton, type TabField } from './TrAi';
import { fillTheme, themeTexts } from './site-translate';

const has = (v: unknown) => typeof v === 'string' && v.trim() !== '';

/**
 * 2.140: "✨ תרגום" of a design tab — the texts of `pick` (by their path) that are still empty in the language. The answer goes
 * into the LATEST draft (only where still empty, and only while the default language's words are the same — fillTheme).
 */
function ThemeAi({ d, lang, own, pick, onChange, step }: {
  d: Draft; lang: Lang; own: Lang; pick: (path: unknown[]) => boolean; onChange: (next: Draft, key: string) => void; step: string;
}) {
  const latest = useRef(d);
  useEffect(() => { latest.current = d; });
  const texts = themeTexts(d, lang, { hidden: true }).filter((t) => pick(JSON.parse(t.path) as unknown[]));
  const fields: TabField[] = texts.map((t) => ({ id: t.path, key: `theme.${t.text ? 't' : 'l'}.${t.max}`, source: t.source, max: t.max, text: t.text, value: t.done ? '✓' : '' }));
  return (
    <TrAiButton lang={lang} own={own} fields={fields} onFill={(got) => {
      const sources = Object.fromEntries(texts.map((t) => [t.path, t.source]));
      const r = fillTheme(latest.current, lang, got, sources);
      if (r.filled.length) onChange(r.draft, step);
    }} />
  );
}

/**
 * 2.138: a section's words in the site's other languages — in the classic design editor (under the section's fields) and in
 * the visual editor's panel. Only a store with other languages, and only a section with words (else null: the screen is as
 * before). Each field shows the default language's words above it; a field with no words there has nothing to translate.
 */
export function SectionTr({ d, section, languages, own, current, onChange }: {
  d: Draft; section: Section; languages: readonly Lang[]; own: Lang; current?: Lang;
  /** the draft after a change, and the step's key (one step per language and field: `<lang>:<section>:<field>`) */
  onChange: (next: Draft, key: string) => void;
}) {
  const uid = useId();
  if (!languages.length || themeSectionCount(d, section, own).total === 0) return null;
  const def = SECTION_DEFS[section.type];
  const rows = (Array.isArray(section.settings.items) ? section.settings.items : []) as Record<string, unknown>[];
  const lf = listTrFields(section.type);
  const blocks = (section.columns ?? []).flatMap((c) => c.blocks);
  return (
    <LangTabs languages={languages} own={own} current={current} title={`תרגום: ${def.label}`}>
      {(lang) => {
        const count = themeSectionCount(d, section, lang);
        return {
          status: statusOf(count),
          panel: (
            <div>
              <TrChip status={statusOf(count)} />
              <ThemeAi d={d} lang={lang} own={own} pick={(p) => p[0] !== 'g' && p[1] === section.id} onChange={onChange} step={`${lang}:${section.id}:ai`} />
              {sectionTrFields(section.type).filter((f) => has(section.settings[f.key])).map((f) => (
                <TrInput key={f.key} id={`${uid}-${lang}-${f.key}`} field={f} lang={lang} own={own} base={String(section.settings[f.key])}
                  value={sectionTrValue(d, lang, section.id, f.key)} onChange={(v) => onChange(setSectionTr(d, lang, section.id, f.key, v), `${lang}:${section.id}:${f.key}`)} />
              ))}
              {rows.map((row, i) => {
                const fields = lf.filter((f) => has(row[f.key]));
                if (!fields.length) return null;
                return (
                  <fieldset key={i} className="mb-3 rounded-md bg-surface-2 p-3">
                    <legend className="text-sm font-semibold">{def.list!.label} — {i + 1}</legend>
                    {fields.map((f) => (
                      <TrInput key={f.key} id={`${uid}-${lang}-r${i}-${f.key}`} field={f} lang={lang} own={own} base={String(row[f.key])}
                        value={rowTrValue(d, lang, section.id, i, f.key)} onChange={(v) => onChange(setRowTr(d, lang, section.id, i, f.key, v), `${lang}:${section.id}:${i}:${f.key}`)} />
                    ))}
                  </fieldset>
                );
              })}
              {blocks.map((b) => {
                const fields = blockTrFields(b.type).filter((f) => has(b.settings[f.key]));
                if (!fields.length) return null;
                return (
                  <fieldset key={b.id} className="mb-3 rounded-md bg-surface-2 p-3">
                    <legend className="text-sm font-semibold">בלוק: {BLOCKS[b.type].label}</legend>
                    {fields.map((f) => (
                      <TrInput key={f.key} id={`${uid}-${lang}-b${b.id}-${f.key}`} field={f} lang={lang} own={own} base={b.settings[f.key]}
                        value={blockTrValue(d, lang, section.id, b.id, f.key)} onChange={(v) => onChange(setBlockTr(d, lang, section.id, b.id, f.key, v), `${lang}:${section.id}:${b.id}:${f.key}`)} />
                    ))}
                  </fieldset>
                );
              })}
            </div>
          ),
        };
      }}
    </LangTabs>
  );
}

/**
 * 2.138: the site's own words (not of a section) in the other languages — the announcement bar, the WhatsApp bar's words and
 * the business's area. Only the ones that have words in the default language; none — null.
 */
export function GlobalTr({ d, keys, languages, own, current, title = 'טקסטים כלליים של האתר — בשפות נוספות', level, onChange }: {
  d: Draft; keys: readonly GlobalTrKey[]; languages: readonly Lang[]; own: Lang; current?: Lang; title?: string; level?: 3 | 4; onChange: (next: Draft, key: string) => void;
}) {
  const uid = useId();
  const shown = keys.filter((k) => has(globalBase(d, k)));
  if (!languages.length || !shown.length) return null;
  return (
    <LangTabs languages={languages} own={own} current={current} title={title} level={level}>
      {(lang) => {
        const count = { done: shown.filter((k) => globalTrValue(d, lang, k).trim()).length, total: shown.length };
        return {
          status: statusOf(count),
          panel: (
            <div>
              <TrChip status={statusOf(count)} />
              <ThemeAi d={d} lang={lang} own={own} pick={(p) => p[0] === 'g' && shown.includes(p[1] as GlobalTrKey)} onChange={onChange} step={`${lang}:@ai`} />
              {shown.map((k) => (
                <TrInput key={k} id={`${uid}-${lang}-${k}`} field={GLOBAL_TR[k]} lang={lang} own={own} base={globalBase(d, k)}
                  value={globalTrValue(d, lang, k)} onChange={(v) => onChange(setGlobalTr(d, lang, k, v), `${lang}:@${k}`)} />
              ))}
            </div>
          ),
        };
      }}
    </LangTabs>
  );
}
