import { buildApp } from './app'
import { type Clock, systemClock } from './platform/clock'
import { openDatabase, runMigrations } from './platform/db'

export type ServerConfig = {
  databasePath: string
  clock?: Clock
}

/** Opens the database, applies migrations, then builds the app. */
export function bootstrap(config: ServerConfig) {
  const handle = openDatabase(config.databasePath)
  runMigrations(handle.db)
  const clock = config.clock ?? systemClock
  const { app, jobs, events } = buildApp({ db: handle.db, clock })
  return { app, jobs, events, ...handle, clock }
}
