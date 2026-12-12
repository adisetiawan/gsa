import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { AppError } from '../../platform/errors'
import { createTestDb, TEST_ARGON2 } from '../../platform/test-utils'
import { outboundMessages } from '../messaging/schema'
import { FakeSender, SendError } from '../messaging/sender'
import { createMessagingService } from '../messaging/service'
import { MASK } from '../messaging/templates'
import { createOtpService, createPinFlows, OTP_RETENTION_MS } from './otp'
import { otpCodes } from './schema'
import { createIdentityService } from './service'

let h: DbHandle
let clock: FakeClock
let sender: FakeSender
let otp: ReturnType<typeof createOtpService>
let identity: ReturnType<typeof createIdentityService>

beforeEach(() => {
  h = createTestDb()
  clock = new FakeClock('2026-03-04T03:00:00Z')
  sender = new FakeSender()
  const messaging = createMessagingService({ db: h.db, clock, sender })
  otp = createOtpService({
    db: h.db,
    clock,
    messaging,
    clubName: () => 'GSA',
    argon2: TEST_ARGON2,
  })
  identity = createIdentityService({ db: h.db, clock, argon2: TEST_ARGON2 })
})
afterEach(() => h.close())

const PHONE = '+6281234567890'

const failure = async (p: unknown) => {
  try {
    await (typeof p === 'function' ? p() : p)
  } catch (error) {
    if (error instanceof AppError) return { status: error.status as number, code: error.code }
    throw error
  }
  throw new Error('expected a failure')
}
const EXPIRED = { status: 422, code: 'code_expired' }
const WRONG = { status: 422, code: 'invalid_code' }

/** The code in the last WhatsApp message sent. */
const lastCode = () => sender.sent.at(-1)?.text.match(/\b(\d{6})\b/)?.[1] ?? 'none'
const issue = (purpose: 'reset_pin' | 'register' = 'reset_pin', phone = PHONE) =>
  otp.issue({ phone, purpose, deliver: true })
const verify = (code: string, purpose: 'reset_pin' | 'register' = 'reset_pin', phone = PHONE) =>
  otp.verify({ phone, purpose, code })
const wrongOf = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0')

describe('issue', () => {
  test('sends a 6-digit code by WhatsApp; the code is stored only as a hash and masked in the outbox', async () => {
    expect(await issue('reset_pin', '0812 3456 7890')).toEqual({
      phone: PHONE,
      expiresInSeconds: 300,
    })

    expect(sender.sent).toHaveLength(1)
    expect(sender.sent[0]?.phone).toBe(PHONE)
    expect(sender.sent[0]?.text).toContain('mengatur ulang PIN GSA')
    expect(sender.sent[0]?.text).toContain('Berlaku 5 menit')
    const code = lastCode()
    expect(code).toMatch(/^\d{6}$/)

    const row = h.db.select().from(otpCodes).get()
    expect(row?.codeHash).toStartWith('$argon2id$')
    expect(JSON.stringify(h.db.select().from(otpCodes).all())).not.toContain(code)
    const outbox = h.db.select().from(outboundMessages).all()
    expect(outbox[0]?.body).toContain(MASK)
    expect(JSON.stringify(outbox)).not.toContain(code)
  })

  test('the register purpose uses the verification template', async () => {
    await issue('register')
    expect(sender.sent[0]?.text).toStartWith('Kode verifikasi GSA:')
  })

  test('deliver: false records the code but sends nothing', async () => {
    await otp.issue({ phone: PHONE, purpose: 'reset_pin', deliver: false })
    expect(sender.sent).toEqual([])
    expect(h.db.select().from(otpCodes).all()).toHaveLength(1)
    expect(h.db.select().from(outboundMessages).all()).toEqual([])
  })

  test('a phone may request 3 codes an hour, across purposes and whether delivered or not', async () => {
    await issue('reset_pin')
    clock.advance(10 * 60_000)
    await issue('register')
    clock.advance(10 * 60_000)
    await otp.issue({ phone: '0812-3456-7890', purpose: 'reset_pin', deliver: false })

    expect(await failure(issue())).toEqual({ status: 429, code: 'too_many_codes' })
    expect(sender.sent).toHaveLength(2) // the refused request sent nothing
    // Another phone is unaffected.
    await issue('reset_pin', '+6281111111111')

    // An hour after the first request, one slot frees up.
    clock.advance(40 * 60_000 - 1)
    expect(await failure(issue())).toEqual({ status: 429, code: 'too_many_codes' })
    clock.advance(1)
    await issue()
    expect(await failure(issue())).toEqual({ status: 429, code: 'too_many_codes' })
  })

  test('a send that fails is reported as 502', async () => {
    sender.failNext(new SendError('gateway down'))
    expect(await failure(issue())).toEqual({ status: 502, code: 'code_not_sent' })
  })

  test('an invalid phone is refused', async () => {
    expect(await failure(issue('reset_pin', 'abc'))).toEqual({ status: 422, code: 'invalid_phone' })
  })
})

describe('verify', () => {
  test('the right code returns a grant, once', async () => {
    await issue()
    const code = lastCode()

    const { grant } = await verify(code)

    expect(grant.length).toBeGreaterThanOrEqual(43)
    expect(JSON.stringify(h.db.select().from(otpCodes).all())).not.toContain(grant)
    expect(await failure(verify(code))).toEqual(EXPIRED)
  })

  test('a code expires after 5 minutes', async () => {
    await issue()
    const code = lastCode()
    clock.advance(5 * 60_000)
    expect(await failure(verify(code))).toEqual(EXPIRED)
  })

  test('a code is good until just before 5 minutes', async () => {
    await issue()
    clock.advance(5 * 60_000 - 1)
    expect((await verify(lastCode())).grant).toBeString()
  })

  test('5 wrong tries spend the code, even for the right one after', async () => {
    await issue()
    const code = lastCode()
    for (let i = 0; i < 5; i++) expect(await failure(verify(wrongOf(code)))).toEqual(WRONG)
    expect(await failure(verify(code))).toEqual(EXPIRED)
  })

  test('4 wrong tries still leave the right one', async () => {
    await issue()
    const code = lastCode()
    for (let i = 0; i < 4; i++) await failure(verify(wrongOf(code)))
    expect((await verify(code)).grant).toBeString()
  })

  test('parallel guesses cannot get past 5 tries', async () => {
    await issue()
    const code = lastCode()
    const guesses = [
      ...Array.from({ length: 7 }, (_, i) => wrongOf(String(Number(code) + i))),
      code,
    ]

    const results = await Promise.allSettled(guesses.map((g) => verify(g)))

    expect(results.every((r) => r.status === 'rejected')).toBe(true)
    expect(h.db.select().from(otpCodes).get()?.attempts).toBe(5)
  })

  test('parallel requests with the right code get one grant', async () => {
    await issue()
    const code = lastCode()
    const results = await Promise.allSettled([verify(code), verify(code), verify(code)])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  })

  test('only the newest code counts', async () => {
    await issue()
    const first = lastCode()
    await issue()
    const second = lastCode()
    if (first === second) return // one in a million

    expect(await failure(verify(first))).toEqual(WRONG)
    expect((await verify(second)).grant).toBeString()
  })

  test('a code only works for its own purpose and phone', async () => {
    await issue('register')
    const code = lastCode()
    expect(await failure(verify(code, 'reset_pin'))).toEqual(EXPIRED)
    expect(await failure(verify(code, 'register', '+6281111111111'))).toEqual(EXPIRED)
    expect(await failure(verify(code, 'register', 'abc'))).toEqual(EXPIRED)
    expect((await verify(code, 'register')).grant).toBeString()
  })
})

describe('consume', () => {
  test('a grant is spent once, for its purpose, within 10 minutes', async () => {
    await issue()
    const { grant } = await verify(lastCode())

    expect(await failure(() => otp.consume({ grant, purpose: 'register' }))).toEqual({
      status: 422,
      code: 'grant_expired',
    })
    clock.advance(10 * 60_000 - 1)
    expect(otp.consume({ grant, purpose: 'reset_pin' })).toBe(PHONE)
    expect(await failure(() => otp.consume({ grant, purpose: 'reset_pin' }))).toEqual({
      status: 422,
      code: 'grant_expired',
    })
  })

  test('a grant expires after 10 minutes; an empty or unknown one is refused', async () => {
    await issue()
    const { grant } = await verify(lastCode())
    clock.advance(10 * 60_000)
    for (const g of [grant, '', 'nope']) {
      expect(await failure(() => otp.consume({ grant: g, purpose: 'reset_pin' }))).toEqual({
        status: 422,
        code: 'grant_expired',
      })
    }
  })
})

test('purge removes codes past the retention (longer than an invite)', async () => {
  await issue()
  clock.advance(OTP_RETENTION_MS)
  await issue()
  clock.advance(1)
  expect(otp.purge()).toBe(1)
  expect(h.db.select().from(otpCodes).all()).toHaveLength(1)
})

describe('forgot PIN', () => {
  const setup = async () => {
    const me = await identity.createAccount({
      phone: PHONE,
      name: 'Ibu Rina',
      roles: ['holder'],
      pin: '1234',
    })
    return { me, forgot: createPinFlows(identity, otp) }
  }
  const login = (pin: string) => identity.login({ phone: PHONE, pin, ip: '203.0.113.7' })

  test('code → verify → new PIN: old sessions end, the old PIN stops working, a lockout is cleared', async () => {
    const { me, forgot } = await setup()
    const old = (await login('1234')).token
    for (let i = 0; i < 5; i++) await failure(login('0000')) // locked

    expect(await forgot.request('0812 3456 7890')).toEqual({ expiresInSeconds: 300 })
    const { grant } = await forgot.verify('reset_pin', PHONE, lastCode())
    const { token, account } = await forgot.setPin('reset_pin', grant, '4321')

    expect(account).toEqual(me)
    expect(identity.authenticate(old)).toBeNull()
    expect(identity.authenticate(token)?.actor.accountId).toBe(me.id)
    expect(identity.activeSessionCount(me.id)).toBe(1)
    expect((await login('4321')).account.id).toBe(me.id)
    expect(await failure(login('1234'))).toMatchObject({ status: 401 })
  })

  test('an unknown phone gets the same answer and no message', async () => {
    const { forgot } = await setup()
    expect(await forgot.request('+6289999999999')).toEqual({ expiresInSeconds: 300 })
    expect(sender.sent).toEqual([])
    // and is rate-limited the same way
    await forgot.request('+6289999999999')
    await forgot.request('+6289999999999')
    expect(await failure(forgot.request('+6289999999999'))).toEqual({
      status: 429,
      code: 'too_many_codes',
    })
  })

  test('an invalid PIN is refused without spending the grant', async () => {
    const { forgot } = await setup()
    await forgot.request(PHONE)
    const { grant } = await forgot.verify('reset_pin', PHONE, lastCode())

    expect(await failure(forgot.setPin('reset_pin', grant, '12345'))).toEqual({
      status: 422,
      code: 'invalid_pin',
    })
    expect((await forgot.setPin('reset_pin', grant, '4321')).account.phone).toBe(PHONE)
    expect(await failure(forgot.setPin('reset_pin', grant, '5555'))).toEqual({
      status: 422,
      code: 'grant_expired',
    })
  })

  test('a register grant cannot reset a PIN', async () => {
    const { forgot } = await setup()
    await otp.issue({ phone: PHONE, purpose: 'register', deliver: true })
    const { grant } = await otp.verify({ phone: PHONE, purpose: 'register', code: lastCode() })
    expect(await failure(forgot.setPin('reset_pin', grant, '4321'))).toEqual({
      status: 422,
      code: 'grant_expired',
    })
  })
})
