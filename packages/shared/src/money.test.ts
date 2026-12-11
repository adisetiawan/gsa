import { describe, expect, test } from 'bun:test'
import { formatMoney, percentOf, prorate } from './money'

const nbsp = (s: string) => s.replace(/ /g, ' ')

describe('formatMoney', () => {
  test('IDR has no decimals and id-ID grouping', () => {
    expect(nbsp(formatMoney(1_250_000, 'IDR', 'id-ID'))).toBe('Rp 1.250.000')
  })

  test('USD uses two decimals', () => {
    expect(formatMoney(123_456, 'USD', 'en-US')).toBe('$1,234.56')
  })

  test('rejects fractional minor units', () => {
    expect(() => formatMoney(10.5, 'IDR', 'id-ID')).toThrow(RangeError)
  })
})

describe('percentOf', () => {
  test.each([
    [500_000, 10, 50_000],
    [333_333, 10, 33_333],
    [5, 50, 3], // 2.5 rounds half away from zero
    [-5, 50, -3],
    [100_000, 0, 0],
  ])('%i × %i%% = %i', (amount, pct, expected) => {
    expect(percentOf(amount, pct)).toBe(expected)
  })

  test('rejects out-of-range percent', () => {
    expect(() => percentOf(100, 101)).toThrow(RangeError)
  })
})

describe('prorate', () => {
  test.each([
    [500_000, 15, 30, 250_000],
    [500_000, 10, 31, 161_290], // 161290.32
    [500_000, 0, 28, 0],
    [500_000, 28, 28, 500_000],
  ])('%i × %i/%i = %i', (amount, part, whole, expected) => {
    expect(prorate(amount, part, whole)).toBe(expected)
  })

  test('rejects invalid fractions', () => {
    expect(() => prorate(100, 5, 0)).toThrow(RangeError)
    expect(() => prorate(100, 31, 30)).toThrow(RangeError)
  })
})
