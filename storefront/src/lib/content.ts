/**
 * The text of a page or a policy, as the business wrote it in the dashboard — before RichText shows it. Pure, no import
 * (tests/unit/content.test.ts).
 *   - the business's details as tokens: {email}, {phone}, {whatsapp}, {address}, {legal_name}, {legal_address} — so one
 *     e-mail in the settings is the e-mail of every page. A value is one line (a newline in it can never start a heading
 *     or a list), and RichText renders text only (React escapes it), so a value can never become markup.
 *   - a body that says when it was updated itself ("עודכן: 1.12.2026") — the page does not add its own line too.
 */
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
/** every known token → the store's value ('' when the business left it empty); anything else in braces stays as written */
export function fillTokens(text: string, s: BusinessDetails): string {
  if (!text || !text.includes('{')) return text ?? '';
  const v = tokenValues(s);
  return text.replace(TOKEN, (_, k: Token) => v[k]);
}

/** a line of the body that starts with "עודכן:" / "עודכן לאחרונה:" or "עודכן <date>" — the whole word, not "עודכנו המחירים" (also as a heading, a list item or in bold: "## עודכן", "**עודכן לאחרונה:**") */
export const hasUpdatedLine = (body: string) => /^[ \t]*(?:#{1,6}[ \t]+|[-*•][ \t]+)?[*_]{0,2}[ \t]*עודכן(?![\u0590-\u05FF])/m.test(body ?? '');
