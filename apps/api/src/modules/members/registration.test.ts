import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { buildApp } from '../../app'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { createTestDb, TEST_ARGON2 } from '../../platform/test-utils'
import { createRegistration } from '../identity/registration'
import { SESSION_COOKIE } from '../identity/routes'
import { FakeSender } from '../messaging/sender'

let h: DbHandle
let clock: FakeClock

beforeEach(() => {
  h = createTestDb()
  // 06:00 in Jakarta on 4 March.
  clock = new FakeClock('2026-03-03T23:00:00Z')
})
afterEach(() => h.close())

const PHONE = '0812 5555 0001'

/** Response JSON, read field by field in the assertions. */
// biome-ignore lint/suspicious/noExplicitAny: test helper over many response shapes
type Json = any

async function setup() {
  const sender = new FakeSender()
  const built = buildApp({ db: h.db, clock, argon2: TEST_ARGON2, sender })
  built.settings.update({ timezone: 'Asia/Jakarta' })
  const call = async (
    method: string,
    path: string,
    init: { body?: unknown; token?: string } = {},
  ) => {
    const headers = new Headers()
    if (init.token) headers.set('cookie', `${SESSION_COOKIE}=${init.token}`)
    if (init.body !== undefined) headers.set('content-type', 'application/json')
    const res = await built.app.handle(
      new Request(`http://club.test/api${path}`, {
        method,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      }),
    )
    const token = res.headers.get('set-cookie')?.match(new RegExp(`${SESSION_COOKIE}=([^;]*)`))?.[1]
    const body: Json = await res.json().catch(() => null)
    return { status: res.status, body, token }
  }
  const lastCode = () => sender.sent.at(-1)?.text.match(/\b(\d{6})\b/)?.[1] ?? 'none'

  /** Steps 1–3; returns the new session token. */
  async function register(phone = PHONE, name = 'Ibu Sari', pin = '2468') {
    expect((await call('POST', '/auth/register/request', { body: { phone } })).status).toBe(200)
    const verified = await call('POST', '/auth/register/verify', {
      body: { phone, code: lastCode() },
    })
    expect(verified.status).toBe(200)
    const done = await call('POST', '/auth/register/complete', {
      body: { grant: verified.body.grant, name, pin },
    })
    expect(done.status).toBe(200)
    return { token: done.token ?? '', account: done.body }
  }
  return { ...built, call, sender, lastCode, register }
}

const KID = {
  name: 'Nadia',
  dateOfBirth: '2017-05-14',
  gender: 'female',
  isKid: true,
  medicalNotes: 'Asma ringan',
  emergencyName: 'Pak Andi',
  emergencyPhone: '0813 1111 2222',
}
const SELF = { ...KID, name: 'Ibu Sari', dateOfBirth: '1988-01-02', isKid: false, medicalNotes: '' }

describe('MEM-1: the full registration flow', () => {
  test('phone → code → name and PIN → Members, all pending with member numbers', async () => {
    const s = await setup()

    expect(
      await s.call('POST', '/auth/register/request', { body: { phone: PHONE } }),
    ).toMatchObject({
      status: 200,
      body: { expiresInSeconds: 300 },
    })
    expect(s.sender.sent[0]?.phone).toBe('+6281255550001')
    expect(s.sender.sent[0]?.text).toStartWith('Kode verifikasi')

    const verified = await s.call('POST', '/auth/register/verify', {
      body: { phone: PHONE, code: s.lastCode() },
    })
    const done = await s.call('POST', '/auth/register/complete', {
      body: { grant: verified.body.grant, name: '  Ibu Sari ', pin: '2468' },
    })
    expect(done.status).toBe(200)
    expect(done.body).toMatchObject({
      name: 'Ibu Sari',
      phone: '+6281255550001',
      roles: ['holder'],
    })
    const token = done.token ?? ''
    expect(token.length).toBeGreaterThanOrEqual(43)

    // Signed in, and the PIN works for a later login.
    expect((await s.call('GET', '/auth/me', { token })).body.name).toBe('Ibu Sari')
    expect(
      (await s.call('POST', '/auth/login', { body: { phone: PHONE, pin: '2468' } })).status,
    ).toBe(200)

    const kid = await s.call('POST', '/members', { token, body: KID })
    const self = await s.call('POST', '/members', { token, body: SELF })
    expect(kid).toMatchObject({
      status: 200,
      body: {
        memberNo: 'GSA-0001',
        name: 'Nadia',
        isKid: true,
        status: 'pending',
        emergencyPhone: '+6281311112222',
        medicalNotes: 'Asma ringan',
      },
    })
    expect(self.body).toMatchObject({ memberNo: 'GSA-0002', isKid: false, status: 'pending' })

    const list = await s.call('GET', '/members', { token })
    expect(list.body.items.map((m: { memberNo: string }) => m.memberNo)).toEqual([
      'GSA-0001',
      'GSA-0002',
    ])
  })

  test('a number that already has an Account is sent to login, and gets no code', async () => {
    const s = await setup()
    await s.identity.createAccount({ phone: '+6281255550001', name: 'Ibu Sari', roles: ['coach'] })

    const res = await s.call('POST', '/auth/register/request', { body: { phone: PHONE } })

    expect(res).toMatchObject({ status: 409, body: { code: 'phone_taken' } })
    expect(s.sender.sent).toEqual([])
  })

  test('an Account created for the number while the user typed their PIN wins', async () => {
    const s = await setup()
    await s.call('POST', '/auth/register/request', { body: { phone: PHONE } })
    const { body } = await s.call('POST', '/auth/register/verify', {
      body: { phone: PHONE, code: s.lastCode() },
    })
    await s.identity.createAccount({ phone: PHONE, name: 'Made by staff', roles: ['holder'] })

    const res = await s.call('POST', '/auth/register/complete', {
      body: { grant: body.grant, name: 'Ibu Sari', pin: '2468' },
    })
    expect(res).toMatchObject({ status: 409, body: { code: 'phone_taken' } })
    expect(res.token).toBeUndefined()
  })

  test('a wrong code, a bad PIN and a used grant are refused; a bad PIN keeps the grant', async () => {
    const s = await setup()
    await s.call('POST', '/auth/register/request', { body: { phone: PHONE } })
    const code = s.lastCode()
    const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0')
    expect(
      await s.call('POST', '/auth/register/verify', { body: { phone: PHONE, code: wrong } }),
    ).toMatchObject({ status: 422, body: { code: 'invalid_code' } })

    const { body } = await s.call('POST', '/auth/register/verify', { body: { phone: PHONE, code } })
    const complete = (pin: string, name = 'Ibu Sari') =>
      s.call('POST', '/auth/register/complete', { body: { grant: body.grant, name, pin } })

    expect(await complete('2468', '   ')).toMatchObject({ status: 422 })
    expect((await complete('2468')).status).toBe(200)
    expect(await complete('2468')).toMatchObject({ status: 422, body: { code: 'grant_expired' } })
  })

  test('an invalid PIN is refused before the grant is spent (callers other than the route)', async () => {
    const s = await setup()
    const registration = createRegistration(s.identity, s.otp)
    await registration.request(PHONE)
    const { grant } = await registration.verify(PHONE, s.lastCode())
    await expect(
      registration.complete({ grant, name: 'Ibu Sari', pin: '12345' }),
    ).rejects.toMatchObject({
      code: 'invalid_pin',
    })
    expect(
      (await registration.complete({ grant, name: 'Ibu Sari', pin: '2468' })).account.name,
    ).toBe('Ibu Sari')
  })

  test('a forgot-PIN grant cannot create an Account', async () => {
    const s = await setup()
    await s.otp.issue({ phone: PHONE, purpose: 'reset_pin', deliver: true })
    const { grant } = await s.otp.verify({ phone: PHONE, purpose: 'reset_pin', code: s.lastCode() })
    expect(
      await s.call('POST', '/auth/register/complete', { body: { grant, name: 'X', pin: '2468' } }),
    ).toMatchObject({ status: 422, body: { code: 'grant_expired' } })
  })

  test('codes for registration count towards the 3-an-hour limit', async () => {
    const s = await setup()
    for (let i = 0; i < 3; i++)
      expect(
        (await s.call('POST', '/auth/register/request', { body: { phone: PHONE } })).status,
      ).toBe(200)
    expect(
      await s.call('POST', '/auth/register/request', { body: { phone: PHONE } }),
    ).toMatchObject({
      status: 429,
      body: { code: 'too_many_codes' },
    })
  })
})

describe('adding Members (MEM-2, MEM-3)', () => {
  test('one self Member per Account; any number of kids', async () => {
    const s = await setup()
    const { token } = await s.register()
    expect((await s.call('POST', '/members', { token, body: SELF })).status).toBe(200)
    expect(await s.call('POST', '/members', { token, body: SELF })).toMatchObject({
      status: 409,
      body: { code: 'self_exists' },
    })
    for (const name of ['Nadia', 'Raka', 'Dewi'])
      expect((await s.call('POST', '/members', { token, body: { ...KID, name } })).status).toBe(200)
  })

  test('member numbers run across Accounts', async () => {
    const s = await setup()
    const a = await s.register('0812 5555 0001')
    const b = await s.register('0812 5555 0002')
    await s.call('POST', '/members', { token: a.token, body: KID })
    expect((await s.call('POST', '/members', { token: b.token, body: KID })).body.memberNo).toBe(
      'GSA-0002',
    )
    await s.call('POST', '/members', { token: a.token, body: { ...KID, name: 'Raka' } })
    expect(
      (await s.call('GET', '/members', { token: a.token })).body.items.map(
        (m: { memberNo: string }) => m.memberNo,
      ),
    ).toEqual(['GSA-0001', 'GSA-0003'])
  })

  test('a holder sees only their own Members (MEM-5)', async () => {
    const s = await setup()
    const a = await s.register('0812 5555 0001')
    const b = await s.register('0812 5555 0002')
    await s.call('POST', '/members', { token: a.token, body: KID })
    expect((await s.call('GET', '/members', { token: b.token })).body.items).toEqual([])
  })

  test.each([
    ['dateOfBirth', '2015-02-29', '/dateOfBirth'],
    ['dateOfBirth', '2026-03-05', '/dateOfBirth'],
    ['dateOfBirth', '1899-12-31', '/dateOfBirth'],
    ['emergencyPhone', 'abc', '/emergencyPhone'],
    ['name', '   ', '/name'],
    ['emergencyName', '  ', '/emergencyName'],
  ])('%s %p is refused', async (field, value, path) => {
    const s = await setup()
    const { token } = await s.register()
    const res = await s.call('POST', '/members', { token, body: { ...KID, [field]: value } })
    expect(res.status).toBe(422)
    expect(res.body.details?.[0]?.path ?? res.body.details).toBe(path)
  })

  test('a birthday today, in the club timezone, is accepted', async () => {
    const s = await setup()
    const { token } = await s.register()
    // 4 March in Jakarta, while it is still 3 March in UTC.
    const res = await s.call('POST', '/members', {
      token,
      body: { ...KID, dateOfBirth: '2026-03-04' },
    })
    expect(res.status).toBe(200)
  })

  test('signed out → 401; a coach without the holder role → 403', async () => {
    const s = await setup()
    expect((await s.call('GET', '/members')).status).toBe(401)
    expect((await s.call('POST', '/members', { body: KID })).status).toBe(401)

    await s.identity.createAccount({
      phone: '0812 7777 0000',
      name: 'Coach',
      roles: ['coach'],
      pin: '1111',
    })
    const coach = await s.call('POST', '/auth/login', {
      body: { phone: '0812 7777 0000', pin: '1111' },
    })
    expect((await s.call('POST', '/members', { token: coach.token, body: KID })).status).toBe(403)
    expect(h.sqlite.query('select count(*) as n from members').get()).toEqual({ n: 0 })
  })

  test('the audit row names the Member, not its medical notes', async () => {
    const s = await setup()
    const { token } = await s.register()
    const member = (await s.call('POST', '/members', { token, body: KID })).body
    const entry = s.audit.recent().find((e) => e.action === 'members.addOwn')
    expect(entry).toMatchObject({ entityType: 'member', entityId: member.id, status: 'ok' })
    expect(entry?.summary).toMatchObject({
      after: { memberNo: 'GSA-0001', name: 'Nadia', isKid: true },
    })
    expect(JSON.stringify(entry)).not.toContain('Asma')
  })
})
