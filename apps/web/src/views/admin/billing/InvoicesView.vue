<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { api } from '@/api/client'
import InvoiceStatus from '@/components/billing/InvoiceStatus.vue'
import { useMoney } from '@/components/money'
import { useLocalDate } from '@/components/schedule/dates'

type Page = NonNullable<Awaited<ReturnType<typeof api.api.admin.invoices.get>>['data']>

/** BIL-1, BIL-2: every invoice, by status; overdue ones oldest due first. */
const PAGE = 50
const TABS = ['', 'issued', 'overdue', 'paid', 'draft', 'void'] as const
type Tab = (typeof TABS)[number]
const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const money = useMoney()
const fmt = useLocalDate()

// The tab lives in the URL, so the dashboard can link to `?status=overdue`.
const tab = computed<Tab>(() =>
  TABS.includes(route.query.status as Tab) ? (route.query.status as Tab) : '',
)
const q = ref('')
const items = ref<Page['items'] | null>(null)
const total = ref(0)
const sums = ref<Page['sums']>({ total: 0, paid: 0, balance: 0 })
const failed = ref(false)
const loadingMore = ref(false)

let seq = 0
async function load(offset = 0) {
  const mine = ++seq
  const { data } = await api.api.admin.invoices.get({
    query: {
      ...(q.value.trim() ? { q: q.value.trim() } : {}),
      ...(tab.value === 'overdue' ? { overdue: true } : tab.value ? { status: tab.value } : {}),
      limit: PAGE,
      offset,
    },
  })
  if (mine !== seq) return // a newer search answered first
  failed.value = !data
  if (!data) return
  items.value = offset === 0 ? data.items : [...(items.value ?? []), ...data.items]
  total.value = data.total
  sums.value = data.sums
}
async function more() {
  loadingMore.value = true
  try {
    await load(items.value?.length ?? 0)
  } finally {
    loadingMore.value = false
  }
}

let timer: ReturnType<typeof setTimeout> | undefined
watch(q, () => {
  clearTimeout(timer)
  timer = setTimeout(() => load(), 250)
})
watch(tab, () => load())
onUnmounted(() => clearTimeout(timer))
void load()

const pick = (value: Tab) =>
  router.replace({ query: { ...route.query, status: value || undefined } })
const date = (d: string) => fmt(d, { day: 'numeric', month: 'short', year: 'numeric' })
const showSums = computed(() => tab.value !== 'void' && tab.value !== 'draft')
</script>

<template>
  <section class="max-w-3xl">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h1 class="text-2xl font-semibold">{{ t('nav.billing') }}</h1>
      <RouterLink
        :to="{ name: 'admin.billing.new' }"
        data-test="new"
        class="rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast"
      >
        {{ t('billing.new') }}
      </RouterLink>
    </div>

    <label class="mt-5 block">
      <span class="sr-only">{{ t('billing.search') }}</span>
      <input
        v-model="q"
        name="q"
        type="search"
        :placeholder="t('billing.search')"
        class="w-full rounded-lg border border-slate-300 px-3 py-2"
      />
    </label>

    <nav :aria-label="t('billing.statusFilter')" class="mt-3 flex flex-wrap gap-1.5">
      <button
        v-for="value in TABS"
        :key="value"
        type="button"
        :data-test="`tab-${value || 'all'}`"
        :aria-pressed="tab === value"
        class="shrink-0 rounded-full border px-3 py-1 text-sm"
        :class="tab === value ? 'border-primary bg-primary-soft font-medium text-primary' : 'border-slate-300 text-slate-600'"
        @click="pick(value)"
      >
        {{ t(`billing.tabs.${value || 'all'}`) }}
      </button>
    </nav>

    <p v-if="failed" role="alert" class="mt-4 text-sm text-red-700">{{ t('billing.loadFailed') }}</p>
    <div v-else-if="!items" class="mt-6 text-slate-500">{{ t('app.loading') }}</div>
    <template v-else>
      <dl v-if="showSums && items.length > 0" class="mt-4 grid grid-cols-3 gap-2 text-center" data-test="sums">
        <div class="rounded-lg bg-slate-50 px-2 py-2">
          <dt class="text-xs text-slate-500">{{ t('billing.total') }}</dt>
          <dd class="font-medium tabular-nums" data-test="sum-total">{{ money.format(sums.total) }}</dd>
        </div>
        <div class="rounded-lg bg-slate-50 px-2 py-2">
          <dt class="text-xs text-slate-500">{{ t('billing.paid') }}</dt>
          <dd class="font-medium tabular-nums" data-test="sum-paid">{{ money.format(sums.paid) }}</dd>
        </div>
        <div class="rounded-lg bg-slate-50 px-2 py-2">
          <dt class="text-xs text-slate-500">{{ t('billing.balance') }}</dt>
          <dd class="font-medium tabular-nums" data-test="sum-balance">{{ money.format(sums.balance) }}</dd>
        </div>
      </dl>
      <p v-if="items.length === 0" class="mt-6 text-slate-500" data-test="empty">{{ t('billing.empty') }}</p>
      <ul v-else class="mt-4 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
        <li v-for="inv in items" :key="inv.id">
          <RouterLink
            :to="{ name: 'admin.billing.detail', params: { id: inv.id } }"
            class="flex items-start justify-between gap-3 px-4 py-3 hover:bg-slate-50"
            data-test="invoice"
          >
            <span class="min-w-0">
              <span class="block truncate font-medium" data-test="account">{{ inv.account.name }}</span>
              <span class="block text-sm text-slate-500">
                <span class="tabular-nums" data-test="number">{{ inv.number ?? t('billing.noNumber') }}</span>
                <template v-if="inv.dueDate">
                  ·
                  <span :class="inv.overdue ? 'font-medium text-red-700' : ''" data-test="due">{{ t('billing.due', { date: date(inv.dueDate) }) }}</span>
                </template>
              </span>
            </span>
            <span class="flex shrink-0 flex-col items-end gap-1">
              <span class="font-medium tabular-nums" :class="inv.status === 'void' ? 'text-slate-400 line-through' : ''" data-test="amount">
                {{ money.format(inv.total) }}
              </span>
              <span v-if="inv.status === 'issued' && inv.paid > 0" class="text-xs text-slate-500 tabular-nums" data-test="left">
                {{ t('billing.left', { amount: money.format(inv.balance) }) }}
              </span>
              <InvoiceStatus :status="inv.status" :overdue="inv.overdue" />
            </span>
          </RouterLink>
        </li>
      </ul>
      <template v-if="items.length > 0">
        <p class="mt-3 text-center text-sm text-slate-500" data-test="shown">
          {{ t('billing.shown', { shown: items.length, total }) }}
        </p>
        <button
          v-if="items.length < total"
          type="button"
          data-test="load-more"
          :disabled="loadingMore"
          class="mx-auto mt-2 block rounded-lg border border-slate-300 px-4 py-2 text-sm disabled:opacity-60"
          @click="more"
        >
          {{ t('billing.more') }}
        </button>
      </template>
    </template>
  </section>
</template>
