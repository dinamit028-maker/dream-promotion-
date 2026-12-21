import { supabase } from '@/lib/supabase/client';
import { storeError } from './data';
import { lookColumns, toLook, type LookDraft, type LookRow } from './looks';

/**
 * 2.145: the looks' reads and writes from the dashboard (migration 20261221008500) — row-level security decides, as for the
 * collections. Not in the storefront's shared cache (sf_looks is read at every request, like a product), so nothing to refresh.
 * Before the migration the tables are missing: the screen says which migration to run.
 */
type Result<T> = { ok: true; data: T } | { ok: false; error: string };
export const MIGRATION_LOOKS = 'הלוקים עוד לא מוכנים במסד הנתונים: צריך להריץ את מיגרציה 20261221008500_store_looks.sql.';
const missing = (e: any) => /PGRST20[2-5]|42P01|does not exist|schema cache/i.test(`${e?.code ?? ''} ${e?.message ?? ''}`) && /store_look/.test(String(e?.message ?? ''));
function lookError(e: any, general: string): string {
  if (missing(e)) return MIGRATION_LOOKS;
  const m = String(e?.message ?? '');
  if (/look_items_limit|look_items_max|store_look_items.*8/.test(m)) return 'עד 8 מוצרים בלוק.';
  if (/look_item_package|package/.test(m)) return 'חבילה לא יכולה להיות חלק מלוק.';
  if (/look_.*business|not of the business|other business/.test(m)) return 'אחד המוצרים או התמונה לא של העסק הזה. רעננו את הדף ונסו שוב.';
  if (/store_looks_.*check/.test(m)) return 'אחד השדות ארוך מדי או לא תקין. בדקו ונסו שוב.';
  return storeError(e, general);
}
const fail = (e: any, general: string): { ok: false; error: string } => ({ ok: false, error: lookError(e, general) });
// a failure after the look itself was written: the screen keeps its id, so trying again updates it (never a second look)
const withId = (id: string | null, r: { ok: false; error: string }) => (id ? { ...r, id } : r);

export async function loadLooks(storeId: string): Promise<Result<LookRow[]>> {
  const sb = supabase();
  const l = await sb.from('store_looks').select('*').eq('store_id', storeId).order('audience').order('position').order('created_at');
  if (l.error) return fail(l.error, 'הלוקים לא נטענו — נסו שוב.');
  const looks = (l.data ?? []) as any[];
  if (!looks.length) return { ok: true, data: [] };
  // only the products of this store's looks (review 2.145)
  const i = await sb.from('store_look_items').select('*').in('look_id', looks.map((r) => r.id)).order('position');
  if (i.error) return fail(i.error, 'הלוקים לא נטענו — נסו שוב.');
  return { ok: true, data: looks.map((r) => toLook(r, (i.data ?? []) as any[])) };
}

/**
 * a look and its products, in their order. A new look comes last in its collection (read now). The products: the rows that
 * left the look are removed, the rest are written with their place and chosen variant (upsert on look + product).
 */
export async function saveLook(storeId: string, d: LookDraft): Promise<{ ok: true; data: string } | { ok: false; error: string; id?: string }> {
  const sb = supabase();
  let id = d.id;
  if (!id) {
    const last = await sb.from('store_looks').select('position').eq('store_id', storeId).eq('audience', d.audience)
      .order('position', { ascending: false }).limit(1).maybeSingle();
    if (last.error) return fail(last.error, 'הלוק לא נשמר — נסו שוב.');
    const position = Number((last.data as { position?: number } | null)?.position ?? -1) + 1;
    // saved hidden first: published only after its products are in (a look with nothing to buy is never on the site)
    const ins = await sb.from('store_looks').insert({ ...lookColumns({ ...d, published: false }, storeId), position }).select('id').single();
    if (ins.error || !ins.data) return fail(ins.error, 'הלוק לא נשמר — נסו שוב.');
    id = String((ins.data as { id: string }).id);
  } else {
    // the words and the picture; whether it is on the site is written last, after its products
    const { published: _keep, ...cols } = lookColumns(d, storeId); void _keep;
    const up = await sb.from('store_looks').update(cols).eq('id', id);
    if (up.error) return withId(id, fail(up.error, 'הלוק לא נשמר — נסו שוב.'));
  }
  const keep = d.items.map((i) => i.itemId);
  const old = await sb.from('store_look_items').select('item_id').eq('look_id', id);
  if (old.error) return withId(id, fail(old.error, 'המוצרים של הלוק לא נשמרו — נסו שוב.'));
  const gone = ((old.data ?? []) as { item_id: string }[]).map((r) => r.item_id).filter((x) => !keep.includes(x));
  if (gone.length) {
    const del = await sb.from('store_look_items').delete().eq('look_id', id).in('item_id', gone);
    if (del.error) return withId(id, fail(del.error, 'המוצרים של הלוק לא נשמרו — נסו שוב.'));
  }
  if (d.items.length) {
    const rows = d.items.map((i, k) => ({ look_id: id, item_id: i.itemId, variant_id: i.variantId, position: k }));
    const up = await sb.from('store_look_items').upsert(rows, { onConflict: 'look_id,item_id' });
    if (up.error) return withId(id, fail(up.error, 'המוצרים של הלוק לא נשמרו — נסו שוב.'));
  }
  const pub = await sb.from('store_looks').update({ published: d.published }).eq('id', id);
  if (pub.error) return withId(id, fail(pub.error, d.published ? 'הלוק נשמר, אבל לא פורסם — נסו שוב.' : 'הלוק נשמר, אבל עדיין מוצג באתר — נסו שוב.'));
  return { ok: true, data: id };
}

export async function setLookPublished(id: string, published: boolean): Promise<Result<true>> {
  const { error } = await supabase().from('store_looks').update({ published }).eq('id', id);
  return error ? fail(error, 'לא נשמר — נסו שוב.') : { ok: true, data: true };
}

/** the order of a collection's looks: 0…n-1 as on the screen (only the rows that moved) */
export async function orderLooks(list: { id: string; position: number }[]): Promise<Result<true>> {
  const sb = supabase();
  const moved = list.map((l, k) => ({ id: l.id, was: l.position, k })).filter((l) => l.was !== l.k);
  const results = await Promise.all(moved.map((l) => sb.from('store_looks').update({ position: l.k }).eq('id', l.id)));
  const bad = results.find((r) => r.error);
  return bad ? fail(bad.error, 'הסדר לא נשמר — נסו שוב.') : { ok: true, data: true };
}

export async function deleteLook(id: string): Promise<Result<true>> {
  const { error } = await supabase().from('store_looks').delete().eq('id', id);
  return error ? fail(error, 'הלוק לא נמחק — נסו שוב.') : { ok: true, data: true };
}
