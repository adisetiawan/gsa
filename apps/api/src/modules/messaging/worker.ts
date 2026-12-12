import { and, asc, eq, lte } from 'drizzle-orm'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { outboundMessages } from './schema'
import { SendError, type WhatsAppSender } from './sender'
import { errorMessage } from './service'

export type OutboxWorkerOptions = {
  db: Db
  clock: Clock
  sender: WhatsAppSender
  maxAttempts?: number
  /** Backoff after the nth failed attempt: base × 2^(n−1) (30 s, 1 m, 2 m, 4 m). */
  baseBackoffMs?: number
  /** Pause between sends: min + random × (max − min) (MSG-2: 2–4 s). */
  minGapMs?: number
  maxGapMs?: number
  /** How long to wait before looking again when nothing is due. */
  idleMs?: number
  random?: () => number
  sleep?: (ms: number) => Promise<void>
  onError?: (error: unknown) => void
}

/**
 * Sends queued messages one at a time with a random gap, to keep the club's
 * number under the radar (MSG-2). Failures back off and give up after
 * `maxAttempts`; permanent failures give up at once. OTP messages never pass
 * through here (see `sendNow`).
 */
export function createOutboxWorker({
  db,
  clock,
  sender,
  maxAttempts = 5,
  baseBackoffMs = 30_000,
  minGapMs = 2_000,
  maxGapMs = 4_000,
  idleMs = 1_000,
  random = Math.random,
  sleep = (ms) => Bun.sleep(ms),
  onError = (error) => console.error('[outbox] worker error', error),
}: OutboxWorkerOptions) {
  let running = false
  let loop: Promise<void> | undefined

  /**
   * After a crash: a normal message caught mid-send goes back to the queue
   * (it may be delivered twice; better than never). An OTP caught mid-send
   * cannot be resent (its code is not stored), so it is marked failed.
   */
  function recover() {
    db.update(outboundMessages)
      .set({ status: 'queued' })
      .where(and(eq(outboundMessages.status, 'sending'), eq(outboundMessages.priority, 'normal')))
      .run()
    db.update(outboundMessages)
      .set({ status: 'failed', lastError: 'Interrupted by a restart' })
      .where(and(eq(outboundMessages.status, 'sending'), eq(outboundMessages.priority, 'otp')))
      .run()
  }

  /** Sends the next due message, if any. Returns whether one was attempted. */
  async function runOnce(): Promise<boolean> {
    const now = clock.now()
    const next = db
      .select()
      .from(outboundMessages)
      .where(
        and(
          eq(outboundMessages.status, 'queued'),
          eq(outboundMessages.priority, 'normal'),
          lte(outboundMessages.nextAttemptAt, now.toISOString()),
        ),
      )
      .orderBy(asc(outboundMessages.nextAttemptAt), asc(outboundMessages.id))
      .limit(1)
      .get()
    if (!next) return false

    const attempts = next.attempts + 1
    db.update(outboundMessages)
      .set({ status: 'sending', attempts })
      .where(eq(outboundMessages.id, next.id))
      .run()

    try {
      const result = await sender.sendText(next.toPhone, next.body)
      db.update(outboundMessages)
        .set({
          status: 'sent',
          sentAt: clock.now().toISOString(),
          providerId: result.id ?? null,
          lastError: null,
        })
        .where(eq(outboundMessages.id, next.id))
        .run()
    } catch (error) {
      const permanent = error instanceof SendError && error.permanent
      const giveUp = permanent || attempts >= maxAttempts
      const retryAt = new Date(clock.now().getTime() + baseBackoffMs * 2 ** (attempts - 1))
      db.update(outboundMessages)
        .set({
          status: giveUp ? 'failed' : 'queued',
          lastError: errorMessage(error),
          nextAttemptAt: giveUp ? next.nextAttemptAt : retryAt.toISOString(),
        })
        .where(eq(outboundMessages.id, next.id))
        .run()
    }
    return true
  }

  const gap = () => minGapMs + random() * (maxGapMs - minGapMs)

  return {
    recover,
    runOnce,
    gap,
    start() {
      if (running) return
      running = true
      recover()
      loop = (async () => {
        while (running) {
          let attempted = false
          try {
            attempted = await runOnce()
          } catch (error) {
            onError(error)
          }
          if (running) await sleep(attempted ? gap() : idleMs)
        }
      })()
    },
    /** Stops after the current send. */
    async stop() {
      running = false
      await loop
    },
  }
}

export type OutboxWorker = ReturnType<typeof createOutboxWorker>
