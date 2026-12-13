<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { byDate, useLocalDate } from '@/components/schedule/dates'

type Session = NonNullable<
  Awaited<ReturnType<typeof api.api.sessions.upcoming.get>>['data']
>['items'][number]

/** SCH-5: upcoming sessions of the holder's own Members. */
const { t } = useI18n()
const fmt = useLocalDate()
const items = ref<Session[] | null>(null)
const failed = ref(false)

async function load() {
  const { data } = await api.api.sessions.upcoming.get({ query: {} })
  failed.value = !data
  items.value = data?.items ?? []
}
void load()

const days = computed(() => byDate(items.value ?? []))
</script>

<template>
  <section class="max-w-2xl">
    <h1 class="text-2xl font-semibold">{{ t('nav.schedule') }}</h1>
    <p class="mt-1 text-sm text-slate-600">{{ t('schedule.upcoming.intro') }}</p>

    <p v-if="failed" role="alert" class="mt-4 text-sm text-red-700">{{ t('schedule.loadFailed') }}</p>
    <div v-else-if="!items" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <p v-else-if="items.length === 0" class="mt-4 text-slate-500" data-test="empty">{{ t('schedule.upcoming.empty') }}</p>

    <div v-for="d in days" :key="d.date" class="mt-5" data-test="day" :data-date="d.date">
      <h2 class="text-sm font-medium text-slate-700">{{ fmt(d.date, { weekday: 'long', day: 'numeric', month: 'long' }) }}</h2>
      <article
        v-for="s in d.items"
        :key="s.id"
        class="mt-2 rounded-xl border border-slate-200 bg-white px-4 py-3"
        :class="s.status === 'cancelled' ? 'opacity-60' : ''"
        data-test="session"
      >
        <div class="flex items-baseline justify-between gap-3">
          <span class="font-medium tabular-nums" data-test="time">{{ s.startTime }}–{{ s.endTime }}</span>
          <span v-if="s.status !== 'scheduled'" class="rounded-full bg-slate-200 px-2 py-0.5 text-xs text-slate-700" data-test="status">
            {{ t(`schedule.status.${s.status}`) }}
          </span>
        </div>
        <p class="font-medium">{{ s.class.name }}</p>
        <p class="text-sm text-slate-500" data-test="coaches">{{ s.coaches.map((c) => c.name).join(', ') }}</p>
        <p class="mt-1 text-sm" data-test="members">{{ s.members.map((m) => m.name).join(', ') }}</p>
      </article>
    </div>
  </section>
</template>
