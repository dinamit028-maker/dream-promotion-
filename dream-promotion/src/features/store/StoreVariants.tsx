'use client';
import { Select } from '@/components/ui/primitives';
import { kitById } from './kits';
import { Notice, TextRow } from './ui';
import { FONTS, type Draft, type Section } from './theme-fields';
import {
  CHROME_OPTIONS, COMMERCE_OPTIONS, DESIGN_OPTIONS, effective, NO_VARIANTS, SECTION_VARIANT_OPTIONS, STICKY_CTA_MAX, STICKY_CTA_TEXT,
  type ChromeKey, type CommerceKey, type DesignKey, type KitVariants, type Overrides,
} from './variants';

/**
 * The design choices of 2.63 (variants.ts): each one shows what the site shows — the business's own, else the kit's. Picking
 * the kit's value is the same as not picking (nothing is saved); "חזרה לברירת המחדל של הערכה" removes the business's choice.
 */
export const kitVariants = (d: Draft): KitVariants => kitById(d.kit)?.variants ?? NO_VARIANTS;

function Choice({ label, options, own, kit, hasKit, onPick }: {
  label: string; options: { id: string; label: string }[]; own: string | undefined; kit: string | undefined; hasKit: boolean; onPick: (v: string | undefined) => void;
}) {
  const value = effective(options, own, kit);
  const fallback = effective(options, undefined, kit);
  return (
    <div className="mb-3">
      <label className="block">
        <span className="mb-1 block text-sm font-semibold text-ink-2">{label}</span>
        <Select value={value} onChange={(e) => onPick(e.target.value === fallback ? undefined : e.target.value)}>
          {options.map((o) => <option key={o.id} value={o.id}>{o.label}{o.id === fallback ? (hasKit ? ' (של הערכה)' : ' (ברירת מחדל)') : ''}</option>)}
        </Select>
      </label>
      {own !== undefined && own !== fallback && (
        <button type="button" className="mt-1 text-sm font-semibold text-primary underline underline-offset-2" onClick={() => onPick(undefined)}>
          {hasKit ? 'חזרה לברירת המחדל של הערכה' : 'חזרה לברירת המחדל'}
        </button>
      )}
    </div>
  );
}

type Group = 'design' | 'chrome' | 'commerce';
const LISTS = { design: DESIGN_OPTIONS, chrome: CHROME_OPTIONS, commerce: COMMERCE_OPTIONS } as const;

/** a new draft with one choice set (or removed — back to the kit's) */
export function withOverride(d: Draft, group: Group, key: string, v: string | undefined): Draft {
  const next: Overrides = { design: { ...d.overrides.design }, chrome: { ...d.overrides.chrome }, commerce: { ...d.overrides.commerce } };
  const g = next[group] as Record<string, string>;
  if (v === undefined) delete g[key]; else g[key] = v;
  return { ...d, overrides: next };
}
export function withSectionVariant(d: Draft, id: string, v: string | undefined): Draft {
  return { ...d, sections: d.sections.map((s) => {
    if (s.id !== id) return s;
    const next: Section = { ...s };
    if (v === undefined) delete next.variant; else next.variant = v;
    return next;
  }) };
}

/** the whole site: header, footer, cards, product page, spacing, headings, buttons, width */
export function DesignChoices({ d, change, logo, whatsapp }: { d: Draft; change: (next: Draft) => void; logo?: string; whatsapp?: string }) {
  const kit = kitVariants(d);
  const hasKit = Boolean(kitById(d.kit));
  const rows: [Group, string][] = [
    ['chrome', 'header'], ['chrome', 'footer'], ['commerce', 'productCard'], ['commerce', 'collectionCard'], ['commerce', 'productPage'],
    ['design', 'spacing'], ['design', 'headingScale'], ['design', 'buttonStyle'], ['design', 'container'], ['design', 'cardStyle'],
  ];
  return (
    <div className="grid gap-x-4 sm:grid-cols-2">
      {rows.map(([group, key]) => {
        const def = (LISTS[group] as Record<string, { label: string; options: { id: string; label: string }[] }>)[key];
        return (
          <Choice key={`${group}.${key}`} label={def.label} options={def.options} hasKit={hasKit}
            own={(d.overrides[group] as Record<string, string>)[key]} kit={(kit[group] as Record<string, string>)[key]}
            onPick={(v) => change(withOverride(d, group, key, v))} />
        );
      })}
      <LogoOnDarkChoice d={d} change={change} logo={logo} />
      <StickyCtaChoice d={d} change={change} whatsapp={whatsapp} />
    </div>
  );
}
export type { ChromeKey, CommerceKey, DesignKey };

/** 2.132: a new draft with the WhatsApp bar's words (empty = the default words — nothing saved) */
export function withCtaText(d: Draft, v: string): Draft {
  const chrome = { ...d.overrides.chrome };
  const text = v.replace(/\s+/g, ' ').slice(0, STICKY_CTA_MAX);
  if (text.trim()) chrome.stickyCtaText = text; else delete chrome.stickyCtaText;
  return { ...d, overrides: { ...d.overrides, chrome } };
}
/** 2.132: is the WhatsApp bar on in this draft (the business's choice, else the kit's)? */
export const stickyCtaOn = (d: Draft) => effective(CHROME_OPTIONS.stickyCta.options, d.overrides.chrome.stickyCta, (kitVariants(d).chrome as Record<string, string>).stickyCta) === 'whatsapp';

/**
 * 2.132: the WhatsApp bar at the bottom of a phone's screen (chrome.stickyCta) and its words (chrome.stickyCtaText). It needs the
 * store's WhatsApp number (פרטי העסק) — without one the site shows no bar, and the editor says so.
 */
export function StickyCtaChoice({ d, change, whatsapp }: { d: Draft; change: (next: Draft) => void; whatsapp?: string }) {
  const on = stickyCtaOn(d);
  const number = (whatsapp ?? '').replace(/\D/g, '');
  return (
    <div className="sm:col-span-2">
      <OneChoice d={d} group="chrome" name="stickyCta" change={change} />
      <p className="-mt-1 mb-2 text-xs text-muted">בטלפון בלבד: פס קבוע בתחתית המסך עם כפתור לוואטסאפ של העסק. ההודעה נפתחת עם שם העמוד. לא מוצג בסל ובתשלום.</p>
      {on && (
        <>
          <TextRow label="המילים על הכפתור" value={d.overrides.chrome.stickyCtaText ?? ''} max={STICKY_CTA_MAX} placeholder={STICKY_CTA_TEXT}
            hint={`ריק = "${STICKY_CTA_TEXT}"`} onChange={(v) => change(withCtaText(d, v))} />
          {!/^\d{9,15}$/.test(number) && <Notice tone="warn">אין לעסק מספר וואטסאפ בפרטי העסק — הפס לא יוצג באתר עד שיהיה.</Notice>}
        </>
      )}
    </div>
  );
}

/**
 * 2.71 (the spec's sections 39–40): one design choice where it belongs in the visual editor — the header's and the footer's
 * look in their own panels, the product card in a products section, the collection card in a collections section.
 * The same choice as in "עיצוב כללי" (the business's over the kit's, back to the kit's).
 */
export function OneChoice({ d, group, name, change }: { d: Draft; group: Group; name: string; change: (next: Draft) => void }) {
  const def = (LISTS[group] as Record<string, { label: string; options: { id: string; label: string }[] }>)[name];
  return (
    <Choice label={def.label} options={def.options} hasKit={Boolean(kitById(d.kit))}
      own={(d.overrides[group] as Record<string, string>)[name]} kit={(kitVariants(d)[group] as Record<string, string>)[name]}
      onPick={(v) => change(withOverride(d, group, name, v))} />
  );
}

/** 2.130.1: a JPEG has no transparency — white, it would be a white box */
export const logoIsJpeg = (url: string) => /\.jpe?g(?:[?#]|$)/i.test(url);

/**
 * 2.130.1: the logo white on a dark header (chrome.logoOnDark) — only for a store with a logo; it works only on a logo with a
 * see-through background, so it says so, and warns about a JPEG one (no transparency: the whole picture turns white).
 */
export function LogoOnDarkChoice({ d, change, logo }: { d: Draft; change: (next: Draft) => void; logo?: string }) {
  if (!logo) return null;
  return (
    <div className="sm:col-span-2">
      <OneChoice d={d} group="chrome" name="logoOnDark" change={change} />
      <p className="-mt-1 text-xs text-muted">רק ללוגו עם רקע שקוף. הלוגו נצבע בלבן רק כשראש האתר כהה (שקוף מעל תמונה, או אתר בצבעים כהים).</p>
      {logoIsJpeg(logo) && <Notice tone="warn">הלוגו שמור כ-JPEG, בלי רקע שקוף — בלבן הוא ייראה כמו מלבן לבן. כדאי להעלות לוגו עם רקע שקוף לפני שבוחרים &quot;לבן&quot;.</Notice>}
    </div>
  );
}

/** one section's layout — only for a type with more than one */
export function SectionLayout({ d, section, change }: { d: Draft; section: Section; change: (next: Draft) => void }) {
  const options = SECTION_VARIANT_OPTIONS[section.type] ?? [];
  if (options.length < 2) return null;
  return (
    <Choice label="פריסה" options={options} own={section.variant} kit={kitVariants(d).sections[section.id]} hasKit={Boolean(kitById(d.kit))}
      onPick={(v) => change(withSectionVariant(d, section.id, v))} />
  );
}

/**
 * 2.66: the <body>'s classes the storefront gives this draft (storefront lib/variants.ts → bodyClasses, the same order) —
 * sent to the page with the colours so a design choice shows at once, before the save. A test compares the two.
 */
export function liveClasses(d: Draft): string {
  const kit = kitVariants(d);
  const pick = <G extends 'design' | 'chrome' | 'commerce'>(group: G, key: string) => {
    const def = (LISTS[group] as Record<string, { options: { id: string }[] }>)[key];
    return effective(def.options as { id: string; label: string }[], (d.overrides[group] as Record<string, string>)[key], (kit[group] as Record<string, string>)[key]);
  };
  return [
    `v-sp-${pick('design', 'spacing')}`, `v-hs-${pick('design', 'headingScale')}`, `v-btn-${pick('design', 'buttonStyle')}`, `v-ct-${pick('design', 'container')}`,
    `v-card-${pick('design', 'cardStyle')}`, `v-h-${pick('chrome', 'header')}`, `v-f-${pick('chrome', 'footer')}`, `v-logo-${pick('chrome', 'logoOnDark')}`,
    `v-pc-${pick('commerce', 'productCard')}`,
    `v-cc-${pick('commerce', 'collectionCard')}`, `v-pp-${pick('commerce', 'productPage')}`,
  ].join(' ');
}

/** "עיצוב כללי" in the visual editor (2.66): the main colours, the corners, the font — and the design choices */
export function GlobalDesign({ d, change, logo, whatsapp }: { d: Draft; change: (next: Draft) => void; logo?: string; whatsapp?: string }) {
  return (
    <div className="stack-y-3">
      <div className="grid grid-cols-2 gap-2">
        {([['primary', 'כפתורים'], ['accent', 'צבע הדגשה'], ['background', 'רקע'], ['text', 'טקסט']] as const).map(([k, label]) => (
          <label key={k} className="flex min-h-11 items-center justify-between gap-2 rounded-md border border-line px-2">
            <span className="text-sm font-semibold">{label}</span>
            <input type="color" aria-label={label} value={d.colors[k]} onChange={(e) => change({ ...d, colors: { ...d.colors, [k]: e.target.value } })} className="h-9 w-11 cursor-pointer rounded border border-line bg-transparent" />
          </label>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="block">
          <span className="mb-1 block text-sm font-semibold text-ink-2">פינות</span>
          <Select value={d.radius} onChange={(e) => change({ ...d, radius: e.target.value as Draft['radius'] })}>
            <option value="none">ישרות</option><option value="small">מעט עגולות</option><option value="medium">עגולות</option><option value="large">עגולות מאוד</option>
          </Select>
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-semibold text-ink-2">גופן</span>
          <Select value={d.font} onChange={(e) => change({ ...d, font: e.target.value as Draft['font'] })}>
            {FONTS.map((f) => <option key={f.id} value={f.id}>{f.label.split(' — ')[0]}</option>)}
          </Select>
        </label>
      </div>
      <DesignChoices d={d} change={change} logo={logo} whatsapp={whatsapp} />
    </div>
  );
}
