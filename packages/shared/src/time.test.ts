import { describe, expect, test } from 'bun:test'
import {
  addDays,
  billingPeriod,
  billingPeriodOf,
  daysBetween,
  fromUtc,
  isLocalDate,
  isValidTimeZone,
  toUtc,
  tzOffsetMs,
  weekRange,
} from './time'

const JKT = 'Asia/Jakarta'
const BERLIN = 'Europe/Berlin'
const NY = 'America/New_York'
const H = 3_600_000
const iso = (d: Date) => d.toISOString()

describe('isValidTimeZone', () => {
  test.each([
    [JKT, true],
    ['UTC', true],
    [BERLIN, true],
    ['Mars/Olympus', false],
    ['', false],
  ])('%s → %p', (tz, ok) => expect(isValidTimeZone(tz)).toBe(ok))
})

describe('toUtc / fromUtc', () => {
  test.each([
    // [date, time, tz, utc]
    ['2026-06-15', '16:00', JKT, '2026-06-15T09:00:00.000Z'],
    ['2026-01-01', '00:00', JKT, '2025-12-31T17:00:00.000Z'],
    ['2026-01-15', '09:30', BERLIN, '2026-01-15T08:30:00.000Z'],
    ['2026-07-15', '09:30', BERLIN, '2026-07-15T07:30:00.000Z'],
    ['2026-07-15', '09:30', NY, '2026-07-15T13:30:00.000Z'],
  ])('%s %s %s ⇄ %s', (date, time, tz, utc) => {
    expect(iso(toUtc(date, time, tz))).toBe(utc)
    expect(fromUtc(new Date(utc), tz)).toMatchObject({ date, time })
  })

  test('DST gap (Berlin 2026-03-29 02:30 does not exist) shifts forward', () => {
    const t = toUtc('2026-03-29', '02:30', BERLIN)
    expect(iso(t)).toBe('2026-03-29T01:30:00.000Z')
    expect(fromUtc(t, BERLIN).time).toBe('03:30')
  })

  test('DST overlap (Berlin 2026-10-25 02:30 happens twice) picks the earlier', () => {
    expect(iso(toUtc('2026-10-25', '02:30', BERLIN))).toBe('2026-10-25T00:30:00.000Z')
  })

  test('DST gap in a negative-offset zone (New York 2026-03-08 02:30)', () => {
    const t = toUtc('2026-03-08', '02:30', NY)
    expect(fromUtc(t, NY).time).toBe('03:30')
  })

  test('weekday is ISO (Mon=1, Sun=7)', () => {
    expect(fromUtc(new Date('2026-12-14T03:00:00Z'), JKT).weekday).toBe(1)
    expect(fromUtc(new Date('2026-12-13T03:00:00Z'), JKT).weekday).toBe(7)
  })

  test('rejects malformed input', () => {
    expect(() => toUtc('2026-02-30', '10:00', JKT)).toThrow(RangeError)
    expect(() => toUtc('2026-02-10', '24:00', JKT)).toThrow(RangeError)
    expect(() => toUtc('10/02/2026', '10:00', JKT)).toThrow(RangeError)
  })

  test('tzOffsetMs', () => {
    expect(tzOffsetMs(new Date('2026-06-01T00:00:00Z'), JKT)).toBe(7 * H)
    expect(tzOffsetMs(new Date('2026-01-01T00:00:00Z'), NY)).toBe(-5 * H)
  })
})

describe('calendar arithmetic', () => {
  test('addDays crosses months, years and leap days', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })

  test('daysBetween', () => {
    expect(daysBetween('2026-02-01', '2026-03-01')).toBe(28)
    expect(daysBetween('2028-02-01', '2028-03-01')).toBe(29)
    expect(daysBetween('2026-03-10', '2026-03-01')).toBe(-9)
  })
})

describe('weekRange', () => {
  test('Sunday night in Jakarta belongs to the week starting the previous Monday', () => {
    // 2026-12-13 is a Sunday; 23:30 WIB = 16:30Z
    const w = weekRange(new Date('2026-12-13T16:30:00Z'), JKT)
    expect(w).toMatchObject({ startDate: '2026-12-07', endDate: '2026-12-14', days: 7 })
    expect(iso(w.start)).toBe('2026-12-06T17:00:00.000Z')
    expect(iso(w.end)).toBe('2026-12-13T17:00:00.000Z')
  })

  test('same instant is already Monday in Jakarta when UTC still says Sunday', () => {
    // 2026-12-13T17:30Z = Monday 00:30 WIB
    expect(weekRange(new Date('2026-12-13T17:30:00Z'), JKT).startDate).toBe('2026-12-14')
  })

  test('week across a DST change keeps local midnights', () => {
    const w = weekRange(new Date('2026-03-29T12:00:00Z'), BERLIN)
    expect(w.startDate).toBe('2026-03-23')
    expect(iso(w.start)).toBe('2026-03-22T23:00:00.000Z') // CET
    expect(iso(w.end)).toBe('2026-03-29T22:00:00.000Z') // CEST
  })
})

describe('billingPeriod', () => {
  test.each([
    // [instant, billingDay, startDate, endDate, days]
    ['2026-02-10T05:00:00Z', 1, '2026-02-01', '2026-03-01', 28],
    ['2026-02-28T20:00:00Z', 1, '2026-03-01', '2026-04-01', 31], // already 1 Mar in Jakarta
    ['2026-03-14T05:00:00Z', 15, '2026-02-15', '2026-03-15', 28],
    ['2026-03-15T05:00:00Z', 15, '2026-03-15', '2026-04-15', 31],
    ['2026-01-05T05:00:00Z', 28, '2025-12-28', '2026-01-28', 31],
    ['2026-12-31T05:00:00Z', 28, '2026-12-28', '2027-01-28', 31],
  ])('%s day %i → %s..%s', (instant, day, startDate, endDate, days) => {
    expect(billingPeriod(new Date(instant), day, JKT)).toMatchObject({ startDate, endDate, days })
  })

  test.each([
    ['2026-03-01', 1, '2026-03-01', '2026-04-01', 31],
    ['2026-03-14', 15, '2026-02-15', '2026-03-15', 28],
    ['2026-12-28', 28, '2026-12-28', '2027-01-28', 31],
    ['2026-01-27', 28, '2025-12-28', '2026-01-28', 31],
  ])('of a local date: %s day %i → %s..%s', (date, day, startDate, endDate, days) => {
    expect(billingPeriodOf(date, day)).toEqual({ startDate, endDate, days })
  })

  test.each([0, 29, 1.5])('billing day %p is refused', (day) => {
    expect(() => billingPeriodOf('2026-03-01', day)).toThrow('billingDay')
  })

  test('start is billing-day midnight in the club timezone', () => {
    const p = billingPeriod(new Date('2026-02-10T05:00:00Z'), 1, JKT)
    expect(iso(p.start)).toBe('2026-01-31T17:00:00.000Z')
  })

  test.each([0, 29, 1.5])('rejects billing day %p', (day) => {
    expect(() => billingPeriod(new Date(), day, JKT)).toThrow(RangeError)
  })
})

describe('isLocalDate', () => {
  test.each([
    ['2015-02-28', true],
    ['2016-02-29', true],
    ['2015-02-29', false],
    ['2015-13-01', false],
    ['2015-04-31', false],
    ['2015-4-1', false],
    ['01-04-2015', false],
    ['', false],
  ])('%s → %p', (value, ok) => {
    expect(isLocalDate(value)).toBe(ok)
  })
})
