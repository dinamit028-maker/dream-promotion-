'use client';
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase/client';
import { Button, Card } from '@/components/ui/primitives';
import { Spinner } from '@/components/ui/feedback';
import { DOC_LABEL, docFromSale } from '@/features/documents/documents';
import { useFinance } from './FinanceScreen';
import { loadSummary, type Summary } from './Overview';
import { documentRow, financeError, issueDocumentRow, logEvent } from './api';
import { LEDGER_SOURCE_HE, ledgerTotals, payLabel, toLedgerRow, type LedgerRow } from './payments';
import { ledgerCsv } from './reports';
import { LOAD_FAILED, LoadFailed, Note, PeriodPicker, Stat, ddmmyyyy, download, ils, periodNow, todayIL, type Period } from './ui';
import { periodFromQuery, salesWithoutDocument } from './overview-lists';
import { israelToIso } from '@/lib/il-time';
import { PaylinkList, usePaylinks } from './Paylinks';

/**
 * "הכנסות": income by its documents (the legal source) and the money that actually came in (the payments ledger), side by
 * side; the register's paid sales that have no document yet — issued here with the same idempotency key as the
 * register uses ("sale:<id>"), so a sale never gets two documents; and (2.88) the latest payment links with their statuses
 * — a receipt waiting for the owner's approval is issued from there.
 * 2.97 (T7): the money in and out are finance_summary's (the overview's card) for the whole period; the sales without a document
 * are counted by the days of the period in Israel (they were by +03:00 — a winter evening's sale fell into the next day).
 * 2.128 (migration 7700): a site order whose invoice is issued in יש חשבונית is not "without a document" (`salesWithoutDocument`) —
 * the bulk button never issues it one; a card counts them (and how many still have no number) and links to their report.
 */
interface Paid { id: string; customer: string; total: number; at: string; raw: any }
const LEDGER_MAX = 500;
const nextDay = (d: string) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };

export function Income() {
  const { userId, settings, business, vat, fail, say, params } = useFinance();
  // 2.97 (T7): the overview's "נכנס לקופה ולבנק" (and "מכירות ששולמו בלי מסמך") open here, on the card's period
  const [period, setPeriod] = useState<Period>(() => periodFromQuery(params) ?? periodNow('month'));
  const [s, setS] = useState<Summary | null>(null);
  const [ledger, setLedger] = useState<LedgerRow[] | null>(null);
  const [missing, setMissing] = useState<Paid[]>([]);
  // 2.128: the period's site sales whose invoice is in יש חשבונית (null — before migration 7700, or none were read)
  const [external, setExternal] = useState<{ count: number; noNumber: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const links = usePaylinks({ recent: 20 });
  const load = useCallback(async () => { try {
    setS(null); setLoadError(null);
    const sb = supabase();
    const [sum, led, sales] = await Promise.all([
      loadSummary(period),
      sb.from('payments').select('*').gte('paid_on', period.from).lte('paid_on', period.to).order('paid_on', { ascending: false }).limit(LEDGER_MAX),
      // the days of the period in Israel (winter and summer time alike) — as finance_summary counts the sales without a document
      sb.from('sales').select('*').eq('status', 'paid').gte('paid_at', israelToIso(period.from, '00:00')).lt('paid_at', israelToIso(nextDay(period.to), '00:00')).limit(5000),
    ]);
    if (!sum.ok) { setLoadError(sum.error); return; }
    setS(sum.s);
    setLedger(led.error ? [] : ((led.data ?? []) as any[]).map(toLedgerRow));
    const ids = ((sales.data ?? []) as any[]).map((x) => x.id);
    const [docs, ext] = ids.length ? await Promise.all([
      sb.from('documents').select('sale_id').in('sale_id', ids).in('doc_type', [305, 320, 400]),
      // 2.128: a site order whose invoice is issued in יש חשבונית — never "without a document" here (an error = before 7700: none)
      sb.from('orders').select('sale_id, external_invoice_number').eq('invoice_external', true).in('sale_id', ids),
    ]) : [{ data: [] as any[] }, { data: [] as any[], error: null }];
    const extRows = ext.error ? [] : ((ext.data ?? []) as any[]);
    setExternal(ext.error ? null : { count: extRows.length, noNumber: extRows.filter((x) => !String(x.external_invoice_number ?? '').trim()).length });
    setMissing(salesWithoutDocument(((sales.data ?? []) as any[]), ((docs.data ?? []) as any[]).map((d) => d.sale_id), extRows.map((x) => x.sale_id))
      .map((x) => ({ id: x.id, customer: x.customer_name ?? '', total: Number(x.total), at: x.paid_at ?? x.created_at, raw: x })));
  } catch { setLoadError(LOAD_FAILED); } }, [period]);
  useEffect(() => { void load(); }, [load]);

  /** the documents the register would have issued, one per sale, never twice (same key as the register) */
  async function issueMissing() {
    if (!business.ready) { fail('חסרים פרטי העסק למסמכים — ממלאים בהגדרות.'); return; }
    if (!window.confirm(`להפיק ${missing.length} מסמכים למכירות ששולמו בלי מסמך? כל מסמך יקבל את תאריך היום.`)) return;
    setBusy(true);
    let ok = 0, failed = 0;
    for (const m of missing) {
      const r = m.raw;
      const sale = { items: r.items ?? [], discount: Number(r.discount), total: Number(r.total), vatAmount: Number(r.vat_amount), vatRate: Number(r.vat_rate), method: r.method,
        customerName: r.customer_name ?? '', customerPhone: r.customer_phone ?? '', payments: r.payments ?? [], billingName: r.billing_name, customerDealer: r.customer_dealer,
        customerStreet: r.customer_street, customerCity: r.customer_city };
      const d = docFromSale(sale, { licensed: vat, docDate: todayIL() });
      const out = await issueDocumentRow(documentRow(d, { userId, idempotencyKey: `sale:${m.id}`, vatRate: d.lines[0]?.vatRate ?? 0, saleId: m.id, leadId: r.lead_id ?? null, source: 'pos' }));
      if (out.ok) ok++; else failed++;
    }
    setBusy(false);
    say(`הופקו ${ok} מסמכים${failed ? ` · ${failed} נכשלו` : ''}`);
    void load();
  }

  // the money in and out: finance_summary's for the whole period (the overview's card) — the ledger below shows its latest rows
  const t = s ? { in: s.cash.in, out: s.cash.out, net: s.cash.net, withheld: s.withheld } : ledgerTotals(ledger ?? []);
  return (
    <div className="grid gap-3">
      <PeriodPicker value={period} onChange={setPeriod} />
      {!s ? (loadError ? <LoadFailed message={loadError} onRetry={() => void load()} /> : <div className="py-8 text-center"><Spinner /></div>) : <>
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          {/* 2.96 (T13א): the documents' own income — manual journal entries are in the summary's, and said apart here */}
          <Stat label={vat ? 'הכנסות לפי מסמכים (לפני מע״מ)' : 'הכנסות לפי קבלות'} value={ils(s.revenue.net - s.manual.income.net)}
            hint={[vat ? `כולל מע״מ ${ils(s.revenue.gross - s.manual.income.net - s.manual.income.vat - s.manual.vat.output)}` : '',
              s.manual.income.net ? `ועוד פקודות ידניות ${ils(s.manual.income.net)}` : ''].filter(Boolean).join(' · ') || undefined} />
          <Stat label="נכנס בפועל" value={ils(t.in)} hint="קבלות וחשבוניות מס/קבלה" />
          <Stat label="יצא בפועל" value={ils(t.out)} hint="החזרים, זיכויים, הוצאות, ביטולים" />
          <Stat label="נטו בתקופה" value={ils(t.net)} tone={t.net >= 0 ? 'ok' : 'bad'} hint={t.withheld ? `ניכוי במקור ${ils(t.withheld)} — לא כסף, לא בסכומים` : undefined} />
        </div>
        {missing.length > 0 && (
          <Card className="p-4">
            <p className="mb-1 font-bold">מכירות ששולמו בלי מסמך ({missing.length})</p>
            <p className="mb-2 text-sm text-muted">כל מכירה ששולמה צריכה {vat ? 'חשבונית מס / קבלה' : 'קבלה'}. בדרך כלל זה קורה כשפרטי העסק עוד לא היו מלאים בזמן המכירה.</p>
            <ul className="mb-3 grid gap-1 text-sm">{missing.slice(0, 8).map((m) => <li key={m.id} className="flex justify-between gap-2"><span className="truncate">{m.customer || 'לקוח מזדמן'} · {ddmmyyyy(m.at.slice(0, 10))}</span><strong className="tabular-nums">{ils(m.total)}</strong></li>)}</ul>
            <Button variant="primary" disabled={busy} onClick={() => void issueMissing()}>{busy ? 'מפיק…' : `הפקת ${missing.length} המסמכים החסרים`}</Button>
          </Card>
        )}
        {external && external.count > 0 && (
          <Card className="p-4">
            <p className="mb-1 font-bold">מכירות באתר — חשבונית ב&apos;יש חשבונית&apos; ({external.count}{external.noNumber ? `, ${external.noNumber} בלי מספר` : ''})</p>
            <p className="mb-2 text-sm text-muted">החשבוניות של ההזמנות האלה מופקות ידנית ב&apos;יש חשבונית&apos; — Dream לא מפיקה להן מסמך, ולכן הן לא נספרות כאן בהכנסות (שהן לפי מסמכים).</p>
            <a className="text-sm font-semibold underline underline-offset-2" href={`/finance/reports?view=external&from=${period.from}&to=${period.to}`}>לדוח החשבוניות ב&apos;יש חשבונית&apos;</a>
          </Card>
        )}
        <Card className="p-4">
          <div className="mb-2 flex items-center justify-between gap-2"><p className="font-bold">יומן תשלומים</p>
            {ledger && ledger.length > 0 && <Button size="sm" variant="ghost" onClick={() => { download(`תשלומים-${period.from}-${period.to}.csv`, ledgerCsv(ledger)); void logEvent('export.csv', 'payments', '', { rows: ledger.length }); }}>ייצוא</Button>}</div>
          {ledger && ledger.length >= LEDGER_MAX && <p className="mb-1 text-xs text-muted">מוצגות {LEDGER_MAX} התנועות האחרונות של התקופה — הסכומים למעלה הם של כל התקופה.</p>}
          {!ledger?.length ? <p className="text-sm text-muted">אין תנועות בתקופה הזו.</p> : (
            <ul className="grid gap-1 text-sm">{ledger.slice(0, 100).map((r) => (
              <li key={r.id} className="flex min-w-0 items-center justify-between gap-2 border-b border-line py-1.5 last:border-0">
                <span className="min-w-0 truncate">{ddmmyyyy(r.paidOn)} · {LEDGER_SOURCE_HE[r.source]} · {payLabel(r.method)}{r.method === 'withholding' && r.pct != null ? ` ${r.pct}%` : ''}{r.note ? ` · ${r.note}` : ''}</span>
                <strong className={r.direction === 'in' ? 'tabular-nums text-emerald-600 dark:text-emerald-400' : 'tabular-nums text-red-600 dark:text-red-400'}>{r.direction === 'in' ? '+' : '−'}{ils(r.amount)}</strong>
              </li>
            ))}</ul>
          )}
          <p className="mt-2 text-xs text-muted">היומן נכתב רק על ידי המערכת (מסמכים, החזרים, הוצאות, ביטולים) ולא נערך מהאפליקציה — תיקון נרשם כתנועה הפוכה. רישום תשלום אינו סליקה.</p>
        </Card>
        {links.links && links.links.length > 0 && (
          <Card className="p-4">
            <PaylinkList links={links.links} title="לינקים לתשלום — האחרונים" onChanged={() => { void links.reload(); void load(); }} />
            <p className="mt-2 text-xs text-muted">תשלום בלינק נכנס ליומן רק עם הקבלה שלו. תשלום בדיקה לא נכנס בכלל.</p>
          </Card>
        )}
        {Object.keys(s.documents).length > 0 && (
          <Card className="p-4"><p className="mb-2 font-bold">לפי סוג מסמך</p>
            <ul className="grid gap-1 text-sm">{Object.entries(s.documents).map(([k, v]) => <li key={k} className="flex justify-between gap-2"><span>{DOC_LABEL[Number(k)] ?? k} · {v.count}</span><strong className="tabular-nums">{ils(Number(v.total))}</strong></li>)}</ul>
          </Card>
        )}
        {!settings.dealerNumber && <Note tone="warn">{financeError({ message: 'business_details_missing' })}</Note>}
      </>}
    </div>
  );
}
