<script setup lang="ts">
import type { MemberStatus } from '@gsa/shared'
import { useI18n } from 'vue-i18n'

defineProps<{ status: MemberStatus }>()
const { t } = useI18n()
const tone: Record<MemberStatus, string> = {
  pending: 'bg-amber-100 text-amber-800',
  active: 'bg-emerald-100 text-emerald-800',
  inactive: 'bg-slate-100 text-slate-600',
}
</script>

<template>
  <span class="shrink-0 rounded-full px-2 py-0.5 text-xs" :class="tone[status]" data-test="status">
    {{ t(`members.status.${status}`) }}
  </span>
</template>
