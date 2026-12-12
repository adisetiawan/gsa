import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { buildApp } from '../../app'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { createTestDb, TEST_ARGON2 } from '../../platform/test-utils'
import { FakeSender } from '../messaging/sender'
import { SESSION_COOKIE } from './routes'
import { SESSION_REFRESH_MS, SESSION_TTL_MS } from './service'

let h: DbHandle
let clock: FakeClock

beforeEach(() => {
  h = createTestDb()
  clock = new FakeClock('2026-03-04T03:00:00Z')
})
afterEach(() => h.close())

/** The real app with the real session resolver: cookies in, cookies out. */
async function setup(options: { trustProxy?: boolean } = {}) {
  const sender = new FakeSender()
  const built = buildApp({ db: h.db, clock, argon2: TEST_ARGON2, sender, ...options })
  await built.identity.createAccount({
    phone: '+6281234567890',
    name: 'Ibu Rina',
    roles: ['owner'],
    pin: '1234',
  })
  await built.identity.createAccount({
    phone: '+6281111111111',
    name: 'Pak Budi',
    roles: ['holder'],
    pin: '5678',
  })

  const call = async (
    method: string,
    path: string,
    init: { body?: unknown; token?: string; headers?: Record<string, string> } = {},
  ) => {
    const headers = new Headers(init.headers)
    if (init.token) headers.set('cookie', `${SESSION_COOKIE}=${init.token}`)
    if (init.body !== undefined) headers.set('content-type', 'application/json')
    const res = await built.app.handle(
      new Request(`http://club.test/api${path}`, {
        method,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      }),
    )
    const setCookie = res.headers.get('set-cookie')
    return { status: res.status, body: await res.json().catch(() => null), setCookie }
  }
  const login = (phone: string, pin: string, headers?: Record<string, string>) =>
    call('POST', '/auth/login', { body: { phone, pin }, headers })
  return { ...built, call, login, sender }
}

const tokenFrom = (setCookie: string | null) =>
  setCookie?.match(new RegExp(`${SESSION_COOKIE}=([^;]*)`))?.[1] ?? ''

describe('POST /auth/login', () => {
  test('sets a HttpOnly, Secure, SameSite=Lax cookie for 30 days and returns the Account', async () => {
    const { login } = await setup()

    const res = await login('0812 3456 7890', '1234')

    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ name: 'Ibu Rina', phone: '+6281234567890', roles: ['owner'] })
    const cookie = res.setCookie ?? ''
    expect(tokenFrom(cookie).length).toBeGreaterThanOrEqual(43)
    for (const attr of [
      'HttpOnly',
      'Secure',
      'SameSite=Lax',
      'Path=/',
      `Max-Age=${SESSION_TTL_MS / 1000}`,
    ]) {
      expect(cookie).toContain(attr)
    }
    expect(cookie).not.toContain('Domain')
  })

  test('a wrong PIN is 401 with no cookie; a malformed PIN is 422', async () => {
    const { login } = await setup()

    const wrong = await login('+6281234567890', '0000')
    expect(wrong).toMatchObject({
      status: 401,
      body: { code: 'invalid_credentials' },
      setCookie: null,
    })

    expect((await login('+6281234567890', '12a4')).status).toBe(422)
  })

  test('behind the proxy, the last X-Forwarded-For entry is the address that gets limited', async () => {
    const { login } = await setup({ trustProxy: true })
    const from = (address: string) => ({ 'x-forwarded-for': `10.9.9.9, ${address}` })

    for (let i = 0; i < 20; i++) await login('+6281234567890', '0000', from('203.0.113.1'))
    // (that also locked the account; use the other one)
    expect((await login('+6281111111111', '5678', from('203.0.113.1'))).status).toBe(429)
    expect((await login('+6281111111111', '5678', from('203.0.113.2'))).status).toBe(200)
  })

  test('without trustProxy, a forged X-Forwarded-For is ignored', async () => {
    const { login } = await setup()
    for (let i = 0; i < 20; i++)
      await login('+6289900000000', '0000', { 'x-forwarded-for': `198.51.100.${i}` })
    // All twenty came from the same socket address, whatever the header said.
    expect((await login('+6281111111111', '5678', { 'x-forwarded-for': '192.0.2.1' })).status).toBe(
      429,
    )
  })
})

describe('session cookie', () => {
  test('/auth/me answers for the cookie, and 401 without one', async () => {
    const { login, call } = await setup()
    const token = tokenFrom((await login('+6281234567890', '1234')).setCookie)

    expect(await call('GET', '/auth/me', { token })).toMatchObject({
      status: 200,
      body: { phone: '+6281234567890', roles: ['owner'] },
    })
    expect((await call('GET', '/auth/me')).status).toBe(401)
    expect((await call('GET', '/auth/me', { token: 'forged' })).status).toBe(401)
  })

  test('operations see the signed-in Account and its roles', async () => {
    const { login, call } = await setup()
    const ownerToken = tokenFrom((await login('+6281234567890', '1234')).setCookie)
    const holderToken = tokenFrom((await login('+6281111111111', '5678')).setCookie)

    expect((await call('GET', '/admin/settings', { token: ownerToken })).status).toBe(200)
    expect((await call('GET', '/admin/settings', { token: holderToken })).status).toBe(403)
    expect((await call('GET', '/admin/settings')).status).toBe(401)
  })

  test('using the session after an hour re-sends the cookie; sooner does not', async () => {
    const { login, call } = await setup()
    const token = tokenFrom((await login('+6281234567890', '1234')).setCookie)

    clock.advance(SESSION_REFRESH_MS - 1)
    expect((await call('GET', '/admin/settings', { token })).setCookie).toBeNull()

    clock.advance(1)
    const refreshed = await call('GET', '/admin/settings', { token })
    expect(tokenFrom(refreshed.setCookie)).toBe(token)
    expect(refreshed.setCookie).toContain(`Max-Age=${SESSION_TTL_MS / 1000}`)
  })

  test('a session unused for 30 days is gone', async () => {
    const { login, call } = await setup()
    const token = tokenFrom((await login('+6281234567890', '1234')).setCookie)

    clock.advance(SESSION_TTL_MS)

    expect((await call('GET', '/admin/settings', { token })).status).toBe(401)
  })

  test('logout ends the session and clears the cookie', async () => {
    const { login, call } = await setup()
    const token = tokenFrom((await login('+6281234567890', '1234')).setCookie)

    const out = await call('POST', '/auth/logout', { token })

    expect(out).toMatchObject({ status: 200, body: { ok: true } })
    for (const attr of [`${SESSION_COOKIE}=;`, 'Max-Age=0', 'Secure', 'HttpOnly', 'Path=/']) {
      expect(out.setCookie).toContain(attr)
    }
    expect((await call('GET', '/auth/me', { token })).status).toBe(401)
  })
})

describe('forgot PIN', () => {
  test('request → verify → reset signs this browser in and ends the other sessions', async () => {
    const { call, login, sender } = await setup()
    const old = tokenFrom((await login('+6281111111111', '5678')).setCookie)

    const requested = await call('POST', '/auth/forgot-pin/request', {
      body: { phone: '0811 1111 1111' },
    })
    expect(requested).toMatchObject({ status: 200, body: { expiresInSeconds: 300 } })
    const code = sender.sent.at(-1)?.text.match(/\b(\d{6})\b/)?.[1]

    const verified = await call('POST', '/auth/forgot-pin/verify', {
      body: { phone: '+6281111111111', code },
    })
    expect(verified.status).toBe(200)
    expect(verified.setCookie).toBeNull()

    const reset = await call('POST', '/auth/forgot-pin/reset', {
      body: { grant: (verified.body as { grant: string }).grant, pin: '4321' },
    })
    expect(reset).toMatchObject({ status: 200, body: { name: 'Pak Budi' } })
    for (const attr of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) {
      expect(reset.setCookie).toContain(attr)
    }
    const fresh = tokenFrom(reset.setCookie)
    expect((await call('GET', '/auth/me', { token: fresh })).status).toBe(200)
    expect((await call('GET', '/auth/me', { token: old })).status).toBe(401)
    expect((await login('+6281111111111', '4321')).status).toBe(200)
  })

  test('malformed input is 422; a wrong code is 422 invalid_code', async () => {
    const { call } = await setup()
    await call('POST', '/auth/forgot-pin/request', { body: { phone: '+6281111111111' } })

    const short = await call('POST', '/auth/forgot-pin/verify', {
      body: { phone: '+6281111111111', code: '123' },
    })
    expect(short.status).toBe(422)
    expect(
      (await call('POST', '/auth/forgot-pin/request', { body: { phone: 'abc' } })).body,
    ).toMatchObject({ code: 'invalid_phone' })
    const badPin = await call('POST', '/auth/forgot-pin/reset', { body: { grant: 'x', pin: '12' } })
    expect(badPin.status).toBe(422)
    expect(
      (await call('POST', '/auth/forgot-pin/reset', { body: { grant: 'x', pin: '1234' } })).body,
    ).toMatchObject({ code: 'grant_expired' })
  })

  test('the fourth request in an hour is 429; a send failure is 502', async () => {
    const { call, sender } = await setup()
    const request = () =>
      call('POST', '/auth/forgot-pin/request', { body: { phone: '+6281111111111' } })
    sender.failNext(new Error('down'))
    expect(await request()).toMatchObject({ status: 502, body: { code: 'code_not_sent' } })
    await request()
    await request()
    expect(await request()).toMatchObject({ status: 429, body: { code: 'too_many_codes' } })
  })
})
