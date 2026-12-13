import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, test } from 'vitest'
import { useBrandingStore } from '@/stores/branding'
import { useMoney } from './money'

const nbsp = (s: string) => s.replace(/\s/g, ' ')

function money(currency: string, locale: string) {
  const branding = useBrandingStore()
  branding.settings = { ...branding.settings, currency, locale } as typeof branding.settings
  return useMoney()
}

beforeEach(() => setActivePinia(createPinia()))

describe('club money in forms', () => {
  test('rupiah: whole numbers only', () => {
    const m = money('IDR', 'id-ID')
    expect(m.toMinor('450000')).toBe(450000)
    expect(m.toMinor(' 0 ')).toBe(0)
    expect(m.toMinor('450.5')).toBeNull()
    expect(m.toMinor('450,000')).toBeNull()
    expect(m.toMinor('-5')).toBeNull()
    expect(m.toMinor('')).toBeNull()
    expect(m.toMajor(450000)).toBe('450000')
    expect(nbsp(m.format(450000))).toBe('Rp 450.000')
  })

  test('two-decimal currencies: up to two decimals, stored as cents', () => {
    const m = money('USD', 'en-US')
    expect(m.toMinor('12.50')).toBe(1250)
    expect(m.toMinor('12.5')).toBe(1250)
    expect(m.toMinor('0.29')).toBe(29)
    expect(m.toMinor('12')).toBe(1200)
    expect(m.toMinor('12.555')).toBeNull()
    expect(m.toMajor(1250)).toBe('12.50')
    expect(m.format(1250)).toBe('$12.50')
  })
})
