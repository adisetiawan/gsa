import { CURRENCIES, type CurrencyCode, formatMoney } from '@gsa/shared'
import { computed } from 'vue'
import { useBrandingStore } from '@/stores/branding'

/** The club currency: format minor units, and turn what was typed (major units) into minor units. */
export function useMoney() {
  const branding = useBrandingStore()
  const currency = computed(() => branding.settings.currency as CurrencyCode)
  const exponent = computed(() => CURRENCIES[currency.value].exponent)
  return {
    currency,
    exponent,
    format: (minor: number) => formatMoney(minor, currency.value, branding.settings.locale),
    /** `"450000"` → 450000 for IDR; `"12.50"` → 1250 for USD. Null for anything else. */
    toMinor(typed: string | number): number | null {
      const text = String(typed).trim()
      const pattern =
        exponent.value > 0 ? new RegExp(`^\\d+(\\.\\d{1,${exponent.value}})?$`) : /^\d+$/
      if (!pattern.test(text)) return null
      return Math.round(Number(text) * 10 ** exponent.value)
    },
    toMajor: (minor: number) => (minor / 10 ** exponent.value).toFixed(exponent.value),
  }
}
