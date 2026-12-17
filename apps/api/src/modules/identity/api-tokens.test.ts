import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { buildApp } from '../../app'
import { auditLog } from '../../platform/audit.schema'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { createTestDb, TEST_ARGON2 } from '../../platform/test-utils'
import { SESSION_COOKIE } from './routes'
import { apiTokens } from './schema'
import { sha256 } from './service'

// biome-ignore lint/suspicious/noExplicitAny: test helper over many response shapes
type Json = any

let h: DbHandle
beforeEach(() => {
  h = createTestDb()
})
afterEach(() => h.close())

async function setup() {
  const clock = new FakeClock('2026-03-04T03:00:00Z')
  const b = buildApp({ db: h.db, clock, argon2: TEST_ARGON2 })
  const make = (phone: string, name: string, roles: ('owner' | 'staff' | 'coach' | 'holder')[]) =>
    b.identity.createAccount({ phone, name, roles, pin: '1234' })
  const owner = await make('+6281200000001', 'Pemilik', ['owner'])
  const staff = await make('+6281200000002', 'Staf Ani', ['staff'])
  const coach = await make('+6281200000003', 'Coach Budi', ['coach'])
  const call = async (method: string, path: string, who: string, body?: unknown) => {
    const res = await b.app.handle(
      new Request(`http://club.test/api${path}`, {
        method,
        headers: {
          cookie: `${SESSION_COOKIE}=${b.identity.signIn(who)}`,
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    )
    return { status: res.status, body: (await res.json().catch(() => null)) as Json }
  }
  return { ...b, clock, owner, staff, coach, call }
}

describe('API tokens (MCP-2)', () => {
  test('shown once, stored only as a hash, listed by name and first characters', async () => {
    const { apiTokens: tokens, staff } = await setup()
    const { token, item } = tokens.create(staff.id, { name: '  Claude di laptop  ' })
    expect(token).toMatch(/^gsa_[A-Za-z0-9_-]{43}$/)
    expect(item).toEqual({
      id: item.id,
      name: 'Claude di laptop',
      prefix: token.slice(0, 8),
      createdAt: '2026-03-04T03:00:00.000Z',
      lastUsedAt: null,
      expiresAt: null,
      expired: false,
    })
    const [row] = h.db.select().from(apiTokens).all()
    expect(row?.tokenHash).toBe(sha256(token))
    expect(JSON.stringify(row)).not.toContain(token)
    expect(tokens.list(staff.id)).toEqual([item])
  })

  test('each token is new; the list is newest first and only the Account’s own', async () => {
    const { apiTokens: tokens, staff, owner, clock } = await setup()
    const a = tokens.create(staff.id, { name: 'Satu' })
    clock.set('2026-03-04T04:00:00Z')
    const b = tokens.create(staff.id, { name: 'Dua' })
    tokens.create(owner.id, { name: 'Milik pemilik' })
    expect(a.token).not.toBe(b.token)
    expect(tokens.list(staff.id).map((t) => t.name)).toEqual(['Dua', 'Satu'])
  })

  test('an expiry in days; the list shows when it has passed', async () => {
    const { apiTokens: tokens, staff, clock } = await setup()
    const { token, item } = tokens.create(staff.id, { name: 'Sebentar', expiresInDays: 30 })
    expect(item.expiresAt).toBe('2026-04-03T03:00:00.000Z')
    clock.set('2026-04-03T02:59:59Z')
    expect(tokens.authenticate(token)?.actor.accountId).toBe(staff.id)
    expect(tokens.list(staff.id)[0]?.expired).toBe(false)
    clock.set('2026-04-03T03:00:00Z')
    expect(tokens.authenticate(token)).toBeNull()
    expect(tokens.list(staff.id)[0]?.expired).toBe(true)
  })

  test('use is recorded', async () => {
    const { apiTokens: tokens, staff, clock } = await setup()
    const { token } = tokens.create(staff.id, { name: 'Claude' })
    clock.set('2026-03-05T01:00:00Z')
    tokens.authenticate(token)
    expect(tokens.list(staff.id)[0]?.lastUsedAt).toBe('2026-03-05T01:00:00.000Z')
  })

  test('a name and a sensible expiry are required', async () => {
    const { apiTokens: tokens, staff } = await setup()
    const fails = (input: { name: string; expiresInDays?: number }) => {
      try {
        tokens.create(staff.id, input)
        return null
      } catch (e) {
        return (e as Json).toBody().details[0].path
      }
    }
    expect(fails({ name: '   ' })).toBe('/name')
    expect(fails({ name: 'x'.repeat(61) })).toBe('/name')
    expect(fails({ name: 'x'.repeat(60) })).toBeNull()
    expect(fails({ name: 'Claude', expiresInDays: 0 })).toBe('/expiresInDays')
    expect(fails({ name: 'Claude', expiresInDays: 366 })).toBe('/expiresInDays')
    expect(fails({ name: 'Claude', expiresInDays: 1.5 })).toBe('/expiresInDays')
    expect(fails({ name: 'Claude', expiresInDays: 365 })).toBeNull()
  })

  test('revoking: only your own token, once; it leaves the list', async () => {
    const { apiTokens: tokens, staff, owner } = await setup()
    const { token, item } = tokens.create(staff.id, { name: 'Claude' })
    expect(() => tokens.revoke(owner.id, item.id)).toThrow('Token not found')
    expect(tokens.authenticate(token)).not.toBeNull()
    tokens.revoke(staff.id, item.id)
    expect(tokens.authenticate(token)).toBeNull()
    expect(tokens.list(staff.id)).toEqual([])
    expect(() => tokens.revoke(staff.id, item.id)).toThrow('Token not found')
  })

  test('an unknown or malformed token is nobody', async () => {
    const { apiTokens: tokens, staff } = await setup()
    const { token } = tokens.create(staff.id, { name: 'Claude' })
    expect(tokens.authenticate(token.slice(4))).toBeNull() // without its prefix
    expect(tokens.authenticate(`${token}x`)).toBeNull()
    expect(tokens.authenticate('')).toBeNull()
  })
})

describe('API token routes', () => {
  test('an admin creates, lists and revokes their own; the token is never audited', async () => {
    const { call, staff } = await setup()
    const created = await call('POST', '/admin/api-tokens', staff.id, {
      name: 'Claude',
      expiresInDays: 90,
    })
    expect(created.status).toBe(200)
    expect(created.body.token).toStartWith('gsa_')
    const listed = await call('GET', '/admin/api-tokens', staff.id)
    expect(listed.body.items).toEqual([created.body.item])
    expect(listed.body.items[0].token).toBeUndefined()
    const revoked = await call('POST', '/admin/api-tokens/revoke', staff.id, {
      id: created.body.item.id,
    })
    expect(revoked.status).toBe(200)
    expect((await call('GET', '/admin/api-tokens', staff.id)).body.items).toEqual([])

    const rows = h.db.select().from(auditLog).all()
    expect(rows.map((r) => [r.action, r.entityType, r.entityId])).toEqual([
      ['apiTokens.create', 'api_token', String(created.body.item.id)],
      ['apiTokens.revoke', 'api_token', String(created.body.item.id)],
    ])
    expect(JSON.stringify(rows)).not.toContain(created.body.token)
  })

  test('another admin’s token is not found; a coach has none', async () => {
    const { call, staff, owner, coach, apiTokens: tokens } = await setup()
    const { item } = tokens.create(staff.id, { name: 'Claude' })
    const other = await call('POST', '/admin/api-tokens/revoke', owner.id, { id: item.id })
    expect([other.status, other.body.code]).toEqual([404, 'not_found'])
    expect((await call('GET', '/admin/api-tokens', coach.id)).status).toBe(403)
    expect((await call('POST', '/admin/api-tokens', coach.id, { name: 'x' })).status).toBe(403)
  })

  test('an API token does not sign in to the REST API: it is for MCP only', async () => {
    const { app, staff, apiTokens: tokens } = await setup()
    const { token } = tokens.create(staff.id, { name: 'Claude' })
    const res = await app.handle(
      new Request('http://club.test/api/admin/api-tokens', {
        headers: { authorization: `Bearer ${token}` },
      }),
    )
    expect(res.status).toBe(401)
  })
})
