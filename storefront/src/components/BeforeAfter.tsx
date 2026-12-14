'use client';
import { useEffect, useRef, useState } from 'react';
import { responsive } from '@/lib/responsive-image';

/**
 * 2.132: one before / after comparison. On the server (and without a script) the two pictures stand side by side, each with its
 * word ("לפני" / "אחרי"). Once the page is here the two lie one over the other and a native slider (<input type="range"> — the
 * keyboard's arrows, Home / End, and a screen reader's own value) moves the line between them: the slider sets one CSS variable on
 * this element (--ba, by CSSOM — the CSP allows it, never a style attribute) and globals.css clips the "after" picture by it.
 * The slider is named by the comparison's words ("השוואה לפני ואחרי: <alt>"), so two sliders on a page are told apart.
 * Each picture's words end with "לפני" / "אחרי", so the visible tags are hidden from a screen reader (said once).
 * The line goes the page's way: in Hebrew "before" is on the right (where the slider starts).
 */
export function BeforeAfterSlider({ before, after, alt, eager = false }: { before: string; after: string; alt: string; eager?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState(false);
  const [at, setAt] = useState(50);
  useEffect(() => { setLive(true); }, []);
  useEffect(() => { box.current?.style.setProperty('--ba', String(at / 100)); }, [at]);
  const img = (src: string, words: string) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} {...responsive(src, 'half')} alt={words} loading={eager ? 'eager' : 'lazy'} decoding="async" draggable={false} />
  );
  return (
    <div ref={box} className={live ? 'ba ba--live' : 'ba'}>
      <div className="ba-pane ba-before">{img(before, alt ? `${alt} — לפני` : 'לפני')}<span className="ba-tag" aria-hidden="true">לפני</span></div>
      <div className="ba-pane ba-after">{img(after, alt ? `${alt} — אחרי` : 'אחרי')}<span className="ba-tag" aria-hidden="true">אחרי</span></div>
      {live && (
        <>
          <span className="ba-handle" aria-hidden="true" />
          <input type="range" className="ba-range" min={0} max={100} step={1} value={at} aria-label={alt ? `השוואה לפני ואחרי: ${alt}` : 'השוואה לפני ואחרי'}
            aria-valuetext={`${at}% לפני, ${100 - at}% אחרי`} onChange={(e) => setAt(Number(e.target.value))} />
        </>
      )}
    </div>
  );
}
