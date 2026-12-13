import { errorCode, errorField } from '@/api/errors'

/** Member fields the API can refuse one by one, each with its own message. */
export const MEMBER_FIELDS = ['dateOfBirth', 'emergencyPhone', 'name', 'emergencyName']

/**
 * Turns a failed Member request into a message key and the field to mark:
 * one of the `codes` the page explains, `field.<name>`, or `error`.
 */
export function memberFailure(
  failure: { status?: number; value?: unknown } | null | undefined,
  codes: readonly string[] = [],
): { key: string; field?: string } {
  const code = errorCode(failure)
  if (code && codes.includes(code)) return { key: code }
  const field = errorField(failure)
  if (failure?.status === 422 && field && MEMBER_FIELDS.includes(field))
    return { key: `field.${field}`, field }
  return { key: 'error' }
}
