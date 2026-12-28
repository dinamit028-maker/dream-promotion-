/**
 * 2.165.0 — the stand-in for `mail_invoice_link_approve_as` (migration 20261228010000), added NEXT TO tests/mail-invoices-model.ts:
 * wraps a FakeSupabase's handle so that only this one function is answered here; everything else goes on as before. As the SQL
 * reads; the database's own rules are proven on Postgres (tests/sql/mail-invoice-link-approve.check.sql).
 * `ready = false` — the database before the migration (PGRST202).
 */
import { mailRpc } from './mail-invoices-model';
import type { FakeSupabase } from './e2e/fake-supabase';

export function withLinkApprove(fake: FakeSupabase): { ready: boolean; calls: Record<string, unknown>[] } {
  const state = { ready: true, calls: [] as Record<string, unknown>[] };
  const orig = fake.handle.bind(fake);
  const js = (status: number, body: unknown) => ({ status, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
  (fake as any).handle = (method: string, url: string, headers: Record<string, string>, raw: string | null) => {
    if (new URL(url).pathname !== '/rest/v1/rpc/mail_invoice_link_approve_as') return (orig as any)(method, url, headers, raw);
    if (!state.ready) return js(404, { code: 'PGRST202', message: 'Could not find the function public.mail_invoice_link_approve_as' });
    const a = JSON.parse(raw ?? '{}');
    state.calls.push(a);
    const tables = (fake as any).tables;
    const role = mailRpc(tables, 'mail_invoice_role', a).data;
    if (role !== 'owner') return js(400, { code: '42501', message: 'not allowed' });
    const v = String(a.p_vendor ?? '').trim().toLowerCase();
    if (!/^[a-z0-9_]{1,30}$/.test(v) || v === 'generic') return js(400, { code: '22023', message: 'mail_link: vendor' });
    const l = (tables.mail_invoice_links ?? []).find((x: any) => x.id === a.p_link && x.business_id === a.p_business);
    if (!l) return js(400, { code: '42501', message: 'not allowed' });
    // = the migration: a first approval sets who and when; approved before and held again — back to the queue, the first kept
    const changed = l.status === 'needs_review' && l.reason === 'sender';
    if (changed) Object.assign(l, { status: 'pending', reason: null, vendor: v, attempts: 0, processing_until: null, next_try_at: null,
      not_ready_count: 0 }, l.approved_by ? {} : { approved_by: a.p_user, approved_at: new Date().toISOString() });
    return js(200, { id: l.id, status: l.status, reason: l.reason, attempts: l.attempts, changed });
  };
  return state;
}
