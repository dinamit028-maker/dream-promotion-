/**
 * The text of a page or a policy, as the business wrote it in the dashboard — before RichText shows it. Pure (its one import,
 * rich-text.ts, is pure too)
 * (tests/unit/content.test.ts).
 *   - the business's details as tokens: {email}, {phone}, {whatsapp}, {address}, {legal_name}, {legal_address} — so one
 *     e-mail in the settings is the e-mail of every page. A value is one line (a newline in it can never start a heading
 *     or a list), and RichText renders text only (React escapes it), so a value can never become markup. Each value is
 *     isolated (FSI … PDI, 2.126.1), so a Latin value keeps its order inside a Hebrew page.
 *   - a body that says when it was updated itself ("עודכן: 1.12.2026") — the page does not add its own line too.
 */
import { mediaBaseOf } from './rich-text';
import type { Lang } from './i18n/langs';

export interface BusinessDetails {
  contact: { phone: string; whatsapp: string; email: string; address: string };
  legal: { name: string; address: string };
}

export const TOKENS = ['email', 'phone', 'whatsapp', 'address', 'legal_name', 'legal_address'] as const;
export type Token = (typeof TOKENS)[number];

const one = (v: unknown) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim() : '');

export function tokenValues(s: BusinessDetails): Record<Token, string> {
  return {
    email: one(s.contact?.email), phone: one(s.contact?.phone), whatsapp: one(s.contact?.whatsapp), address: one(s.contact?.address),
    legal_name: one(s.legal?.name), legal_address: one(s.legal?.address),
  };
}

const TOKEN = new RegExp(`\\{(${TOKENS.join('|')})\\}`, 'g');
/**
 * 2.126.1: a value inside the text is its own direction run (RLI/LRI … PDI), so a Latin address or a "+1 …" phone inside a
 * Hebrew line keeps its order ("221 Rutgers St, …" — never "Rutgers St, … 221"), and a Hebrew address stays natural. A
 * value's own isolate marks are dropped first; a value with Hebrew is RTL (RLI), any other LTR (LRI); an empty value stays empty.
 */
/** 'rtl' when the value has any Hebrew letter ("ZARA ישראל בע״מ", "הרצל 10") — or, from 2.134, an Arabic one — else 'ltr'
 *  ("221 Rutgers St", "+1 347…") */
export const dirOf = (v: string): 'rtl' | 'ltr' => (/[\u0590-\u05FF\u0600-\u06FF]/.test(v) ? 'rtl' : 'ltr');
export const isolate = (v: string) => {
  const t = (v ?? '').replace(/[\u2066-\u2069]/g, '');
  return t ? `${dirOf(t) === 'rtl' ? '\u2067' : '\u2066'}${t}\u2069` : '';
};
/** every known token → the store's value ('' when the business left it empty); anything else in braces stays as written */
export function fillTokens(text: string, s: BusinessDetails): string {
  if (!text || !text.includes('{')) return text ?? '';
  const v = tokenValues(s);
  return text.replace(TOKEN, (_, k: Token) => isolate(v[k]));
}

/** a line of the body that starts with "עודכן:" / "עודכן לאחרונה:" or "עודכן <date>" — the whole word, not "עודכנו המחירים" (also as a heading, a list item or in bold: "## עודכן", "**עודכן לאחרונה:**") */
export const hasUpdatedLine = (body: string, lang: Lang = 'he') => UPDATED[lang].test(body ?? '');
/** 2.136: the line by language — a translated policy says "Updated: …" / "آخر تحديث: …" itself (Hebrew: exactly as before) */
const LINE_START = '^[ \\t]*(?:#{1,6}[ \\t]+|[-*•][ \\t]+)?[*_]{0,2}[ \\t]*';
const UPDATED: Record<Lang, RegExp> = {
  he: /^[ \t]*(?:#{1,6}[ \t]+|[-*•][ \t]+)?[*_]{0,2}[ \t]*עודכן(?![\u0590-\u05FF])/m,
  en: new RegExp(`${LINE_START}(?:last[ \\t]+)?updated\\b`, 'im'),
  ar: new RegExp(`${LINE_START}(?:\u0622\u062e\u0631[ \\t]+\u062a\u062d\u062f\u064a\u062b|\u062a\u0645[ \\t]+\u0627\u0644\u062a\u062d\u062f\u064a\u062b|\u062a\u0627\u0631\u064a\u062e[ \\t]+\u0627\u0644\u062a\u062d\u062f\u064a\u062b|\u062d\u064f?\u062f\u0651?\u062b)`, 'm'),
};

/**
 * 2.129: the public folder of the store's pictures — a picture in a page's text is shown only from there (lib/rich-text.ts):
 * STORE_MEDIA_BASE when set, else from SUPABASE_URL. Neither (or not https) = no picture passes (fail closed).
 */
export const mediaBase = (): string | null => mediaBaseOf(process.env.STORE_MEDIA_BASE, process.env.SUPABASE_URL);
