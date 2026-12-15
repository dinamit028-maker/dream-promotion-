'use client';
import { useEffect, useRef } from 'react';

/**
 * 2.133: the header "transparent-overlay" over a first full-image hero stands see-through at the top of the page (position:
 * absolute — globals.css), so it scrolled away with the hero and there was no header further down. This keeps it: a sentinel
 * where the header starts (under the announcement bar, if any, and a little lower — .hdr-sentinel), watched by an
 * IntersectionObserver (no scroll listener); once the page has scrolled past it, the header gets .is-stuck and CSS fixes it to
 * the top of the screen with the surface's colour. Back at the top, see-through as before. A class only — no inline style (the
 * CSP); elsewhere (any other header, a page without such a hero) the class changes nothing. Without a script: as before.
 */
export function HeaderStick() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const sentinel = ref.current;
    const header = sentinel?.parentElement?.querySelector('.site-header');
    if (!sentinel || !header || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => { header.classList.toggle('is-stuck', !e.isIntersecting); });
    io.observe(sentinel);
    return () => { io.disconnect(); header.classList.remove('is-stuck'); };
  }, []);
  return <div ref={ref} className="hdr-sentinel" aria-hidden="true" />;
}
