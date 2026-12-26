import { Suspense } from 'react';
import { MailInvoices } from '@/features/mail-invoices/MailInvoices';

// 2.161.0 — "חשבוניות מהמייל": an archive of its own (not the money's area); ?month=YYYY-MM opens a month
export default function MailInvoicesPage() { return <Suspense fallback={null}><MailInvoices /></Suspense>; }
