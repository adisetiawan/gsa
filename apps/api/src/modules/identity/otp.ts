import { normalizePhone } from '@gsa/shared'
import { and, desc, eq, gt, isNull, lt, sql } from 'drizzle-orm'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { AppError } from '../../platform/errors'
import type { MessagingService } from '../messaging/service'
import { otpCodes } from './schema'
import type { IdentityService } from './service'

/** IDN-4. */
export const OTP_TTL_MS = 5 * 60_000
export const OTP_MAX_ATTEMPTS = 5
export const OTP_MAX_PER_HOUR = 3
/** How long the token from a verified code can be used for the next step (setting the PIN). */
export const GRANT_TTL_MS = 10 * 60_000
/** A set-PIN invite code lives longer: the invitee may read WhatsApp hours later (IDN-6). */
export const INVITE_TTL_MS = 72 * 3600_000
/** Rows are kept a few days: past the longest code, the hourly limit and support questions. */
export const OTP_RETENTION_MS = 4 * 24 * 3600_000

/** Purposes sent as a plain 5-minute code. `set_pin` goes out as an invite (`invite`). */
const TEMPLATE = {
  register: 'otp.register',
  reset_pin: 'otp.resetPin',
  change_phone: 'otp.register',
} as const
export type CodePurpose = keyof typeof TEMPLATE
export type VerifyPurpose = CodePurpose | 'set_pin'

const sha256 = (value: string) => new Bun.CryptoHasher('sha256').update(value).digest('hex')

/** 6 digits, uniformly random (rejection sampling avoids modulo bias). */
function newCode() {
  const limit = 4_294_000_000 // largest multiple of 1e6 below 2^32
  for (;;) {
    const n = crypto.getRandomValues(new Uint32Array(1))[0] ?? limit
    if (n < limit) return String(n % 1_000_000).padStart(6, '0')
  }
}

const newGrant = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')

const codeExpired = () =>
  new AppError(422, 'code_expired', 'This code has expired. Ask for a new one.')

export type OtpOptions = {
  db: Db
  clock: Clock
  messaging: MessagingService
  clubName: () => string
  argon2?: { memoryCost?: number; timeCost?: number }
}

/**
 * One-time codes sent by WhatsApp (IDN-4). A code is checked at most 5 times
 * and lives 5 minutes; only the newest code for a phone and purpose counts.
 * A correct code is exchanged for a short-lived grant token, which the next
 * step (set a PIN, register) spends exactly once.
 */
export function createOtpService({ db, clock, messaging, clubName, argon2 = {} }: OtpOptions) {
  const hashOptions = { algorithm: 'argon2id' as const, ...argon2 }
  const iso = (ms = 0) => new Date(clock.now().getTime() + ms).toISOString()

  function requirePhone(input: string) {
    const phone = normalizePhone(input)
    if (!phone) {
      throw new AppError(422, 'invalid_phone', 'Not a valid phone number', [
        { path: '/phone', message: 'Not a valid phone number' },
      ])
    }
    return phone
  }

  /** Records a new code, within the phone's hourly limit. Returns the code to send. */
  async function record(phoneInput: string, purpose: VerifyPurpose, ttlMs: number) {
    const phone = requirePhone(phoneInput)
    const code = newCode()
    const codeHash = await Bun.password.hash(code, hashOptions)

    const now = iso()
    const recorded = db.transaction((tx) => {
      const recent = tx
        .select({ count: sql<number>`count(*)` })
        .from(otpCodes)
        .where(and(eq(otpCodes.phone, phone), gt(otpCodes.createdAt, iso(-3600_000))))
        .get()
      if ((recent?.count ?? 0) >= OTP_MAX_PER_HOUR) return false
      tx.insert(otpCodes)
        .values({ phone, purpose, codeHash, createdAt: now, expiresAt: iso(ttlMs) })
        .run()
      return true
    })
    if (!recorded) {
      throw new AppError(429, 'too_many_codes', 'Too many codes requested. Try again in an hour.')
    }
    return { phone, code }
  }

  return {
    /**
     * Creates a code and, if `deliver`, sends it. With `deliver: false` the
     * code is recorded but never sent, so a caller can answer the same way
     * whether or not the phone has an Account. Every request counts towards
     * the phone's hourly limit.
     */
    async issue(input: { phone: string; purpose: CodePurpose; deliver: boolean }) {
      const { phone, code } = await record(input.phone, input.purpose, OTP_TTL_MS)
      if (input.deliver) {
        const result = await messaging.sendNow({
          type: TEMPLATE[input.purpose],
          to: phone,
          vars: { club: clubName(), code, minutes: OTP_TTL_MS / 60_000 },
        })
        if (result.status !== 'sent') {
          throw new AppError(502, 'code_not_sent', 'The code could not be sent. Try again later.')
        }
      }
      return { phone, expiresInSeconds: OTP_TTL_MS / 1000 }
    },

    /**
     * IDN-6: a set-PIN invite, valid 72 hours, with a link to the invite page.
     * A failed send does not throw: the caller decides what to do, and only
     * the owner's PIN reset may show the returned code on screen.
     */
    async invite(input: { phone: string; name: string; link: string }) {
      const { phone, code } = await record(input.phone, 'set_pin', INVITE_TTL_MS)
      const result = await messaging.sendNow({
        type: 'invite.setPin',
        to: phone,
        vars: { name: input.name, club: clubName(), link: input.link, code },
      })
      return { phone, sent: result.status === 'sent', code, expiresInSeconds: INVITE_TTL_MS / 1000 }
    },

    /**
     * Checks a code. Each check is counted before the code is compared, so
     * parallel guesses cannot exceed 5. Returns the grant token for the next step.
     */
    async verify(input: { phone: string; purpose: VerifyPurpose; code: string }) {
      const phone = normalizePhone(input.phone)
      if (!phone) throw codeExpired()
      const latest = db
        .select({ id: otpCodes.id, codeHash: otpCodes.codeHash })
        .from(otpCodes)
        .where(and(eq(otpCodes.phone, phone), eq(otpCodes.purpose, input.purpose)))
        .orderBy(desc(otpCodes.id))
        .limit(1)
        .get()
      if (!latest) throw codeExpired()

      const live = (id: number) =>
        and(eq(otpCodes.id, id), isNull(otpCodes.verifiedAt), gt(otpCodes.expiresAt, iso()))
      const counted = db
        .update(otpCodes)
        .set({ attempts: sql`${otpCodes.attempts} + 1` })
        .where(and(live(latest.id), lt(otpCodes.attempts, OTP_MAX_ATTEMPTS)))
        .returning({ id: otpCodes.id })
        .get()
      if (!counted) throw codeExpired()

      if (!(await Bun.password.verify(input.code, latest.codeHash))) {
        throw new AppError(422, 'invalid_code', 'Wrong code', [
          { path: '/code', message: 'Wrong code' },
        ])
      }

      const grant = newGrant()
      const won = db
        .update(otpCodes)
        .set({ verifiedAt: iso(), grantHash: sha256(grant), grantExpiresAt: iso(GRANT_TTL_MS) })
        .where(live(latest.id))
        .returning({ id: otpCodes.id })
        .get()
      // A parallel request with the same correct code got there first.
      if (!won) throw codeExpired()
      return { grant }
    },

    /** Spends a grant once. Returns the verified phone number. */
    consume(input: { grant: string; purpose: VerifyPurpose }) {
      const row = input.grant
        ? db
            .update(otpCodes)
            .set({ consumedAt: iso() })
            .where(
              and(
                eq(otpCodes.grantHash, sha256(input.grant)),
                eq(otpCodes.purpose, input.purpose),
                isNull(otpCodes.consumedAt),
                gt(otpCodes.grantExpiresAt, iso()),
              ),
            )
            .returning({ phone: otpCodes.phone })
            .get()
        : undefined
      if (!row) {
        throw new AppError(422, 'grant_expired', 'This step has expired. Start again.')
      }
      return row.phone
    },

    /** Daily cleanup. */
    purge() {
      return db
        .delete(otpCodes)
        .where(lt(otpCodes.createdAt, iso(-OTP_RETENTION_MS)))
        .returning({ id: otpCodes.id })
        .all().length
    },
  }
}

export type OtpService = ReturnType<typeof createOtpService>

/** Purposes whose grant pays for setting a PIN. */
export type PinPurpose = 'reset_pin' | 'set_pin'

/**
 * Setting a PIN after a code (IDN-5 forgot-PIN, IDN-6 invite): request a code
 * → verify it → set the PIN, which ends every session of the Account and signs
 * this browser in.
 */
export function createPinFlows(identity: IdentityService, otp: OtpService) {
  return {
    /** Forgot-PIN step 1. The same answer whether or not the phone has an Account; only Accounts get a message. */
    async request(phone: string) {
      const account = identity.findByPhone(phone)
      const { expiresInSeconds } = await otp.issue({
        phone,
        purpose: 'reset_pin',
        deliver: account !== null,
      })
      return { expiresInSeconds }
    },

    verify(purpose: PinPurpose, phone: string, code: string) {
      return otp.verify({ phone, purpose, code })
    },

    async setPin(purpose: PinPurpose, grant: string, pin: string) {
      identity.assertPin(pin) // before the grant is spent, so a typo does not cost it
      const account = identity.findByPhone(otp.consume({ grant, purpose }))
      if (!account) throw new AppError(422, 'grant_expired', 'This step has expired. Start again.')
      await identity.setPin(account.id, pin)
      identity.revokeSessions(account.id)
      return { token: identity.signIn(account.id), account }
    },
  }
}

export type PinFlows = ReturnType<typeof createPinFlows>
