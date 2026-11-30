// Money is integer paise everywhere. Convert only at the edges (display, UPI URI).

export function rupeesToPaise(rupees: number): number {
  return Math.round(rupees * 100);
}

export function paiseToRupees(paise: number): number {
  return paise / 100;
}

/** Line amount: qty may be fractional for loose goods (0.5 kg). Rounded to the nearest paisa. */
export function lineAmountPaise(qty: number, ratePaise: number): number {
  return Math.round(qty * ratePaise);
}

export function sumPaise(amounts: readonly number[]): number {
  return amounts.reduce((a, b) => a + b, 0);
}

/** Indian digit grouping: 1234567.5 → "12,34,567.50". */
function groupIndian(intPart: string): string {
  if (intPart.length <= 3) return intPart;
  const last3 = intPart.slice(-3);
  const rest = intPart.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${last3}`;
}

/** "₹1,23,456" or "₹412.50". Whole rupees drop the decimals. */
export function formatINR(paise: number, opts: { symbol?: boolean } = {}): string {
  const symbol = opts.symbol ?? true;
  const negative = paise < 0;
  const abs = Math.abs(Math.round(paise));
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  const body = groupIndian(String(rupees)) + (rem ? `.${String(rem).padStart(2, '0')}` : '');
  return `${negative ? '-' : ''}${symbol ? '₹' : ''}${body}`;
}
