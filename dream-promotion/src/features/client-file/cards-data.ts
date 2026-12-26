'use client';
import { authHeaders } from '@/lib/services/http';
import type { Card, CardRow, RowParams } from './cards';

/**
 * 2.158.0 — the punch cards from the browser: only through the server routes (/api/client-file/packages/…). The browser never
 * reads the treatment tables (migration 9100) and never sees a signature's path.
 */
export interface CardService { id: string; name: string; active: boolean }
export type Got<T> = { ok: true; data: T } | { ok: false; status: number; error: string };
const NO_LINE = 'אין חיבור כרגע — נסו שוב.';

async function call<T>(url: string, init: RequestInit = {}): Promise<Got<T>> {
  try {
    const r = await fetch(url, { ...init, headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(await authHeaders()), ...(init.headers ?? {}) } });
    const j = await r.json().catch(() => null);
    return r.ok ? { ok: true, data: j as T } : { ok: false, status: r.status, error: String(j?.message ?? 'הפעולה נכשלה. נסו שוב.') };
  } catch { return { ok: false, status: 0, error: NO_LINE }; }
}

export const loadCards = (leadId: string, appointmentId?: string) =>
  call<{ cards: Card[]; services: CardService[]; money: boolean; punched?: boolean; punchedPackage?: string | null; punchedNumber?: number | null }>(
    `/api/client-file/packages?lead=${encodeURIComponent(leadId)}${appointmentId ? `&appointment=${encodeURIComponent(appointmentId)}` : ''}`);

export const recordCard = (c: { id: string; leadId: string; name: string; sessions: string; serviceIds: string[]; validUntil: string; notes: string; price: string | null }) =>
  call<{ id: string; cards: Card[] }>('/api/client-file/packages', { method: 'POST', body: JSON.stringify(c) });

export const setCardServices = (packageId: string, serviceIds: string[]) =>
  call<{ serviceIds: string[] }>('/api/client-file/packages', { method: 'PATCH', body: JSON.stringify({ packageId, serviceIds }) });

export const loadCardRows = (packageId: string) => call<{ rows: CardRow[] }>(`/api/client-file/packages/sessions?package=${encodeURIComponent(packageId)}`);

/** the whole row every time (a cleared field is sent as null): the database replaces the params */
export const saveCardRow = (sessionId: string, params: RowParams, notes: string) =>
  call<{ params: RowParams; signed: boolean }>('/api/client-file/packages/sessions', { method: 'POST', body: JSON.stringify({
    sessionId, params: { areas: params.areas ?? null, fluence: params.fluence ?? null, energy: params.energy ?? null, hz: params.hz ?? null }, notes,
  }) });

export const signRow = (sessionId: string, png: string) =>
  call<{ signed: boolean }>('/api/client-file/packages/signature', { method: 'POST', body: JSON.stringify({ action: 'save', sessionId, png }) });
export const clearRowSignature = (sessionId: string) =>
  call<{ signed: boolean }>('/api/client-file/packages/signature', { method: 'POST', body: JSON.stringify({ action: 'clear', sessionId }) });
export const openRowSignature = (sessionId: string) =>
  call<{ url: string }>('/api/client-file/packages/signature', { method: 'POST', body: JSON.stringify({ action: 'open', sessionId }) });

/** said on the window when a client's cards changed (a card recorded, its services) — the appointment sheet reads again */
export const CARDS_CHANGED = 'dp-cards-changed';
export const cardsChanged = (leadId: string) => {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<string>(CARDS_CHANGED, { detail: leadId }));
};
