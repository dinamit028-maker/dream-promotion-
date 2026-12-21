/**
 * 2.145: the email with the sign-in code of "החשבון שלי" on a store's site — in the store's language. Only the code and the
 * store's name: no order, no amount, no link (a link in a code email teaches people to click links in code emails).
 */
import { esc } from './commerce';

type Lang = 'he' | 'en' | 'ar';
const WORDS: Record<Lang, { subject: (store: string) => string; lead: (store: string) => string; valid: string; ignore: string; dir: 'rtl' | 'ltr' }> = {
  he: { subject: (s) => `קוד הכניסה שלך ל-${s}`, lead: (s) => `קוד הכניסה ל"החשבון שלי" באתר ${s}:`, valid: 'הקוד תקף ל-10 דקות.', ignore: 'לא ביקשתם קוד? אפשר להתעלם מהמייל הזה.', dir: 'rtl' },
  en: { subject: (s) => `Your sign-in code for ${s}`, lead: (s) => `Your "My account" sign-in code for ${s}:`, valid: 'The code is valid for 10 minutes.', ignore: 'Did not ask for a code? You can ignore this email.', dir: 'ltr' },
  ar: { subject: (s) => `رمز الدخول إلى ${s}`, lead: (s) => `رمز الدخول إلى "حسابي" في موقع ${s}:`, valid: 'الرمز صالح لمدة 10 دقائق.', ignore: 'لم تطلبوا رمزًا؟ يمكنكم تجاهل هذا البريد.', dir: 'rtl' },
};

export const accountLang = (l: unknown): Lang => (l === 'en' || l === 'ar' ? l : 'he');

export function accountCodeEmail(storeName: string, code: string, lang: Lang) {
  const w = WORDS[lang];
  const name = storeName.replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
  return {
    subject: w.subject(name),
    text: `${w.lead(name)}\n\n${code}\n\n${w.valid}\n${w.ignore}`,
    html: `<div dir="${w.dir}" lang="${lang}" style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5">`
      + `<p>${esc(w.lead(name))}</p><p style="font-size:28px;font-weight:700;letter-spacing:6px" dir="ltr">${esc(code)}</p>`
      + `<p>${esc(w.valid)}</p><p style="color:#666">${esc(w.ignore)}</p></div>`,
  };
}
