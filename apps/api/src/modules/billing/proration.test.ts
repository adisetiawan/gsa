import { describe, expect, test } from 'bun:test'
import { chargesOnAssign } from './proration'

const PRICE = 450_000
/** [from, period start, days billed, days in period, amount] */
type Row = [string, string, number, number, number]
const rows = (input: Parameters<typeof chargesOnAssign>[0]): Row[] =>
  chargesOnAssign(input).map((c) => [c.from, c.period.startDate, c.days, c.period.days, c.amount])

describe('what assigning a period Membership bills (BIL-4)', () => {
  // Billing day 1; today is Wednesday 4 March 2026.
  test.each<[string, string, string | null, Row[]]>([
    [
      'mid-period, this period',
      '2026-03-10',
      null,
      [['2026-03-10', '2026-03-01', 22, 31, 319_355]],
    ],
    ['today, mid-period', '2026-03-04', null, [['2026-03-04', '2026-03-01', 28, 31, 406_452]]],
    [
      'the billing day just past: in full',
      '2026-03-01',
      null,
      [['2026-03-01', '2026-03-01', 31, 31, PRICE]],
    ],
    ['the next billing day: the run bills it', '2026-04-01', null, []],
    [
      'mid-period, a coming period',
      '2026-04-15',
      null,
      [['2026-04-15', '2026-04-01', 16, 30, 240_000]],
    ],
    [
      'mid-period, two periods ahead: only its first',
      '2026-05-20',
      null,
      [['2026-05-20', '2026-05-01', 12, 31, 174_194]],
    ],
    [
      'back-dated: the first prorated, then every period begun',
      '2026-01-20',
      null,
      [
        ['2026-01-20', '2026-01-01', 12, 31, 174_194],
        ['2026-02-01', '2026-02-01', 28, 28, PRICE],
        ['2026-03-01', '2026-03-01', 31, 31, PRICE],
      ],
    ],
    [
      'back-dated and already ended: up to its last period, in full',
      '2026-01-20',
      '2026-02-10',
      [
        ['2026-01-20', '2026-01-01', 12, 31, 174_194],
        ['2026-02-01', '2026-02-01', 28, 28, PRICE],
      ],
    ],
    [
      'ending in the first period: no partial credit',
      '2026-03-10',
      '2026-03-15',
      [['2026-03-10', '2026-03-01', 22, 31, 319_355]],
    ],
    [
      'ending on the day before a period: not that period',
      '2026-02-01',
      '2026-02-28',
      [['2026-02-01', '2026-02-01', 28, 28, PRICE]],
    ],
    [
      'ending on a billing day: that period too',
      '2026-02-01',
      '2026-03-01',
      [
        ['2026-02-01', '2026-02-01', 28, 28, PRICE],
        ['2026-03-01', '2026-03-01', 31, 31, PRICE],
      ],
    ],
  ])('%s', (_, startDate, endDate, expected) => {
    expect(rows({ price: PRICE, startDate, endDate, today: '2026-03-04', billingDay: 1 })).toEqual(
      expected,
    )
  })

  test('another billing day: periods run from the 15th', () => {
    expect(
      rows({
        price: 280_000,
        startDate: '2026-03-04',
        endDate: null,
        today: '2026-03-04',
        billingDay: 15,
      }),
    ).toEqual([['2026-03-04', '2026-02-15', 11, 28, 110_000]])
  })

  test('on the billing day itself, starting that day: billed here (the run skips it)', () => {
    expect(
      rows({
        price: PRICE,
        startDate: '2026-04-01',
        endDate: null,
        today: '2026-04-01',
        billingDay: 1,
      }),
    ).toEqual([['2026-04-01', '2026-04-01', 30, 30, PRICE]])
  })

  test('the last day of a period: one day of it', () => {
    expect(
      rows({
        price: 31_000,
        startDate: '2026-03-31',
        endDate: null,
        today: '2026-03-04',
        billingDay: 1,
      }),
    ).toEqual([['2026-03-31', '2026-03-01', 1, 31, 1_000]])
  })
})
