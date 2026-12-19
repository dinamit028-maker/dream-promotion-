'use client';
import { useEffect } from 'react';
import { track } from '@/lib/track';

/**
 * 2.142: "a product's page was seen" — sent only to the tools the shopper agreed to (track does nothing before that). After
 * this paint's effects (setTimeout 0), so the tools CookieConsent loads in the same paint already exist. Renders nothing.
 */
export function TrackView({ item }: { item: string }) {
  useEffect(() => {
    const t = setTimeout(() => track('view_item', { item }), 0);
    return () => clearTimeout(t);
  }, [item]);
  return null;
}
