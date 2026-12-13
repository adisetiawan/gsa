<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { api } from '@/api/client'
import { errorCode, errorField } from '@/api/errors'
import InvoiceStatus from '@/components/billing/InvoiceStatus.vue'
import { useMoney } from '@/components/money'
import { useLocalDate } from '@/components/schedule/dates'

type Invoice = NonNullable<Awaited<ReturnType<typeof api.api.admin.invoices.one.get>>['data']>

/** BIL-1, BIL-2, BIL-8: one invoice; issue it, record payments, or void it. */
const { t } = useI18n()
const route = useRoute()
const money = useMoney()
const fmt = useLocalDate()
const id = String(route.params.id)

const invoice = ref<Invoice | null>(null)
const missing = ref(false)
async function load() {
  const { data } = await api.api.admin.invoices.one.get({ query: { id } })
  missing.value = !data
  invoice.value = data ?? null
}
void load()

const date = (d: string) => fmt(d, { day: 'numeric', month: 'long', year: 'numeric' })
const busy = ref(false)
const error = ref<string | null>(null)
const done = ref<string | null>(null)
/** Codes that mean someone changed the invoice meanwhile: say so and show it as it is now. */
const STALE = ['not_draft', 'invoice_paid', 'invoice_void', 'not_issued']

async function settle(
  call: () => Promise<{ data: Invoice | null; error: { value?: unknown } | null }>,
  success: string,
  fields: string[] = [],
) {
  busy.value = true
  error.value = null
  done.value = null
  invalidField.value = null
  try {
    const { data, error: failure } = await call()
    if (data) {
      invoice.value = data
      done.value = success
      return true
    }
    const code = errorCode(failure)
    const field = errorField(failure)
    if (code && STALE.includes(code)) {
      error.value = 'stale'
      await load()
    } else if (field && fields.includes(field)) {
      error.value = `field.${field}`
      invalidField.value = field
    } else error.value = 'error'
    return false
  } finally {
    busy.value = false
  }
}

// Issue (draft).
const dueDate = ref('')
const issue = () =>
  settle(
    () =>
      api.api.admin.invoices.issue.post({
        id,
        ...(dueDate.value ? { dueDate: dueDate.value } : {}),
      }),
    'issued',
    ['dueDate'],
  )

// Record a payment (issued, not paid).
const amount = ref('')
const paidOn = ref('')
const method = ref('')
const invalidField = ref<string | null>(null)
const amountMinor = computed(() => money.toMinor(amount.value))
const payReady = computed(
  () => amountMinor.value !== null && amountMinor.value > 0 && method.value.trim() !== '',
)
async function pay() {
  if (amountMinor.value === null) return
  const minor = amountMinor.value
  const ok = await settle(
    () =>
      api.api.admin.invoices.payments.post({
        invoiceId: id,
        amount: minor,
        method: method.value.trim(),
        ...(paidOn.value ? { paidOn: paidOn.value } : {}),
      }),
    'paid',
    ['amount', 'paidOn', 'method'],
  )
  if (ok) amount.value = paidOn.value = method.value = ''
}
const payAll = () => {
  if (invoice.value) amount.value = money.toMajor(invoice.value.balance)
}

// Void (not paid).
const confirmVoid = ref(false)
async function voidIt() {
  await settle(() => api.api.admin.invoices.void.post({ id }), 'voided')
  confirmVoid.value = false
}

const editable = computed(
  () => invoice.value?.status === 'draft' || invoice.value?.status === 'issued',
)
const field =
  'rounded-lg border border-slate-300 px-3 py-2 aria-[invalid=true]:border-red-600 aria-[invalid=true]:ring-1 aria-[invalid=true]:ring-red-600'
</script>

<template>
  <section class="max-w-xl">
    <RouterLink :to="{ name: 'admin.billing' }" class="text-sm text-primary" data-test="back">‹ {{ t('nav.billing') }}</RouterLink>
    <p v-if="missing" role="alert" class="mt-4 text-sm text-red-700" data-test="missing">{{ t('billing.notFound') }}</p>
    <div v-else-if="!invoice" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <template v-else>
      <div class="mt-2 flex items-start justify-between gap-3">
        <div class="min-w-0">
          <h1 class="text-2xl font-semibold tabular-nums" data-test="number">{{ invoice.number ?? t('billing.noNumber') }}</h1>
          <p class="text-slate-700" data-test="account">
            {{ invoice.account.name }} · <span class="tabular-nums">{{ invoice.account.phone }}</span>
          </p>
        </div>
        <InvoiceStatus :status="invoice.status" :overdue="invoice.overdue" />
      </div>
      <dl class="mt-2 flex flex-wrap gap-x-4 text-sm text-slate-600">
        <div v-if="invoice.issueDate" class="flex gap-1" data-test="issued-on">
          <dt>{{ t('billing.issuedOn') }}</dt>
          <dd>{{ date(invoice.issueDate) }}</dd>
        </div>
        <div v-if="invoice.dueDate" class="flex gap-1" :class="invoice.overdue ? 'font-medium text-red-700' : ''" data-test="due-on">
          <dt>{{ t('billing.dueOn') }}</dt>
          <dd>{{ date(invoice.dueDate) }}</dd>
        </div>
      </dl>

      <p v-if="done" role="status" class="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800" data-test="done">
        {{ t(`billing.done.${done}`) }}
      </p>
      <p v-if="error" role="alert" class="mt-3 text-sm text-red-700" data-test="error">{{ t(`billing.error.${error}`) }}</p>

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
        <template v-if="invoice.status !== 'draft'">
          <div class="flex justify-between text-slate-600">
            <dt>{{ t('billing.paid') }}</dt>
            <dd class="tabular-nums" data-test="paid">{{ money.format(invoice.paid) }}</dd>
          </div>
          <div class="flex justify-between font-medium">
            <dt>{{ t('billing.balance') }}</dt>
            <dd class="tabular-nums" data-test="balance">{{ money.format(invoice.balance) }}</dd>
          </div>
        </template>
      </dl>

      <template v-if="invoice.payments.length > 0">
        <h2 class="mt-6 font-medium">{{ t('billing.payments') }}</h2>
        <ul class="mt-2 flex flex-col gap-1.5">
          <li v-for="p in invoice.payments" :key="p.id" class="flex justify-between gap-3 rounded-lg bg-slate-50 px-3 py-2 text-sm" data-test="payment">
            <span class="min-w-0">
              <span class="block">{{ date(p.paidOn) }} · {{ p.method }}</span>
              <span class="block text-xs text-slate-500">{{ t('billing.recordedBy', { name: p.recordedBy.name }) }}</span>
            </span>
            <span class="shrink-0 tabular-nums">{{ money.format(p.amount) }}</span>
          </li>
        </ul>
      </template>

      <p v-if="invoice.status === 'void'" class="mt-6 rounded-lg bg-slate-100 px-3 py-2 text-sm" data-test="void-note">{{ t('billing.voidNote') }}</p>

      <form v-if="invoice.status === 'draft'" class="mt-6 flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4" data-test="issue-form" @submit.prevent="issue">
        <h2 class="font-medium">{{ t('billing.issue') }}</h2>
        <p class="text-sm text-slate-600">{{ t('billing.issueHint') }}</p>
        <label class="flex flex-col gap-1 text-sm font-medium">
          {{ t('billing.dueDate') }}
          <input v-model="dueDate" type="date" name="dueDate" :class="field" :aria-invalid="invalidField === 'dueDate'" :placeholder="invoice.dueDate ?? ''" data-test="issue-due" />
        </label>
        <button type="submit" :disabled="busy" class="rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60" data-test="issue">
          {{ t('billing.issue') }}
        </button>
      </form>

      <form v-if="invoice.status === 'issued'" class="mt-6 flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4" novalidate data-test="pay-form" @submit.prevent="pay">
        <h2 class="font-medium">{{ t('billing.recordPayment') }}</h2>
        <div class="grid grid-cols-2 gap-3">
          <label class="col-span-2 flex flex-col gap-1 text-sm font-medium">
            <span class="flex justify-between">
              {{ t('billing.amount', { currency: money.currency.value }) }}
              <button type="button" class="font-normal text-primary" data-test="pay-all" @click="payAll">{{ t('billing.payAll') }}</button>
            </span>
            <input v-model="amount" inputmode="decimal" name="amount" :class="field" :aria-invalid="invalidField === 'amount'" data-test="pay-amount" />
          </label>
          <label class="flex flex-col gap-1 text-sm font-medium">
            {{ t('billing.paidOn') }}
            <input v-model="paidOn" type="date" name="paidOn" :class="field" :aria-invalid="invalidField === 'paidOn'" data-test="pay-date" />
          </label>
          <label class="flex flex-col gap-1 text-sm font-medium">
            {{ t('billing.method') }}
            <input v-model="method" name="method" maxlength="60" :placeholder="t('billing.methodPlaceholder')" :class="field" :aria-invalid="invalidField === 'method'" data-test="pay-method" />
          </label>
        </div>
        <p class="text-xs text-slate-500">{{ t('billing.paidOnHint') }}</p>
        <button type="submit" :disabled="busy || !payReady" class="rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60" data-test="pay">
          {{ t('billing.recordPayment') }}
        </button>
      </form>

      <template v-if="editable">
        <RouterLink
          :to="{ name: 'admin.billing.edit', params: { id } }"
          class="mt-3 block w-full rounded-lg border border-slate-300 px-4 py-2 text-center text-sm font-medium"
          data-test="edit"
        >
          {{ t('billing.edit') }}
        </RouterLink>
        <button
          v-if="!confirmVoid"
          type="button"
          class="mt-3 w-full rounded-lg border border-slate-300 px-4 py-2 text-sm text-red-700"
          data-test="void"
          @click="confirmVoid = true"
        >
          {{ t('billing.void') }}
        </button>
        <div v-else class="mt-3 rounded-lg border border-red-200 bg-red-50 p-3" data-test="confirm-void">
          <p class="text-sm text-red-800">{{ invoice.paid > 0 ? t('billing.voidConfirmPaid') : t('billing.voidConfirm') }}</p>
          <div class="mt-2 flex gap-2">
            <button type="button" :disabled="busy" class="rounded-lg bg-red-700 px-3 py-1.5 text-sm font-medium text-white" data-test="void-yes" @click="voidIt">
              {{ t('billing.voidYes') }}
            </button>
            <button type="button" class="px-3 py-1.5 text-sm text-slate-600" data-test="void-keep" @click="confirmVoid = false">{{ t('billing.keep') }}</button>
          </div>
        </div>
      </template>
    </template>
  </section>
</template>
