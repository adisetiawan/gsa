import { describe, expect, test } from 'bun:test'
import { type PeriodLine, siblingDiscounts } from './sibling-discount'

const kid = (memberId: string, amount: number, memberName = memberId): PeriodLine => ({
  memberId,
  memberName,
  isKid: true,
  amount,
})
const adult = (memberId: string, amount: number): PeriodLine => ({
  ...kid(memberId, amount),
  isKid: false,
})
/** [member, subtotal, discount] */
const ds = (lines: PeriodLine[], pct = 10) =>
  siblingDiscounts(lines, pct).map((d) => [d.memberId, d.subtotal, d.amount])

describe('sibling discount (BIL-5)', () => {
  test.each<[string, PeriodLine[], (string | number)[][]]>([
    ['one kid: none', [kid('Ayu', 450_000)], []],
    [
      'two kids: the cheaper one',
      [kid('Ayu', 300_000), kid('Zahra', 450_000)],
      [['Ayu', 300_000, -30_000]],
    ],
    [
      'three kids: all but the dearest',
      [kid('Ayu', 300_000), kid('Bima', 450_000), kid('Citra', 280_000)],
      [
        ['Ayu', 300_000, -30_000],
        ['Citra', 280_000, -28_000],
      ],
    ],
    [
      'an adult never counts, even the dearest',
      [adult('Sari', 900_000), kid('Ayu', 300_000), kid('Zahra', 450_000)],
      [['Ayu', 300_000, -30_000]],
    ],
    ['an adult and one kid: none', [adult('Sari', 450_000), kid('Ayu', 300_000)], []],
    [
      "a kid's lines add up before ranking",
      [kid('Ayu', 300_000), kid('Ayu', 300_000), kid('Zahra', 450_000)],
      [['Zahra', 450_000, -45_000]],
    ],
    [
      'equal subtotals: by name, so the discount does not move between runs',
      [kid('a', 300_000, 'Zahra'), kid('z', 300_000, 'Ayu')],
      [['a', 300_000, -30_000]],
    ],
    [
      'equal names: by id',
      [kid('m2', 300_000, 'Ayu'), kid('m1', 300_000, 'Ayu')],
      [['m2', 300_000, -30_000]],
    ],
    [
      'rounded to a whole unit',
      [kid('Ayu', 450_000), kid('Zahra', 333_335)],
      [['Zahra', 333_335, -33_334]],
    ],
  ])('%s', (_, lines, expected) => {
    expect(ds(lines)).toEqual(expected)
  })

  test('0% gives no lines; 100% makes further kids free', () => {
    expect(ds([kid('Ayu', 300_000), kid('Zahra', 450_000)], 0)).toEqual([])
    expect(ds([kid('Ayu', 300_000), kid('Zahra', 450_000)], 100)).toEqual([
      ['Ayu', 300_000, -300_000],
    ])
  })

  test('names are carried for the line', () => {
    expect(
      siblingDiscounts([kid('m1', 450_000, 'Zahra'), kid('m2', 300_000, 'Ayu')], 10)[0]?.memberName,
    ).toBe('Ayu')
  })
})
