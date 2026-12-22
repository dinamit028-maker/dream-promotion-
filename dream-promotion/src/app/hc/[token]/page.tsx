'use client';
import { use, useEffect, useState } from 'react';
import { btn } from '@/features/client-file/DeclarationForm';

/**
 * 2.147 — the customer's copy of a signed health declaration (/hc/<token>), sent from the clinic's WhatsApp. No sign-in,
 * right to left. The page shows only the business's name and the declaration's title; the PDF comes on a tap (POST), so
 * a link preview never gets it. The file is the one that was signed, as it was kept.
 */
interface Info { business: string; title: string; expiresAt: string }

export default function DeclarationCopyPage(props: { params: Promise<{ token: string }> }) {
  const { token } = use(props.params);
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch(`/api/hc/${token}`, { cache: 'no-store' }).then(async (r) => {
      const j = await r.json().catch(() => null);
      if (!r.ok) { setError(j?.message ?? 'הקישור לא נמצא.'); return; }
      setInfo(j as Info);
    }).catch(() => setError('אין חיבור כרגע. נסו שוב בעוד רגע.'));
  }, [token]);

  async function file(save: boolean) {
    if (!info || busy) return;
    setBusy(true); setError('');
    try {
      const r = await fetch(`/api/hc/${token}`, { method: 'POST', cache: 'no-store' });
      if (!r.ok) { const j = await r.json().catch(() => null); setError(j?.message ?? 'לא הצלחנו לפתוח את הקובץ.'); return; }
      const url = URL.createObjectURL(await r.blob());
      if (save) {
        const a = document.createElement('a'); a.href = url; a.download = `${info.title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'הצהרה'}.pdf`; a.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      } else window.location.href = url;
    } catch { setError('אין חיבור כרגע. נסו שוב בעוד רגע.'); } finally { setBusy(false); }
  }

  return (
    <main dir="rtl" lang="he" className="min-h-screen bg-zinc-50 px-4 py-6 text-black" style={{ colorScheme: 'light' }}>
      <div className="mx-auto mt-10 max-w-xl rounded-2xl bg-white p-6 text-center shadow-sm">
        {!info && !error && <p aria-live="polite">טוען…</p>}
        {info && (
          <>
            <p className="text-sm text-zinc-600">{info.business}</p>
            <h1 className="mt-1 text-2xl font-bold">העתק: {info.title}</h1>
            <p className="mt-2 text-zinc-600">ההצהרה כפי שנחתמה. הקישור תקף עד {new Date(info.expiresAt).toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem' })}.</p>
            <div className="mt-5 flex flex-col gap-2">
              <button type="button" disabled={busy} onClick={() => file(false)} className={`${btn} border-[#6b3bf5] bg-[#6b3bf5] text-white disabled:opacity-60`}>
                {busy ? 'פותח…' : 'פתיחת ההעתק (PDF)'}
              </button>
              <button type="button" disabled={busy} onClick={() => file(true)} className={`${btn} border-zinc-300 bg-white disabled:opacity-60`}>שמירה בטלפון</button>
            </div>
          </>
        )}
        {error && <p className="mt-4 text-lg" role="alert">{error}</p>}
      </div>
    </main>
  );
}
