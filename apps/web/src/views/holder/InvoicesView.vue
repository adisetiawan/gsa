<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import InvoiceStatus from '@/components/billing/InvoiceStatus.vue'
import { useMoney } from '@/components/money'
import { useLocalDate } from '@/components/schedule/dates'

type Page = NonNullable<Awaited<ReturnType<typeof api.api.invoices.get>>['data']>
type Pack = NonNullable<
  Awaited<ReturnType<typeof api.api.invoices.credits.get>>['data']
>['items'][number]

/** BIL-9: the family's invoices and what is left to pay, and its packs' sessions left. */
const { t } = useI18n()
const money = useMoney()
const fmt = useLocalDate()

const page = ref<Page | null>(null)
const packs = ref<Pack[]>([])
const failed = ref(false)

async function load() {
  const [invoices, credits] = await Promise.all([
    api.api.invoices.get({ query: {} }),
    api.api.invoices.credits.get({ query: {} }),
  ])
  failed.value = !invoices.data
  page.value = invoices.data ?? null
  packs.value = credits.data?.items ?? []
}
void load()

const date = (d: string) => fmt(d, { day: 'numeric', month: 'short', year: 'numeric' })
</script>

<template>
  <section class="max-w-2xl">
    <h1 class="text-2xl font-semibold">{{ t('nav.invoices') }}</h1>

    <p v-if="failed" role="alert" class="mt-4 text-sm text-red-700">{{ t('billing.loadFailed') }}</p>
    <div v-else-if="!page" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <template v-else>
      <div
        class="mt-4 rounded-xl px-4 py-3"
        :class="page.balance > 0 ? 'bg-amber-50 text-amber-900' : 'bg-emerald-50 text-emerald-800'"
        data-test="balance"
      >
        <template v-if="page.balance > 0">
          <span class="block text-sm">{{ t('holderBilling.toPay') }}</span>
          <span class="block text-2xl font-semibold tabular-nums" data-test="balance-amount">{{ money.format(page.balance) }}</span>
        </template>
        <span v-else class="font-medium">{{ t('holderBilling.allPaid') }}</span>
      </div>

      <template v-if="packs.length > 0">
        <h2 class="mt-6 font-medium">{{ t('holderBilling.packs') }}</h2>
        <ul class="mt-2 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
          <li v-for="p in packs" :key="p.membershipId" class="flex items-center justify-between gap-3 px-4 py-3" data-test="pack">
            <span class="min-w-0">
              <span class="block font-medium">{{ p.member.name }} · {{ p.name }}</span>
              <span class="block text-sm text-slate-500">{{ t('holderBilling.validUntil', { date: date(p.endDate) }) }}</span>
            </span>
            <span class="shrink-0 text-right" :class="p.left === 0 ? 'text-red-700' : ''" data-test="pack-left">
              <span class="block text-xl font-semibold tabular-nums">{{ p.left }}</span>
              <span class="block text-xs">{{ t('holderBilling.sessionsLeft') }}</span>
            </span>
          </li>
        </ul>
      </template>

      <h2 class="mt-6 font-medium">{{ t('holderBilling.list') }}</h2>
      <p v-if="page.items.length === 0" class="mt-2 text-slate-500" data-test="empty">{{ t('holderBilling.empty') }}</p>
      <ul v-else class="mt-2 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
        <li v-for="inv in page.items" :key="inv.id">
          <RouterLink
            :to="{ name: 'holder.invoice', params: { id: inv.id } }"
            class="flex items-start justify-between gap-3 px-4 py-3 hover:bg-slate-50"
            data-test="invoice"
          >
            <span class="min-w-0">
              <span class="block font-medium tabular-nums" data-test="number">{{ inv.number }}</span>
              <span v-if="inv.dueDate && inv.status === 'issued'" class="block text-sm" :class="inv.overdue ? 'font-medium text-red-700' : 'text-slate-500'" data-test="due">
                {{ t('billing.due', { date: date(inv.dueDate) }) }}
              </span>
              <span v-else-if="inv.issueDate" class="block text-sm text-slate-500">{{ date(inv.issueDate) }}</span>
            </span>
            <span class="flex shrink-0 flex-col items-end gap-1">
              <span class="font-medium tabular-nums" :class="inv.status === 'void' ? 'text-slate-400 line-through' : ''" data-test="amount">{{ money.format(inv.total) }}</span>
              <span v-if="inv.status === 'issued' && inv.paid > 0" class="text-xs text-slate-500 tabular-nums" data-test="left">
                {{ t('billing.left', { amount: money.format(inv.balance) }) }}
              </span>
              <InvoiceStatus :status="inv.status" :overdue="inv.overdue" />
            </span>
          </RouterLink>
        </li>
      </ul>
      <p class="mt-4 text-sm text-slate-500">{{ t('holderBilling.howToPay') }}</p>
    </template>
  </section>
</template>
