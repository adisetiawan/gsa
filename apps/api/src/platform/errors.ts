import { t } from 'elysia'

export type ErrorIssue = { path: string; message: string }

/** HTTP statuses an operation can fail with. Each one is declared in every operation's response schema. */
export const ERROR_STATUSES = [400, 401, 403, 404, 409, 422, 429, 502] as const
export type ErrorStatus = (typeof ERROR_STATUSES)[number]

/**
 * Expected, user-facing failure. Services throw it; the operation layer turns
 * it into `{ code, message, details }` with the matching status, over REST and MCP alike.
 */
export class AppError extends Error {
  constructor(
    readonly status: ErrorStatus,
    readonly code: string,
    message: string,
    readonly details?: ErrorIssue[],
  ) {
    super(message)
    this.name = 'AppError'
  }

  toBody(): ErrorBody {
    return this.details
      ? { code: this.code, message: this.message, details: this.details }
      : { code: this.code, message: this.message }
  }
}

export const ErrorBodySchema = t.Object({
  code: t.String(),
  message: t.String(),
  details: t.Optional(t.Array(t.Object({ path: t.String(), message: t.String() }))),
})
export type ErrorBody = typeof ErrorBodySchema.static
