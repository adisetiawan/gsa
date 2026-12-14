<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { api } from '@/api/client'
import InvoiceStatus from '@/components/billing/InvoiceStatus.vue'
import { useMoney } from '@/components/money'
import { useLocalDate } from '@/components/schedule/dates'

type Invoice = NonNullable<Awaited<ReturnType<typeof api.api.invoices.one.get>>['data']>

/** BIL-9: one of the family's invoices, with its lines and payments (the WhatsApp messages link here). */
const { t } = useI18n()
const route = useRoute()
const money = useMoney()
const fmt = useLocalDate()

const invoice = ref<Invoice | null>(null)
const missing = ref(false)
async function load() {
  const { data } = await api.api.invoices.one.get({ query: { id: String(route.params.id) } })
  missing.value = !data
  invoice.value = data ?? null
}
void load()

const date = (d: string) => fmt(d, { day: 'numeric', month: 'long', year: 'numeric' })
</script>

<template>
  <section class="max-w-xl">
    <RouterLink :to="{ name: 'invoices' }" class="text-sm text-primary" data-test="back">‹ {{ t('nav.invoices') }}</RouterLink>
    <p v-if="missing" role="alert" class="mt-4 text-sm text-red-700" data-test="missing">{{ t('billing.notFound') }}</p>
    <div v-else-if="!invoice" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <template v-else>
      <div class="mt-2 flex items-start justify-between gap-3">
        <h1 class="text-2xl font-semibold tabular-nums" data-test="number">{{ invoice.number }}</h1>
        <InvoiceStatus :status="invoice.status" :overdue="invoice.overdue" />
      </div>
      <dl class="mt-1 flex flex-wrap gap-x-4 text-sm text-slate-600">
        <div v-if="invoice.issueDate" class="flex gap-1" data-test="issued-on">
          <dt>{{ t('billing.issuedOn') }}</dt>
          <dd>{{ date(invoice.issueDate) }}</dd>
        </div>
        <div v-if="invoice.dueDate" class="flex gap-1" :class="invoice.overdue ? 'font-medium text-red-700' : ''" data-test="due-on">
          <dt>{{ t('billing.dueOn') }}</dt>
          <dd>{{ date(invoice.dueDate) }}</dd>
        </div>
      </dl>

      <ul class="mt-4 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
        <li v-for="l in invoice.lines" :key="l.id" class="flex items-start justify-between gap-3 px-4 py-2.5" data-test="line">
          <span class="min-w-0">
            <span class="block" data-test="line-description">{{ l.description }}</span>
            <span v-if="l.member" class="block text-sm text-slate-500" data-test="line-member">{{ l.member.name }}</span>
          </span>
          <span class="shrink-0 tabular-nums" :class="l.amount < 0 ? 'text-emerald-700' : ''" data-test="line-amount">{{ money.format(l.amount) }}</span>
        </li>
      </ul>
      <dl class="mt-3 flex flex-col gap-1 px-4 text-sm">
        <div class="flex justify-between font-medium">
          <dt>{{ t('billing.total') }}</dt>
          <dd class="tabular-nums" data-test="total">{{ money.format(invoice.total) }}</dd>
        </div>
        <div class="flex justify-between text-slate-600">
          <dt>{{ t('billing.paid') }}</dt>
          <dd class="tabular-nums" data-test="paid">{{ money.format(invoice.paid) }}</dd>
        </div>
        <div v-if="invoice.status !== 'void'" class="flex justify-between font-medium">
          <dt>{{ t('billing.balance') }}</dt>
          <dd class="tabular-nums" data-test="balance">{{ money.format(invoice.balance) }}</dd>
        </div>
      </dl>

      <template v-if="invoice.payments.length > 0">
        <h2 class="mt-6 font-medium">{{ t('billing.payments') }}</h2>
        <ul class="mt-2 flex flex-col gap-1.5">
          <li v-for="p in invoice.payments" :key="p.id" class="flex justify-between gap-3 rounded-lg bg-slate-50 px-3 py-2 text-sm" data-test="payment">
            <span class="min-w-0">{{ date(p.paidOn) }} · {{ p.method }}</span>
            <span class="shrink-0 tabular-nums">{{ money.format(p.amount) }}</span>
          </li>
        </ul>
      </template>

      <p v-if="invoice.status === 'void'" class="mt-6 rounded-lg bg-slate-100 px-3 py-2 text-sm" data-test="void-note">{{ t('holderBilling.voidNote') }}</p>
      <p v-else-if="invoice.status === 'issued'" class="mt-6 text-sm text-slate-500">{{ t('holderBilling.howToPay') }}</p>
    </template>
  </section>
</template>
