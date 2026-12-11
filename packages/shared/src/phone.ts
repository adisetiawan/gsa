/** Default country calling code (Indonesia). */
export const DEFAULT_COUNTRY_CODE = '62'

const E164_RE = /^\+[1-9]\d{7,14}$/

/**
 * Normalizes user input to E.164 (`+628123456789`), or returns null.
 * - `+…` and `00…` are international.
 * - A leading `0` is a national trunk prefix: `0812…` → `+62812…`.
 * - Bare digits starting with the country code are international: `62812…`.
 * - Other bare digits are national without the trunk 0: `812…` → `+62812…`.
 * - `+62 (0)812…` drops the redundant trunk 0.
 */
export function normalizePhone(
  input: string,
  countryCode: string = DEFAULT_COUNTRY_CODE,
): string | null {
  const trimmed = input.trim()
  if (!/^\+?[\d\s().-]+$/.test(trimmed)) return null

  let digits = trimmed.replace(/[\s().-]/g, '')
  if (digits.startsWith('+')) digits = digits.slice(1)
  else if (digits.startsWith('00')) digits = digits.slice(2)
  else if (digits.startsWith('0')) digits = countryCode + digits.slice(1)
  else if (!digits.startsWith(countryCode)) digits = countryCode + digits

  if (digits.startsWith(`${countryCode}0`))
    digits = countryCode + digits.slice(countryCode.length + 1)

  const e164 = `+${digits}`
  return E164_RE.test(e164) ? e164 : null
}
