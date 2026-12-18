/**
 * 2.133: a store picture in the sizes that surely exist. An uploaded picture is saved as up to three sizes in one folder
 * (store-media/<business>/store/<uuid>/<size>.webp — the dashboard's /api/store/media and registerPicture), but a bigger size
 * is made only when the picture really is bigger (plannedSizes never enlarges): 400 always, 800 / 1600 maybe. A section names
 * the biggest one saved. So the only files known to be there are 400.webp and the saved file itself — srcSet lists just
 * those, never a size bigger than the saved one. A saved 400 — nothing to choose from, nothing added.
 * The size is the picture's longest side, not its width, so a w descriptor overstates a portrait picture's width; that is
 * why srcSet is used only for small pictures (thumbnails: gallery, cards, collections, trust logos, testimonial photos),
 * where a slightly softer pick costs nothing. Big pictures (hero, image beside words, before/after, a free section's
 * picture) keep their plain src, as before 2.133. Any other address (a kit picture, a link from elsewhere) — nothing added.
 */
const STORE_PICTURE = /^(https:\/\/[^\s<>"'\\?#]+\/store\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/)(400|800|1600)\.webp$/i;
/** the smallest size, made of every picture */
const ALWAYS = 400;

/** how wide a thumbnail is on the page, per layout (the <img sizes> attribute) */
export const SIZES = {
  grid: '(max-width: 699px) 50vw, 33vw',
  small: '160px',
  // 2.141.2: the header's logo (CSS: max-height 44px, width auto) — about 220px for a wide logo; a square one is smaller still
  logo: '220px',
} as const;
export type SizesKey = keyof typeof SIZES;

/** the attributes to spread on a thumbnail <img>: srcSet (400 + the saved size) and sizes for a store picture, else nothing */
export function responsive(src: string | null | undefined, layout: SizesKey): { srcSet?: string; sizes?: string } {
  const m = typeof src === 'string' ? src.trim().match(STORE_PICTURE) : null;
  if (!m) return {};
  const saved = Number(m[2]);
  if (saved <= ALWAYS) return {};
  return { srcSet: `${m[1]}${ALWAYS}.webp ${ALWAYS}w, ${m[1]}${saved}.webp ${saved}w`, sizes: SIZES[layout] };
}
