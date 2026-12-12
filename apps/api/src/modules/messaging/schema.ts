import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

/**
 * Outbox (MSG-1, ADR 0008). Every WhatsApp message is a row here before it is
 * sent. Bodies of messages with secrets (OTP codes, invite links) are stored
 * masked; the real text only ever exists in memory while it is sent.
 */
export const outboundMessages = sqliteTable(
  'outbound_messages',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    type: text('type').notNull(),
    toPhone: text('to_phone').notNull(),
    body: text('body').notNull(),
    priority: text('priority', { enum: ['otp', 'normal'] }).notNull(),
    status: text('status', { enum: ['queued', 'sending', 'sent', 'failed'] }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: text('next_attempt_at').notNull(),
    lastError: text('last_error'),
    /** Dedupe: one message per (type, target, occurrence). Null occurrence = never deduped. */
    target: text('target'),
    occurrence: text('occurrence'),
    providerId: text('provider_id'),
    createdAt: text('created_at').notNull(),
    sentAt: text('sent_at'),
  },
  (table) => [
    uniqueIndex('outbound_messages_dedupe_idx').on(table.type, table.target, table.occurrence),
    index('outbound_messages_due_idx').on(table.status, table.nextAttemptAt),
  ],
)
