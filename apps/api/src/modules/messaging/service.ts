import { normalizePhone } from '@gsa/shared'
import { and, count, desc, eq, gte } from 'drizzle-orm'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import type { DbOrTx } from '../../platform/events'
import { outboundMessages } from './schema'
import { SendError, type WhatsAppSender } from './sender'
import { hasSecrets, type MessageType, type MessageVars, type QueueType, render } from './templates'

export type Enqueue<T extends MessageType> = {
  type: T
  /** Phone number in any accepted form; stored as E.164. */
  to: string
  vars: MessageVars<T>
  /**
   * Dedupe (MSG, idempotent jobs): with both set, a second message with the
   * same type, target and occurrence is dropped. E.g. target = account id,
   * occurrence = `session:42`.
   */
  target?: string
  occurrence?: string
}

export class InvalidRecipientError extends Error {
  constructor(phone: string) {
    super(`Not a valid phone number: ${phone}`)
    this.name = 'InvalidRecipientError'
  }
}

export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

/**
 * The only way modules send WhatsApp messages. `enqueue` writes to the outbox
 * for the worker; `sendNow` is the OTP fast lane (MSG-3).
 */
export function createMessagingService({
  db,
  clock,
  sender,
}: {
  db: Db
  clock: Clock
  /** Absent until the gateway is configured; `sendNow` then records a failure. */
  sender?: WhatsAppSender
}) {
  const recipient = (to: string) => {
    const phone = normalizePhone(to)
    if (!phone) throw new InvalidRecipientError(to)
    return phone
  }

  /**
   * Queues a message for the worker. Pass the caller's transaction so the
   * message commits (or rolls back) with the change that caused it.
   */
  function enqueue<T extends QueueType>(input: Enqueue<T>, tx: DbOrTx = db) {
    if (hasSecrets(input.type)) {
      throw new Error(
        `${input.type} carries a secret; send it with sendNow, never through the queue`,
      )
    }
    const { text } = render(input.type, input.vars)
    const now = clock.now().toISOString()
    const row = tx
      .insert(outboundMessages)
      .values({
        type: input.type,
        toPhone: recipient(input.to),
        body: text,
        priority: 'normal',
        status: 'queued',
        nextAttemptAt: now,
        target: input.target ?? null,
        occurrence: input.target && input.occurrence ? input.occurrence : null,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: outboundMessages.id })
      .get()
    return row ? { id: row.id, deduped: false } : { id: null, deduped: true }
  }

  /**
   * Sends at once, skipping the queue and its delay. The stored row has secrets
   * masked, so a failed send is not retried: the user asks for a new code.
   */
  async function sendNow<T extends MessageType>(input: Omit<Enqueue<T>, 'target' | 'occurrence'>) {
    const { text, stored } = render(input.type, input.vars)
    const phone = recipient(input.to)
    const now = clock.now().toISOString()
    const row = db
      .insert(outboundMessages)
      .values({
        type: input.type,
        toPhone: phone,
        body: stored,
        priority: 'otp',
        status: 'sending',
        attempts: 1,
        nextAttemptAt: now,
        createdAt: now,
      })
      .returning({ id: outboundMessages.id })
      .get()

    try {
      if (!sender) throw new SendError('WhatsApp gateway is not configured')
      const result = await sender.sendText(phone, text)
      db.update(outboundMessages)
        .set({ status: 'sent', sentAt: clock.now().toISOString(), providerId: result.id ?? null })
        .where(eq(outboundMessages.id, row.id))
        .run()
      return { id: row.id, status: 'sent' as const }
    } catch (error) {
      db.update(outboundMessages)
        .set({ status: 'failed', lastError: errorMessage(error) })
        .where(eq(outboundMessages.id, row.id))
        .run()
      return { id: row.id, status: 'failed' as const }
    }
  }

  /**
   * DSH-1, ADR 0008: messages that failed for good in the last FAILED_WINDOW_DAYS
   * days, newest first. "Failed" is final, so a window keeps the count meaningful.
   * Bodies with secrets are already masked in the outbox.
   */
  function recentFailures(limit = 100, offset = 0) {
    const since = new Date(clock.now().getTime() - FAILED_WINDOW_DAYS * 86_400_000).toISOString()
    const where = and(eq(outboundMessages.status, 'failed'), gte(outboundMessages.createdAt, since))
    const items = db
      .select({
        id: outboundMessages.id,
        type: outboundMessages.type,
        to: outboundMessages.toPhone,
        body: outboundMessages.body,
        attempts: outboundMessages.attempts,
        lastError: outboundMessages.lastError,
        createdAt: outboundMessages.createdAt,
      })
      .from(outboundMessages)
      .where(where)
      .orderBy(desc(outboundMessages.createdAt), desc(outboundMessages.id))
      .limit(limit)
      .offset(offset)
      .all()
    const [n] = db.select({ n: count() }).from(outboundMessages).where(where).all()
    return { since, days: FAILED_WINDOW_DAYS, items, total: n?.n ?? 0 }
  }

  return { enqueue, sendNow, recentFailures }
}

/** How far back the dashboard and the failed-messages list look. */
export const FAILED_WINDOW_DAYS = 7

export type MessagingService = ReturnType<typeof createMessagingService>
