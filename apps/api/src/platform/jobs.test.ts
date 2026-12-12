import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { FakeClock } from './clock'
import type { DbHandle } from './db'
import { createJobRunner, type JobContext, latestSlot, type Schedule } from './jobs'
import { jobRuns } from './jobs.schema'
import { createTestDb } from './test-utils'

const JKT = 'Asia/Jakarta' // UTC+7, no DST
const at = (iso: string) => new Date(iso)
const slot = (s: Schedule, now: string, tz = JKT) => latestSlot(s, at(now), tz).toISOString()

describe('latestSlot', () => {
  test('every N minutes is aligned to local midnight', () => {
    // 2026-03-04 10:37 in Jakarta
    expect(slot({ every: 15 }, '2026-03-04T03:37:00Z')).toBe('2026-03-04T03:30:00.000Z')
    expect(slot({ every: 1 }, '2026-03-04T03:37:59Z')).toBe('2026-03-04T03:37:00.000Z')
    // Hourly in a half-hour zone runs on the local hour, not the UTC hour.
    expect(slot({ every: 60 }, '2026-03-04T05:10:00Z', 'Asia/Kolkata')).toBe(
      '2026-03-04T04:30:00.000Z',
    )
  })

  test('daily is today at the local time once it has passed, else yesterday', () => {
    // 07:00 Jakarta = 00:00Z
    expect(slot({ daily: '07:00' }, '2026-03-04T00:00:00Z')).toBe('2026-03-04T00:00:00.000Z')
    expect(slot({ daily: '07:00' }, '2026-03-03T23:59:59Z')).toBe('2026-03-03T00:00:00.000Z')
  })

  test('daily uses the local date, not the UTC date', () => {
    // 2026-03-04 00:30 Jakarta is still 2026-03-03 in UTC.
    expect(slot({ daily: '00:15' }, '2026-03-03T17:30:00Z')).toBe('2026-03-03T17:15:00.000Z')
  })

  test('weekly is the most recent matching weekday and time', () => {
    const monday8 = { weekly: { weekday: 1, at: '08:00' } }
    // Wed 2026-03-04 → Mon 2026-03-02 08:00 Jakarta = 01:00Z
    expect(slot(monday8, '2026-03-04T03:00:00Z')).toBe('2026-03-02T01:00:00.000Z')
    // Mon 2026-03-02 07:59 Jakarta → previous Monday
    expect(slot(monday8, '2026-03-02T00:59:00Z')).toBe('2026-02-23T01:00:00.000Z')
    expect(slot(monday8, '2026-03-02T01:00:00Z')).toBe('2026-03-02T01:00:00.000Z')
  })

  test('daily follows DST: 09:00 Berlin is 08:00Z in winter and 07:00Z in summer', () => {
    expect(slot({ daily: '09:00' }, '2026-03-27T12:00:00Z', 'Europe/Berlin')).toBe(
      '2026-03-27T08:00:00.000Z',
    )
    expect(slot({ daily: '09:00' }, '2026-03-30T12:00:00Z', 'Europe/Berlin')).toBe(
      '2026-03-30T07:00:00.000Z',
    )
  })
})

describe('job runner', () => {
  let h: DbHandle
  let clock: FakeClock
  let tz: string
  const runner = (maxAttempts?: number) =>
    createJobRunner({
      db: h.db,
      clock,
      timezone: () => tz,
      maxAttempts,
      onError: () => {},
    })
  const runs = () => h.db.select().from(jobRuns).all()

  beforeEach(() => {
    h = createTestDb()
    tz = JKT
    clock = new FakeClock('2026-03-04T03:00:00Z') // Wed 10:00 Jakarta
  })
  afterEach(() => h.close())

  test('a due job runs once; ticking again at the same time does nothing', async () => {
    const r = runner()
    const calls: JobContext[] = []
    r.registerJob('billing', { daily: '07:00' }, (ctx) => {
      calls.push(ctx)
    })

    await r.tick()
    await r.tick()

    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      slot: at('2026-03-04T00:00:00Z'),
      lastSuccess: null,
      timezone: JKT,
    })
    expect(runs()).toMatchObject([
      { job: 'billing', slot: '2026-03-04T00:00:00.000Z', status: 'ok', attempts: 1 },
    ])
  })

  test('runs again when the next slot comes, passing the previous success', async () => {
    const r = runner()
    const slots: (string | undefined)[][] = []
    r.registerJob('billing', { daily: '07:00' }, ({ slot, lastSuccess }) => {
      slots.push([slot.toISOString(), lastSuccess?.toISOString()])
    })

    await r.tick()
    clock.advance(12 * 3600_000) // 22:00 same day: same slot
    await r.tick()
    clock.advance(10 * 3600_000) // 08:00 next day
    await r.tick()

    expect(slots).toEqual([
      ['2026-03-04T00:00:00.000Z', undefined],
      ['2026-03-05T00:00:00.000Z', '2026-03-04T00:00:00.000Z'],
    ])
  })

  test('after downtime only the latest missed slot runs, once', async () => {
    const r = runner()
    const slots: string[] = []
    r.registerJob('billing', { daily: '07:00' }, ({ slot }) => {
      slots.push(slot.toISOString())
    })
    await r.tick()

    clock.advance(3 * 24 * 3600_000) // server was down for three days
    const restarted = runner()
    restarted.registerJob('billing', { daily: '07:00' }, ({ slot, lastSuccess }) => {
      slots.push(`${slot.toISOString()} after ${lastSuccess?.toISOString()}`)
    })
    await restarted.tick()
    await restarted.tick()

    expect(slots).toEqual([
      '2026-03-04T00:00:00.000Z',
      '2026-03-07T00:00:00.000Z after 2026-03-04T00:00:00.000Z',
    ])
  })

  test('a failed slot is retried on later ticks up to maxAttempts, then waits for the next slot', async () => {
    const r = runner(2)
    let calls = 0
    r.registerJob('flaky', { daily: '07:00' }, () => {
      calls++
      throw new Error('gateway down')
    })

    await r.tick()
    await r.tick()
    await r.tick()

    expect(calls).toBe(2)
    expect(runs()).toMatchObject([{ status: 'error', attempts: 2, error: 'gateway down' }])

    clock.advance(24 * 3600_000)
    await r.tick()
    expect(calls).toBe(3)
  })

  test('a run left `running` by a crash is retried', async () => {
    h.db
      .insert(jobRuns)
      .values({
        job: 'billing',
        slot: '2026-03-04T00:00:00.000Z',
        status: 'running',
        attempts: 1,
        startedAt: '2026-03-04T00:00:01.000Z',
      })
      .run()
    const r = runner()
    let calls = 0
    r.registerJob('billing', { daily: '07:00' }, () => {
      calls++
    })

    await r.tick()

    expect(calls).toBe(1)
    expect(runs()).toMatchObject([{ status: 'ok', attempts: 2 }])
  })

  test('a slow job is not started again while it is still running', async () => {
    const r = runner()
    let calls = 0
    let release = () => {}
    r.registerJob('slow', { every: 1 }, async () => {
      calls++
      await new Promise<void>((resolve) => {
        release = resolve
      })
    })

    const first = r.tick()
    clock.advance(60_000)
    await r.tick()
    release()
    await first

    expect(calls).toBe(1)
  })

  test('a timezone change applies on the next tick', async () => {
    const r = runner()
    const slots: string[] = []
    r.registerJob('daily', { daily: '07:00' }, ({ slot }) => {
      slots.push(slot.toISOString())
    })

    await r.tick()
    tz = 'Asia/Makassar' // UTC+8
    await r.tick()

    expect(slots).toEqual(['2026-03-04T00:00:00.000Z', '2026-03-03T23:00:00.000Z'])
  })

  test('jobs are independent: one failing does not stop another', async () => {
    const r = runner()
    let ran = false
    r.registerJob('bad', { every: 5 }, () => {
      throw new Error('x')
    })
    r.registerJob('good', { every: 5 }, () => {
      ran = true
    })

    await r.tick()

    expect(ran).toBe(true)
  })

  test('rejects duplicate names and invalid schedules', () => {
    const r = runner()
    r.registerJob('a', { every: 5 }, () => {})
    expect(() => r.registerJob('a', { every: 5 }, () => {})).toThrow('already registered')
    expect(() => r.registerJob('b', { every: 7 }, () => {})).toThrow('divides a day')
    expect(() => r.registerJob('c', { daily: '7am' }, () => {})).toThrow('HH:mm')
    expect(() => r.registerJob('d', { weekly: { weekday: 0, at: '08:00' } }, () => {})).toThrow(
      '1-7',
    )
  })
})
