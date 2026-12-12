import { describe, expect, test } from 'vitest'
import { createAppI18n, initialLocale, setLocale } from '.'
import en from './en.json'
import id from './id.json'

const keys = (o: object, prefix = ''): string[] =>
  Object.entries(o).flatMap(([k, v]) =>
    v && typeof v === 'object' ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`],
  )

describe('i18n', () => {
  test('Indonesian is the default', () => {
    expect(initialLocale({ getItem: () => null })).toBe('id')
    expect(initialLocale({ getItem: () => 'fr' })).toBe('id')
  })

  test('a saved choice wins', () => {
    expect(initialLocale({ getItem: () => 'en' })).toBe('en')
  })

  test('switching saves the choice and sets the page language', () => {
    const i18n = createAppI18n('id')

    setLocale(i18n.global.locale, 'en')

    expect(i18n.global.t('auth.title')).toBe('Sign in')
    expect(localStorage.getItem('gsa.locale')).toBe('en')
    expect(document.documentElement.lang).toBe('en')
  })

  test('both languages have the same keys', () => {
    expect(keys(en).sort()).toEqual(keys(id).sort())
  })
})
