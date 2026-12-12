import { join } from 'node:path'
import { Elysia } from 'elysia'
import { buildApp } from './app'
import { type Clock, systemClock } from './platform/clock'
import { openDatabase, runMigrations } from './platform/db'
import { spaRoutes } from './spa'

export type ServerConfig = {
  databasePath: string
  /** Built SPA directory. Defaults to apps/api/public. */
  publicDir?: string
  clock?: Clock
}

/** Opens the database, applies migrations, then builds the app. */
export function bootstrap(config: ServerConfig) {
  const handle = openDatabase(config.databasePath)
  runMigrations(handle.db)
  const clock = config.clock ?? systemClock
  const { app: api, jobs, events, settings, messaging, outbox } = buildApp({ db: handle.db, clock })
  const app = new Elysia().use(api).use(
    spaRoutes({
      publicDir: config.publicDir ?? join(import.meta.dir, '../public'),
      publicSettings: () => settings.getPublic(),
    }),
  )
  return { app, jobs, events, messaging, outbox, ...handle, clock }
}
