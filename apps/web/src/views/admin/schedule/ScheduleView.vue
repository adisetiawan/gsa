<script setup lang="ts">
import { addDays } from '@gsa/shared'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { api } from '@/api/client'
import { useLocalDate } from '@/components/schedule/dates'

type Week = NonNullable<Awaited<ReturnType<typeof api.api.admin.sessions.get>>['data']>
type Session = Week['items'][number]

/** SCH-2: the Monday–Sunday week in club time. `?week=` holds any day of it. */
const { t } = useI18n()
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

const fmt = useLocalDate()
const range = computed(() =>
  week.value
    ? `${fmt(week.value.startDate, { day: 'numeric', month: 'short' })} – ${fmt(week.value.endDate, { day: 'numeric', month: 'short', year: 'numeric' })}`
    : '',
)
// SCH-3: pick sessions of this week to clone. A cancelled one cannot be.
const selecting = ref(false)
const selected = ref<string[]>([])
const toggle = (id: string) => {
  selected.value = selected.value.includes(id)
    ? selected.value.filter((x) => x !== id)
    : [...selected.value, id]
}
const stopSelecting = () => {
  selecting.value = false
  selected.value = []
}
watch(requested, stopSelecting)
const cloneNext = () =>
  router.push({
    name: 'admin.schedule.clone',
    query: { ids: selected.value.join(','), week: week.value?.startDate },
  })
const cloned = computed(() => {
  const n = Number(route.query.cloned)
  return Number.isInteger(n) && n > 0 ? n : null
})

/** SCH-8: a scheduled session with a coach on leave needs cover. */
const needsCover = (s: Session) => s.onLeave.length > 0
const day = (d: string) => fmt(d, { weekday: 'short', day: 'numeric', month: 'short' })
const leavePeriod = (n: Week['leave'][number]) =>
  n.kind === 'days'
    ? `${day(n.startDate)} – ${day(n.endDate)}`
    : n.kind === 'hours'
      ? `${day(n.startDate)}, ${n.startTime}–${n.endTime}`
      : day(n.startDate)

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
      <div class="flex gap-2">
        <button
          v-if="!selecting"
          type="button"
          data-test="select"
          class="rounded-lg border border-slate-300 bg-white px-4 py-2 font-medium"
          @click="selecting = true"
        >
          {{ t('schedule.clone.start') }}
        </button>
        <RouterLink
          :to="{ name: 'admin.schedule.new', query: week ? { date: week.startDate } : {} }"
          data-test="new"
          class="rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast"
        >
          {{ t('schedule.new') }}
        </RouterLink>
      </div>
    </div>
    <p v-if="cloned" role="status" class="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800" data-test="cloned">
      {{ t('schedule.clone.done', { n: cloned }, cloned) }}
    </p>
    <p v-if="selecting" class="mt-3 text-sm text-slate-600" data-test="select-hint">{{ t('schedule.clone.pickHint') }}</p>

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

    <section v-if="week && week.leave.length > 0" class="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3" data-test="leave">
      <h2 class="text-sm font-medium text-amber-900">{{ t('schedule.leaveTitle') }}</h2>
      <ul class="mt-1 flex flex-col gap-1 text-sm text-amber-900">
        <li v-for="n in week.leave" :key="n.id" data-test="leave-notice">
          <span class="font-medium">{{ n.coach.name }}</span> · <span class="tabular-nums">{{ leavePeriod(n) }}</span> · {{ n.reason }}
        </li>
      </ul>
    </section>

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
            <component
              :is="selecting ? 'button' : RouterLink"
              v-bind="selecting
                ? { type: 'button', 'aria-pressed': selected.includes(s.id), disabled: s.status === 'cancelled', onClick: () => toggle(s.id) }
                : { to: { name: 'admin.schedule.detail', params: { id: s.id } } }"
              class="block w-full rounded-lg border bg-white px-3 py-2 text-left hover:bg-slate-50 disabled:cursor-not-allowed"
              :class="[
                s.status === 'cancelled' ? 'opacity-60 line-through decoration-slate-400' : '',
                selecting && selected.includes(s.id)
                  ? 'border-primary ring-2 ring-primary'
                  : needsCover(s)
                    ? 'border-amber-400'
                    : 'border-slate-200',
              ]"
              data-test="session"
            >
              <span class="block text-sm tabular-nums text-slate-600" data-test="time">{{ s.startTime }}–{{ s.endTime }}</span>
              <span class="block font-medium">{{ s.class.name }}</span>
              <span class="block text-xs text-slate-500">
                {{ s.class.classType.name }} ·
                <span :class="s.memberCount > s.capacity ? 'font-medium text-amber-700' : ''" data-test="filled">{{ t('schedule.filled', { n: s.memberCount, capacity: s.capacity }) }}</span>
              </span>
              <span class="block truncate text-xs text-slate-500" data-test="coaches">{{ s.coaches.map((c) => c.name).join(', ') }}</span>
              <span v-if="needsCover(s)" class="mt-1 inline-block rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900" data-test="needs-cover">
                {{ t('schedule.needsCover') }}
              </span>
              <span v-if="s.status !== 'scheduled'" class="mt-1 inline-block rounded-full px-2 py-0.5 text-xs no-underline" :class="statusTone[s.status]" data-test="status">
                {{ t(`schedule.status.${s.status}`) }}
              </span>
            </component>
          </li>
        </ul>
      </section>
    </div>

    <div
      v-if="selecting"
      class="sticky bottom-20 z-10 mt-4 flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-lg md:bottom-4"
      data-test="select-bar"
    >
      <span class="min-w-0 flex-1 text-sm" aria-live="polite" data-test="selected">
        {{ t('schedule.clone.selected', { n: selected.length }, selected.length) }}
      </span>
      <button type="button" class="px-3 py-1.5 text-sm text-slate-600" data-test="select-cancel" @click="stopSelecting">
        {{ t('members.edit.cancel') }}
      </button>
      <button
        type="button"
        data-test="clone-next"
        :disabled="selected.length === 0"
        class="rounded-lg bg-primary px-4 py-1.5 font-medium text-primary-contrast disabled:opacity-60"
        @click="cloneNext"
      >
        {{ t('schedule.clone.next') }}
      </button>
    </div>
  </section>
</template>
