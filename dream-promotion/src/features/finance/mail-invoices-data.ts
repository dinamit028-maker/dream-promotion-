'use client';
import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase/client';
import { authHeaders } from '@/lib/services/http';
import type { EditForm, MailFile, MailMessage, MonthSummary } from './mail-invoices';
/** the server sends files and mails already in the screen's shape (toMailFile / toMailMessage on the server — never the storage path) */
const asFile = (x: unknown) => x as MailFile;
const asMessage = (x: unknown) => x as MailMessage;

/**
 * 2.161.0 — "חשבוניות מהמייל" in the browser. Everything goes through the server (/api/mail-invoices — financeCaller, the business
 * of the server); the database is asked here only whether migration 20261228009600 is there (its table answers — read through its
 * RLS, which shows a money reader the business's rows; nobody else any), so the menu entry exists only after it.
 */
let ready: Promise<boolean> | null = null;
export function mailInvoicesReady(): Promise<boolean> {
  ready ??= Promise.resolve(supabase().from('mail_invoice_inboxes').select('id').limit(1)).then(({ error }) => !error, () => false);
  return ready;
}
/** null while asking (or when `enabled` is false), then whether the migration is there */
export function useMailInvoicesReady(enabled = true): boolean | null {
  const [ok, setOk] = useState<boolean | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true; void mailInvoicesReady().then((v) => { if (alive) setOk(v); }); return () => { alive = false; };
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
export interface InboxView { address: string | null; createdAt: string; gmail: { code: string | null; url: string | null; at: string } | null }
export interface Overview { configured: boolean; inbox: InboxView | null; canSetup: boolean; canEdit: boolean; summaries: MonthSummary[] }
export const loadOverview = () => call<Overview>({ method: 'GET' }, (j) => ({
  configured: j.configured === true, inbox: j.inbox ?? null, canSetup: j.canSetup === true, canEdit: j.canEdit === true, summaries: Array.isArray(j.summaries) ? j.summaries : [],
}));
export const loadMonth = (month: string) => call<{ files: MailFile[]; messages: MailMessage[] }>({ method: 'GET', query: `?month=${encodeURIComponent(month)}` },
  (j) => ({ files: (j.files ?? []).map(asFile), messages: (j.messages ?? []).map(asMessage) }));
export const setupInbox = (replace: boolean) => call<InboxView | null>({ method: 'POST', body: { action: replace ? 'inbox.replace' : 'inbox.open' } }, (j) => j.inbox ?? null);
export const editFile = (id: string, f: EditForm) =>
  call<MailFile | null>({ method: 'POST', body: { action: 'file.edit', id, ...f } }, (j) => (j.file ? asFile(j.file) : null));
export const hideFile = (id: string, hidden: boolean) =>
  call<MailFile | null>({ method: 'POST', body: { action: 'file.hide', id, hidden } }, (j) => (j.file ? asFile(j.file) : null));
export const rereadFile = (id: string) => call<MailFile | null>({ method: 'POST', body: { action: 'file.reread', id } }, (j) => (j.file ? asFile(j.file) : null));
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
