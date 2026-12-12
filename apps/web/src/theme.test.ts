import { describe, expect, test } from 'vitest'
import { applyBranding, PLACEHOLDER_ICON } from './theme'

describe('applyBranding', () => {
  test('sets colour, title, theme colour and icon', () => {
    document.head.innerHTML = '<meta name="theme-color" content="#000"><link rel="icon" href="x">'

    applyBranding({ clubName: 'Garuda Gym', logo: null, primaryColor: '#e11d48' })

    expect(document.documentElement.style.getPropertyValue('--color-primary')).toBe('#e11d48')
    expect(document.title).toBe('Garuda Gym')
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe(
      '#e11d48',
    )
    expect(document.querySelector('link[rel="icon"]')?.getAttribute('href')).toBe(PLACEHOLDER_ICON)
  })

  test('uses the logo as the icon once set', () => {
    document.head.innerHTML = '<link rel="icon" href="x">'
    applyBranding({ clubName: 'G', logo: '/uploads/logo.png', primaryColor: '#000000' })
    expect(document.querySelector('link[rel="icon"]')?.getAttribute('href')).toBe(
      '/uploads/logo.png',
    )
  })
})
