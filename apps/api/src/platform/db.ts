import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { type BunSQLiteDatabase, drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import * as schema from '../db/schema'

/** Drizzle database; `$client` is the underlying bun:sqlite handle. */
export type Db = BunSQLiteDatabase<typeof schema> & { $client: Database }

export type DbHandle = {
  db: Db
  sqlite: Database
  close: () => void
}

export const MIGRATIONS_DIR = join(import.meta.dir, '../../drizzle')

const BUSY_TIMEOUT_MS = 5000

/**
 * Opens the SQLite database with the pragmas ADR-0001 relies on:
 * WAL (required by Litestream), enforced foreign keys and a busy timeout so
 * the single writer waits instead of failing under brief contention.
 * Pass ':memory:' for tests.
 */
export function openDatabase(path: string): DbHandle {
  const inMemory = path === ':memory:'
  if (!inMemory) mkdirSync(dirname(path), { recursive: true })

  const sqlite = new Database(path, { create: true, strict: true })
  if (!inMemory) {
    sqlite.exec('PRAGMA journal_mode = WAL')
    sqlite.exec('PRAGMA synchronous = NORMAL')
  }
  sqlite.exec('PRAGMA foreign_keys = ON')
  sqlite.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`)

  const db = drizzle({ client: sqlite, schema })
  return { db, sqlite, close: () => sqlite.close() }
}

/**
 * Applies pending migrations; safe to call on every start.
 *
 * Foreign keys are off while migrating: a migration that rebuilds a table
 * (SQLite's way to change a column) drops it, and with them on that drop
 * would cascade to, or be refused by, the rows that point at it. The pragma
 * is a no-op inside a transaction, so it is set here, around the migrator.
 * Afterwards every reference must still hold, or startup fails.
 */
export function runMigrations(db: Db, migrationsFolder: string = MIGRATIONS_DIR): void {
  const sqlite = db.$client
  sqlite.exec('PRAGMA foreign_keys = OFF')
  try {
    migrate(db, { migrationsFolder })
    const broken = sqlite.query('PRAGMA foreign_key_check').all()
    if (broken.length > 0)
      throw new Error(
        `Migration left ${broken.length} broken reference(s): ${JSON.stringify(broken[0])}`,
      )
  } finally {
    sqlite.exec('PRAGMA foreign_keys = ON')
  }
}
