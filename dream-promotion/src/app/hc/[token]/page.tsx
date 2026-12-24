'use client';
import { use, useEffect, useState } from 'react';
import { btn } from '@/features/client-file/DeclarationForm';
import { FactorInput } from '@/features/links/FactorInput';
import { answerOk, factorMessage, type FactorKind } from '@/features/links/factor';

/**
 * 2.147 — the customer's copy of a signed health declaration (/hc/<token>), sent from the clinic's WhatsApp. No sign-in,
 * right to left. The page shows only the business's name and the declaration's title; the PDF comes on a tap (POST), so
 * a link preview never gets it. The file is the one that was signed, as it was kept.
 * 2.157.0: when the server asks for it (`factor`), the last 4 digits of the phone the link was sent to — typed here, sent in the
 * POST body; a wrong answer says how many tries are left, the 5th locks the link.
 */
interface Info { business: string; title: string; expiresAt: string; factor?: FactorKind; attemptsLeft?: number }

const CLOSED = new Set(['locked', 'expired', 'exhausted', 'not_found', 'no_factor', 'used', 'revoked']);

export default function DeclarationCopyPage(props: { params: Promise<{ token: string }> }) {
  const { token } = use(props.params);
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState('');
  const [problem, setProblem] = useState('');

  useEffect(() => {
    fetch(`/api/hc/${token}`, { cache: 'no-store' }).then(async (r) => {
      const j = await r.json().catch(() => null);
      if (!r.ok) { setError(j?.message ?? 'הקישור לא נמצא.'); return; }
      setInfo(j as Info);
    }).catch(() => setError('אין חיבור כרגע. נסו שוב בעוד רגע.'));
  }, [token]);

  // the PDF is saved (a.download, as /h does) — opening a blob: address fails in WhatsApp's in-app browsers
  async function file() {
    if (!info || busy) return;
    if (info.factor && !answerOk(info.factor, answer)) { setProblem(factorMessage('bad_answer', null, info.factor)); return; }
    setBusy(true); setProblem('');
    try {
      const r = await fetch(`/api/hc/${token}`, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(info.factor ? { answer } : {}) });
      if (!r.ok) {
        const j = await r.json().catch(() => null);
        // the link is over (locked, expired, opened 10 times, …): only the message stays; a wrong answer — try again (how
        // many tries are left); a failure of the file — the same button again
        if (CLOSED.has(j?.code)) { setError(j?.message ?? 'הקישור לא נמצא.'); setInfo(null); return; }
        if (j?.code === 'wrong') setAnswer('');
        setProblem(j?.message ?? 'לא הצלחנו לפתוח את הקובץ.'); return;
      }
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement('a'); a.href = url; a.download = `${info.title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'הצהרה'}.pdf`; a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch { setProblem('אין חיבור כרגע. נסו שוב בעוד רגע.'); } finally { setBusy(false); }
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
              {info.factor && (
                <FactorInput factor={info.factor} value={answer} onChange={(v) => { setAnswer(v); setProblem(''); }} onEnter={file} disabled={busy} />
              )}
              {problem && <p className="text-start text-[15px] text-red-700" role="alert">{problem}</p>}
              <button type="button" disabled={busy} onClick={file} className={`${btn} border-[#6b3bf5] bg-[#6b3bf5] text-white disabled:opacity-60`}>
                {busy ? 'פותח…' : 'הורדת ההעתק (PDF)'}
              </button>
            </div>
          </>
        )}
        {error && <p className="mt-4 text-lg" role="alert">{error}</p>}
      </div>
    </main>
  );
}
