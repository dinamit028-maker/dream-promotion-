'use client';
import { useEffect, useId, useState } from 'react';
import { Button, Field, Input } from '@/components/ui/primitives';
import { Modal, Spinner } from '@/components/ui/feedback';
import { PHONE_QUESTION, sendPhone } from './factor';

/**
 * 2.157.0 (the owner's decision of 24.12.2026) — a sensitive link (/hc, /f, /join) opens only with the last 4 digits of the
 * phone it was sent to. When the card has no phone, the staff are asked here, before the link is made: "לאיזה מספר נשלח
 * הקישור?". The number goes to the server with the request (never stored in the browser, never logged); the server records only
 * the hash of its last 4 digits on the link. onSend is called in the tap itself (so the caller may open the WhatsApp window then).
 */
export function PhoneAsk({ open, onCancel, onSend, busy, note }: {
  open: boolean; onCancel: () => void; onSend: (phone: string) => void; busy?: boolean; note?: string;
}) {
  const head = useId();
  const [value, setValue] = useState('');
  const [problem, setProblem] = useState(false);
  useEffect(() => { if (open) { setValue(''); setProblem(false); } }, [open]);
  const send = () => {
    const phone = sendPhone(value);
    if (!phone) { setProblem(true); return; }
    onSend(phone);
  };
  return (
    <Modal open={open} onClose={onCancel} labelledBy={head}>
      <div dir="rtl" data-testid="phone-ask">
        <h2 id={head} className="mb-2 font-display text-xl font-bold">{PHONE_QUESTION}</h2>
        <p className="mb-4 text-sm text-ink-2">
          {note ?? 'אין מספר טלפון בכרטיס. הקישור נפתח רק עם 4 הספרות האחרונות של המספר שאליו נשלח — לכן צריך לדעת לאיזה מספר הוא נשלח.'}
        </p>
        <Field label="מספר הטלפון">
          <Input dir="ltr" type="tel" inputMode="tel" autoComplete="off" name="dp-send-phone" placeholder="050-1234567" value={value} disabled={busy}
            onChange={(e) => { setValue(e.target.value); setProblem(false); }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } }} />
        </Field>
        {problem && <p role="alert" className="mb-3 text-sm text-(--danger)">נא להקליד מספר טלפון מלא, למשל <bdi dir="ltr">050-1234567</bdi>.</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" disabled={busy || !value.trim()} onClick={send}>{busy ? <Spinner /> : null}שליחת הקישור</Button>
          <Button variant="ghost" onClick={onCancel}>ביטול</Button>
        </div>
      </div>
    </Modal>
  );
}
