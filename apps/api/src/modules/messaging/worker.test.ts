import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { createTestDb } from '../../platform/test-utils'
import { outboundMessages } from './schema'
import { FakeSender, SendError } from './sender'
import { createMessagingService } from './service'
import { createOutboxWorker } from './worker'

const reminder = (members = 'Ani') => ({
  type: 'session.reminder' as const,
  to: '081234567890',
  vars: { club: 'G', members, className: 'Beginner', date: 'Rabu', time: '16.00', coaches: 'Dewi' },
})

let h: DbHandle
let sender: FakeSender
let clock: FakeClock
const rows = () => h.db.select().from(outboundMessages).all()
const setup = () => ({
  messaging: createMessagingService({ db: h.db, clock, sender }),
  worker: createOutboxWorker({ db: h.db, clock, sender, onError: () => {} }),
})

beforeEach(() => {
  h = createTestDb()
  sender = new FakeSender()
  clock = new FakeClock('2026-03-03T09:00:00.000Z')
})
afterEach(() => h.close())

describe('outbox worker', () => {
  test('sends one message per run, oldest first', async () => {
    const { messaging, worker } = setup()
    messaging.enqueue(reminder('Ani'))
    messaging.enqueue(reminder('Budi'))

    expect(await worker.runOnce()).toBe(true)
    expect(sender.sent.map((m) => m.text)).toEqual([expect.stringContaining('Ani')])
    expect(await worker.runOnce()).toBe(true)
    expect(await worker.runOnce()).toBe(false)

    expect(sender.sent).toHaveLength(2)
    expect(rows()).toMatchObject([
      { status: 'sent', attempts: 1, sentAt: '2026-03-03T09:00:00.000Z', providerId: 'fake-1' },
      { status: 'sent', attempts: 1 },
    ])
  })

  test('retries with exponential backoff, then marks the message failed after 5 attempts', async () => {
    const { messaging, worker } = setup()
    messaging.enqueue(reminder())
    sender.failNext(...Array.from({ length: 5 }, (_, i) => new Error(`down ${i + 1}`)))
    const waits: number[] = []

    for (let attempt = 1; attempt <= 5; attempt++) {
      expect(await worker.runOnce()).toBe(true)
      const row = rows()[0]
      if (attempt < 5) {
        expect(row).toMatchObject({
          status: 'queued',
          attempts: attempt,
          lastError: `down ${attempt}`,
        })
        // Not due yet: nothing to send until the backoff has passed.
        expect(await worker.runOnce()).toBe(false)
        const wait = new Date(row?.nextAttemptAt ?? '').getTime() - clock.now().getTime()
        waits.push(wait)
        clock.advance(wait)
      }
    }

    expect(waits).toEqual([30_000, 60_000, 120_000, 240_000])
    expect(rows()).toMatchObject([{ status: 'failed', attempts: 5, lastError: 'down 5' }])
    expect(await worker.runOnce()).toBe(false)
    expect(sender.sent).toEqual([])
  })

  test('a retry that succeeds is sent', async () => {
    const { messaging, worker } = setup()
    messaging.enqueue(reminder())
    sender.failNext(new Error('blip'))

    await worker.runOnce()
    clock.advance(30_000)
    await worker.runOnce()

    expect(rows()).toMatchObject([{ status: 'sent', attempts: 2, lastError: null }])
  })

  test('a permanent failure is not retried', async () => {
    const { messaging, worker } = setup()
    messaging.enqueue(reminder())
    sender.failNext(new SendError('Number is not on WhatsApp', true))

    await worker.runOnce()

    expect(rows()).toMatchObject([{ status: 'failed', attempts: 1 }])
  })

  test('never picks up OTP rows, even if one is queued: its stored body is masked', async () => {
    const { messaging, worker } = setup()
    sender.failNext(new Error('down'))
    await messaging.sendNow({
      type: 'otp.register',
      to: '081234567890',
      vars: { club: 'G', code: '1', minutes: 5 },
    })
    h.db.update(outboundMessages).set({ status: 'queued' }).where(eq(outboundMessages.id, 1)).run()

    expect(await worker.runOnce()).toBe(false)
    expect(sender.sent).toEqual([])
  })

  test('recover() requeues interrupted messages and fails interrupted OTPs', () => {
    const { messaging, worker } = setup()
    messaging.enqueue(reminder())
    h.db.update(outboundMessages).set({ status: 'sending' }).where(eq(outboundMessages.id, 1)).run()
    h.db
      .insert(outboundMessages)
      .values({
        type: 'otp.register',
        toPhone: '+6281234567890',
        body: 'masked',
        priority: 'otp',
        status: 'sending',
        nextAttemptAt: clock.now().toISOString(),
        createdAt: clock.now().toISOString(),
      })
      .run()

    worker.recover()

    expect(rows().map((r) => r.status)).toEqual(['queued', 'failed'])
  })

  test('the loop waits a random 2-4 s after each send and polls when idle', async () => {
    const { messaging } = setup()
    messaging.enqueue(reminder('Ani'))
    messaging.enqueue(reminder('Budi'))
    const sleeps: number[] = []
    const randoms = [0, 1]
    let idle = () => {}
    const reachedIdle = new Promise<void>((resolve) => {
      idle = resolve
    })
    const worker = createOutboxWorker({
      db: h.db,
      clock,
      sender,
      random: () => randoms.shift() ?? 0.5,
      sleep: async (ms) => {
        sleeps.push(ms)
        if (sleeps.length === 3) idle()
      },
    })

    worker.start()
    await reachedIdle
    await worker.stop()

    expect(sender.sent).toHaveLength(2)
    expect(sleeps).toEqual([2_000, 4_000, 1_000])
  })
})
