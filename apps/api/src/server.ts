import { createApp } from './app'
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
  const app = createApp()
  return { app, ...handle, clock: config.clock ?? systemClock }
}
