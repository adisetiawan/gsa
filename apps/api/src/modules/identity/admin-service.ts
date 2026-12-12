import { ADMIN_ROLES, type Role } from '@gsa/shared'
import { asc, eq, like, or, sql } from 'drizzle-orm'
import type { Actor, Authz } from '../../platform/authz'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { AppError } from '../../platform/errors'
import type { OtpService } from './otp'
import { accountRoles, accounts } from './schema'
import type { IdentityService } from './service'

export type AccountSummary = {
  id: string
  name: string
  phone: string
  roles: Role[]
  /** False until the user sets a PIN from their invite. */
  hasPin: boolean
  /** Locked after 5 wrong PINs (IDN-3). */
  locked: boolean
  createdAt: string
}

/** What a change touches: the target's roles now, and after the change. */
export type AccountChange = { current: readonly Role[]; next: readonly Role[] }

/** IDN-7 (with Q3, 2026-12-12): staff manage coach and holder Accounts only. */
export const MANAGE_ACCOUNT = 'identity.manageAccount'
const touchesAdmin = (roles: readonly Role[]) => roles.some((r) => ADMIN_ROLES.includes(r))
export const canManageAccount = (actor: Actor, change: AccountChange) =>
  actor.roles.includes('owner') ||
  (actor.roles.includes('staff') && !touchesAdmin(change.current) && !touchesAdmin(change.next))

const forbidden = () =>
  new AppError(403, 'forbidden', 'Only the owner can manage owner and staff Accounts')
const notFound = () => new AppError(404, 'not_found', 'No such Account')

/**
 * Admin account management (IDN-6…8). Admins never see or set a PIN: new
 * Accounts and PIN resets get a WhatsApp invite to set one themselves.
 */
export function createAccountAdmin(deps: {
  db: Db
  clock: Clock
  authz: Authz
  identity: IdentityService
  otp: OtpService
  /** Public address of the app, for the invite link. */
  appUrl: string
}) {
  const { db, clock, authz, identity, otp } = deps
  authz.define<AccountChange>(MANAGE_ACCOUNT, canManageAccount)
  const inviteLink = `${deps.appUrl.replace(/\/+$/, '')}/invite`

  function summary(id: string): AccountSummary | null {
    const row = db.select().from(accounts).where(eq(accounts.id, id)).get()
    if (!row) return null
    return {
      id: row.id,
      name: row.name,
      phone: row.phone,
      roles: identity.me(row.id)?.roles ?? [],
      hasPin: row.pinHash !== null,
      locked: row.lockedUntil !== null && row.lockedUntil > clock.now().toISOString(),
      createdAt: row.createdAt,
    }
  }

  function require(id: string) {
    const found = summary(id)
    if (!found) throw notFound()
    return found
  }

  function authorize(actor: Actor, change: AccountChange) {
    if (!authz.can(actor, MANAGE_ACCOUNT, change)) throw forbidden()
  }

  const ownerCount = () =>
    db
      .select({ n: sql<number>`count(*)` })
      .from(accountRoles)
      .where(eq(accountRoles.role, 'owner'))
      .get()?.n ?? 0

  async function sendInvite(account: { phone: string; name: string }) {
    return otp.invite({ phone: account.phone, name: account.name, link: inviteLink })
  }

  return {
    list(input: { q?: string; role?: Role }): AccountSummary[] {
      const q = input.q?.trim()
      const digits = q?.replace(/\D/g, '')
      const ids = db
        .select({ id: accounts.id })
        .from(accounts)
        .where(
          q
            ? or(
                like(accounts.name, `%${q}%`),
                digits ? like(accounts.phone, `%${digits.replace(/^0/, '')}%`) : undefined,
              )
            : undefined,
        )
        .orderBy(asc(accounts.name))
        .all()
      return ids
        .map((r) => summary(r.id) as AccountSummary)
        .filter((a) => !input.role || a.roles.includes(input.role))
    },

    get: require,

    /** IDN-6: creates the Account and sends the set-PIN invite. A failed send still creates it. */
    async create(actor: Actor, input: { phone: string; name: string; roles: Role[] }) {
      authorize(actor, { current: [], next: input.roles })
      const created = await identity.createAccount(input)
      const invite = await sendInvite(created)
      return { account: require(created.id), invite: { sent: invite.sent } }
    },

    update(actor: Actor, input: { id: string; name?: string; roles?: Role[] }) {
      const before = require(input.id)
      const next = input.roles ?? before.roles
      authorize(actor, { current: before.roles, next })
      if (before.roles.includes('owner') && !next.includes('owner') && ownerCount() <= 1) {
        throw new AppError(409, 'last_owner', 'The club needs at least one owner')
      }
      if (input.name !== undefined) identity.rename(input.id, input.name)
      if (input.roles) identity.setRoles(input.id, input.roles)
      return { before, after: require(input.id) }
    },

    /** For an Account that has not set its PIN yet. */
    async resendInvite(actor: Actor, id: string) {
      const account = require(id)
      authorize(actor, { current: account.roles, next: account.roles })
      if (account.hasPin) {
        throw new AppError(409, 'has_pin', 'This Account already has a PIN. Reset it instead.')
      }
      const invite = await sendInvite(account)
      return { sent: invite.sent }
    },

    /**
     * IDN-7, owner only (the operation's role): clears the PIN, ends every
     * session and sends a fresh invite. Only when WhatsApp fails is the code
     * returned, for the owner to hand over in person (Q2, 2026-12-12).
     */
    async resetPin(actor: Actor, id: string) {
      const account = require(id)
      authorize(actor, { current: account.roles, next: account.roles })
      identity.clearPin(id)
      identity.revokeSessions(id)
      const invite = await sendInvite(account)
      return invite.sent
        ? { sent: true, code: null }
        : { sent: false, code: invite.code, expiresInSeconds: invite.expiresInSeconds }
    },

    /** IDN-8 step 1: a code to the new number. */
    async requestPhoneChange(actor: Actor, input: { id: string; phone: string }) {
      const account = require(input.id)
      authorize(actor, { current: account.roles, next: account.roles })
      const other = identity.findByPhone(input.phone)
      if (other && other.id === account.id) {
        throw new AppError(422, 'same_phone', 'This is already the Account’s number')
      }
      if (other) throw new AppError(409, 'phone_taken', 'An Account with this phone number exists')
      const { expiresInSeconds } = await otp.issue({
        phone: input.phone,
        purpose: 'change_phone',
        deliver: true,
      })
      return { expiresInSeconds }
    },

    /** IDN-8 step 2: the code from the new number moves the login there and ends every session. */
    async changePhone(actor: Actor, input: { id: string; phone: string; code: string }) {
      const before = require(input.id)
      authorize(actor, { current: before.roles, next: before.roles })
      // A correct code is marked used; its grant is not needed for this one-step change.
      await otp.verify({ phone: input.phone, purpose: 'change_phone', code: input.code })
      identity.changePhone(input.id, input.phone)
      identity.revokeSessions(input.id)
      return { before, after: require(input.id) }
    },
  }
}

export type AccountAdmin = ReturnType<typeof createAccountAdmin>
