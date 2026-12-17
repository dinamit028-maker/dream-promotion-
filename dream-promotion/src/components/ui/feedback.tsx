'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button } from './primitives';
import { cx } from '@/lib/utils';
import { Check, X } from './Icon';

export function Spinner() { return <span className="spinner" aria-hidden />; }

export function CloseButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label="סגירה"
      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:bg-surface-2 hover:text-ink">
      <X size={20} aria-hidden />
    </button>
  );
}

// open dialogs, innermost last — Escape closes only the top one
const modalStack: number[] = [];
let modalSeq = 0;

export function Modal({ open, onClose, children, wide, labelledBy }: { open: boolean; onClose: () => void; children: ReactNode; wide?: boolean; /** the id of the dialog's heading (its accessible name) */ labelledBy?: string }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => { setHost(document.body); }, []);
  // the latest onClose, read when Escape is pressed: a parent that re-renders (a new inline onClose) must not move its dialog to
  // the top of the stack — then Escape closed the dialog underneath, and the one opened from it with it (2.87)
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    if (!open) return;
    const id = ++modalSeq;
    modalStack.push(id);
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape' && modalStack[modalStack.length - 1] === id) close.current(); };
    addEventListener('keydown', h);
    return () => { removeEventListener('keydown', h); modalStack.splice(modalStack.indexOf(id), 1); };
  }, [open]);
  if (!open || !host) return null;
  // portalled to <body>, so a dialog opened from inside another dialog is never clipped by it
  return createPortal(
    <div onClick={(e) => e.target === e.currentTarget && onClose()}
      className="fixed inset-0 z-100 flex items-center justify-center bg-[rgba(18,14,28,.46)] p-4 backdrop-blur-xs">
      <div role="dialog" aria-modal="true" aria-labelledby={labelledBy}
        className={cx('max-h-[90dvh] w-full overflow-y-auto overscroll-contain rounded-xl bg-surface p-5 shadow-lg animate-pop sm:p-8', wide ? 'max-w-4xl' : 'max-w-2xl')}>
        {children}
      </div>
    </div>,
    host,
  );
}

export function EmptyState({ icon, title, body, action }: { icon: ReactNode; title: string; body: string; action?: ReactNode }) {
  return (
    <div className="rounded-xl border-[1.5px] border-dashed border-line bg-surface px-6 py-14 text-center">
      <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary-soft text-primary [&>svg]:h-7 [&>svg]:w-7">
        {icon}
      </div>
      <h3 className="font-display text-xl font-bold">{title}</h3>
      <p className="mx-auto mt-2 max-w-sm text-muted">{body}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/** Shown wherever a real integration is missing. Never a fake success. */
export function AdapterNote({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border-[1.5px] border-dashed border-line bg-surface-2 p-4 text-[14.5px] text-ink-2">
      {title && <strong className="block">{title}</strong>}
      {children}
    </div>
  );
}

export function AiUnavailable() {
  return (
    <AdapterNote title="מנוע ה-AI לא מוגדר.">
      הגדירו <code>ANTHROPIC_API_KEY</code> בקובץ <code>.env.local</code>. עד אז לא נוצר טקסט מקומי שמתחזה ליצירה של מודל.
    </AdapterNote>
  );
}

/** Branded generation state — AI work never looks frozen. */
export function GenerationState({ lines, step }: { lines: string[]; step: number }) {
  return (
    <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
      {lines.map((l, i) => (
        <div key={l} className={cx('flex items-center gap-3 py-2 text-[15px] transition-all',
          i < step ? 'text-ok opacity-80' : i === step ? 'text-ink opacity-100' : 'text-muted opacity-30')}>
          {i < step ? <Check size={17} weight="bold" aria-hidden className="shrink-0" /> : i === step ? <Spinner /> : <span className="w-[17px] shrink-0" />}
          <span>{l}</span>
        </div>
      ))}
      <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-surface-2">
        <div className="h-full bg-brand transition-all duration-500" style={{ width: `${Math.min(95, (step + 1) * (100 / lines.length))}%` }} />
      </div>
    </div>
  );
}

export function IntegrationDialog({ open, onClose, provider, what }: { open: boolean; onClose: () => void; provider: string; what: string }) {
  return (
    <Modal open={open} onClose={onClose}>
      <h3 className="font-display text-xl font-extrabold">{what} דורש חיבור {provider}</h3>
      <p className="mt-3 text-muted">
        אין כאן פעולה מדומה. כדי להמשיך צריך לחבר את החשבון דרך OAuth ולהגדיר את המפתחות בסביבת השרת.
      </p>
      <div className="mt-5 flex gap-3">
        <a href="/integrations"><Button variant="primary">למסך החיבורים</Button></a>
        <Button variant="ghost" onClick={onClose}>סגירה</Button>
      </div>
    </Modal>
  );
}
