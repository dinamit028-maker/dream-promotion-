/**
 * Prices of an imported site — display and catalog only (never a sale, a document or a payment). String and integer math only,
 * never floats: WooCommerce's Store API gives an amount in minor units with the currency's minor unit ("12990", 2 → "129.90";
 * "130", 0 → "130"), Shopify a decimal string ("129.90"). Dream keeps up to 2 decimals (catalog.ts okMoney), so a price that
 * needs more is null (reported, never rounded).
 */
const DIGITS = /^\d{1,15}$/;

/** "12990", 2 → "129.90"; "130", 0 → "130"; "5", 2 → "0.05"; "1500", 3 → "1.50"; "1505", 3 → null (3 decimals) */
export function minorToPrice(amount: string | number | null | undefined, minorUnit: number): string | null {
  const a = typeof amount === 'number' ? (Number.isSafeInteger(amount) && amount >= 0 ? String(amount) : '') : String(amount ?? '').trim();
  if (!DIGITS.test(a) || !Number.isInteger(minorUnit) || minorUnit < 0 || minorUnit > 4) return null;
  const padded = a.padStart(minorUnit + 1, '0');
  const int = padded.slice(0, padded.length - minorUnit).replace(/^0+(?=\d)/, '');
  const frac = padded.slice(padded.length - minorUnit);
  return joinPrice(int, frac);
}

/** "129.90" / "130" / "130.0" / "129.999" (→ null) — a decimal string as the source wrote it */
export function decimalToPrice(v: string | number | null | undefined): string | null {
  const s = typeof v === 'number' ? (Number.isFinite(v) && v >= 0 ? String(v) : '') : String(v ?? '').trim();
  const m = /^(\d{1,15})(?:\.(\d{1,6}))?$/.exec(s);
  if (!m) return null;
  return joinPrice(m[1].replace(/^0+(?=\d)/, ''), m[2] ?? '');
}

function joinPrice(int: string, frac: string): string | null {
  const extra = frac.slice(2);
  if (extra && /[^0]/.test(extra)) return null;
  const two = frac.slice(0, 2).padEnd(2, '0');
  return two === '00' ? int : `${int}.${two}`;
}

/** a price string → agorot (cents) as a BigInt, for comparing ("129.9" → 12990n) */
export function priceCents(p: string): bigint {
  const [i, f = ''] = p.split('.');
  return BigInt(i) * 100n + BigInt((f + '00').slice(0, 2));
}
/** the lowest of the prices (null when none) */
export function lowestPrice(list: (string | null)[]): string | null {
  let best: string | null = null;
  for (const p of list) if (p !== null && (best === null || priceCents(p) < priceCents(best))) best = p;
  return best;
}
/** a sale: the price now is below the regular one */
export const isSale = (price: string | null, regular: string | null) => price !== null && regular !== null && priceCents(regular) > priceCents(price);
