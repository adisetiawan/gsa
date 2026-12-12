import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { createEventBus } from '../../platform/events'
import { createTestDb } from '../../platform/test-utils'
import { outboundMessages } from './schema'
import { FakeSender } from './sender'
import { createMessagingService, InvalidRecipientError } from './service'
import { MASK } from './templates'

const reminder = {
  type: 'session.reminder' as const,
  to: '0812-3456-7890',
  vars: {
    club: 'Garuda Gym',
    members: 'Ani',
    className: 'Beginner',
    date: 'Rabu, 4 Mar',
    time: '16.00',
    coaches: 'Coach Dewi',
  },
}
const otp = {
  type: 'otp.register' as const,
  to: '+6281234567890',
  vars: { club: 'Garuda Gym', code: '482913', minutes: 5 },
}

let h: DbHandle
let sender: FakeSender
let clock: FakeClock
const rows = () => h.db.select().from(outboundMessages).all()
const service = (withSender = true) =>
  createMessagingService({ db: h.db, clock, sender: withSender ? sender : undefined })

beforeEach(() => {
  h = createTestDb()
  sender = new FakeSender()
  clock = new FakeClock('2026-03-03T09:00:00.000Z')
})
afterEach(() => h.close())

describe('enqueue', () => {
  test('writes a queued row with the rendered text and an E.164 number, sending nothing yet', () => {
    const result = service().enqueue(reminder)

    expect(result).toEqual({ id: 1, deduped: false })
    expect(rows()).toMatchObject([
      {
        type: 'session.reminder',
        toPhone: '+6281234567890',
        priority: 'normal',
        status: 'queued',
        attempts: 0,
        nextAttemptAt: '2026-03-03T09:00:00.000Z',
        body: expect.stringContaining('Ani ada sesi Beginner'),
      },
    ])
    expect(sender.sent).toEqual([])
  })

  test('drops a second message for the same type, target and occurrence', () => {
    const s = service()
    const keyed = { ...reminder, target: 'acc-1', occurrence: 'session:42' }

    expect(s.enqueue(keyed).deduped).toBe(false)
    expect(s.enqueue(keyed)).toEqual({ id: null, deduped: true })
    expect(s.enqueue({ ...keyed, occurrence: 'session:43' }).deduped).toBe(false)
    expect(s.enqueue({ ...keyed, target: 'acc-2' }).deduped).toBe(false)
    expect(rows()).toHaveLength(3)
  })

  test('without a dedupe key, every call is a new message', () => {
    const s = service()
    s.enqueue(reminder)
    s.enqueue(reminder)
    s.enqueue({ ...reminder, target: 'acc-1' })
    s.enqueue({ ...reminder, target: 'acc-1' })
    expect(rows()).toHaveLength(4)
  })

  test('commits or rolls back with the caller transaction', () => {
    const s = service()
    const bus = createEventBus(h.db)
    expect(() =>
      bus.transaction((tx) => {
        s.enqueue(reminder, tx)
        throw new Error('rollback')
      }),
    ).toThrow('rollback')
    expect(rows()).toEqual([])
  })

  test('refuses messages that carry secrets', () => {
    // @ts-expect-error -- not a queue type at runtime either
    expect(() => service().enqueue(otp)).toThrow('sendNow')
  })

  test('rejects a number that is not a phone number', () => {
    expect(() => service().enqueue({ ...reminder, to: 'abc' })).toThrow(InvalidRecipientError)
  })
})

describe('sendNow (OTP fast lane)', () => {
  test('sends immediately and stores the code masked', async () => {
    const result = await service().sendNow(otp)

    expect(result).toEqual({ id: 1, status: 'sent' })
    expect(sender.sent).toEqual([
      { phone: '+6281234567890', text: expect.stringContaining('482913') },
    ])
    const [row] = rows()
    expect(row).toMatchObject({
      priority: 'otp',
      status: 'sent',
      attempts: 1,
      providerId: 'fake-1',
    })
    expect(row?.body).not.toContain('482913')
    expect(row?.body).toContain(MASK)
  })

  test('does not wait behind queued messages', async () => {
    const s = service()
    for (let i = 0; i < 20; i++) s.enqueue(reminder)

    await s.sendNow(otp)

    expect(sender.sent).toHaveLength(1)
    expect(sender.sent[0]?.text).toContain('482913')
  })

  test('a failed send is recorded and not retried', async () => {
    sender.failNext(new Error('gateway timeout'))

    expect(await service().sendNow(otp)).toEqual({ id: 1, status: 'failed' })
    expect(rows()).toMatchObject([{ status: 'failed', lastError: 'gateway timeout' }])
  })

  test('without a configured gateway, the attempt fails cleanly', async () => {
    expect((await service(false).sendNow(otp)).status).toBe('failed')
    expect(rows()[0]?.lastError).toContain('not configured')
  })
})
