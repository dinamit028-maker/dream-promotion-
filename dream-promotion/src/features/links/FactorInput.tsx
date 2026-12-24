'use client';
import { useId } from 'react';
import { FACTOR_PROMPT, type FactorKind } from './factor';

/**
 * 2.157.0 — the second factor's field on a public link (/hc, /f, /join): the last 4 digits of the phone the link was sent to
 * (a numeric keyboard, one-time-code off so the phone does not offer an SMS code). The answer stays in the page's memory only —
 * it goes in the POST body, never in the address and never in the browser's storage.
 */
export function FactorInput({ factor, value, onChange, onEnter, disabled, className }: {
  factor: FactorKind; value: string; onChange: (v: string) => void; onEnter?: () => void; disabled?: boolean; className?: string;
}) {
  const id = useId();
  return (
    <div className="text-start">
      <label htmlFor={id} className="block text-[15px] font-semibold leading-snug">{FACTOR_PROMPT[factor]}</label>
      <input
        id={id} dir="ltr" disabled={disabled} value={value}
        className={className ?? 'mt-2 w-full rounded-xl border border-zinc-300 bg-white px-4 py-3 text-center text-2xl tracking-[0.4em] text-black'}
        inputMode="numeric" pattern="[0-9]*" maxLength={4} autoComplete="off" name="dp-link-digits" placeholder="••••"
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 4))}
        onKeyDown={(e) => { if (e.key === 'Enter' && onEnter) { e.preventDefault(); onEnter(); } }}
      />
    </div>
  );
}
