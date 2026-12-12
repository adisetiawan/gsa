import { afterAll, describe, expect, test } from 'bun:test'
import { treaty } from '@elysiajs/eden'
import { DEFAULT_SETTINGS } from '@gsa/shared'
import { createApp } from './app'
import { FakeClock } from './platform/clock'
import { createSettingsService } from './platform/settings'
import { createTestDb } from './platform/test-utils'

// Eden Treaty against the in-process app: no network, same types as the web client.
const h = createTestDb()
const clock = new FakeClock()
const api = treaty(createApp({ db: h.db, clock }))
afterAll(() => h.close())

describe('GET /api/health', () => {
  test('reports database, migration and gateway status', async () => {
    const { data, error, status } = await api.api.health.get()

    expect(error).toBeNull()
    expect(status).toBe(200)
    expect(data).toMatchObject({ status: 'ok', db: 'ok', gateway: 'not_configured' })
    expect(data?.migration.pending).toBe(0)
  })
})

describe('GET /api/settings/public', () => {
  test('returns branding, locale and timezone only', async () => {
    createSettingsService(h.db, clock).update({ clubName: 'Garuda Gym', siblingDiscountPct: 10 })

    const { data, error } = await api.api.settings.public.get()

    expect(error).toBeNull()
    expect(data).toEqual({
      clubName: 'Garuda Gym',
      logo: null,
      primaryColor: DEFAULT_SETTINGS.primaryColor,
      timezone: 'Asia/Jakarta',
      currency: 'IDR',
      locale: 'id-ID',
    })
    expect(data).not.toHaveProperty('siblingDiscountPct')
  })
})
