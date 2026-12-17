import { and, desc, eq, isNull } from 'drizzle-orm'
import { type Actor, isAdmin } from '../../platform/authz'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { AppError } from '../../platform/errors'
import { apiTokens } from './schema'
import { newToken, sha256 } from './service'

/** Tokens start with this, so one pasted somewhere by mistake is easy to recognise. */
export const TOKEN_PREFIX = 'gsa_'
/** How much of a token the list shows: `gsa_` and four more characters. */
const SHOWN = TOKEN_PREFIX.length + 4
export const MAX_TOKEN_DAYS = 365
const DAY_MS = 86_400_000

export type ApiTokenView = {
  id: number
  name: string
  prefix: string
  createdAt: string
  lastUsedAt: string | null
  expiresAt: string | null
  expired: boolean
}

/**
 * MCP-2: personal API tokens. A token is shown once, stored as its SHA-256,
 * and acts as its Account with the roles that Account has at the time of the
 * call, so taking a role away takes it from the token too. MCP is for admins
 * (ADR 0009): once the Account is neither owner nor staff, its tokens stop.
 */
export function createApiTokens({
  db,
  clock,
  rolesOf,
}: {
  db: Db
  clock: Clock
  rolesOf: (accountId: string) => Actor['roles']
}) {
  const now = () => clock.now().toISOString()
  const view = (row: typeof apiTokens.$inferSelect): ApiTokenView => ({
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    expiresAt: row.expiresAt,
    expired: row.expiresAt !== null && row.expiresAt <= now(),
  })

  return {
    /** Live and expired tokens of the Account, newest first; revoked ones are gone from the list. */
    list(accountId: string): ApiTokenView[] {
      return db
        .select()
        .from(apiTokens)
        .where(and(eq(apiTokens.accountId, accountId), isNull(apiTokens.revokedAt)))
        .orderBy(desc(apiTokens.createdAt), desc(apiTokens.id))
        .all()
        .map(view)
    },

    /** Returns the token itself: the only time anyone sees it. */
    create(accountId: string, input: { name: string; expiresInDays?: number }) {
      const name = input.name.trim()
      if (name.length === 0 || name.length > 60)
        throw new AppError(422, 'validation_failed', 'Give the token a name', [
          { path: '/name', message: 'Between 1 and 60 characters' },
        ])
      const days = input.expiresInDays
      if (days !== undefined && (!Number.isInteger(days) || days < 1 || days > MAX_TOKEN_DAYS))
        throw new AppError(422, 'validation_failed', 'Not a valid expiry', [
          { path: '/expiresInDays', message: `Between 1 and ${MAX_TOKEN_DAYS} days` },
        ])
      const token = `${TOKEN_PREFIX}${newToken()}`
      const created = clock.now()
      const row = db
        .insert(apiTokens)
        .values({
          accountId,
          name,
          tokenHash: sha256(token),
          prefix: token.slice(0, SHOWN),
          createdAt: created.toISOString(),
          expiresAt:
            days === undefined ? null : new Date(created.getTime() + days * DAY_MS).toISOString(),
        })
        .returning()
        .get()
      return { token, item: view(row) }
    },

    /** Only the Account's own token: anyone else's is not found. */
    revoke(accountId: string, id: number) {
      const row = db
        .update(apiTokens)
        .set({ revokedAt: now() })
        .where(
          and(
            eq(apiTokens.id, id),
            eq(apiTokens.accountId, accountId),
            isNull(apiTokens.revokedAt),
          ),
        )
        .returning()
        .get()
      if (!row) throw new AppError(404, 'not_found', 'Token not found')
      return view(row)
    },

    /** The Bearer token of an MCP call: who it acts as, or null when unknown, revoked, expired, or no longer an admin's. */
    authenticate(token: string): { actor: Actor; tokenId: number } | null {
      if (!token.startsWith(TOKEN_PREFIX)) return null
      const row = db
        .select()
        .from(apiTokens)
        .where(eq(apiTokens.tokenHash, sha256(token)))
        .get()
      if (!row || row.revokedAt !== null) return null
      const at = now()
      if (row.expiresAt !== null && row.expiresAt <= at) return null
      const roles = rolesOf(row.accountId)
      if (!isAdmin(roles)) return null
      db.update(apiTokens).set({ lastUsedAt: at }).where(eq(apiTokens.id, row.id)).run()
      return { actor: { accountId: row.accountId, roles }, tokenId: row.id }
    },
  }
}

export type ApiTokens = ReturnType<typeof createApiTokens>
