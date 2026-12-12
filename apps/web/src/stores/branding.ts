import { DEFAULT_SETTINGS, type PublicSettings } from '@gsa/shared'
import { defineStore } from 'pinia'
import { ref } from 'vue'
import { api } from '@/api/client'
import { applyBranding } from '@/theme'

const PLACEHOLDER: PublicSettings = {
  clubName: DEFAULT_SETTINGS.clubName,
  logo: DEFAULT_SETTINGS.logo,
  primaryColor: DEFAULT_SETTINGS.primaryColor,
  timezone: DEFAULT_SETTINGS.timezone,
  currency: DEFAULT_SETTINGS.currency,
  locale: DEFAULT_SETTINGS.locale,
}

/** Club branding, readable before sign-in. Neutral placeholders until loaded or set. */
export const useBrandingStore = defineStore('branding', () => {
  const settings = ref<PublicSettings>(PLACEHOLDER)

  async function load() {
    const { data } = await api.api.settings.public.get()
    if (data) settings.value = data
    applyBranding(settings.value)
  }

  return { settings, load }
})
