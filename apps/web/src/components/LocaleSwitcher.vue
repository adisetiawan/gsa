<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { LOCALES, type Locale, setLocale } from '@/i18n'

const { t, locale } = useI18n()
const choose = (code: Locale) => setLocale(locale, code)
</script>

<template>
  <div role="group" :aria-label="t('locale.label')" class="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-sm">
    <button
      v-for="code in LOCALES"
      :key="code"
      type="button"
      :aria-pressed="locale === code"
      :title="t(`locale.${code}`)"
      class="rounded-md px-2.5 py-1 font-medium uppercase transition-colors"
      :class="locale === code ? 'bg-primary text-primary-contrast' : 'text-slate-600 hover:bg-slate-100'"
      @click="choose(code)"
    >
      {{ code }}
    </button>
  </div>
</template>
