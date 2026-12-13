<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { api } from '@/api/client'
import { errorCode, errorPath } from '@/api/errors'
import { useMoney } from '@/components/money'

type Found = NonNullable<Awaited<ReturnType<typeof api.api.admin.members.get>>['data']>['items']
type Ref = { id: string; name: string }
type Line = { key: number; description: string; amount: string; memberId: string }

/**
 * BIL-8: a manual invoice for a family (new), or the lines and due date of
 * a draft or an unpaid invoice (edit). Staff find the family by a Member.
 */
const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const money = useMoney()
const id = typeof route.params.id === 'string' ? route.params.id : null

const account = ref<{ id: string; name: string; phone: string } | null>(null)
const family = ref<Ref[]>([])
const lines = ref<Line[]>([])
const dueDate = ref('')
const loadFailed = ref(false)
let keys = 0
const blank = (memberId = ''): Line => ({ key: ++keys, description: '', amount: '', memberId })

if (id) {
  void api.api.admin.invoices.one.get({ query: { id } }).then(({ data }) => {
    if (!data || (data.status !== 'draft' && data.status !== 'issued')) {
      loadFailed.value = true
      return
    }
    account.value = data.account
    family.value = data.members
    dueDate.value = data.dueDate ?? ''
    lines.value = data.lines.map((l) => ({
      key: ++keys,
      description: l.description,
      amount: money.toMajor(l.amount), // a discount reads "-15000"
      memberId: l.member?.id ?? '',
    }))
  })
} else lines.value = [blank()]

// Finding the family (new invoices).
const q = ref('')
const found = ref<Found>([])
let seq = 0
let timer: ReturnType<typeof setTimeout> | undefined
watch(q, (text) => {
  clearTimeout(timer)
  if (text.trim().length < 2) {
    found.value = []
    return
  }
  timer = setTimeout(async () => {
    const mine = ++seq
    const { data } = await api.api.admin.members.get({ query: { q: text.trim(), limit: 8 } })
    if (mine === seq) found.value = data?.items ?? []
  }, 250)
})
onUnmounted(() => clearTimeout(timer))
async function choose(memberId: string) {
  const { data } = await api.api.admin.members.one.get({ query: { id: memberId } })
  if (!data) return
  account.value = data.holder
  family.value = [{ id: data.id, name: data.name }, ...data.others].sort((a, b) =>
    a.name.localeCompare(b.name),
  )
  for (const l of lines.value) if (!l.memberId) l.memberId = data.id
  q.value = ''
  found.value = []
}
const change = () => {
  account.value = null
  family.value = []
  for (const l of lines.value) l.memberId = ''
}

/** "150000" or "-15000" (a discount) → minor units; null if it is not an amount. */
const signed = (typed: string) => {
  const text = typed.trim()
  const negative = text.startsWith('-')
  const minor = money.toMinor(negative ? text.slice(1) : text)
  return minor === null ? null : negative ? -minor : minor
}
const amounts = computed(() => lines.value.map((l) => signed(l.amount)))
const total = computed(() => amounts.value.reduce<number>((n, a) => n + (a ?? 0), 0))
const ready = computed(
  () =>
    account.value !== null &&
    lines.value.length > 0 &&
    lines.value.every((l, i) => l.description.trim() !== '' && !!amounts.value[i]),
)
const add = () =>
  lines.value.push(blank(family.value.length === 1 ? (family.value[0]?.id ?? '') : ''))
const remove = (key: number) => {
  lines.value = lines.value.filter((l) => l.key !== key)
}

const busy = ref(false)
const error = ref<string | null>(null)
/** `{ line, field }` of the line the API pointed at, or `{ field }` for the invoice. */
const invalid = ref<{ line?: number; field: string } | null>(null)
async function save(issue: boolean) {
  if (!account.value) return
  busy.value = true
  error.value = null
  invalid.value = null
  const body = lines.value.map((l, i) => ({
    description: l.description.trim(),
    amount: amounts.value[i] ?? 0,
    memberId: l.memberId || null,
  }))
  try {
    const { data, error: failure } = id
      ? await api.api.admin.invoices.patch({
          id,
          lines: body,
          ...(dueDate.value ? { dueDate: dueDate.value } : {}),
        })
      : await api.api.admin.invoices.post({
          accountId: account.value.id,
          lines: body,
          ...(dueDate.value ? { dueDate: dueDate.value } : {}),
          issue,
        })
    if (data) {
      await router.push({ name: 'admin.billing.detail', params: { id: data.id } })
      return
    }
    const path = errorPath(failure) ?? ''
    const onLine = /^\/lines\/(\d+)\/(description|amount|memberId)$/.exec(path)
    if (onLine) {
      invalid.value = { line: Number(onLine[1]), field: onLine[2] as string }
      error.value = `line.${onLine[2]}`
    } else if (path === '/lines' || path === '/dueDate') {
      invalid.value = { field: path.slice(1) }
      error.value = `field.${path.slice(1)}`
    } else {
      const code = errorCode(failure)
      error.value = code === 'invoice_paid' || code === 'invoice_void' ? 'stale' : 'error'
    }
  } finally {
    busy.value = false
  }
}
const bad = (i: number, f: string) => invalid.value?.line === i && invalid.value.field === f

const field =
  'rounded-lg border border-slate-300 px-3 py-2 aria-[invalid=true]:border-red-600 aria-[invalid=true]:ring-1 aria-[invalid=true]:ring-red-600'
</script>

<template>
  <section class="max-w-xl">
    <RouterLink
      :to="id ? { name: 'admin.billing.detail', params: { id } } : { name: 'admin.billing' }"
      class="text-sm text-primary"
      data-test="back"
    >
      ‹ {{ id ? t('billing.backToInvoice') : t('nav.billing') }}
    </RouterLink>
    <h1 class="mt-2 text-2xl font-semibold">{{ id ? t('billing.edit') : t('billing.new') }}</h1>

    <p v-if="loadFailed" role="alert" class="mt-4 text-sm text-red-700" data-test="load-failed">{{ t('billing.cannotEdit') }}</p>
    <form v-else class="mt-5 flex flex-col gap-4" novalidate @submit.prevent="save(false)">
      <fieldset class="rounded-xl border border-slate-200 bg-white p-4">
        <legend class="px-1 text-sm font-medium">{{ t('billing.family') }}</legend>
        <div v-if="account" class="flex items-center justify-between gap-3" data-test="account">
          <span class="min-w-0">
            <span class="block font-medium">{{ account.name }}</span>
            <span class="block text-sm text-slate-500 tabular-nums">{{ account.phone }}</span>
          </span>
          <button v-if="!id" type="button" class="text-sm text-primary" data-test="change" @click="change">{{ t('billing.change') }}</button>
        </div>
        <template v-else>
          <label class="block">
            <span class="sr-only">{{ t('billing.findFamily') }}</span>
            <input v-model="q" type="search" name="family" :placeholder="t('billing.findFamily')" :class="[field, 'w-full']" data-test="find" />
          </label>
          <ul v-if="found.length > 0" class="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200">
            <li v-for="m in found" :key="m.id">
              <button type="button" class="w-full px-3 py-2 text-left hover:bg-slate-50" data-test="found" @click="choose(m.id)">
                <span class="block font-medium">{{ m.name }}</span>
                <span class="block text-sm text-slate-500">{{ m.holder.name }} · <span class="tabular-nums">{{ m.holder.phone }}</span></span>
              </button>
            </li>
          </ul>
          <p v-else-if="q.trim().length >= 2" class="mt-2 text-sm text-slate-500" data-test="none-found">{{ t('billing.noneFound') }}</p>
        </template>
      </fieldset>

      <fieldset class="flex flex-col gap-3">
        <legend class="mb-1 text-sm font-medium">{{ t('billing.lines') }}</legend>
        <div v-for="(l, i) in lines" :key="l.key" class="rounded-xl border border-slate-200 bg-white p-3" data-test="line">
          <div class="flex gap-2">
            <label class="flex min-w-0 flex-1 flex-col gap-1 text-xs text-slate-600">
              {{ t('billing.description') }}
              <input v-model="l.description" maxlength="200" :class="field" :aria-invalid="bad(i, 'description')" :placeholder="t('billing.descriptionPlaceholder')" data-test="line-description" />
            </label>
            <label class="flex w-32 flex-col gap-1 text-xs text-slate-600">
              {{ t('billing.amount', { currency: money.currency.value }) }}
              <input v-model="l.amount" inputmode="decimal" :class="[field, 'text-right tabular-nums']" :aria-invalid="bad(i, 'amount')" data-test="line-amount" />
            </label>
          </div>
          <div class="mt-2 flex items-center gap-2">
            <select v-if="family.length > 0" v-model="l.memberId" :class="[field, 'min-w-0 flex-1 bg-white py-1.5 text-sm']" :aria-invalid="bad(i, 'memberId')" :aria-label="t('billing.member')" data-test="line-member">
              <option value="">{{ t('billing.noMember') }}</option>
              <option v-for="m in family" :key="m.id" :value="m.id">{{ m.name }}</option>
            </select>
            <span v-else class="flex-1" />
            <button v-if="lines.length > 1" type="button" class="px-2 py-1 text-sm text-red-700" data-test="remove" @click="remove(l.key)">{{ t('billing.removeLine') }}</button>
          </div>
        </div>
        <button type="button" class="self-start text-sm font-medium text-primary" :disabled="lines.length >= 50" data-test="add" @click="add">+ {{ t('billing.addLine') }}</button>
        <p class="text-xs text-slate-500">{{ t('billing.discountHint') }}</p>
        <p class="flex justify-between font-medium" :class="invalid?.field === 'lines' && invalid.line === undefined ? 'text-red-700' : ''">
          <span>{{ t('billing.total') }}</span>
          <span class="tabular-nums" data-test="total">{{ money.format(total) }}</span>
        </p>
      </fieldset>

      <label class="flex flex-col gap-1 text-sm font-medium">
        {{ t('billing.dueDate') }}
        <input v-model="dueDate" type="date" name="dueDate" :class="field" :aria-invalid="invalid?.field === 'dueDate'" data-test="due" />
        <span class="text-xs font-normal text-slate-500">{{ t('billing.dueHint') }}</span>
      </label>

      <p v-if="error" role="alert" class="text-sm text-red-700" data-test="error">
        {{ invalid?.line !== undefined ? t(`billing.error.${error}`, { n: invalid.line + 1 }) : t(`billing.error.${error}`) }}
      </p>
      <div class="flex flex-col gap-2 sm:flex-row">
        <button v-if="!id" type="button" :disabled="busy || !ready" class="rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60" data-test="save-issue" @click="save(true)">
          {{ t('billing.saveIssue') }}
        </button>
        <button type="submit" :disabled="busy || !ready" class="rounded-lg border border-slate-300 bg-white px-4 py-2.5 font-medium disabled:opacity-60" :class="id ? 'bg-primary text-primary-contrast border-primary' : ''" data-test="save">
          {{ id ? t('billing.save') : t('billing.saveDraft') }}
        </button>
      </div>
    </form>
  </section>
</template>
