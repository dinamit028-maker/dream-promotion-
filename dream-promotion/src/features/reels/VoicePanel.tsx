'use client';
import { useEffect, useRef, useState } from 'react';
import { useApp } from '@/lib/store';
import { PREVIEW_LINE, VOICE_STYLES, VoiceService, type VoiceOption } from '@/lib/services/voice.service';
import { SUGGESTED_TERMS, type Pronunciation } from '@/lib/pronunciation';
import { Button, Card, Chip, Field, Input, Pill } from '@/components/ui/primitives';
import { AdapterNote, Spinner } from '@/components/ui/feedback';
import { Play, Plus, Trash, Sparkle } from '@/components/ui/Icon';
import { cx } from '@/lib/utils';
import { aiErrorMessage } from '@/lib/errors';

export function voiceErrorText(code?: string, detail?: string) {
  // 2.157.0: the monthly AI caps and our own refusals are not ElevenLabs' — the server's words, no provider named
  if (code === 'business_cap' || code === 'platform_cap' || code === 'quota_unavailable' || code === 'too_many_running') return aiErrorMessage(code, detail);
  // ElevenLabs' own words, short — a generic line alone hid the real reason before
  const why = detail ? ` (ElevenLabs: ${detail.replace(/^\d+:\s*/, '').slice(0, 160)})` : '';
  if (code === 'quota_exceeded') return 'הגעתם למכסת הקריינות החודשית באפליקציה. היא מתאפסת בתחילת החודש.';
  if (code === 'no_voice_key') return 'מנוע הקול לא מוגדר — חסר ELEVENLABS_API_KEY בשרת.';
  if (code === 'no_voice_credit') return `נגמרו התווים בחשבון ElevenLabs. בדקו את המנוי ב-elevenlabs.io (Usage), או שדרגו.${why}`;
  if (code === 'bad_voice_key') return `ElevenLabs דחו את הבקשה — המפתח לא תקין או בלי הרשאת Text to Speech.${why}`;
  if (code === 'rate_limited') return 'יותר מדי בקשות קול. המתינו רגע ונסו שוב.';
  return `הקריינות נכשלה.${why}`;
}

/** A voice heard once is not paid for again in this session (each preview costs ~50 provider credits). */
const previewCache = new Map<string, string>();
const HIDDEN_KEY = 'dp-hidden-voices';
const readHidden = (): string[] => { try { return JSON.parse(localStorage.getItem(HIDDEN_KEY) || '[]'); } catch { return []; } };

/** Voice selection, preview and pronunciation overrides. The engine behind it is swappable. */
export function VoicePanel() {
  const { voice, setVoice, pronunciations, setPronunciations } = useApp();
  const [status, setStatus] = useState<{ available: boolean; provider: string; voices: VoiceOption[]; usage: { used: number; limit: number; resetsAt: string | null } | null } | null>(null);
  // voices the user ruled out — hidden from the list on this device
  const [hidden, setHidden] = useState<string[]>([]);
  const [showHidden, setShowHidden] = useState(false);
  useEffect(() => { setHidden(readHidden()); }, []);
  const toggleHidden = (id: string) => setHidden((h) => {
    const next = h.includes(id) ? h.filter((x) => x !== id) : [...h, id];
    try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(next)); } catch { /* private mode */ }
    return next;
  });
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [gender, setGender] = useState<'all' | 'male' | 'female'>('all');
  const [error, setError] = useState<string | null>(null);
  const [showTerms, setShowTerms] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);

  useEffect(() => { VoiceService.status(voice.language).then(setStatus); }, [voice.language]);

  // pick a sensible default voice once the list arrives
  useEffect(() => {
    if (!voice.voiceId && status?.voices.length) setVoice({ voiceId: status.voices[0].id });
  }, [status, voice.voiceId, setVoice]);

  async function preview(v: VoiceOption) {
    setPreviewing(v.id); setError(null);
    try {
      const key = `${v.id}|${voice.style}|${voice.language}`;
      let url = previewCache.get(key);
      if (!url) {
        const n = await VoiceService.narrate({
          text: PREVIEW_LINE, voiceId: v.id, style: voice.style, language: voice.language, pronunciations,
        });
        url = n.audioUrl;
        previewCache.set(key, url);
        VoiceService.status(voice.language).then(setStatus).catch(() => {}); // refresh the credit line
      }
      audio.current?.pause();
      audio.current = new Audio(url);
      await audio.current.play();
    } catch (e: any) { setError(voiceErrorText(e.code, e.message)); }
    finally { setPreviewing(null); }
  }

  const update = (i: number, patch: Partial<Pronunciation>) =>
    setPronunciations(pronunciations.map((p, n) => (n === i ? { ...p, ...patch } : p)));

  if (status && !status.available) {
    return (
      <Card>
        <h3 className="mb-3 font-display text-lg font-bold">קריינות</h3>
        <AdapterNote title="מנוע הקול לא מוגדר.">
          הוסיפו <code>ELEVENLABS_API_KEY</code> במשתני הסביבה ובצעו פריסה מחדש. המנוע ניתן להחלפה דרך <code>VOICE_PROVIDER</code> בלי לשנות את שאר המערכת.
        </AdapterNote>
      </Card>
    );
  }

  return (
    <Card>
      <div className="mb-3 flex items-center justify-between">
        <h3 className="font-display text-lg font-bold">קריינות</h3>
        {status && <Pill tone="ai">{status.provider}</Pill>}
      </div>

      <Field label="שפה">
        <div className="flex gap-2">
          {([['he', 'עברית'], ['en', 'English']] as const).map(([id, label]) => (
            <Chip key={id} on={voice.language === id} onClick={() => setVoice({ language: id, voiceId: '' })}>{label}</Chip>
          ))}
        </div>
      </Field>

      <Field label="סגנון">
        <div className="flex flex-wrap gap-2">
          {VOICE_STYLES.map((s) => (
            <Chip key={s.id} on={voice.style === s.id} onClick={() => setVoice({ style: s.id })}>{s.label}</Chip>
          ))}
        </div>
      </Field>

      <Field label="קול">
        <div className="mb-2 flex gap-2">
          {([['all', 'הכל'], ['male', 'גבר'], ['female', 'אישה']] as const).map(([id, label]) => (
            <Chip key={id} on={gender === id} onClick={() => setGender(id)}>{label}</Chip>
          ))}
        </div>
        {status?.usage && status.usage.limit > 0 && (
          <p className={cx('mb-2 text-xs', status.usage.limit - status.usage.used < 2000 ? 'font-semibold text-warn' : 'text-muted')}>
            ElevenLabs: נשארו {(status.usage.limit - status.usage.used).toLocaleString('he-IL')} מתוך {status.usage.limit.toLocaleString('he-IL')} תווים החודש
            {status.usage.resetsAt ? ` · מתחדש ב-${new Date(status.usage.resetsAt).toLocaleDateString('he-IL')}` : ''}
          </p>
        )}
        {!status ? <Spinner /> : (
          <div className="max-h-64 stack-y-2 overflow-y-auto pe-1">
            {status.voices.filter((v) => (gender === 'all' || v.gender === gender) && (showHidden || !hidden.includes(v.id))).slice(0, 40).map((v) => (
              <div key={v.id}
                className={cx('flex items-center gap-2 rounded-2xl border-[1.5px] p-2.5 transition-colors',
                  voice.voiceId === v.id ? 'border-primary bg-primary-soft' : 'border-line')}>
                <button type="button" onClick={() => setVoice({ voiceId: v.id })} className="min-w-0 flex-1 text-start">
                  <span className="flex items-center gap-2">
                    {v.gender !== 'unknown' && (
                      <span className={cx('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold',
                        v.gender === 'female' ? 'bg-[#FDE7F0] text-[#B4236A]' : 'bg-[#E4EEFF] text-[#2352B4]')}>
                        {v.gender === 'female' ? 'אישה' : 'גבר'}
                      </span>
                    )}
                    <strong className="block truncate text-sm">{v.name}</strong>
                    {v.fit === 'he' && <span className="shrink-0 rounded-full bg-primary px-2 py-0.5 text-[10px] font-bold text-white">עברית ✓</span>}
                    {v.fit === 'ads' && <span className="shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-semibold text-ink-2">לפרסום</span>}
                  </span>
                  {v.description && <span className="block truncate text-xs text-muted">{v.description}</span>}
                </button>
                <Button size="sm" variant="ghost" aria-label={`השמעת ${v.name}`} onClick={() => preview(v)} disabled={previewing === v.id}>
                  {previewing === v.id ? <Spinner /> : <Play size={16} weight="fill" aria-hidden />}
                </Button>
                <button type="button" onClick={() => toggleHidden(v.id)} title={hidden.includes(v.id) ? 'החזרה לרשימה' : 'לא מתאים — הסתרה'}
                  className="shrink-0 px-1 text-sm text-muted hover:text-(--danger)" aria-label={hidden.includes(v.id) ? `החזרת ${v.name}` : `הסתרת ${v.name}`}>
                  {hidden.includes(v.id) ? '↺' : '✕'}
                </button>
              </div>
            ))}
          </div>
        )}
        <p className="mt-2 text-xs text-muted">
          הרשימה כבר בלי קולות של דמויות מצוירות, משחקים ומדיטציה. ✕ מסתיר קול שלא מתאים לכם.
          {hidden.length > 0 && <> <button type="button" className="font-semibold text-primary" onClick={() => setShowHidden((x) => !x)}>
            {showHidden ? 'הסתרת המוסתרים' : `הצגת ${hidden.length} מוסתרים`}</button></>}
          {' '}השמעה חוזרת של אותו קול לא עולה תווים.
        </p>
      </Field>

      {error && <p className="mb-3 text-sm text-warn">{error}</p>}

      {/* ---- pronunciation overrides: change what is SAID, not what is written ---- */}
      <div className="border-t border-line pt-4">
        <button type="button" onClick={() => setShowTerms((v) => !v)} className="flex w-full items-center justify-between text-start">
          <span>
            <strong className="block text-sm">הגייה של מותגים ומילים לועזיות</strong>
            <span className="text-xs text-muted">משנה רק איך המנוע מבטא. הכתוביות נשארות במקור.</span>
          </span>
          <Pill>{pronunciations.length}</Pill>
        </button>

        {showTerms && (
          <div className="mt-3 stack-y-2">
            {pronunciations.map((p, i) => (
              <div key={i} className="flex items-center gap-2">
                <Input value={p.term} placeholder="eSIM" onChange={(e) => update(i, { term: e.target.value })} />
                <span className="shrink-0 text-muted">←</span>
                <Input value={p.say} placeholder="אי סים" onChange={(e) => update(i, { say: e.target.value })} />
                <Button size="sm" variant="ghost" aria-label="מחיקה" className="text-(--danger)"
                  onClick={() => setPronunciations(pronunciations.filter((_, n) => n !== i))}>
                  <Trash size={15} aria-hidden />
                </Button>
              </div>
            ))}
            <div className="flex flex-wrap gap-2 pt-1">
              <Button size="sm" variant="ghost" onClick={() => setPronunciations([...pronunciations, { term: '', say: '' }])}>
                <Plus size={15} aria-hidden />הוספה
              </Button>
              {SUGGESTED_TERMS.filter((t) => !pronunciations.some((p) => p.term.toLowerCase() === t.toLowerCase())).map((t) => (
                <Chip key={t} onClick={() => setPronunciations([...pronunciations, { term: t, say: '' }])}>
                  <Sparkle size={13} weight="fill" aria-hidden />{t}
                </Chip>
              ))}
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
