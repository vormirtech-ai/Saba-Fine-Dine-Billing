/**
 * Money is integer paise; quantities are integer thousandths (1 plate = 1000).
 *
 * Invariant: anything divided here adds back to exactly what went in. Decimals
 * exist only in the strings produced by `rupees()` and `qtyText()`.
 */

export const sum = (values) => values.reduce((total, value) => total + value, 0);

/** "1,250.50" -> 125050. Returns null for anything that is not a plain amount. */
export function parseRupees(text) {
  const clean = String(text ?? '').replace(/[,\s₹]/g, '');
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(clean);
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0') || 0);
}

/** "0.5" -> 500. Returns null unless it is a positive quantity. */
export function parseQty(text) {
  const match = /^(\d{1,5})(?:\.(\d{1,3}))?$/.exec(String(text ?? '').trim());
  if (!match) return null;
  const milli = Number(match[1]) * 1000 + Number((match[2] || '').padEnd(3, '0') || 0);
  return milli > 0 ? milli : null;
}

/** "12.5" percent -> 1250 basis points. */
export function parsePercent(text) {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(String(text ?? '').trim());
  if (!match) return null;
  const bps = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0') || 0);
  return bps <= 10000 ? bps : null;
}

/** 125050 -> "1250.50" */
export function rupees(paise) {
  const value = Math.abs(paise);
  return `${paise < 0 ? '-' : ''}${Math.floor(value / 100)}.${String(value % 100).padStart(2, '0')}`;
}

/** Whole rupees lose the ".00", which is how the running total is shown. */
export const rupeesShort = (paise) => (paise % 100 === 0 ? String(paise / 100) : rupees(paise));

/** 1000 -> "1", 100 -> "0.1" */
export function qtyText(milli) {
  const whole = Math.floor(milli / 1000);
  const rest = String(milli % 1000).padStart(3, '0').replace(/0+$/, '');
  return rest ? `${whole}.${rest}` : String(whole);
}

/** Rounds half up, in integers: BigInt keeps a large bill times a large rate exact. */
export function mulDiv(a, b, divisor) {
  const n = BigInt(a) * BigInt(b);
  const d = BigInt(divisor);
  const sign = n < 0n ? -1n : 1n;
  const abs = n * sign;
  return Number(sign * ((abs * 2n + d) / (d * 2n)));
}

export const percentOf = (paise, bps) => mulDiv(paise, bps, 10000);
export const priceFor = (unitPaise, qtyMilli) => mulDiv(unitPaise, qtyMilli, 1000);
export const toNearestRupee = (paise) => mulDiv(paise, 1, 100) * 100;

/**
 * Share `total` out by weight, largest remainder first, ties to the earliest.
 * The shares always add back to exactly `total`, and a zero weight gets
 * nothing — unless every weight is zero, when the shares are equal because the
 * money still has to go somewhere.
 */
export function distribute(total, weights) {
  if (!Number.isSafeInteger(total)) throw new RangeError('distribute needs whole units');
  if (!weights.length) {
    if (total === 0) return [];
    throw new RangeError('There is nothing to share this amount across');
  }
  if (weights.some((w) => !Number.isSafeInteger(w) || w < 0)) {
    throw new RangeError('Weights must be whole numbers of zero or more');
  }
  if (total < 0) return distribute(-total, weights).map((share) => (share ? -share : 0));

  const all = weights.reduce((acc, w) => acc + BigInt(w), 0n);
  if (all === 0n) return distribute(total, weights.map(() => 1));

  const parts = weights.map((w, index) => {
    const scaled = BigInt(total) * BigInt(w);
    return { index, share: Number(scaled / all), rest: scaled % all };
  });
  let left = total - sum(parts.map((p) => p.share));
  const order = [...parts].sort((a, b) =>
    (a.rest === b.rest ? a.index - b.index : (a.rest > b.rest ? -1 : 1)));
  for (const part of order) {
    if (left === 0) break;
    part.share += 1;
    left -= 1;
  }
  return parts.map((p) => p.share);
}
