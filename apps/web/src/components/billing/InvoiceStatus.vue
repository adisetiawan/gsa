<script setup lang="ts">
import { useI18n } from 'vue-i18n'

/** An invoice's status (BIL-1); an overdue unpaid one says so instead. */
defineProps<{ status: 'draft' | 'issued' | 'paid' | 'void'; overdue?: boolean }>()
const { t } = useI18n()
const tone = {
  draft: 'bg-slate-100 text-slate-700',
  issued: 'bg-amber-100 text-amber-900',
  paid: 'bg-emerald-100 text-emerald-800',
  void: 'bg-slate-200 text-slate-600',
} as const
</script>

<template>
  <span
    class="inline-block rounded-full px-2 py-0.5 text-xs font-medium"
    :class="overdue ? 'bg-red-100 text-red-800' : tone[status]"
    data-test="status"
  >
    {{ overdue ? t('billing.status.overdue') : t(`billing.status.${status}`) }}
  </span>
</template>
