import sharp from 'sharp';
import { BUCKET, mediaFolder, plannedSizes, sizeFile, storeFolder } from '@/features/catalog/images';
import { MAX_FILE, registerPicture } from '@/lib/server/store-pictures';
import type { SiteFetcher } from './fetch';
import type { Db } from './common';

/**
 * Site import (2.127.0) — a picture of the source → Dream's picture, on the server (the approved exception of CLAUDE.md "ייבוא אתר":
 * the browser makes the sizes everywhere else). The same sizes and folders as the editor (plannedSizes, mediaFolder / storeFolder,
 * sizeFile — features/catalog/images.ts), WebP at quality 82, the phone's rotation applied, pictures over 80 megapixels refused,
 * and the same register (registerPicture — the files are checked in storage before catalog_media gets its row).
 * The upload id is chosen in the plan, so a retry writes the same folder (upsert) and registers only when no row has that folder.
 */
export class PictureError extends Error {}
const LIMIT_PIXELS = 80e6;

/** the sizes of a picture, as WebP files */
export async function makeSizes(bytes: Uint8Array) {
  let meta: Awaited<ReturnType<ReturnType<typeof sharp>["metadata"]>>;
  try { meta = await sharp(bytes, { limitInputPixels: LIMIT_PIXELS }).metadata(); } catch { throw new PictureError('התמונה לא נקראה (פגומה או גדולה מדי)'); }
  if (!meta.width || !meta.height) throw new PictureError('התמונה בלי מידות');
  const turned = (meta.orientation ?? 1) >= 5;
  const w = turned ? meta.height : meta.width, h = turned ? meta.width : meta.height;
  const out: { size: number; buf: Buffer }[] = [];
  for (const s of plannedSizes(w, h)) {
    const buf = await sharp(bytes, { limitInputPixels: LIMIT_PIXELS }).rotate().resize({ width: s.w, height: s.h, fit: 'inside' }).webp({ quality: 82 }).toBuffer();
    if (buf.byteLength > MAX_FILE) throw new PictureError('התמונה גדולה מדי גם אחרי הקטנה');
    out.push({ size: s.size, buf });
  }
  return { w, h, sizes: out };
}

async function upload(db: Db, folder: string, sizes: { size: number; buf: Buffer }[]) {
  const storage = db.storage.from(BUCKET);
  for (const s of sizes) {
    const { error } = await storage.upload(`${folder}/${sizeFile(s.size, 'image/webp')}`, s.buf, { contentType: 'image/webp', upsert: true });
    if (error) throw new PictureError(`ההעלאה נכשלה: ${error.message}`);
  }
}

/** a product's picture: its catalog_media row (an existing one when this upload was registered before) */
export async function importProductPicture(db: Db, fetcher: SiteFetcher, p: {
  business: string; item: string; uploadId: string; src: string; alt: string; variantId: string | null; userId: string;
}): Promise<Record<string, unknown>> {
  const folder = mediaFolder(p.business, p.item, p.uploadId);
  const { data: had } = await db.from('catalog_media').select('*').eq('business_id', p.business).eq('item_id', p.item).eq('path', folder).maybeSingle();
  if (had) return had as Record<string, unknown>;
  const img = await fetcher.image(p.src);
  const made = await makeSizes(img.bytes);
  await upload(db, folder, made.sizes);
  const r = await registerPicture(db, { business: p.business, item: p.item, uploadId: p.uploadId, sizes: made.sizes.map((s) => s.size) as any,
    type: 'image/webp', variantId: p.variantId, width: made.w, height: made.h, alt: p.alt, userId: p.userId });
  if (!r.ok) throw new PictureError(r.message);
  return r.media;
}

/** a picture of the store (a page's picture, the logo): its files in <business>/store/<upload>, the address of its 800 size */
export async function importStorePicture(db: Db, fetcher: SiteFetcher, p: { business: string; uploadId: string; src: string }): Promise<string> {
  const img = await fetcher.image(p.src);
  return (await storePictureFromBytes(db, { business: p.business, uploadId: p.uploadId, bytes: img.bytes })).url;
}

/**
 * The bytes of a picture → a store picture (the same sizes, folder and address as an upload to the store): shared by the site
 * import and the admin media jobs' copy_to_store (2.131.0, lib/server/admin-media-jobs.ts). A retry with the same upload id
 * writes the same folder (upsert).
 */
export async function storePictureFromBytes(db: Db, p: { business: string; uploadId: string; bytes: Uint8Array }) {
  const made = await makeSizes(p.bytes);
  const folder = storeFolder(p.business, p.uploadId);
  await upload(db, folder, made.sizes);
  const storage = db.storage.from(BUCKET);
  const pick = made.sizes.find((s) => s.size === 800) ?? made.sizes[made.sizes.length - 1];
  return {
    url: storage.getPublicUrl(`${folder}/${sizeFile(pick.size, 'image/webp')}`).data.publicUrl as string,
    folder, sizes: made.sizes.map((s) => s.size), width: made.w, height: made.h,
  };
}
