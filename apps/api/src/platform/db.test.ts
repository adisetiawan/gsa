import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { settings } from '../db/schema'
import { bootstrap } from '../server'
import { type DbHandle, openDatabase, runMigrations } from './db'
import { createTestDb } from './test-utils'

const pragma = (h: DbHandle, name: string) =>
  Object.values(h.sqlite.query(`PRAGMA ${name}`).get() as Record<string, unknown>)[0]

describe('createTestDb', () => {
  let h: DbHandle
  afterEach(() => h.close())

  test('returns a migrated database that can store rows', () => {
    h = createTestDb()
    h.db.insert(settings).values({ key: 'timezone', value: 'Asia/Jakarta' }).run()

    const row = h.db.select().from(settings).where(eq(settings.key, 'timezone')).get()
    expect(row?.value).toBe('Asia/Jakarta')
    expect(row?.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  })

  test('each call is isolated', () => {
    h = createTestDb()
    h.db.insert(settings).values({ key: 'a', value: 1 }).run()
    const other = createTestDb()
    expect(other.db.select().from(settings).all()).toHaveLength(0)
    other.close()
  })

  test('enforces foreign keys', () => {
    h = createTestDb()
    expect(pragma(h, 'foreign_keys')).toBe(1)
  })
})

describe('file database', () => {
  let dir: string
  let h: DbHandle
  afterEach(() => {
    h.close()
    rmSync(dir, { recursive: true, force: true })
  })

  test('uses WAL and a busy timeout, creating the data directory', () => {
    dir = mkdtempSync(join(tmpdir(), 'gsa-db-'))
    h = openDatabase(join(dir, 'nested', 'gsa.sqlite'))
    expect(pragma(h, 'journal_mode')).toBe('wal')
    expect(pragma(h, 'busy_timeout')).toBe(5000)
  })

  test('migrations are idempotent', () => {
    dir = mkdtempSync(join(tmpdir(), 'gsa-db-'))
    h = openDatabase(join(dir, 'gsa.sqlite'))
    runMigrations(h.db)
    runMigrations(h.db)
    expect(h.db.select().from(settings).all()).toEqual([])
  })

  test('bootstrap applies migrations on startup', () => {
    dir = mkdtempSync(join(tmpdir(), 'gsa-db-'))
    const started = bootstrap({ databasePath: join(dir, 'gsa.sqlite') })
    h = started
    const tables = started.sqlite
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'settings'")
      .all()
    expect(tables).toHaveLength(1)
  })
})
