import { describe, expect, test } from 'bun:test'
import { FakeClock, systemClock } from './clock'

describe('FakeClock', () => {
  test('starts at the given time and advances on demand', () => {
    const clock = new FakeClock('2026-03-01T00:00:00.000Z')
    clock.advance(90 * 60 * 1000)
    expect(clock.now().toISOString()).toBe('2026-03-01T01:30:00.000Z')
  })

  test('returned dates cannot mutate the clock', () => {
    const clock = new FakeClock('2026-03-01T00:00:00.000Z')
    clock.now().setFullYear(1999)
    expect(clock.now().getUTCFullYear()).toBe(2026)
  })

  test('set jumps to a new time', () => {
    const clock = new FakeClock()
    clock.set('2027-01-31T23:59:59.000Z')
    expect(clock.now().toISOString()).toBe('2027-01-31T23:59:59.000Z')
  })
})

test('systemClock tracks real time', () => {
  const before = Date.now()
  const now = systemClock.now().getTime()
  expect(now).toBeGreaterThanOrEqual(before)
})
