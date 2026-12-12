import { type Treaty, treaty } from '@elysiajs/eden'
import type { App } from '@gsa/api'

/**
 * The only way the web app talks to the API. Request inputs, responses and
 * error shapes are inferred from the server's `App` type, so a route change
 * that breaks the UI fails `bun run typecheck` instead of failing at runtime.
 */
export type ApiClient = Treaty.Create<App>

export const createApiClient = (
  baseUrl: string,
  options: { fetcher?: typeof fetch } = {},
): ApiClient =>
  treaty<App>(baseUrl, {
    fetch: { credentials: 'include' },
    // Responses keep the types the server declares: Eden would otherwise turn any
    // date-looking string (a date of birth, `createdAt`) into a Date at runtime
    // while the type still says string.
    parseDate: false,
    ...(options.fetcher ? { fetcher: options.fetcher } : {}),
  })

export const api: ApiClient = createApiClient(
  globalThis.location?.origin ?? 'http://localhost:3000',
)
