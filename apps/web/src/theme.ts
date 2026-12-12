import type { PublicSettings } from '@gsa/shared'

export const PLACEHOLDER_ICON = '/icon.svg'

/**
 * Applies the club's branding from public settings: the primary colour
 * (a CSS variable Tailwind's `primary` utilities read), page title,
 * favicon and browser theme colour.
 */
export function applyBranding(
  settings: Pick<PublicSettings, 'clubName' | 'logo' | 'primaryColor'>,
  doc: Document = document,
) {
  doc.documentElement.style.setProperty('--color-primary', settings.primaryColor)
  doc.title = settings.clubName
  doc.querySelector('meta[name="theme-color"]')?.setAttribute('content', settings.primaryColor)
  doc.querySelector('link[rel="icon"]')?.setAttribute('href', settings.logo ?? PLACEHOLDER_ICON)
}
