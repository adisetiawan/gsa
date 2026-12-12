import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { treaty } from '@elysiajs/eden'
import { buildApp } from '../../app'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { actor, asRole, createTestDb, headerActorResolver } from '../../platform/test-utils'
import { FakeGateway } from './gateway'

let h: DbHandle
let gateway: FakeGateway
const setup = (withGateway = true) => {
  const built = buildApp({
    db: h.db,
    clock: new FakeClock(),
    resolveActor: headerActorResolver,
    gateway: withGateway ? gateway : undefined,
  })
  return { ...built, api: treaty(built.app).api }
}
const owner = asRole('owner')

beforeEach(() => {
  h = createTestDb()
  gateway = new FakeGateway()
})
afterEach(() => h.close())

describe('access', () => {
  test.each(['staff', 'coach', 'holder'] as const)(
    '%s cannot see or touch WhatsApp',
    async (role) => {
      const { api } = setup()
      const as = asRole(role)
      const results = await Promise.all([
        api.admin.whatsapp.get({ query: {}, ...as }),
        api.admin.whatsapp.qr.get({ query: {}, ...as }),
        api.admin.whatsapp.start.post({}, as),
        api.admin.whatsapp.logout.post({}, as),
      ])
      expect(results.map((r) => r.error?.status)).toEqual([403, 403, 403, 403])
      expect(gateway.calls).toEqual([])
    },
  )

  test('signed-out callers get 401', async () => {
    const { api } = setup()
    const { error } = await api.admin.whatsapp.get({ query: {} })
    expect(error?.status).toBe(401)
  })
})

describe('whatsapp.status', () => {
  test('reports the session state and paired account', async () => {
    gateway.info = { state: 'working', account: { phone: '+6281111111111', name: 'Garuda' } }
    const { api } = setup()

    const { data } = await api.admin.whatsapp.get({ query: {}, ...owner })

    expect(data).toEqual({
      state: 'working',
      account: { phone: '+6281111111111', name: 'Garuda' },
    })
  })

  test('says not_configured without a gateway, and unreachable when it does not answer', async () => {
    const { api: bare } = setup(false)
    expect((await bare.admin.whatsapp.get({ query: {}, ...owner })).data).toEqual({
      state: 'not_configured',
      account: null,
    })

    gateway.down = true
    const { api } = setup()
    expect((await api.admin.whatsapp.get({ query: {}, ...owner })).data).toEqual({
      state: 'unreachable',
      account: null,
    })
  })
})

describe('whatsapp.qr', () => {
  test('returns the QR as a PNG data URL while pairing', async () => {
    gateway.info = { state: 'scan_qr', account: null }
    const { api } = setup()

    const { data } = await api.admin.whatsapp.qr.get({ query: {}, ...owner })

    expect(data?.image).toBe(
      `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64')}`,
    )
  })

  test('answers 409 not_pairing outside pairing, 502 when down, 409 not_configured without a gateway', async () => {
    gateway.info = { state: 'working', account: null }
    const { api } = setup()
    const notPairing = await api.admin.whatsapp.qr.get({ query: {}, ...owner })
    expect(notPairing.error?.status).toBe(409)
    expect(notPairing.error?.value).toMatchObject({ code: 'not_pairing' })

    gateway.down = true
    const down = await api.admin.whatsapp.qr.get({ query: {}, ...owner })
    expect(down.error?.status).toBe(502)
    expect(down.error?.value).toMatchObject({ code: 'gateway_unavailable' })

    const { api: bare } = setup(false)
    const missing = await bare.admin.whatsapp.qr.get({ query: {}, ...owner })
    expect(missing.error?.value).toMatchObject({ code: 'not_configured' })
  })
})

describe('whatsapp.start and whatsapp.logout', () => {
  test('start returns the new state and is audited', async () => {
    const { api, audit } = setup()

    const { data } = await api.admin.whatsapp.start.post({}, owner)

    expect(data).toEqual({ state: 'scan_qr', account: null })
    expect(audit.recent()).toMatchObject([
      {
        action: 'whatsapp.start',
        status: 'ok',
        entityType: 'whatsapp_session',
        summary: { before: { state: 'stopped' }, after: { state: 'scan_qr' } },
      },
    ])
  })

  test('logout unlinks the number and is audited', async () => {
    gateway.info = { state: 'working', account: { phone: '+6281111111111', name: 'G' } }
    const { api, audit } = setup()

    const { data } = await api.admin.whatsapp.logout.post({}, owner)

    expect(data).toEqual({ state: 'starting', account: null })
    expect(gateway.calls).toContain('logout')
    expect(audit.recent()[0]).toMatchObject({
      action: 'whatsapp.logout',
      summary: { before: { state: 'working' }, after: { state: 'starting' } },
    })
  })

  test('a gateway outage is 502 and audited as an error', async () => {
    gateway.down = true
    const { api, audit } = setup()

    const { error } = await api.admin.whatsapp.logout.post({}, owner)

    expect(error?.status).toBe(502)
    expect(audit.recent()).toMatchObject([
      { action: 'whatsapp.logout', status: 'error', errorCode: 'gateway_unavailable' },
    ])
  })

  test('over MCP, logout needs confirm: true', async () => {
    gateway.info = { state: 'working', account: null }
    const { operations } = setup()

    const refused = await operations.callTool('whatsapp_logout', actor('owner'), {})
    expect(refused).toMatchObject({ ok: false, body: { code: 'confirm_required' } })
    expect(gateway.calls).not.toContain('logout')

    const done = await operations.callTool('whatsapp_logout', actor('owner'), { confirm: true })
    expect(done.ok).toBe(true)
    expect(gateway.calls).toContain('logout')
  })
})

describe('/api/health', () => {
  test('gateway is ok only while the session is working', async () => {
    const { api } = setup()
    for (const state of ['stopped', 'starting', 'scan_qr', 'failed'] as const) {
      gateway.info = { state, account: null }
      expect((await api.health.get()).data?.gateway).toBe('down')
    }

    gateway.info = { state: 'working', account: null }
    const { data } = await api.health.get()
    expect(data).toMatchObject({ gateway: 'ok', status: 'ok' })

    gateway.down = true
    expect((await api.health.get()).data).toMatchObject({ gateway: 'down', status: 'degraded' })
  })

  test('is not_configured without a gateway', async () => {
    const { api } = setup(false)
    expect((await api.health.get()).data?.gateway).toBe('not_configured')
  })
})
