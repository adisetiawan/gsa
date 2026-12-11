import { Elysia, t } from 'elysia'

/**
 * Builds the HTTP app. The exported `App` type is the contract the web client
 * consumes through Eden Treaty, so every route must declare its input and
 * response schemas for end-to-end type safety.
 */
export const createApp = () =>
  new Elysia({ prefix: '/api' }).get('/health', () => ({ status: 'ok' as const }), {
    response: t.Object({ status: t.Literal('ok') }),
  })

export type App = ReturnType<typeof createApp>
