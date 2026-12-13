<script setup lang="ts">
import { addDays } from '@gsa/shared'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { api } from '@/api/client'

type Week = NonNullable<Awaited<ReturnType<typeof api.api.admin.sessions.get>>['data']>
type Session = Week['items'][number]

/** SCH-2: the Monday–Sunday week in club time. `?week=` holds any day of it. */
const { t, locale } = useI18n()
const route = useRoute()
const router = useRouter()

const week = ref<Week | null>(null)
const failed = ref(false)
const requested = computed(() =>
  typeof route.query.week === 'string' ? route.query.week : undefined,
)

let seq = 0
async function load() {
  const mine = ++seq
  const { data } = await api.api.admin.sessions.get({
    query: requested.value ? { week: requested.value } : {},
  })
  if (mine !== seq) return // a newer week answered first
  failed.value = !data
  week.value = data ?? null
}
watch(requested, load, { immediate: true })

const go = (offset: number) =>
  week.value && router.push({ query: { week: addDays(week.value.startDate, offset) } })

const days = computed(() => {
  const w = week.value
  if (!w) return []
  return Array.from({ length: 7 }, (_, i) => {
    const date = addDays(w.startDate, i)
    return { date, sessions: w.items.filter((s) => s.date === date) }
  })
})

const tag = () => (locale.value === 'id' ? 'id-ID' : 'en-GB')
const fmt = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(tag(), { ...options, timeZone: 'UTC' }).format(
    new Date(`${date}T00:00:00Z`),
  )
const range = computed(() =>
  week.value
    ? `${fmt(week.value.startDate, { day: 'numeric', month: 'short' })} – ${fmt(week.value.endDate, { day: 'numeric', month: 'short', year: 'numeric' })}`
    : '',
)
const statusTone: Record<Session['status'], string> = {
  scheduled: '',
  cancelled: 'bg-slate-200 text-slate-700',
  completed: 'bg-emerald-100 text-emerald-800',
}
</script>

<template>
  <section>
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h1 class="text-2xl font-semibold">{{ t('nav.schedule') }}</h1>
      <RouterLink
        :to="{ name: 'admin.schedule.new', query: week ? { date: week.startDate } : {} }"
        data-test="new"
        class="rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast"
      >
        {{ t('schedule.new') }}
      </RouterLink>
    </div>

    <div class="mt-4 flex items-center gap-2">
      <button type="button" data-test="prev" class="rounded-lg border border-slate-300 bg-white px-3 py-1.5" :aria-label="t('schedule.prev')" @click="go(-7)">‹</button>
      <p class="min-w-0 flex-1 text-center font-medium tabular-nums" data-test="range" aria-live="polite">{{ range }}</p>
      <button type="button" data-test="next" class="rounded-lg border border-slate-300 bg-white px-3 py-1.5" :aria-label="t('schedule.next')" @click="go(7)">›</button>
      <button
        v-if="requested"
        type="button"
        data-test="today"
        class="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
        @click="router.push({ query: {} })"
      >
        {{ t('schedule.thisWeek') }}
      </button>
    </div>
    <p v-if="week" class="mt-1 text-center text-xs text-slate-500" data-test="timezone">
      {{ t('schedule.timezone', { tz: week.timezone }) }}
    </p>

    <p v-if="failed" role="alert" class="mt-4 text-sm text-red-700">{{ t('schedule.loadFailed') }}</p>
    <div v-else-if="!week" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <div v-else class="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-7 lg:gap-2">
      <section v-for="d in days" :key="d.date" class="min-w-0" data-test="day" :data-date="d.date">
        <div class="flex items-center justify-between gap-2 border-b border-slate-200 pb-1">
          <h2 class="text-sm font-medium">
            <span class="lg:hidden">{{ fmt(d.date, { weekday: 'long' }) }}</span>
            <span class="hidden lg:inline">{{ fmt(d.date, { weekday: 'short' }) }}</span>
            <span class="ml-1 font-normal text-slate-500 tabular-nums">{{ fmt(d.date, { day: 'numeric', month: 'short' }) }}</span>
          </h2>
          <RouterLink
            :to="{ name: 'admin.schedule.new', query: { date: d.date } }"
            class="rounded px-2 text-lg leading-none text-primary"
            :aria-label="t('schedule.newOn', { day: fmt(d.date, { weekday: 'long', day: 'numeric', month: 'long' }) })"
            data-test="add"
          >
            +
          </RouterLink>
        </div>
        <p v-if="d.sessions.length === 0" class="py-2 text-sm text-slate-400" data-test="none">{{ t('schedule.none') }}</p>
        <ul v-else class="mt-2 flex flex-col gap-2">
          <li v-for="s in d.sessions" :key="s.id">
            <RouterLink
              :to="{ name: 'admin.schedule.detail', params: { id: s.id } }"
              class="block rounded-lg border border-slate-200 bg-white px-3 py-2 hover:bg-slate-50"
              :class="s.status === 'cancelled' ? 'opacity-60 line-through decoration-slate-400' : ''"
              data-test="session"
            >
              <span class="block text-sm tabular-nums text-slate-600" data-test="time">{{ s.startTime }}–{{ s.endTime }}</span>
              <span class="block font-medium">{{ s.class.name }}</span>
              <span class="block text-xs text-slate-500">
                {{ s.class.classType.name }} · {{ t('schedule.capacity', { n: s.capacity }) }}
              </span>
              <span class="block truncate text-xs text-slate-500" data-test="coaches">{{ s.coaches.map((c) => c.name).join(', ') }}</span>
              <span v-if="s.status !== 'scheduled'" class="mt-1 inline-block rounded-full px-2 py-0.5 text-xs no-underline" :class="statusTone[s.status]" data-test="status">
                {{ t(`schedule.status.${s.status}`) }}
              </span>
            </RouterLink>
          </li>
        </ul>
      </section>
    </div>
  </section>
</template>
