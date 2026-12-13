<script setup lang="ts">
import { useI18n } from 'vue-i18n'

/** Switches between skills, levels and skill categories (CAT-4). */
const { t } = useI18n()
const tabs = [
  { name: 'admin.skills', label: 'skills.tabs.skills' },
  { name: 'admin.skills.levels', label: 'skills.tabs.levels' },
  { name: 'admin.skills.categories', label: 'skills.tabs.categories' },
]
</script>

<template>
  <nav :aria-label="t('nav.skills')" class="mt-3 flex flex-wrap gap-1.5">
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
