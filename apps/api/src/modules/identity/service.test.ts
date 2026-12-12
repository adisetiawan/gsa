import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { AppError } from '../../platform/errors'
import { createTestDb, TEST_ARGON2 } from '../../platform/test-utils'
import { accounts, sessions } from './schema'
import {
  createIdentityService,
  IP_MAX_FAILURES,
  LOCK_MS,
  SESSION_REFRESH_MS,
  SESSION_TTL_MS,
} from './service'

let h: DbHandle
let clock: FakeClock
let identity: ReturnType<typeof createIdentityService>

beforeEach(() => {
  h = createTestDb()
  clock = new FakeClock('2026-03-04T03:00:00Z')
  identity = createIdentityService({ db: h.db, clock, argon2: TEST_ARGON2 })
})
afterEach(() => h.close())

const PHONE = '+6281234567890'
const ip = '203.0.113.7'

const failure = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (error) {
    if (error instanceof AppError) return { status: error.status, body: error.toBody() }
    throw error
  }
  throw new Error('expected the login to fail')
}
const WRONG = {
  status: 401 as const,
  body: { code: 'invalid_credentials', message: 'Wrong phone number or PIN' },
}

const owner = () =>
  identity.createAccount({
    phone: '0812-3456-7890',
    name: 'Ibu Rina',
    roles: ['owner'],
    pin: '1234',
  })
const login = (pin: string, phone = PHONE, from = ip) => identity.login({ phone, pin, ip: from })

describe('accounts', () => {
  test('phone is normalized to E.164 and unique', async () => {
    const created = await owner()

    expect(created).toMatchObject({ phone: PHONE, name: 'Ibu Rina', roles: ['owner'] })
    expect(
      await failure(identity.createAccount({ phone: '+62 812 3456 7890', name: 'X', roles: [] })),
    ).toMatchObject({
      status: 409,
      body: { code: 'phone_taken' },
    })
    expect(identity.findByPhone('6281234567890')?.id).toBe(created.id)
  })

  test('the PIN is stored only as an argon2id hash', async () => {
    await owner()
    const row = h.db.select().from(accounts).get()
    expect(row?.pinHash).toStartWith('$argon2id$')
    expect(row?.pinHash).not.toContain('1234')
  })

  test('an account can hold several roles; invalid phones and PINs are refused', async () => {
    const a = await identity.createAccount({
      phone: PHONE,
      name: 'A',
      roles: ['holder', 'coach', 'holder'],
    })
    expect(a.roles).toEqual(['coach', 'holder'])
    identity.addRole(a.id, 'staff')
    identity.addRole(a.id, 'staff')
    expect(identity.me(a.id)?.roles).toEqual(['coach', 'holder', 'staff'])

    expect(
      await failure(identity.createAccount({ phone: 'abc', name: 'B', roles: [] })),
    ).toMatchObject({
      status: 422,
      body: { code: 'invalid_phone' },
    })
    expect(
      await failure(
        identity.createAccount({ phone: '+6281111111111', name: 'B', roles: [], pin: '12345' }),
      ),
    ).toMatchObject({
      status: 422,
      body: { code: 'invalid_pin' },
    })
  })
})

describe('login', () => {
  test('the right PIN opens a session; only the token hash is stored', async () => {
    const me = await owner()

    const { token, account } = await login('1234', '0812 3456 7890')

    expect(account).toEqual(me)
    expect(token.length).toBeGreaterThanOrEqual(43)
    const stored = h.db.select().from(sessions).all()
    expect(stored).toHaveLength(1)
    expect(stored[0]?.tokenHash).not.toBe(token)
    expect(JSON.stringify(stored)).not.toContain(token)
  })

  test('wrong PIN, unknown phone, no PIN yet and a bad phone all get the same answer', async () => {
    await owner()
    await identity.createAccount({ phone: '+6281111111111', name: 'Invited', roles: ['coach'] })

    expect(await failure(login('9999'))).toEqual(WRONG)
    expect(await failure(login('1234', '+6289999999999'))).toEqual(WRONG)
    expect(await failure(login('1234', '+6281111111111'))).toEqual(WRONG)
    expect(await failure(login('1234', 'not a phone'))).toEqual(WRONG)
  })

  test('5 wrong PINs lock the account for 15 minutes, with the same answer as a wrong PIN', async () => {
    await owner()
    for (let i = 0; i < 5; i++) expect(await failure(login('0000'))).toEqual(WRONG)

    // Locked: even the right PIN gets exactly the wrong-PIN answer.
    expect(await failure(login('1234'))).toEqual(WRONG)
    clock.advance(LOCK_MS - 1)
    expect(await failure(login('1234'))).toEqual(WRONG)

    clock.advance(1)
    expect((await login('1234')).account.phone).toBe(PHONE)
  })

  test('attempts while locked do not extend the lock', async () => {
    await owner()
    for (let i = 0; i < 5; i++) await failure(login('0000'))
    clock.advance(LOCK_MS - 60_000)
    await failure(login('0000'))
    clock.advance(60_000)
    expect((await login('1234')).account.phone).toBe(PHONE)
  })

  test('the count is of consecutive failures: a success resets it', async () => {
    await owner()
    for (let i = 0; i < 4; i++) await failure(login('0000'))
    await login('1234')
    for (let i = 0; i < 4; i++) await failure(login('0000'))
    expect((await login('1234')).account.phone).toBe(PHONE)
  })

  test('after a lock expires the account gets 5 fresh attempts', async () => {
    await owner()
    for (let i = 0; i < 5; i++) await failure(login('0000'))
    clock.advance(LOCK_MS)
    for (let i = 0; i < 4; i++) await failure(login('0000'))
    expect((await login('1234')).account.phone).toBe(PHONE)
  })

  test('parallel guesses cannot get past 5 tries', async () => {
    await owner()
    // Seven wrong guesses and the right one, all in flight at once.
    const guesses = ['0000', '0001', '0002', '0003', '0004', '0005', '0006', '1234']

    const results = await Promise.allSettled(guesses.map((pin) => login(pin)))

    expect(results.every((r) => r.status === 'rejected')).toBe(true)
    expect(await failure(login('1234'))).toEqual(WRONG) // and the account is now locked
  })

  test(`an IP with ${IP_MAX_FAILURES} failures is refused for the window, across accounts`, async () => {
    await owner()
    for (let i = 0; i < IP_MAX_FAILURES; i++) {
      await failure(login('1234', `+62899000000${String(i).padStart(2, '0')}`))
    }

    expect(await failure(login('1234'))).toMatchObject({
      status: 429,
      body: { code: 'too_many_attempts' },
    })
    // Another address is unaffected.
    expect((await login('1234', PHONE, '198.51.100.1')).account.phone).toBe(PHONE)

    clock.advance(15 * 60_000)
    expect((await login('1234')).account.phone).toBe(PHONE)
  })
})

describe('sessions', () => {
  test('a session expires 30 days after its last use', async () => {
    await owner()
    const { token } = await login('1234')

    clock.advance(SESSION_TTL_MS - 1)
    expect(identity.authenticate(token)?.actor.roles).toEqual(['owner'])

    // Used just now (refreshed), so it lives another 30 days from here.
    clock.advance(SESSION_TTL_MS - 1)
    expect(identity.authenticate(token)).not.toBeNull()

    clock.advance(SESSION_TTL_MS)
    expect(identity.authenticate(token)).toBeNull()
    expect(h.db.select().from(sessions).all()).toEqual([]) // deleted on sight
  })

  test('the expiry is written at most once an hour, and says when it moved', async () => {
    await owner()
    const { token } = await login('1234')

    clock.advance(SESSION_REFRESH_MS - 1)
    expect(identity.authenticate(token)?.refreshed).toBe(false)
    clock.advance(1)
    expect(identity.authenticate(token)?.refreshed).toBe(true)
    expect(identity.authenticate(token)?.refreshed).toBe(false)
  })

  test('unknown and empty tokens resolve to nobody', async () => {
    expect(identity.authenticate('')).toBeNull()
    expect(identity.authenticate('nope')).toBeNull()
  })

  test('logout ends one session; revokeSessions ends them all', async () => {
    const me = await owner()
    const a = (await login('1234')).token
    const b = (await login('1234')).token
    const c = (await login('1234')).token

    identity.logout(a)
    expect(identity.authenticate(a)).toBeNull()
    expect(identity.activeSessionCount(me.id)).toBe(2)

    identity.revokeSessions(me.id)
    expect(identity.authenticate(b)).toBeNull()
    expect(identity.authenticate(c)).toBeNull()
  })

  test('setPin changes the PIN and clears a lockout', async () => {
    const me = await owner()
    for (let i = 0; i < 5; i++) await failure(login('0000'))

    await identity.setPin(me.id, '4321')

    expect((await login('4321')).account.id).toBe(me.id)
    expect(await failure(login('1234'))).toEqual(WRONG)
  })

  test('purgeExpiredSessions removes only expired sessions', async () => {
    await owner()
    await login('1234')
    clock.advance(SESSION_TTL_MS)
    const { token } = await login('1234')

    expect(identity.purgeExpiredSessions()).toBe(1)
    expect(identity.authenticate(token)).not.toBeNull()
  })
})
