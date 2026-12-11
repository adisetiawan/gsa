/**
 * Money is always an integer number of minor units (`amount_minor`).
 * IDR is treated as having no minor unit: 1 minor unit = Rp 1.
 */
export const CURRENCIES = {
  IDR: { exponent: 0 },
  USD: { exponent: 2 },
  SGD: { exponent: 2 },
  MYR: { exponent: 2 },
} as const

export type CurrencyCode = keyof typeof CURRENCIES

function assertMinor(amount: number): void {
  if (!Number.isSafeInteger(amount)) {
    throw new RangeError(`Money must be an integer number of minor units, got ${amount}`)
  }
}

/** Rounds half away from zero, so discounts and charges round symmetrically. */
function roundHalfAway(n: number): number {
  return Math.sign(n) * Math.round(Math.abs(n))
}

export function formatMoney(amountMinor: number, currency: CurrencyCode, locale: string): string {
  assertMinor(amountMinor)
  const { exponent } = CURRENCIES[currency]
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  }).format(amountMinor / 10 ** exponent)
}

/** `pct` percent of `amountMinor`, rounded to a whole minor unit. */
export function percentOf(amountMinor: number, pct: number): number {
  assertMinor(amountMinor)
  if (pct < 0 || pct > 100) throw new RangeError(`pct must be 0–100, got ${pct}`)
  return roundHalfAway((amountMinor * pct) / 100)
}

/** `amountMinor × part / whole`, rounded to a whole minor unit (BIL-4 proration). */
export function prorate(amountMinor: number, part: number, whole: number): number {
  assertMinor(amountMinor)
  if (
    !Number.isInteger(part) ||
    !Number.isInteger(whole) ||
    whole <= 0 ||
    part < 0 ||
    part > whole
  ) {
    throw new RangeError(`Invalid proration ${part}/${whole}`)
  }
  return roundHalfAway((amountMinor * part) / whole)
}
