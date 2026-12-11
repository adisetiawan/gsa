import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { DEFAULT_SETTINGS } from '@gsa/shared'
import { eq } from 'drizzle-orm'
import { FakeClock } from './clock'
import type { DbHandle } from './db'
import { createSettingsService, SettingsValidationError } from './settings'
import { settings } from './settings.schema'
import { createTestDb } from './test-utils'

let h: DbHandle
let clock: FakeClock
let service: ReturnType<typeof createSettingsService>

beforeEach(() => {
  h = createTestDb()
  clock = new FakeClock('2026-12-11T10:00:00.000Z')
  service = createSettingsService(h.db, clock)
})
afterEach(() => h.close())

describe('settings service', () => {
  test('an empty database reads as the defaults', () => {
    expect(service.getAll()).toEqual(DEFAULT_SETTINGS)
  })

  test('update persists only the changed keys with the clock time', () => {
    const next = service.update({ billingDay: 15, siblingDiscountPct: 10 })

    expect(next).toEqual({ ...DEFAULT_SETTINGS, billingDay: 15, siblingDiscountPct: 10 })
    const rows = h.db.select().from(settings).all()
    expect(rows.map((r) => r.key).sort()).toEqual(['billingDay', 'siblingDiscountPct'])
    expect(rows[0]?.updatedAt).toBe('2026-12-11T10:00:00.000Z')
  })

  test('updating a key again overwrites it', () => {
    service.update({ clubName: 'Garuda Gym' })
    clock.advance(60_000)
    service.update({ clubName: 'Garuda Gymnastics' })

    const row = h.db.select().from(settings).where(eq(settings.key, 'clubName')).get()
    expect(row?.value).toBe('Garuda Gymnastics')
    expect(row?.updatedAt).toBe('2026-12-11T10:01:00.000Z')
  })

  test.each([
    [{ billingDay: 29 }, '/billingDay'],
    [{ timezone: 'Mars/Olympus' }, '/timezone'],
    [{ primaryColor: 'blue' }, '/primaryColor'],
  ])('rejects %p and stores nothing', (patch, path) => {
    try {
      service.update(patch as never)
      throw new Error('expected rejection')
    } catch (e) {
      expect(e).toBeInstanceOf(SettingsValidationError)
      expect((e as SettingsValidationError).issues.map((i) => i.path)).toContain(path)
    }
    expect(h.db.select().from(settings).all()).toHaveLength(0)
  })

  test('rejects unknown keys', () => {
    expect(() => service.update({ nope: 1 } as never)).toThrow(SettingsValidationError)
  })

  test('a corrupt stored value reads as its default', () => {
    h.db.insert(settings).values({ key: 'billingDay', value: 'first' }).run()
    expect(service.getAll().billingDay).toBe(DEFAULT_SETTINGS.billingDay)
  })

  test('getPublic exposes only branding, locale and time settings', () => {
    service.update({ clubName: 'Garuda Gym', siblingDiscountPct: 15 })
    expect(service.getPublic()).toEqual({
      clubName: 'Garuda Gym',
      logo: null,
      primaryColor: DEFAULT_SETTINGS.primaryColor,
      timezone: 'Asia/Jakarta',
      currency: 'IDR',
      locale: 'id-ID',
    })
  })
})
