/** The `code` of an API error body (`{ code, message }`), if there is one. */
export function errorCode(error: { value?: unknown } | null | undefined): string | undefined {
  const value = error?.value
  return value && typeof value === 'object' && 'code' in value ? String(value.code) : undefined
}
