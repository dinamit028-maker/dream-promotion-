import type { SupabaseClient } from '@supabase/supabase-js';
import { BUCKET, inBusiness, isUuid, mediaFolder, sizeFile, type ImageSize, type ImageType } from '@/features/catalog/images';
import { LIMITS } from '@/features/catalog/catalog';

/**
 * Recording a product picture (catalog_media) after its sizes landed in store-media — shared by /api/store/media (the browser made
 * the sizes, 2.54) and the site import (the server made them, 2.127.0 — the approved exception of CLAUDE.md "ייבוא אתר"). The files
 * are checked in storage (type, size — what landed, not what the caller says); a picture that did not land whole is removed.
 * The caller has checked the item is of the business; every query here is filtered by the business too.
 */
export const MAX_FILE = 5 * 1024 * 1024; // the bucket's own limit too

export type RegisterResult = { ok: true; media: Record<string, unknown> } | { ok: false; status: number; code: string; message: string };

/** the files of a picture's folder (never outside this business) */
export async function removePictureFolder(db: SupabaseClient, business: string, folder: string) {
  if (!inBusiness(folder, business)) return;
  const storage = db.storage.from(BUCKET);
  const { data } = await storage.list(folder, { limit: 20 });
  const names = ((data ?? []) as { name: string }[]).map((o) => `${folder}/${o.name}`);
  if (names.length) await storage.remove(names);
}

export async function registerPicture(db: SupabaseClient, p: {
  business: string; item: string; uploadId: string; sizes: ImageSize[]; type: ImageType; variantId?: unknown;
  width?: unknown; height?: unknown; alt?: unknown; userId: string;
}): Promise<RegisterResult> {
  const { business, item } = p;
  const storage = db.storage.from(BUCKET);
  const folder = mediaFolder(business, item, p.uploadId);
  const { data: listed } = await storage.list(folder, { limit: 20 });
  const files = new Map(((listed ?? []) as { name: string; metadata?: any }[]).map((o) => [o.name, o]));
  const urls: Record<string, string> = {};
  for (const size of p.sizes) {
    const f = files.get(sizeFile(size, p.type));
    const mime = String(f?.metadata?.mimetype ?? '').toLowerCase(), bytes = Number(f?.metadata?.size ?? 0);
    if (!f || mime !== p.type || !(bytes > 0 && bytes <= MAX_FILE)) {
      await removePictureFolder(db, business, folder);
      return { ok: false, status: 400, code: 'bad_file', message: 'התמונה לא הועלתה במלואה (או שהקובץ לא תקין) — נסו שוב.' };
    }
    urls[String(size)] = storage.getPublicUrl(`${folder}/${sizeFile(size, p.type)}`).data.publicUrl;
  }
  const main = urls[String(p.sizes[p.sizes.length - 1])];
  if (!/^https:\/\//.test(main)) return { ok: false, status: 500, code: 'bad_url', message: 'כתובת התמונה לא תקינה.' };
  let variant: string | null = null;
  if (p.variantId != null) {
    const { data: v } = isUuid(p.variantId)
      ? await db.from('catalog_variants').select('id').eq('id', p.variantId).eq('item_id', item).eq('business_id', business).maybeSingle()
      : { data: null };
    if (!v) return { ok: false, status: 400, code: 'bad_request', message: 'הווריאנט לא שייך למוצר הזה.' };
    variant = p.variantId as string;
  }
  const { data: last } = await db.from('catalog_media').select('position').eq('item_id', item).eq('business_id', business).order('position', { ascending: false }).limit(1);
  const position = Number(((last ?? []) as { position: number }[])[0]?.position ?? -1) + 1;
  const dim = (n: unknown) => (Number.isInteger(n) && (n as number) > 0 && (n as number) < 20000 ? n as number : null);
  const { data: row, error } = await db.from('catalog_media').insert({
    business_id: business, item_id: item, variant_id: variant, kind: 'image', path: folder, url: main, sizes: urls,
    width: dim(p.width), height: dim(p.height), alt: String(p.alt ?? '').trim().slice(0, LIMITS.alt), position, created_by: p.userId,
  }).select('*').single();
  if (error || !row) { await removePictureFolder(db, business, folder); return { ok: false, status: 500, code: 'row_failed', message: 'התמונה לא נשמרה — נסו שוב.' }; }
  return { ok: true, media: row as Record<string, unknown> };
}
