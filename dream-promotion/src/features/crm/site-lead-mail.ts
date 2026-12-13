import { esc } from '@/features/store/commerce';
import type { SiteRequest } from './site-leads';

/**
 * 2.129: the owner's email about a request of the site (the owner's decision, 12.12.2026 — on for every store): to the store's
 * email (stores.email), else the emails of the business's owners. Pure — the sending is lib/server/site-leads.ts (mailOwners),
 * once per request (after its routed_at claim), with Resend's idempotency key. Every value goes through esc(); the subject is
 * one line. Tested in tests/site-lead-mail.test.ts.
 */
const EMAIL = /^[^@\s<>"']+@[^@\s<>"']+\.[^@\s<>"']+$/;
const oneLine = (v: unknown) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();

/** who gets it: the store's email; without one, the owners' (each once, valid only, at most 5) */
export function leadRecipients(storeEmail: unknown, ownerEmails: unknown[]): string[] {
  const clean = (v: unknown) => oneLine(v).toLowerCase();
  const own = clean(storeEmail);
  if (EMAIL.test(own)) return [own];
  return [...new Set(ownerEmails.map(clean).filter((e) => EMAIL.test(e)))].slice(0, 5);
}

export type LeadMailRequest = Pick<SiteRequest, 'kind' | 'name' | 'phone' | 'email' | 'topic' | 'model' | 'item_name' | 'qty' | 'notes' | 'page' | 'preview'> & { country?: string };

export function siteLeadMail(r: LeadMailRequest, x: { store: string; link: string | null }): { subject: string; html: string; text: string } {
  const what = oneLine(r.topic) || (r.kind === 'quote' ? 'בקשת הצעת מחיר' : 'צור קשר');
  const subject = `${r.preview ? 'בדיקה — ' : ''}פנייה מהאתר — ${what}`.slice(0, 200);
  const rows: [string, string][] = ([
    ['שם', oneLine(r.name)],
    ['טלפון', oneLine(r.phone)],
    ['אימייל', oneLine(r.email)],
    ['נושא', oneLine(r.topic)],
    ['דגם', r.model ? `${oneLine(r.model)}${r.item_name ? ` — ${oneLine(r.item_name)}` : ''}` : ''],
    ['כמות', r.qty ? Number(r.qty).toLocaleString('he-IL') : ''],
    ['מדינה', oneLine(r.country)],
    ['עמוד', oneLine(r.page)],
  ] as [string, string][]).filter(([, v]) => v);
  const notes = String(r.notes ?? '').replace(/\r\n?/g, '\n').trim().slice(0, 1000);
  const head = `${r.preview ? 'בדיקה מהתצוגה המקדימה — ' : ''}פנייה חדשה מהאתר של ${oneLine(x.store) || 'החנות'}`;
  const text = [
    head, '',
    ...rows.map(([k, v]) => `${k}: ${v}`),
    ...(notes ? ['', 'ההודעה:', notes] : []),
    ...(x.link ? ['', `לכרטיס הלקוח: ${x.link}`] : []),
  ].join('\n');
  const html = `<!doctype html><html lang="he" dir="rtl"><body>`
    + `<p><strong>${esc(head)}</strong></p>`
    + rows.map(([k, v]) => `<p>${esc(k)}: ${esc(v)}</p>`).join('')
    + (notes ? `<p>ההודעה:<br>${notes.split('\n').map(esc).join('<br>')}</p>` : '')
    + (x.link ? `<p><a href="${esc(x.link)}">לכרטיס הלקוח</a></p>` : '')
    + `</body></html>`;
  return { subject, html, text };
}
