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

/**
 * MCP-2: an admin's personal API token for AI assistants (ADR 0009). Only the
 * SHA-256 of the token is stored; `prefix` (its first characters) lets the
 * owner tell tokens apart. A revoked token stays, so the audit log can still
 * name it.
 */
export const apiTokens = sqliteTable(
  'api_tokens',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    prefix: text('prefix').notNull(),
    createdAt: text('created_at').notNull(),
    lastUsedAt: text('last_used_at'),
    /** Null: never expires. */
    expiresAt: text('expires_at'),
    revokedAt: text('revoked_at'),
  },
  (table) => [index('api_tokens_account_idx').on(table.accountId)],
)

export const OTP_PURPOSES = ['register', 'reset_pin', 'set_pin', 'change_phone'] as const
export type OtpPurpose = (typeof OTP_PURPOSES)[number]

/**
 * One OTP challenge (IDN-4), from the code being sent to the grant it buys
 * being used. The code and the grant token are stored only as hashes.
 */
export const otpCodes = sqliteTable(
  'otp_codes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** E.164. */
    phone: text('phone').notNull(),
    purpose: text('purpose', { enum: OTP_PURPOSES }).notNull(),
    /** argon2id of the 6-digit code. */
    codeHash: text('code_hash').notNull(),
    /** Verify attempts so far, counted before the code is checked. */
    attempts: integer('attempts').notNull().default(0),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    /** Set when the code was entered correctly; the code cannot be used again. */
    verifiedAt: text('verified_at'),
    /** SHA-256 of the token handed out on verify, which pays for the next step (set the PIN). */
    grantHash: text('grant_hash').unique(),
    grantExpiresAt: text('grant_expires_at'),
    /** Set when the grant was used. */
    consumedAt: text('consumed_at'),
  },
  (table) => [index('otp_codes_phone_idx').on(table.phone, table.createdAt)],
)
