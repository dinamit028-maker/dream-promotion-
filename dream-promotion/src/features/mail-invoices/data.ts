'use client';
import { useEffect, useState } from 'react';
import { authHeaders } from '@/lib/services/http';
import type { EditField, EditForm, MailFile, MailLink, MailMessage, MonthSummary } from './mail-invoices';
/** the server sends files and mails already in the screen's shape (toMailFile / toMailMessage on the server — never the storage path) */
const asFile = (x: unknown) => x as MailFile;
const asMessage = (x: unknown) => x as MailMessage;

/**
 * 2.161.0 — "חשבוניות מהמייל" in the browser — an archive of its own (not the money's area, not the register). Everything goes
 * through the server (/api/mail-invoices — the session's user, the business they work in, and the database's mail_invoice_role);
 * the menu asks the server once whether the person has a part in it (and whether migration 20261228009600 is there).
 */
export type MailRole = 'owner' | 'write' | 'read';
let access: Promise<MailRole | null> | null = null;
export function mailInvoicesAccess(): Promise<MailRole | null> {
  access ??= (async () => {
    try {
      const r = await fetch('/api/mail-invoices?who=1', { headers: await authHeaders() });
      // 5xx: not an answer — asked again on the next navigation (never cached); 401 / 403 / 404: the answer is "no"
      if (r.status >= 500) { access = null; return null; }
      if (!r.ok) return null;
      const j = await r.json().catch(() => ({}));
      return j?.role === 'owner' || j?.role === 'write' || j?.role === 'read' ? j.role : null;
    } catch { access = null; return null; }
  })();
  return access;
}
/** null while asking (or when `enabled` is false), then whether the person may open the screen */
export function useMailInvoicesAccess(enabled = true): boolean | null {
  const [ok, setOk] = useState<boolean | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true; void mailInvoicesAccess().then((v) => { if (alive) setOk(v !== null); }); return () => { alive = false; };
  }, [enabled]);
  return enabled ? ok : null;
}

export type Res<T> = { ok: true; data: T } | { ok: false; error: string; code?: string };
const FAIL = 'הנתונים לא נטענו — בדקו את החיבור לאינטרנט ונסו שוב.';
async function call<T>(init: { method: 'GET' | 'POST'; query?: string; body?: unknown }, map: (j: any) => T): Promise<Res<T>> {
  try {
    const r = await fetch(`/api/mail-invoices${init.query ?? ''}`, {
      method: init.method, headers: { ...(await authHeaders()), ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: typeof j?.message === 'string' ? j.message : FAIL, code: j?.code };
    return { ok: true, data: map(j) };
  } catch { return { ok: false, error: FAIL }; }
}
/** Gmail's confirmation: `verified` — the mail was signed by google.com (DKIM); only then is there a link */
/** `mailed` (2.171.0) — a mail (not Gmail's confirmation) reached the active address; missing from an older server */
export interface InboxView { address: string | null; createdAt: string; mailed?: boolean; gmail: { code: string | null; url: string | null; at: string; verified: boolean } | null }
/** `canDelete` (2.164.0) — the owner only: "מחיקה" of a file for good */
export interface Overview { configured: boolean; inbox: InboxView | null; canSetup: boolean; canEdit: boolean; canDelete: boolean; summaries: MonthSummary[] }
export const loadOverview = () => call<Overview>({ method: 'GET' }, (j) => ({
  configured: j.configured === true, inbox: j.inbox ?? null, canSetup: j.canSetup === true, canEdit: j.canEdit === true, canDelete: j.canDelete === true,
  summaries: Array.isArray(j.summaries) ? j.summaries : [],
}));
export const loadMonth = (month: string) => call<{ files: MailFile[]; messages: MailMessage[]; links: MailLink[] }>({ method: 'GET', query: `?month=${encodeURIComponent(month)}` },
  (j) => ({ files: (j.files ?? []).map(asFile), messages: (j.messages ?? []).map(asMessage), links: (Array.isArray(j.links) ? j.links : []) as MailLink[] }));
/** 2.165.0 — "הורדת החשבונית" (the owner): a link held for 'sender' back to the queue as its vendor's */
export const approveLink = (id: string) => call<{ status: string }>({ method: 'POST', body: { action: 'link.approve', id } }, (j) => ({ status: String(j.link?.status ?? '') }));
/** 2.169.0 — "שמירה כ-PDF" (the owner): a mail with a receipt only in its body back to the timer — kept as a PDF of the body */
export const bodyAgain = (id: string) => call<{ status: string }>({ method: 'POST', body: { action: 'message.bodyAgain', id } }, (j) => ({ status: String(j.message?.status ?? '') }));
/** 2.163.0 — "נסה שוב" of a link (the same row back to the queue — never a new one) */
export const retryLink = (id: string) => call<{ status: string }>({ method: 'POST', body: { action: 'link.retry', id } }, (j) => ({ status: String(j.link?.status ?? '') }));
/** "לא כפילות" — a person decides it is another document (never marked again) */
/** "נבדק" — the reason to check cleared (an own document: "זו כן הוצאה" — then in the sums) */
export const markReviewed = (id: string) => call<MailFile | null>({ method: 'POST', body: { action: 'file.reviewed', id } }, (j) => (j.file ? asFile(j.file) : null));
export const notDuplicate = (id: string) => call<MailFile | null>({ method: 'POST', body: { action: 'file.notDuplicate', id } }, (j) => (j.file ? asFile(j.file) : null));
export const setupInbox = (replace: boolean) => call<InboxView | null>({ method: 'POST', body: { action: replace ? 'inbox.replace' : 'inbox.open' } }, (j) => j.inbox ?? null);
/** `fields` — a file that was "בקריאה…" when the form opened: only the fields the person changed (no confirm) */
export const editFile = (id: string, f: EditForm, fields?: readonly EditField[]) =>
  call<MailFile | null>({ method: 'POST', body: { action: 'file.edit', id, ...f, ...(fields ? { fields } : {}) } }, (j) => (j.file ? asFile(j.file) : null));
export const hideFile = (id: string, hidden: boolean) =>
  call<MailFile | null>({ method: 'POST', body: { action: 'file.hide', id, hidden } }, (j) => (j.file ? asFile(j.file) : null));
export const rereadFile = (id: string) => call<MailFile | null>({ method: 'POST', body: { action: 'file.reread', id } }, (j) => (j.file ? asFile(j.file) : null));
/** 2.164.0 — the owner deletes a file for good (gone from the lists, the sums, the ZIP and the storage; never kept again) */
export const deleteFile = (id: string) => call<{ id: string }>({ method: 'POST', body: { action: 'file.delete', id } }, (j) => ({ id: String(j.id ?? id) }));
/** 2.164.0 — "קריאה מחדש של כל החשבוניות" (owner / write): how many were sent */
export const rereadAllFiles = () => call<{ count: number }>({ method: 'POST', body: { action: 'files.rereadAll' } }, (j) => ({ count: Number(j.count) || 0 }));
export const fileLink = (id: string) => call<string>({ method: 'POST', body: { action: 'file.open', id } }, (j) => String(j.url ?? ''));
/** the ZIP of a month (one folder when asked) — a blob, saved by the browser */
export async function downloadZip(month: string, category: string | null, name: string): Promise<string | null> {
  try {
    const q = new URLSearchParams({ month, ...(category ? { category } : {}) });
    const r = await fetch(`/api/mail-invoices/zip?${q}`, { headers: await authHeaders() });
    if (!r.ok) { const j = await r.json().catch(() => ({})); return typeof j?.message === 'string' ? j.message : 'ההורדה נכשלה. נסו שוב.'; }
    const blob = await r.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; a.rel = 'noopener'; document.body.appendChild(a); a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 30_000);
    return null;
  } catch { return 'ההורדה נכשלה — בדקו את החיבור לאינטרנט ונסו שוב.'; }
}
