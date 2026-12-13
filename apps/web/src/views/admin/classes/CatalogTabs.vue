<script setup lang="ts">
import { useI18n } from 'vue-i18n'

/** Switches between the catalog lists: classes, class types, membership types (CAT-1…3). */
const { t } = useI18n()
const tabs = [
  { name: 'admin.classes', label: 'classes.tabs.classes' },
  { name: 'admin.classes.types', label: 'classes.tabs.types' },
  { name: 'admin.classes.memberships', label: 'classes.tabs.memberships' },
]
</script>

<template>
  <nav :aria-label="t('nav.classes')" class="mt-3 flex flex-wrap gap-1.5">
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
