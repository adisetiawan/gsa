import { expect, test } from 'bun:test'
import { Value } from '@sinclair/typebox/value'
import { DEFAULT_SETTINGS, SettingsPatchSchema, SettingsSchema } from './settings'

test('defaults satisfy the schema', () => {
  expect(Value.Check(SettingsSchema, DEFAULT_SETTINGS)).toBe(true)
})

test('defaults match the agreed locale decisions', () => {
  expect(DEFAULT_SETTINGS).toMatchObject({
    timezone: 'Asia/Jakarta',
    currency: 'IDR',
    locale: 'id-ID',
    billingDay: 1,
  })
})

test.each([
  { billingDay: 29 },
  { primaryColor: 'red' },
  { siblingDiscountPct: 101 },
  { currency: 'EUR' },
  { unknownKey: 1 },
])('patch %p is rejected', (patch) => {
  expect(Value.Check(SettingsPatchSchema, patch)).toBe(false)
})
