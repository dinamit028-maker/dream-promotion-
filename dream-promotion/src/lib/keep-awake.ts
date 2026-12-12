/**
 * The screen stays on while a long job runs — the import from a file (2.102.2) and the site import (2.127.0): a phone that locks pauses the page — and the import with it. The
 * browser lets go of the lock when the page is hidden, so it is taken again when the page is back. No Wake Lock (an old
 * browser) — only the note on the screen. Returns the release.
 */
export function keepAwake(): () => void {
  let lock: WakeLockSentinel | null = null;
  let done = false;
  const take = async () => {
    if (!('wakeLock' in navigator) || document.visibilityState !== 'visible' || (lock && !lock.released)) return;
    try { lock = await navigator.wakeLock.request('screen'); } catch { lock = null; }
    if (done) { void lock?.release().catch(() => {}); lock = null; }
  };
  const back = () => { if (!done) void take(); };
  document.addEventListener('visibilitychange', back);
  void take();
  return () => { done = true; document.removeEventListener('visibilitychange', back); void lock?.release().catch(() => {}); lock = null; };
}
