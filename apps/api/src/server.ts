import { join } from 'node:path'
import { Elysia } from 'elysia'
import { buildApp } from './app'
import { createWahaClient, type WahaConfig } from './modules/messaging/waha'
import { type Clock, systemClock } from './platform/clock'
import { openDatabase, runMigrations } from './platform/db'
import { spaRoutes } from './spa'

export type ServerConfig = {
  databasePath: string
  /** Built SPA directory. Defaults to apps/api/public. */
  publicDir?: string
  clock?: Clock
  /** WhatsApp gateway. Without it nothing is sent and the WhatsApp page says not configured. */
  waha?: WahaConfig
  /** Behind Caddy: take the client IP from X-Forwarded-For (login rate limit). */
  trustProxy?: boolean
  /** Public address, for links in WhatsApp messages (`APP_URL`). */
  appUrl?: string
  /** Avatars and other uploads (`UPLOADS_DIR`). */
  uploadsDir?: string
}

/** Opens the database, applies migrations, then builds the app. */
export function bootstrap(config: ServerConfig) {
  const handle = openDatabase(config.databasePath)
  runMigrations(handle.db)
  const clock = config.clock ?? systemClock
  const waha = config.waha ? createWahaClient(config.waha) : undefined
  const {
    app: api,
    mcp,
    jobs,
    events,
    settings,
    messaging,
    outbox,
  } = buildApp({
    db: handle.db,
    clock,
    gateway: waha,
    sender: waha,
    trustProxy: config.trustProxy,
    appUrl: config.appUrl,
    uploadsDir: config.uploadsDir,
  })
  const app = new Elysia()
    .use(api)
    .use(mcp)
    .use(
      spaRoutes({
        publicDir: config.publicDir ?? join(import.meta.dir, '../public'),
        publicSettings: () => settings.getPublic(),
      }),
    )
  return { app, jobs, events, messaging, outbox, ...handle, clock }
}
