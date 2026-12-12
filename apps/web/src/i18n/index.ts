import { createI18n } from 'vue-i18n'
import en from './en.json'
import id from './id.json'

export const LOCALES = ['id', 'en'] as const
export type Locale = (typeof LOCALES)[number]
export type MessageSchema = typeof id

const STORAGE_KEY = 'gsa.locale'

export const isLocale = (value: unknown): value is Locale => LOCALES.includes(value as Locale)

/**
 * The saved choice, else Indonesian. Until accounts exist (T10) the choice
 * lives in localStorage; after sign-in the Account's locale wins.
 */
export function initialLocale(
  storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage,
): Locale {
  const saved = storage?.getItem(STORAGE_KEY)
  return isLocale(saved) ? saved : 'id'
}

export function createAppI18n(locale: Locale = initialLocale()) {
  return createI18n<[MessageSchema], Locale, false>({
    legacy: false,
    locale,
    fallbackLocale: 'id',
    messages: { id, en },
  })
}

export type AppI18n = ReturnType<typeof createAppI18n>

/** Switches the UI language and remembers it. Pass `useI18n().locale` or `i18n.global.locale`. */
export function setLocale(current: { value: string }, locale: Locale) {
  current.value = locale
  globalThis.localStorage?.setItem(STORAGE_KEY, locale)
  if (typeof document !== 'undefined') document.documentElement.lang = locale
}
