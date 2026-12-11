import { Elysia, t } from 'elysia'
import type { Clock } from './platform/clock'
import type { Db } from './platform/db'
import { createSettingsService } from './platform/settings'
import { settingsRoutes } from './platform/settings.routes'

export type AppDeps = {
  db: Db
  clock: Clock
}

/**
 * Builds the HTTP app. The exported `App` type is the contract the web client
 * consumes through Eden Treaty, so every route must declare its input and
 * response schemas, and routes must stay statically chained.
 */
export const createApp = ({ db, clock }: AppDeps) => {
  const settings = createSettingsService(db, clock)

  return new Elysia({ prefix: '/api' })
    .get('/health', () => ({ status: 'ok' as const }), {
      response: t.Object({ status: t.Literal('ok') }),
    })
    .use(settingsRoutes(settings))
}

export type App = ReturnType<typeof createApp>
