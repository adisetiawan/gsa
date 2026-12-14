<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { api } from '@/api/client'
import { useMoney } from '@/components/money'
import { useSessionStore } from '@/stores/session'

type Overview = NonNullable<Awaited<ReturnType<typeof api.api.admin.dashboard.get>>['data']>

/** DSH-1: what needs attention, each count linking to the list it counts. */
const { t, locale } = useI18n()
const money = useMoney()
const session = useSessionStore()
const isOwner = computed(() => session.roles.includes('owner'))

const o = ref<Overview | null>(null)
const failed = ref(false)
async function load() {
  const { data } = await api.api.admin.dashboard.get({ query: {} })
  failed.value = !data
  o.value = data ?? null
}
void load()

const hours = (minutes: number) =>
  new Intl.NumberFormat(locale.value, { maximumFractionDigits: 2 }).format(minutes / 60)
const card = 'block rounded-xl bg-white px-4 py-3 ring-1 ring-slate-200'
/** Amber when something waits on staff, plain when it is zero. */
const tone = (n: number) => (n > 0 ? 'text-amber-800' : 'text-slate-400')
</script>

<template>
  <section class="max-w-3xl">
    <h1 class="text-2xl font-semibold">{{ t('nav.dashboard') }}</h1>
    <p v-if="failed" role="alert" class="mt-4 text-sm text-red-700">{{ t('dashboard.loadFailed') }}</p>
    <div v-else-if="!o" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <template v-else>
      <p
        v-if="o.gateway !== 'working'"
        role="status"
        class="mt-4 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200"
        data-test="gateway-alert"
      >
        <span class="font-medium">{{ t('dashboard.gatewayDown', { state: t(`whatsapp.state.${o.gateway}`) }) }}</span>
        <RouterLink v-if="isOwner" :to="{ name: 'admin.whatsapp' }" class="ml-1 underline" data-test="gateway-link">{{ t('dashboard.openWhatsapp') }}</RouterLink>
        <span v-else class="ml-1">{{ t('dashboard.tellOwner') }}</span>
      </p>

      <div class="mt-4 grid gap-3 sm:grid-cols-2">
        <RouterLink :to="{ name: 'admin.members', query: { status: 'pending' } }" :class="card" data-test="pending">
          <span class="block text-sm text-slate-600">{{ t('dashboard.pending') }}</span>
          <span class="block text-2xl font-semibold tabular-nums" :class="tone(o.pendingRegistrations)">{{ o.pendingRegistrations }}</span>
        </RouterLink>

        <div :class="card" data-test="cover">
          <span class="block text-sm text-slate-600">{{ t('dashboard.cover') }}</span>
          <span class="mt-1 flex gap-4">
            <RouterLink :to="{ name: 'admin.schedule' }" class="min-w-0" data-test="cover-this">
              <span class="text-2xl font-semibold tabular-nums" :class="tone(o.needsCover.thisWeek.count)">{{ o.needsCover.thisWeek.count }}</span>
              <span class="ml-1 text-sm text-slate-600 underline">{{ t('dashboard.thisWeek') }}</span>
            </RouterLink>
            <RouterLink :to="{ name: 'admin.schedule', query: { week: o.needsCover.nextWeek.startDate } }" class="min-w-0" data-test="cover-next">
              <span class="text-2xl font-semibold tabular-nums" :class="tone(o.needsCover.nextWeek.count)">{{ o.needsCover.nextWeek.count }}</span>
              <span class="ml-1 text-sm text-slate-600 underline">{{ t('dashboard.nextWeek') }}</span>
            </RouterLink>
          </span>
        </div>

        <RouterLink :to="{ name: 'admin.billing', query: { status: 'issued' } }" :class="card" data-test="unpaid">
          <span class="block text-sm text-slate-600">{{ t('dashboard.unpaid', { n: o.invoices.unpaid.count }, o.invoices.unpaid.count) }}</span>
          <span class="block text-2xl font-semibold tabular-nums" :class="o.invoices.unpaid.count > 0 ? 'text-slate-900' : 'text-slate-400'">{{ money.format(o.invoices.unpaid.balance) }}</span>
        </RouterLink>

        <RouterLink :to="{ name: 'admin.billing', query: { status: 'overdue' } }" :class="card" data-test="overdue">
          <span class="block text-sm text-slate-600">{{ t('dashboard.overdue', { n: o.invoices.overdue.count }, o.invoices.overdue.count) }}</span>
          <span class="block text-2xl font-semibold tabular-nums" :class="o.invoices.overdue.count > 0 ? 'text-red-700' : 'text-slate-400'">{{ money.format(o.invoices.overdue.balance) }}</span>
        </RouterLink>

        <RouterLink :to="{ name: 'admin.uncovered' }" :class="card" data-test="uncovered">
          <span class="block text-sm text-slate-600">{{ t('dashboard.uncovered') }}</span>
          <span class="block text-2xl font-semibold tabular-nums" :class="tone(o.uncoveredAttendance)">{{ o.uncoveredAttendance }}</span>
        </RouterLink>

        <RouterLink :to="{ name: 'admin.messages' }" :class="card" data-test="failed">
          <span class="block text-sm text-slate-600">{{ t('dashboard.failedMessages') }}</span>
          <span class="block text-2xl font-semibold tabular-nums" :class="o.failedMessages.count > 0 ? 'text-red-700' : 'text-slate-400'">{{ o.failedMessages.count }}</span>
        </RouterLink>

        <component :is="isOwner ? RouterLink : 'div'" v-bind="isOwner ? { to: { name: 'admin.whatsapp' } } : {}" :class="card" data-test="gateway">
          <span class="block text-sm text-slate-600">{{ t('nav.whatsapp') }}</span>
          <span class="block text-lg font-semibold" :class="o.gateway === 'working' ? 'text-emerald-700' : 'text-red-700'">{{ t(`whatsapp.state.${o.gateway}`) }}</span>
        </component>

        <RouterLink :to="{ name: 'admin.coaches' }" :class="card" data-test="hours">
          <span class="block text-sm text-slate-600">{{ t('dashboard.coachHours') }}</span>
          <span class="block text-2xl font-semibold tabular-nums">{{ t('dashboard.hours', { n: hours(o.coachHours.minutes) }) }}</span>
          <span class="block text-sm text-slate-600 tabular-nums">
            {{ t('payReport.summary', { sessions: o.coachHours.sessions, hours: hours(o.coachHours.minutes) }) }} · {{ money.format(o.coachHours.amount) }}
          </span>
          <span v-if="o.coachHours.unrated > 0" class="block text-sm text-amber-800" data-test="hours-unrated">{{ t('dashboard.unrated', { n: o.coachHours.unrated }, o.coachHours.unrated) }}</span>
        </RouterLink>
      </div>

      <h2 class="mt-6 font-medium">{{ t('dashboard.byType') }}</h2>
      <p class="text-sm text-slate-600">{{ t('dashboard.byTypeNote') }}</p>
      <p v-if="o.membersByType.length === 0" class="mt-2 text-slate-500" data-test="no-types">{{ t('dashboard.noTypes') }}</p>
      <ul v-else class="mt-2 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
        <li v-for="m in o.membersByType" :key="m.membershipType.id" data-test="type">
          <RouterLink :to="{ name: 'admin.members', query: { type: m.membershipType.id, status: 'active' } }" class="flex items-center justify-between gap-3 px-4 py-2.5">
            <span class="min-w-0">
              {{ m.membershipType.name }}
              <span v-if="m.archived" class="text-sm text-slate-500">({{ t('dashboard.archived') }})</span>
            </span>
            <span class="font-semibold tabular-nums">{{ m.count }}</span>
          </RouterLink>
        </li>
      </ul>
    </template>
  </section>
</template>
