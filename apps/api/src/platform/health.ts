import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { t } from 'elysia'
import { type Db, MIGRATIONS_DIR } from './db'

export type GatewayStatus = 'ok' | 'down' | 'not_configured'
/** Supplied by `messaging` (T8). Must resolve quickly; health never waits long on it. */
export type GatewayCheck = () => Promise<Exclude<GatewayStatus, 'not_configured'>>

export const HealthSchema = t.Object({
  /** `down` (HTTP 503) only when the database is unusable; a WhatsApp outage is `degraded`. */
  status: t.Union([t.Literal('ok'), t.Literal('degraded'), t.Literal('down')]),
  db: t.Union([t.Literal('ok'), t.Literal('error')]),
  migration: t.Object({
    /** Tag of the newest applied migration, e.g. `0002_job_runs`. */
    applied: t.Union([t.String(), t.Null()]),
    /** Migrations in this build that the database has not applied. */
    pending: t.Number(),
  }),
  gateway: t.Union([t.Literal('ok'), t.Literal('down'), t.Literal('not_configured')]),
})
export type Health = typeof HealthSchema.static

type JournalEntry = { tag: string; when: number }

const GATEWAY_TIMEOUT_MS = 2000

/** PLT-1: database, migration version and WhatsApp gateway status. */
export function createHealthCheck(db: Db, gateway?: GatewayCheck, migrationsDir = MIGRATIONS_DIR) {
  const journal: JournalEntry[] = JSON.parse(
    readFileSync(join(migrationsDir, 'meta/_journal.json'), 'utf8'),
  ).entries

  function database(): Pick<Health, 'db' | 'migration'> {
    try {
      const row = db.$client
        .query<{ latest: number | null }, []>(
          'SELECT max(created_at) AS latest FROM __drizzle_migrations',
        )
        .get()
      const latest = row?.latest ?? null
      const applied = latest === null ? null : (journal.find((e) => e.when === latest)?.tag ?? null)
      const pending = journal.filter((e) => latest === null || e.when > latest).length
      return { db: 'ok', migration: { applied, pending } }
    } catch {
      return { db: 'error', migration: { applied: null, pending: journal.length } }
    }
  }

  async function gatewayStatus(): Promise<GatewayStatus> {
    if (!gateway) return 'not_configured'
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<'down'>((resolve) => {
      timer = setTimeout(() => resolve('down'), GATEWAY_TIMEOUT_MS)
    })
    try {
      return await Promise.race([gateway(), timeout])
    } catch {
      return 'down'
    } finally {
      clearTimeout(timer)
    }
  }

  return async function check(): Promise<Health> {
    const [dbPart, gatewayPart] = [database(), await gatewayStatus()]
    const status =
      dbPart.db === 'error'
        ? 'down'
        : dbPart.migration.pending > 0 || gatewayPart === 'down'
          ? 'degraded'
          : 'ok'
    return { status, ...dbPart, gateway: gatewayPart }
  }
}
