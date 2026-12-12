import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { DbHandle } from './db'
import { createEventBus } from './events'
import { settings } from './settings.schema'
import { createTestDb } from './test-utils'

declare module './events' {
  interface EventMap {
    'test.happened': { id: string }
  }
}

let h: DbHandle
beforeEach(() => {
  h = createTestDb()
})
afterEach(() => h.close())

const rows = () =>
  h.db
    .select()
    .from(settings)
    .all()
    .map((r) => r.key)

describe('event bus', () => {
  test('outside a transaction, handlers run at once', () => {
    const bus = createEventBus(h.db)
    const seen: string[] = []
    bus.on('test.happened', (p) => seen.push(`after:${p.id}`))
    bus.on('test.happened', (p) => seen.push(`tx:${p.id}`), { phase: 'inTransaction' })

    bus.emit('test.happened', { id: '1' })

    expect(seen.sort()).toEqual(['after:1', 'tx:1'])
  })

  test('in-transaction handlers write through the caller transaction', () => {
    const bus = createEventBus(h.db)
    bus.on(
      'test.happened',
      (p, { tx }) => {
        tx.insert(settings)
          .values({ key: `from-handler-${p.id}`, value: 1 })
          .run()
      },
      { phase: 'inTransaction' },
    )

    bus.transaction((tx) => {
      tx.insert(settings).values({ key: 'from-caller', value: 1 }).run()
      bus.emit('test.happened', { id: '1' })
    })

    expect(rows().sort()).toEqual(['from-caller', 'from-handler-1'])
  })

  test('a throwing in-transaction handler rolls back the caller', () => {
    const bus = createEventBus(h.db)
    bus.on(
      'test.happened',
      () => {
        throw new Error('nope')
      },
      { phase: 'inTransaction' },
    )

    expect(() =>
      bus.transaction((tx) => {
        tx.insert(settings).values({ key: 'from-caller', value: 1 }).run()
        bus.emit('test.happened', { id: '1' })
      }),
    ).toThrow('nope')
    expect(rows()).toEqual([])
  })

  test('after-commit handlers wait for the commit', () => {
    const bus = createEventBus(h.db)
    const seen: string[] = []
    bus.on('test.happened', (p) => seen.push(p.id))

    bus.transaction(() => {
      bus.emit('test.happened', { id: '1' })
      expect(seen).toEqual([])
    })

    expect(seen).toEqual(['1'])
  })

  test('after-commit handlers never run when the transaction rolls back', () => {
    const bus = createEventBus(h.db)
    const seen: string[] = []
    bus.on('test.happened', (p) => seen.push(p.id))

    expect(() =>
      bus.transaction(() => {
        bus.emit('test.happened', { id: '1' })
        throw new Error('rollback')
      }),
    ).toThrow('rollback')

    expect(seen).toEqual([])
  })

  test('a nested transaction joins the outer one', () => {
    const bus = createEventBus(h.db)
    const seen: string[] = []
    bus.on('test.happened', (p) => seen.push(p.id))

    bus.transaction(() => {
      bus.transaction(() => bus.emit('test.happened', { id: 'inner' }))
      expect(seen).toEqual([])
    })

    expect(seen).toEqual(['inner'])
  })

  test('after-commit failures are reported, not thrown, and other handlers still run', async () => {
    const errors: string[] = []
    const bus = createEventBus(h.db, { onError: (_, event) => errors.push(event) })
    const seen: string[] = []
    bus.on('test.happened', () => {
      throw new Error('sync')
    })
    bus.on('test.happened', async () => {
      throw new Error('async')
    })
    bus.on('test.happened', (p) => seen.push(p.id))

    bus.transaction(() => bus.emit('test.happened', { id: '1' }))
    await bus.drain()

    expect(seen).toEqual(['1'])
    expect(errors).toEqual(['test.happened', 'test.happened'])
  })

  test('unsubscribe stops delivery', () => {
    const bus = createEventBus(h.db)
    const seen: string[] = []
    const off = bus.on('test.happened', (p) => seen.push(p.id))

    off()
    bus.emit('test.happened', { id: '1' })

    expect(seen).toEqual([])
  })
})
