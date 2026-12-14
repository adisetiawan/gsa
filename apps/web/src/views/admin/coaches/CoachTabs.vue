<script setup lang="ts">
import { useI18n } from 'vue-i18n'

/** Switches between the coach pages: the weekly hours report (PAY-3) and the rates (PAY-1). */
const { t } = useI18n()
const tabs = [
  { name: 'admin.coaches', label: 'payReport.tab' },
  { name: 'admin.coaches.rates', label: 'rates.tab' },
]
</script>

<template>
  <nav :aria-label="t('nav.coaches')" class="mt-3 flex flex-wrap gap-1.5">
    <RouterLink
      v-for="tab in tabs"
      :key="tab.name"
      :to="{ name: tab.name }"
      exact-active-class="border-primary bg-primary-soft font-medium text-primary"
      class="rounded-full border border-slate-300 px-3 py-1 text-sm text-slate-600"
      :data-test="`tab-${tab.name}`"
    >
      {{ t(tab.label) }}
    </RouterLink>
  </nav>
</template>
