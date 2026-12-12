import { ROLES } from '@gsa/shared'
import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/**
 * A login identity (ADR 0002, IDN-1). Separate from Members: one Account owns
 * 0..n Members, and the same phone may be a holder, a coach and an admin.
 */
export const accounts = sqliteTable('accounts', {
  id: text('id').primaryKey(),
  /** E.164, unique: the login identity. */
  phone: text('phone').notNull().unique(),
  name: text('name').notNull(),
  /** argon2id. Null until the user sets a PIN (admin-created Accounts get a set-PIN invite). */
  pinHash: text('pin_hash'),
  /** Consecutive failed logins since the last success or lock (IDN-3). */
  failedLogins: integer('failed_logins').notNull().default(0),
  lockedUntil: text('locked_until'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const accountRoles = sqliteTable(
  'account_roles',
  {
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ROLES }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.role] })],
)

/** Signed-in browsers (IDN-2). Only the SHA-256 of the cookie token is stored. */
export const sessions = sqliteTable(
  'sessions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    tokenHash: text('token_hash').notNull().unique(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').notNull(),
    lastUsedAt: text('last_used_at').notNull(),
    /** 30 days after the last use; moved forward as the session is used. */
    expiresAt: text('expires_at').notNull(),
  },
  (table) => [
    index('sessions_account_idx').on(table.accountId),
    index('sessions_expires_idx').on(table.expiresAt),
  ],
)
