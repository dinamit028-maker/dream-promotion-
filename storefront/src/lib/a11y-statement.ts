/**
 * The automatic accessibility statement (2.104). The site shows it at /policies/accessibility until the business publishes its
 * own, and the dashboard opens the statement's editor with it ("עמודים" ← "הצהרת נגישות"). It says only what is true of every
 * site: its accessibility menu (when the store has it on) and how to reach the business — never "האתר נגיש", "עומד בתקן" or
 * anything that was not checked.
 * Two identical copies: storefront/src/lib/a11y-statement.ts and src/features/store/a11y-statement.ts (store-a11y.test.ts).
 * 2.134: also in English and Arabic (the store's language) — the same facts, the same order; no import (the dashboard's copy).
 */
export type StatementLang = 'he' | 'en' | 'ar';

/** when this text last changed (shown as the statement's date) */
export const A11Y_STATEMENT_DATE = '2026-10-17';
/** 2.134: each language's text has its own date (English and Arabic were written on 16.12.2026; Hebrew unchanged) */
export const A11Y_STATEMENT_DATES: Record<StatementLang, string> = { he: A11Y_STATEMENT_DATE, en: '2026-12-16', ar: '2026-12-16' };

/** what the accessibility menu offers — the same order as the menu */
export const A11Y_MENU_OPTIONS: readonly string[] = [
  'הגדלת טקסט (שלוש רמות)', 'ניגודיות גבוהה', 'הדגשת קישורים', 'פונט קריא', 'עצירת אנימציות', 'ריווח שורות מוגדל',
];

/** the statement's words in each language (Hebrew: exactly the text of 2.104) */
const WORDS: Record<StatementLang, {
  options: readonly string[]; phoneWa: string; phone: string; wa: string; email: string; ask: string; title: string;
  intro: (name: string) => string; menuTitle: string; menuWhere: string; menuKept: string; problem: string;
}> = {
  he: {
    options: A11Y_MENU_OPTIONS, phoneWa: 'טלפון / וואטסאפ', phone: 'טלפון', wa: 'וואטסאפ', email: 'מייל',
    ask: 'אם משהו באתר לא נוח או לא נגיש לכם — ספרו לנו, ונשמח לעזור',
    title: 'נגישות באתר',
    intro: (name) => `ב-${name} אנחנו רוצים שכל אחד ואחת יוכלו להשתמש באתר, כולל אנשים עם מוגבלות.`,
    menuTitle: 'תפריט הנגישות',
    menuWhere: 'בפינה השמאלית התחתונה של כל עמוד יש כפתור נגישות. אפשר לבחור בו:',
    menuKept: 'הבחירה נשמרת רק בדפדפן שלכם, ואפשר לבטל אותה בכל רגע ב"איפוס הכול".',
    problem: 'נתקלתם בבעיה?',
  },
  en: {
    options: ['Text size (three levels)', 'High contrast', 'Highlight links', 'Readable font', 'Stop animations', 'Wider line spacing'],
    phoneWa: 'Phone / WhatsApp', phone: 'Phone', wa: 'WhatsApp', email: 'Email',
    ask: 'If anything on the site is inconvenient or not accessible to you, please let us know and we will be glad to help',
    title: 'Accessibility on this site',
    intro: (name) => `At ${name}, we want everyone to be able to use the site, including people with disabilities.`,
    menuTitle: 'The accessibility menu',
    menuWhere: 'At the bottom left corner of every page there is an accessibility button. It lets you choose:',
    menuKept: 'Your choice is saved only in your browser, and you can undo it at any time with "Reset all".',
    problem: 'Ran into a problem?',
  },
  ar: {
    options: ['تكبير النص (ثلاثة مستويات)', 'تباين عالٍ', 'إبراز الروابط', 'خط سهل القراءة', 'إيقاف الحركة', 'تباعد أكبر بين الأسطر'],
    phoneWa: 'الهاتف / واتساب', phone: 'الهاتف', wa: 'واتساب', email: 'البريد الإلكتروني',
    ask: 'إذا كان أي شيء في الموقع غير مريح أو غير متاح لك، فأخبرنا وسيسعدنا أن نساعدك',
    title: 'إمكانية الوصول في الموقع',
    intro: (name) => `في ${name} نريد أن يتمكن الجميع من استخدام الموقع، بمن فيهم الأشخاص ذوو الإعاقة.`,
    menuTitle: 'قائمة إمكانية الوصول',
    menuWhere: 'في الزاوية السفلية اليسرى من كل صفحة يوجد زر لإمكانية الوصول. يمكنك من خلاله اختيار:',
    menuKept: 'يُحفظ اختيارك في متصفحك فقط، ويمكنك إلغاؤه في أي وقت عبر "إعادة ضبط الكل".',
    problem: 'واجهت مشكلة؟',
  },
};

const digits = (s: string) => s.replace(/\D/g, '');
/** a phone, a number or an address as its own left-to-right run (LRI … PDI): a leading "+" in a right-to-left line stays first */
const ltr = (s: string) => `\u2066${s}\u2069`;
/** 050-1234567, 0501234567 and 972501234567 are one number */
function sameNumber(a: string, b: string): boolean {
  const x = digits(a);
  const y = digits(b);
  return x.length >= 9 && y.length >= 9 && x.slice(-9) === y.slice(-9);
}

export interface StatementFacts { name: string; phone: string; whatsapp: string; email: string; widget: boolean }

export function a11yStatement(f: StatementFacts, lang: StatementLang = 'he'): string {
  const w = WORDS[lang] ?? WORDS.he;
  const phone = f.phone.trim();
  const wa = digits(f.whatsapp);
  const email = f.email.trim();
  const together = Boolean(phone && wa && sameNumber(phone, wa));
  const contact = [
    phone && (together ? `${w.phoneWa}: ${ltr(phone)}` : `${w.phone}: ${ltr(phone)}`),
    wa && !together && `${w.wa}: ${ltr(`+${wa}`)}`,
    email && `${w.email}: ${ltr(email)}`,
  ].filter(Boolean);
  const ask = w.ask;
  return [
    `## ${w.title}`,
    w.intro(f.name.trim()),
    ...(f.widget ? [
      `## ${w.menuTitle}`,
      w.menuWhere,
      w.options.map((o) => `- ${o}`).join('\n'),
      w.menuKept,
    ] : []),
    `## ${w.problem}`,
    contact.length ? `${ask}:\n${contact.join('\n')}` : `${ask}.`,
  ].join('\n\n');
}
