/**
 * 2.160.0 — "סידור השירותים" (the owner's decisions, 26.12.2026): when a service is added (in "שירותים" and in "+ שירות חדש" of
 * a new appointment), a service that is already there with the same or a very similar name is offered first — "כבר יש שירות
 * דומה: …" — to use it, or still add the new one. Only a hint: nothing is refused.
 */

/** a name as it is compared: no niqqud / cantillation, no punctuation or symbols, one space between words, lower case */
export function normName(name: string): string {
  return String(name ?? '')
    .normalize('NFKC')
    .replace(/[\u0591-\u05C7]/g, '')          // niqqud and cantillation marks (and the punctuation of the Hebrew block: ־ ׀ ׃ ׆)
    .replace(/[\p{P}\p{S}]/gu, ' ')            // punctuation and symbols: — - ״ ׳ ' " . , ( ) + / & …
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** shorter than this (without spaces), a name is not compared by "one contains the other" — "גב" is in too many names */
const MIN_CONTAINS = 3;

/**
 * The existing service whose name is the same as `name` or very similar: the same once normalized (normName — also without
 * spaces: "לייזר-גב" = "לייזר גב" = "לייזרגב"), or one contains the other ("לייזר גב" / "לייזר גב מלא"). The same name comes
 * before a containing one, and a shown (active) service before a hidden one. `exceptId` — the service being renamed itself.
 */
export function similarService<T extends { id: string; name: string; active?: boolean }>(name: string, services: readonly T[], exceptId?: string): T | null {
  const n = normName(name);
  const flat = n.replace(/ /g, '');
  if (!flat) return null;
  let best: { s: T; rank: number } | null = null;
  for (const s of services) {
    if (exceptId && s.id === exceptId) continue;
    const m = normName(s.name), mf = m.replace(/ /g, '');
    if (!mf) continue;
    let rank = 0;
    if (m === n || mf === flat) rank = 4;
    else if (Math.min(mf.length, flat.length) >= MIN_CONTAINS && (mf.includes(flat) || flat.includes(mf))) rank = 2;
    if (!rank) continue;
    if (s.active !== false) rank += 1;
    if (!best || rank > best.rank) best = { s, rank };
  }
  return best?.s ?? null;
}
