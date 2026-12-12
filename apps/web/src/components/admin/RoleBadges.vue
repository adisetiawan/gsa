<script setup lang="ts">
import type { Role } from '@gsa/shared'
import { useI18n } from 'vue-i18n'

defineProps<{ roles: readonly Role[]; hasPin?: boolean; locked?: boolean }>()
const { t } = useI18n()
</script>

<template>
  <span class="flex flex-wrap gap-1">
    <span
      v-for="role in roles"
      :key="role"
      class="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700"
      >{{ t(`roles.${role}`) }}</span
    >
    <span
      v-if="hasPin === false"
      data-test="no-pin"
      class="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800"
      >{{ t('accounts.noPin') }}</span
    >
    <span
      v-if="locked"
      data-test="locked"
      class="rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-800"
      >{{ t('accounts.locked') }}</span
    >
  </span>
</template>
