import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type DbHandle, MIGRATIONS_DIR, openDatabase } from './db'
import { createHealthCheck } from './health'
import { createTestDb } from './test-utils'

const journal = JSON.parse(readFileSync(join(MIGRATIONS_DIR, 'meta/_journal.json'), 'utf8'))
const latestTag: string = journal.entries.at(-1).tag

let h: DbHandle
beforeEach(() => {
  h = createTestDb()
})
afterEach(() => h.close())

describe('health', () => {
  test('ok with the newest migration applied and no gateway yet', async () => {
    expect(await createHealthCheck(h.db)()).toEqual({
      status: 'ok',
      db: 'ok',
      migration: { applied: latestTag, pending: 0 },
      gateway: 'not_configured',
    })
  })

  test('degraded when this build has migrations the database lacks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gsa-journal-'))
    mkdirSync(join(dir, 'meta'))
    const ahead = {
      ...journal,
      entries: [...journal.entries, { tag: '9999_future', when: Date.now() + 1e9 }],
    }
    writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(ahead))

    const report = await createHealthCheck(h.db, undefined, dir)()

    expect(report).toMatchObject({
      status: 'degraded',
      migration: { applied: latestTag, pending: 1 },
    })
  })

  test('a database that was never migrated is down', async () => {
    const blank = openDatabase(':memory:')
    const report = await createHealthCheck(blank.db)()
    blank.close()
    expect(report).toMatchObject({ status: 'down', db: 'error', migration: { applied: null } })
  })

  test('down when the database cannot be queried', async () => {
    const check = createHealthCheck(h.db)
    h.close()
    expect(await check()).toMatchObject({ status: 'down', db: 'error' })
    h = createTestDb()
  })

  test('a gateway outage degrades but does not take the app down', async () => {
    expect(await createHealthCheck(h.db, async () => 'down')()).toMatchObject({
      status: 'degraded',
      db: 'ok',
      gateway: 'down',
    })
    expect(
      await createHealthCheck(h.db, async () => {
        throw new Error('ECONNREFUSED')
      })(),
    ).toMatchObject({ gateway: 'down' })
  })

  test('a healthy gateway is reported', async () => {
    expect(await createHealthCheck(h.db, async () => 'ok')()).toMatchObject({
      status: 'ok',
      gateway: 'ok',
    })
  })
})
