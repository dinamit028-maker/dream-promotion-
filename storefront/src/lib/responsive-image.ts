/**
 * 2.133: a store picture in its three sizes. Every picture the business uploads is saved as 400, 800 and 1600 pixels wide in
 * one folder (store-media/<business>/store/<uuid>/<width>.webp — the dashboard's /api/store/media and registerPicture), and a
 * section names one of them. The browser picks the size that fits the layout (srcSet + sizes); src stays what was saved, for
 * a browser without srcset. Any other address (a kit picture, a link from elsewhere) — nothing added, as before.
 */
const STORE_PICTURE = /^(https:\/\/[^\s<>"'\\?#]+\/store\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/)(400|800|1600)\.webp$/i;
export const PICTURE_WIDTHS = [400, 800, 1600] as const;

/** how wide a picture is on the page, per layout (the <img sizes> attribute) */
export const SIZES = {
  hero: '100vw',
  heroLayer: '(max-width: 699px) 80vw, 40vw',
  grid: '(max-width: 699px) 50vw, 33vw',
  half: '(max-width: 699px) 100vw, 50vw',
  small: '160px',
} as const;
export type SizesKey = keyof typeof SIZES;

/** the attributes to spread on <img>: srcSet and sizes for a store picture, else nothing */
export function responsive(src: string | null | undefined, layout: SizesKey): { srcSet?: string; sizes?: string } {
  const m = typeof src === 'string' ? src.trim().match(STORE_PICTURE) : null;
  if (!m) return {};
  return { srcSet: PICTURE_WIDTHS.map((w) => `${m[1]}${w}.webp ${w}w`).join(', '), sizes: SIZES[layout] };
}
