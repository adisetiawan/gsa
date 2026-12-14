<script setup lang="ts">
import { addDays } from '@gsa/shared'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { api } from '@/api/client'
import { useMoney } from '@/components/money'
import { useLocalDate } from '@/components/schedule/dates'
import CoachTabs from './CoachTabs.vue'

type Report = NonNullable<Awaited<ReturnType<typeof api.api.admin.pay.report.get>>['data']>

/** PAY-3: hours and earnings per coach for a Monday–Sunday club week. `?week=` holds any day of it. */
const { t, locale } = useI18n()
const money = useMoney()
const route = useRoute()
const router = useRouter()

const report = ref<Report | null>(null)
const failed = ref(false)
const requested = computed(() =>
  typeof route.query.week === 'string' ? route.query.week : undefined,
)

let seq = 0
async function load() {
  const mine = ++seq
  const { data } = await api.api.admin.pay.report.get({
    query: requested.value ? { week: requested.value } : {},
  })
  if (mine !== seq) return // a newer week answered first
  failed.value = !data
  report.value = data ?? null
}
watch(requested, load, { immediate: true })

const go = (offset: number) =>
  report.value && router.push({ query: { week: addDays(report.value.startDate, offset) } })

const fmt = useLocalDate()
const range = computed(() =>
  report.value
    ? `${fmt(report.value.startDate, { day: 'numeric', month: 'short' })} – ${fmt(report.value.endDate, { day: 'numeric', month: 'short', year: 'numeric' })}`
    : '',
)
const hours = (minutes: number) =>
  new Intl.NumberFormat(locale.value, { maximumFractionDigits: 2 }).format(minutes / 60)
/** A plain link: the browser downloads it with the session cookie. */
const csvUrl = computed(() =>
  report.value
    ? `/api/admin/pay/report.csv?week=${report.value.startDate}&lang=${locale.value === 'en' ? 'en' : 'id'}`
    : '',
)
</script>

<template>
  <section class="max-w-2xl">
    <h1 class="text-2xl font-semibold">{{ t('nav.coaches') }}</h1>
    <CoachTabs />

    <div class="mt-4 flex items-center gap-2">
      <button type="button" data-test="prev" class="rounded-lg border border-slate-300 bg-white px-3 py-1.5" :aria-label="t('schedule.prev')" @click="go(-7)">‹</button>
      <p class="min-w-0 flex-1 text-center font-medium tabular-nums" data-test="range" aria-live="polite">{{ range }}</p>
      <button type="button" data-test="next" class="rounded-lg border border-slate-300 bg-white px-3 py-1.5" :aria-label="t('schedule.next')" @click="go(7)">›</button>
      <button v-if="requested" type="button" data-test="this-week" class="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm" @click="router.push({ query: {} })">
        {{ t('schedule.thisWeek') }}
      </button>
    </div>
    <p v-if="report" class="mt-1 text-center text-xs text-slate-500">{{ t('payReport.note', { tz: report.timezone }) }}</p>

    <p v-if="failed" role="alert" class="mt-4 text-sm text-red-700">{{ t('payReport.loadFailed') }}</p>
    <div v-else-if="!report" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <template v-else>
      <div class="mt-4 flex items-center justify-between gap-3 rounded-xl bg-white px-4 py-3 ring-1 ring-slate-200" data-test="totals">
        <span class="text-sm text-slate-600">
          {{ t('payReport.summary', { sessions: report.totals.sessions, hours: hours(report.totals.minutes) }) }}
        </span>
        <span class="font-semibold tabular-nums" data-test="total-amount">{{ money.format(report.totals.amount) }}</span>
      </div>
      <p v-if="report.totals.unrated > 0" class="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" data-test="unrated">
        {{ t('payReport.unrated', { n: report.totals.unrated }, report.totals.unrated) }}
      </p>

      <p v-if="report.coaches.length === 0" class="mt-4 text-slate-500" data-test="empty">{{ t('payReport.empty') }}</p>
      <article v-for="c in report.coaches" :key="c.coach.id" class="mt-3 rounded-xl border border-slate-200 bg-white" data-test="coach">
        <header class="flex items-baseline justify-between gap-3 border-b border-slate-200 px-4 py-2">
          <h2 class="font-medium">{{ c.coach.name }}</h2>
          <span class="font-semibold tabular-nums" data-test="coach-amount">{{ money.format(c.amount) }}</span>
        </header>
        <ul class="divide-y divide-slate-100">
          <li v-for="ct in c.classTypes" :key="ct.classType.id" class="flex items-baseline justify-between gap-3 px-4 py-2 text-sm" data-test="line">
            <span class="min-w-0">
              <span class="block">{{ ct.classType.name }}</span>
              <span class="block text-slate-500">
                {{ t('payReport.summary', { sessions: ct.sessions, hours: hours(ct.minutes) }) }}
                <span v-if="ct.unrated > 0" class="text-amber-800" data-test="line-unrated">· {{ t('payReport.noRate') }}</span>
              </span>
            </span>
            <span class="shrink-0 tabular-nums">{{ money.format(ct.amount) }}</span>
          </li>
        </ul>
      </article>

      <a
        v-if="report.coaches.length > 0"
        :href="csvUrl"
        download
        class="mt-4 inline-block rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium"
        data-test="csv"
      >
        {{ t('payReport.csv') }}
      </a>
    </template>
  </section>
</template>
