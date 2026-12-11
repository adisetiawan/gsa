import { type Static, Type } from '@sinclair/typebox'

/**
 * Club-wide settings (PLT-2). Stored one row per key; missing keys fall back
 * to DEFAULT_SETTINGS. The timezone is additionally checked against Intl by
 * the API, since JSON Schema cannot express that.
 */
export const SettingsSchema = Type.Object(
  {
    clubName: Type.String({ minLength: 1, maxLength: 100 }),
    logo: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
    primaryColor: Type.String({ pattern: '^#[0-9a-fA-F]{6}$' }),
    timezone: Type.String({ minLength: 1 }),
    billingDay: Type.Integer({ minimum: 1, maximum: 28 }),
    invoiceDueDays: Type.Integer({ minimum: 0, maximum: 90 }),
    siblingDiscountPct: Type.Integer({ minimum: 0, maximum: 100 }),
    currency: Type.Union([
      Type.Literal('IDR'),
      Type.Literal('USD'),
      Type.Literal('SGD'),
      Type.Literal('MYR'),
    ]),
    locale: Type.String({ pattern: '^[a-z]{2}-[A-Z]{2}$' }),
    sessionReminderHours: Type.Integer({ minimum: 1, maximum: 168 }),
    paymentReminderDaysBefore: Type.Integer({ minimum: 0, maximum: 30 }),
    overdueReminderEveryDays: Type.Integer({ minimum: 1, maximum: 60 }),
  },
  { additionalProperties: false },
)

export type Settings = Static<typeof SettingsSchema>
export type SettingKey = keyof Settings

export const DEFAULT_SETTINGS: Settings = {
  clubName: 'Gymnastics Club',
  logo: null,
  primaryColor: '#4f46e5',
  timezone: 'Asia/Jakarta',
  billingDay: 1,
  invoiceDueDays: 7,
  siblingDiscountPct: 0,
  currency: 'IDR',
  locale: 'id-ID',
  sessionReminderHours: 24,
  paymentReminderDaysBefore: 3,
  overdueReminderEveryDays: 7,
}

/** Settings anyone may read, e.g. the SPA before login (branding, i18n, time). */
export const PublicSettingsSchema = Type.Pick(SettingsSchema, [
  'clubName',
  'logo',
  'primaryColor',
  'timezone',
  'currency',
  'locale',
])

export type PublicSettings = Static<typeof PublicSettingsSchema>

export const SettingsPatchSchema = Type.Partial(SettingsSchema, { additionalProperties: false })
export type SettingsPatch = Static<typeof SettingsPatchSchema>
