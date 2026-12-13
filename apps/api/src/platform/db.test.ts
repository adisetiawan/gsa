import { afterEach, describe, expect, test } from 'bun:test'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

describe('migrations that rebuild a table', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  /** A copy of the migrations folder holding only those up to `last`. */
  function upTo(last: string) {
    const dir = mkdtempSync(join(tmpdir(), 'gsa-mig-'))
    dirs.push(dir)
    const src = join(import.meta.dir, '../../drizzle')
    const journal = JSON.parse(readFileSync(join(src, 'meta/_journal.json'), 'utf8'))
    const end = journal.entries.findIndex((e: { tag: string }) => e.tag === last)
    journal.entries = journal.entries.slice(0, end + 1)
    mkdirSync(join(dir, 'meta'))
    writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal))
    for (const e of journal.entries) cpSync(join(src, `${e.tag}.sql`), join(dir, `${e.tag}.sql`))
    return dir
  }

  test('keep the rows that point at the rebuilt table; foreign keys are back on', () => {
    const h = openDatabase(':memory:')
    runMigrations(h.db, upTo('0016_invoices'))
    const at = '2026-03-04T03:00:00.000Z'
    h.sqlite.exec(`
      insert into accounts (id, phone, name, created_at, updated_at)
        values ('a1', '+6281200000001', 'Ibu Sari', '${at}', '${at}');
      insert into invoices (id, account_id, state, created_by, created_at, updated_at)
        values ('i1', 'a1', 'issued', 'a1', '${at}', '${at}');
      insert into invoice_lines (id, invoice_id, position, kind, description, amount_minor)
        values ('l1', 'i1', 0, 'manual', 'Seragam', 150000);
      insert into payments (id, invoice_id, amount_minor, paid_on, method, recorded_by, recorded_at)
        values ('p1', 'i1', 50000, '2026-03-04', 'Tunai', 'a1', '${at}');
    `)
    runMigrations(h.db)
    const count = (table: string) =>
      Object.values(h.sqlite.query(`select count(*) from ${table}`).get() as object)[0]
    expect([count('invoices'), count('invoice_lines'), count('payments')]).toEqual([1, 1, 1])
    expect(pragma(h, 'foreign_keys')).toBe(1)
    h.close()
  })

  test('a migration that breaks a reference stops startup', () => {
    const dir = upTo('0016_invoices')
    const journal = JSON.parse(readFileSync(join(dir, 'meta/_journal.json'), 'utf8'))
    const last = journal.entries.at(-1)
    journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1, tag: '9999_broken' })
    writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal))
    writeFileSync(
      join(dir, '9999_broken.sql'),
      "insert into invoice_lines (id, invoice_id, position, kind, description, amount_minor) values ('x', 'nope', 0, 'manual', 'x', 1);",
    )
    const h = openDatabase(':memory:')
    expect(() => runMigrations(h.db, dir)).toThrow('broken reference')
    expect(pragma(h, 'foreign_keys')).toBe(1)
    h.close()
  })
})
