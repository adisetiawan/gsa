import { normalizePhone, type Role } from '@gsa/shared'
import { and, eq, gt, isNull, lte, or, sql } from 'drizzle-orm'
import type { Actor } from '../../platform/authz'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { AppError } from '../../platform/errors'
import { accountRoles, accounts, sessions } from './schema'

/** IDN-2: a session lives 30 days after its last use. */
export const SESSION_TTL_MS = 30 * 24 * 3600_000
/** Sliding expiry is written at most this often, not on every request. */
export const SESSION_REFRESH_MS = 3600_000
/** IDN-3 (ADR 0002: must not be relaxed). */
export const MAX_FAILED_LOGINS = 5
export const LOCK_MS = 15 * 60_000
/** Per-IP limit: failed logins across all Accounts within the window. */
export const IP_MAX_FAILURES = 20
export const IP_WINDOW_MS = 15 * 60_000

export const PIN_PATTERN = /^\d{4}$/

export type Me = { id: string; name: string; phone: string; roles: Role[] }

export type IdentityOptions = {
  db: Db
  clock: Clock
  /** argon2id cost. Production uses Bun's defaults; tests lower them for speed. */
  argon2?: { memoryCost?: number; timeCost?: number }
}

export const sha256 = (value: string) => new Bun.CryptoHasher('sha256').update(value).digest('hex')

export function newToken() {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
}

/** The same answer for an unknown phone, a wrong PIN, no PIN yet, and a locked Account (IDN-3). */
const invalidCredentials = () =>
  new AppError(401, 'invalid_credentials', 'Wrong phone number or PIN')

export function createIdentityService({ db, clock, argon2 = {} }: IdentityOptions) {
  const hashOptions = { algorithm: 'argon2id' as const, ...argon2 }
  const iso = (ms = 0) => new Date(clock.now().getTime() + ms).toISOString()

  /** A real hash to verify against when there is nothing to check, so timing does not leak. */
  let dummyHash: Promise<string> | undefined
  const burnVerify = async (pin: string) => {
    dummyHash ??= Bun.password.hash('0000', hashOptions)
    await Bun.password.verify(pin, await dummyHash)
  }

  const ipFailures = new Map<string, { count: number; since: number }>()
  function ipBlocked(ip: string) {
    const entry = ipFailures.get(ip)
    if (!entry) return false
    if (clock.now().getTime() - entry.since >= IP_WINDOW_MS) {
      ipFailures.delete(ip)
      return false
    }
    return entry.count >= IP_MAX_FAILURES
  }
  function ipFailed(ip: string) {
    const now = clock.now().getTime()
    const entry = ipFailures.get(ip)
    if (!entry || now - entry.since >= IP_WINDOW_MS) ipFailures.set(ip, { count: 1, since: now })
    else entry.count++
    // Keep the map from growing without bound under a spray of addresses.
    if (ipFailures.size > 10_000) {
      for (const [key, e] of ipFailures) if (now - e.since >= IP_WINDOW_MS) ipFailures.delete(key)
    }
  }

  function rolesOf(accountId: string): Role[] {
    return db
      .select({ role: accountRoles.role })
      .from(accountRoles)
      .where(eq(accountRoles.accountId, accountId))
      .all()
      .map((r) => r.role)
      .sort()
  }

  function me(accountId: string): Me | null {
    const row = db
      .select({ id: accounts.id, name: accounts.name, phone: accounts.phone })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .get()
    return row ? { ...row, roles: rolesOf(row.id) } : null
  }

  function requirePhone(input: string) {
    const phone = normalizePhone(input)
    if (!phone) {
      throw new AppError(422, 'invalid_phone', 'Not a valid phone number', [
        { path: '/phone', message: 'Not a valid phone number' },
      ])
    }
    return phone
  }

  function assertPin(pin: string) {
    if (!PIN_PATTERN.test(pin)) {
      throw new AppError(422, 'invalid_pin', 'The PIN must be 4 digits', [
        { path: '/pin', message: 'The PIN must be 4 digits' },
      ])
    }
  }

  async function hashPin(pin: string) {
    assertPin(pin)
    return Bun.password.hash(pin, hashOptions)
  }

  /**
   * Counts a login attempt before the PIN is checked, in one statement, so
   * parallel requests cannot try more than 5 PINs per lock window. Returns
   * the attempt number, or null if the Account is locked.
   */
  function reserveAttempt(accountId: string): number | null {
    const now = iso()
    const row = db
      .update(accounts)
      .set({ failedLogins: sql`${accounts.failedLogins} + 1` })
      .where(
        and(
          eq(accounts.id, accountId),
          or(isNull(accounts.lockedUntil), lte(accounts.lockedUntil, now)),
        ),
      )
      .returning({ attempt: accounts.failedLogins })
      .get()
    return row?.attempt ?? null
  }

  function lock(accountId: string) {
    db.update(accounts)
      .set({ failedLogins: 0, lockedUntil: iso(LOCK_MS), updatedAt: iso() })
      .where(eq(accounts.id, accountId))
      .run()
  }

  function startSession(accountId: string) {
    const token = newToken()
    const now = iso()
    db.insert(sessions)
      .values({
        tokenHash: sha256(token),
        accountId,
        createdAt: now,
        lastUsedAt: now,
        expiresAt: iso(SESSION_TTL_MS),
      })
      .run()
    return token
  }

  return {
    me,
    assertPin,
    /** An Account's roles as they are now (API tokens act with these, MCP-2). */
    rolesOf,

    /** Opens a session for an Account whose identity was proven another way (an OTP). */
    signIn: startSession,

    /** Bootstrap (create-owner) and, later, admin account management (T13). */
    async createAccount(input: { phone: string; name: string; roles: Role[]; pin?: string }) {
      const phone = requirePhone(input.phone)
      const pinHash = input.pin === undefined ? null : await hashPin(input.pin)
      const id = Bun.randomUUIDv7()
      const now = iso()
      db.transaction((tx) => {
        const taken = tx
          .select({ id: accounts.id })
          .from(accounts)
          .where(eq(accounts.phone, phone))
          .get()
        if (taken)
          throw new AppError(409, 'phone_taken', 'An Account with this phone number exists')
        tx.insert(accounts)
          .values({ id, phone, name: input.name.trim(), pinHash, createdAt: now, updatedAt: now })
          .run()
        for (const role of new Set(input.roles))
          tx.insert(accountRoles).values({ accountId: id, role }).run()
      })
      return me(id) as Me
    },

    findByPhone(input: string) {
      const phone = normalizePhone(input)
      if (!phone) return null
      const row = db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.phone, phone))
        .get()
      return row ? me(row.id) : null
    },

    hasPin(accountId: string) {
      const row = db
        .select({ pinHash: accounts.pinHash })
        .from(accounts)
        .where(eq(accounts.id, accountId))
        .get()
      return Boolean(row?.pinHash)
    },

    addRole(accountId: string, role: Role) {
      db.insert(accountRoles).values({ accountId, role }).onConflictDoNothing().run()
    },

    /** The owner's PIN reset (IDN-7): no PIN until the user sets one from the invite. */
    clearPin(accountId: string) {
      db.update(accounts)
        .set({ pinHash: null, failedLogins: 0, lockedUntil: null, updatedAt: iso() })
        .where(eq(accounts.id, accountId))
        .run()
    },

    rename(accountId: string, name: string) {
      db.update(accounts)
        .set({ name: name.trim(), updatedAt: iso() })
        .where(eq(accounts.id, accountId))
        .run()
    },

    /** Replaces the Account's roles. */
    setRoles(accountId: string, roles: readonly Role[]) {
      db.transaction((tx) => {
        tx.delete(accountRoles).where(eq(accountRoles.accountId, accountId)).run()
        for (const role of new Set(roles)) tx.insert(accountRoles).values({ accountId, role }).run()
      })
    },

    /** IDN-8. The caller has verified a code sent to the new number. */
    changePhone(accountId: string, input: string) {
      const phone = requirePhone(input)
      db.transaction((tx) => {
        const taken = tx
          .select({ id: accounts.id })
          .from(accounts)
          .where(eq(accounts.phone, phone))
          .get()
        if (taken && taken.id !== accountId)
          throw new AppError(409, 'phone_taken', 'An Account with this phone number exists')
        tx.update(accounts).set({ phone, updatedAt: iso() }).where(eq(accounts.id, accountId)).run()
      })
    },

    /** Sets a new PIN and clears any lockout. Callers that reset a forgotten PIN also revoke sessions. */
    async setPin(accountId: string, pin: string) {
      const pinHash = await hashPin(pin)
      db.update(accounts)
        .set({ pinHash, failedLogins: 0, lockedUntil: null, updatedAt: iso() })
        .where(eq(accounts.id, accountId))
        .run()
    },

    /**
     * IDN-2/IDN-3. Every failure is the same 401, whatever the reason. An IP
     * with too many recent failures gets 429 before anything is checked.
     */
    async login(input: { phone: string; pin: string; ip: string }) {
      if (ipBlocked(input.ip)) {
        throw new AppError(429, 'too_many_attempts', 'Too many attempts. Try again later.')
      }
      const fail = async () => {
        ipFailed(input.ip)
        return invalidCredentials()
      }

      const phone = normalizePhone(input.phone)
      const account = phone
        ? db
            .select({ id: accounts.id, pinHash: accounts.pinHash })
            .from(accounts)
            .where(eq(accounts.phone, phone))
            .get()
        : undefined
      const attempt = account?.pinHash ? reserveAttempt(account.id) : null

      if (!account?.pinHash || attempt === null || attempt > MAX_FAILED_LOGINS) {
        if (account && attempt !== null && attempt > MAX_FAILED_LOGINS) lock(account.id)
        await burnVerify(input.pin)
        throw await fail()
      }

      if (!(await Bun.password.verify(input.pin, account.pinHash))) {
        if (attempt >= MAX_FAILED_LOGINS) lock(account.id)
        throw await fail()
      }

      db.update(accounts)
        .set({ failedLogins: 0, lockedUntil: null })
        .where(eq(accounts.id, account.id))
        .run()
      return { token: startSession(account.id), account: me(account.id) as Me }
    },

    /**
     * Resolves a cookie token to its Account. Expired sessions are deleted.
     * `refreshed` says the expiry moved forward, so the cookie should be re-sent.
     */
    authenticate(token: string): { actor: Actor; refreshed: boolean } | null {
      if (!token) return null
      const tokenHash = sha256(token)
      const session = db.select().from(sessions).where(eq(sessions.tokenHash, tokenHash)).get()
      if (!session) return null
      const now = clock.now()
      if (session.expiresAt <= now.toISOString()) {
        db.delete(sessions).where(eq(sessions.id, session.id)).run()
        return null
      }
      const refreshed = now.getTime() - Date.parse(session.lastUsedAt) >= SESSION_REFRESH_MS
      if (refreshed) {
        db.update(sessions)
          .set({ lastUsedAt: now.toISOString(), expiresAt: iso(SESSION_TTL_MS) })
          .where(eq(sessions.id, session.id))
          .run()
      }
      return {
        actor: { accountId: session.accountId, roles: rolesOf(session.accountId) },
        refreshed,
      }
    },

    logout(token: string) {
      if (token)
        db.delete(sessions)
          .where(eq(sessions.tokenHash, sha256(token)))
          .run()
    },

    /** Ends every session of the Account (forgot-PIN, IDN-5). */
    revokeSessions(accountId: string) {
      db.delete(sessions).where(eq(sessions.accountId, accountId)).run()
    },

    /** Daily cleanup of sessions nobody will use again. */
    purgeExpiredSessions() {
      return db
        .delete(sessions)
        .where(lte(sessions.expiresAt, iso()))
        .returning({ id: sessions.id })
        .all().length
    },

    /** For tests and the admin UI: sessions still valid for an Account. */
    activeSessionCount(accountId: string) {
      return db
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(eq(sessions.accountId, accountId), gt(sessions.expiresAt, iso())))
        .all().length
    },
  }
}

export type IdentityService = ReturnType<typeof createIdentityService>
