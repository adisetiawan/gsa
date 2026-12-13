/** The `code` of an API error body (`{ code, message }`), if there is one. */
export function errorCode(error: { value?: unknown } | null | undefined): string | undefined {
  const value = error?.value
  return value && typeof value === 'object' && 'code' in value ? String(value.code) : undefined
}

/** The full path the first validation issue points at, e.g. `/lines/2/amount`. */
export function errorPath(error: { value?: unknown } | null | undefined): string | undefined {
  const value = error?.value
  if (!value || typeof value !== 'object' || !('details' in value)) return undefined
  const details = value.details
  if (!Array.isArray(details)) return undefined
  const path: unknown = details[0]?.path
  return typeof path === 'string' ? path : undefined
}

/** The first field an API validation error points at, e.g. `dateOfBirth` for `/dateOfBirth`. */
export function errorField(error: { value?: unknown } | null | undefined): string | undefined {
  return errorPath(error)?.replace(/^\//, '').split('/')[0] || undefined
}
