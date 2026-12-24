/**
 * 2.157.0 — "this database function is not there yet" (a migration not run), told apart from every other failure. Only:
 *   - PGRST202 — PostgREST could not find the function it was asked to call, or
 *   - 42883 ("function … does not exist") whose message names THAT function — not one it calls inside (which is a broken
 *     database, not an old one).
 * Anything else (a timeout, a permission, a bug inside the function) is a failure: the caller refuses (503) and never treats
 * it as "before the migration" (fail open).
 */
export function fnMissing(e: { code?: string; message?: string } | null | undefined, name: string): boolean {
  if (!e) return false;
  const code = String(e.code ?? '');
  if (code === 'PGRST202') return true;
  if (code !== '42883') return false;
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`function\\s+(public\\.)?"?${esc}"?\\s*\\(`, 'i').test(String(e.message ?? ''));
}
