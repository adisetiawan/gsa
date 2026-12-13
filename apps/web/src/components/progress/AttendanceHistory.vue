<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { useLocalDate } from '@/components/schedule/dates'

type Item = NonNullable<
  Awaited<ReturnType<typeof api.api.members.attendance.get>>['data']
>['items'][number]

/** PRG-3: a Member's attendance, newest first, with the coach's remarks. */
const props = defineProps<{ memberId: string }>()
const { t } = useI18n()
const fmt = useLocalDate()
const PAGE = 10

const items = ref<Item[] | null>(null)
const failed = ref(false)
const shown = ref(PAGE)
async function load() {
  const { data } = await api.api.members.attendance.get({ query: { memberId: props.memberId } })
  failed.value = !data
  items.value = data?.items ?? []
}
void load()
const visible = computed(() => (items.value ?? []).slice(0, shown.value))
</script>

<template>
  <div>
    <p v-if="failed" role="alert" class="text-sm text-red-700">{{ t('attendance.loadFailed') }}</p>
    <p v-else-if="!items" class="text-slate-500">{{ t('app.loading') }}</p>
    <p v-else-if="items.length === 0" class="text-sm text-slate-500" data-test="attendance-empty">{{ t('attendance.history.empty') }}</p>
    <ul v-else class="flex flex-col gap-2">
      <li v-for="a in visible" :key="a.sessionId" class="rounded-xl border border-slate-200 bg-white px-3 py-2" data-test="attendance">
        <div class="flex items-baseline justify-between gap-3">
          <span class="text-sm text-slate-600 tabular-nums">
            {{ fmt(a.date, { weekday: 'short', day: 'numeric', month: 'short' }) }} · {{ a.startTime }}
          </span>
          <span
            class="shrink-0 rounded-full px-2 py-0.5 text-xs"
            :class="a.status === 'present' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700'"
            data-test="attendance-status"
          >
            {{ t(`attendance.status.${a.status}`) }}
          </span>
        </div>
        <p class="font-medium">{{ a.class.name }}</p>
        <p v-if="a.remark" class="mt-1 whitespace-pre-line text-sm text-slate-700" data-test="attendance-remark">{{ a.remark }}</p>
      </li>
    </ul>
    <button
      v-if="items && items.length > shown"
      type="button"
      class="mt-2 text-sm text-primary"
      data-test="attendance-more"
      @click="shown += PAGE"
    >
      {{ t('attendance.history.more') }}
    </button>
  </div>
</template>
