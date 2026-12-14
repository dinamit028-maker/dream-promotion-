/**
 * 2.133.0: the theme draft is not overwritten from a screen that is behind. A design screen remembers the draft it is
 * based on (its row and its content) — or, with no draft, the version on the site it started from. Before it writes the
 * draft or publishes, it reads the draft again: when it changed somewhere else (another tab, a script), nothing is written
 * and the owner is asked to refresh. Client side only (no migration); pure, so it is tested (tests/store-draft-guard.test.ts).
 */

/** JSON with the keys sorted: the same content is the same text whatever the order (jsonb keeps its own order) */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

export interface VersionLike { id: string; status: string; template?: string | null; settings?: unknown }
/** what a screen is based on: the draft (its id and its content), or no draft and the version on the site */
export interface DraftBase { draftId: string | null; draft: string | null; publishedId: string | null }

/** the content of a draft row: its template and its settings */
export const draftPrint = (v: Pick<VersionLike, 'template' | 'settings'>): string => canonical({ template: v.template ?? null, settings: v.settings ?? {} });

/** the base of a list of versions (as loaded, or as read again just now) */
export function baseOf(versions: readonly VersionLike[]): DraftBase {
  const draft = versions.find((v) => v.status === 'draft') ?? null;
  const published = versions.find((v) => v.status === 'published') ?? null;
  return { draftId: draft?.id ?? null, draft: draft ? draftPrint(draft) : null, publishedId: published?.id ?? null };
}

/**
 * did the draft change since the screen's base? Another draft row, a draft that appeared (or went away), other content —
 * or, while the screen is based on the site's version with no draft, another version on the site.
 */
export function draftChanged(base: DraftBase, now: DraftBase): boolean {
  if (base.draftId !== now.draftId) return true;
  if (base.draftId === null) return base.publishedId !== now.publishedId;
  return base.draft !== now.draft;
}

/** after this screen saved the draft: the saved row is the new base */
export const afterSave = (base: DraftBase, saved: VersionLike): DraftBase => ({ draftId: saved.id, draft: draftPrint(saved), publishedId: base.publishedId });
/** after this screen published a version: when it was the draft, there is no draft now; an older version keeps the draft */
export const afterPublish = (base: DraftBase, id: string): DraftBase =>
  id === base.draftId ? { draftId: null, draft: null, publishedId: id } : { ...base, publishedId: id };

export const DRAFT_CONFLICT_HE = 'העיצוב השתנה ממקום אחר מאז שהדף נפתח. רעננו את הדף כדי לא לדרוס את השינויים.';

/**
 * 2.133.0 (review): is it a conflict? The draft changed since the base — unless what is there now is exactly what this
 * screen last wrote or is writing now (`own`: the content of its saves whose answer it has not had yet — a save still in
 * flight, or one whose answer was lost). Then it is the screen's own draft, and that row is the base to go on from.
 */
export function draftConflict(base: DraftBase, now: DraftBase, own: readonly string[] = []): { conflict: boolean; base: DraftBase } {
  if (!draftChanged(base, now)) return { conflict: false, base };
  if (now.draftId !== null && now.draft !== null && own.includes(now.draft)) return { conflict: false, base: now };
  return { conflict: true, base };
}

/**
 * 2.133.0 (review): one write at a time. Each job starts only after the one before it ended (ok or not), so a save reads the
 * screen's base only after the previous save moved it — an autosave never meets its own earlier save as "another place",
 * and the base never goes back when answers come in the other order.
 */
export function serialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return function run<T>(job: () => Promise<T>): Promise<T> {
    const next = tail.then(job, job);
    tail = next.catch(() => undefined);
    return next;
  };
}
export type SerialQueue = ReturnType<typeof serialQueue>;
