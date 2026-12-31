/**
 * 2.167.0 — test-only: the two functions of migration 20261231010200 (mail_invoice_link_origin,
 * mail_invoice_links_with_origin_as) on top of the model of tests/mail-invoices-model.ts, as their SQL reads. `present = false`
 * answers as a database before the migration (PGRST202). The database's own rules: tests/sql/mail-invoice-link-origin.check.sql.
 */
type Row = Record<string, any>;
export type OriginState = { present: boolean; calls: { fn: string; args: Row }[]; fail?: { code: string; message: string } };

const clean = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const missing = (fn: string) => ({ data: null, error: { code: 'PGRST202', message: `Could not find the function public.${fn}` } });

export function withLinkOrigin(db: any, tables: Record<string, Row[]>, state: OriginState = { present: true, calls: [] }): OriginState {
  const rpc = db.rpc.bind(db);
  const links = () => tables.mail_invoice_links ?? [];
  db.rpc = async (fn: string, args: Row) => {
    if (fn !== 'mail_invoice_link_origin' && fn !== 'mail_invoice_links_with_origin_as') return rpc(fn, args);
    state.calls.push({ fn, args });
    if (!state.present) return missing(fn);
    if (fn === 'mail_invoice_link_origin') {
      if (state.fail) return { data: null, error: state.fail };
      const l = links().find((x) => x.id === args.p_link);
      if (!l) return { data: null, error: { code: 'P0002', message: 'mail_link: no such link' } };
      const before = `${l.origin_from ?? ''}\n${l.origin_subject ?? ''}`;
      l.origin_from = l.origin_from || clean(args.p_from, 320);
      l.origin_subject = l.origin_subject || clean(args.p_subject, 300);
      return { data: { id: l.id, origin_from: l.origin_from, origin_subject: l.origin_subject, changed: before !== `${l.origin_from}\n${l.origin_subject}` }, error: null };
    }
    const r = await rpc('mail_invoice_links_as', args);
    if (r.error) return r;
    return { ...r, data: (r.data as Row[]).map((x) => { const l = links().find((y) => y.id === x.id); return { ...x, origin_from: l?.origin_from ?? '', origin_subject: l?.origin_subject ?? '' }; }) };
  };
  return state;
}
