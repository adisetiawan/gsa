import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { treaty } from '@elysiajs/eden'
import { DEFAULT_SETTINGS } from '@gsa/shared'
import { buildApp } from '../app'
import { FakeClock } from './clock'
import type { DbHandle } from './db'
import { actor, asRole, createTestDb, headerActorResolver } from './test-utils'

let h: DbHandle
const setup = () => {
  const built = buildApp({ db: h.db, clock: new FakeClock(), resolveActor: headerActorResolver })
  return { ...built, api: treaty(built.app).api }
}
beforeEach(() => {
  h = createTestDb()
})
afterEach(() => h.close())

describe('settings.get', () => {
  test('the owner reads every setting', async () => {
    const { api } = setup()
    const { data, error } = await api.admin.settings.get({ query: {}, ...asRole('owner') })
    expect(error).toBeNull()
    expect(data).toEqual(DEFAULT_SETTINGS)
  })

  test.each(['staff', 'coach', 'holder'] as const)('%s is forbidden', async (role) => {
    const { api } = setup()
    const { error } = await api.admin.settings.get({ query: {}, ...asRole(role) })
    expect(error?.status).toBe(403)
  })

  test('anonymous callers get 401', async () => {
    const { api } = setup()
    const { error } = await api.admin.settings.get({ query: {} })
    expect(error?.status).toBe(401)
  })
})

describe('settings.update', () => {
  test('the owner changes settings and the change is audited with before/after', async () => {
    const { api, audit } = setup()

    const { data, error } = await api.admin.settings.patch(
      { clubName: 'Garuda Gym', billingDay: 5 },
      asRole('owner'),
    )

    expect(error).toBeNull()
    expect(data).toMatchObject({ clubName: 'Garuda Gym', billingDay: 5, timezone: 'Asia/Jakarta' })
    expect(audit.recent()).toMatchObject([
      {
        actorAccountId: 'acc-owner',
        source: 'rest',
        action: 'settings.update',
        entityType: 'settings',
        status: 'ok',
        summary: {
          before: { clubName: 'Gymnastics Club', billingDay: 1 },
          after: { clubName: 'Garuda Gym', billingDay: 5 },
        },
      },
    ])
  })

  test('staff cannot change settings', async () => {
    const { api } = setup()
    const { error } = await api.admin.settings.patch({ clubName: 'X' }, asRole('staff'))
    expect(error?.status).toBe(403)
    const { data } = await api.settings.public.get()
    expect(data?.clubName).toBe('Gymnastics Club')
  })

  test('an unknown timezone is rejected with details and audited', async () => {
    const { api, audit } = setup()

    const { error } = await api.admin.settings.patch({ timezone: 'Mars/Olympus' }, asRole('owner'))

    expect(error?.status).toBe(422)
    expect(error?.value).toMatchObject({
      code: 'validation_failed',
      details: [{ path: '/timezone', message: 'Unknown IANA timezone' }],
    })
    expect(audit.recent()).toMatchObject([{ status: 'error', errorCode: 'validation_failed' }])
  })

  test('a body that breaks the schema gets the same error shape', async () => {
    const { api } = setup()

    // @ts-expect-error -- billingDay must be a number
    const { error } = await api.admin.settings.patch({ billingDay: 'soon' }, asRole('owner'))

    expect(error?.status).toBe(422)
    expect(error?.value).toMatchObject({ code: 'validation_failed' })
  })

  test('is available as an MCP tool', async () => {
    const { operations } = setup()

    const outcome = await operations.callTool('settings_update', actor('owner'), {
      siblingDiscountPct: 10,
    })

    expect(outcome).toMatchObject({ ok: true, value: { siblingDiscountPct: 10 } })
  })
})
