<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { errorField } from '@/api/errors'
import { useMoney } from '@/components/money'
import { useSessionStore } from '@/stores/session'
import CoachTabs from './CoachTabs.vue'

type Rates = NonNullable<Awaited<ReturnType<typeof api.api.admin.rates.get>>['data']>

/** PAY-1: hourly rates per class type, and each coach's own; only the owner changes them. */
const { t } = useI18n()
const money = useMoney()
const session = useSessionStore()
const isOwner = computed(() => session.roles.includes('owner'))

const rates = ref<Rates | null>(null)
const failed = ref(false)
async function load() {
  const { data } = await api.api.admin.rates.get({ query: {} })
  failed.value = !data
  rates.value = data ?? null
}
void load()

/** Class types a rate can be set for: archived ones only if they already have one. */
const types = computed(() =>
  (rates.value?.defaults ?? []).filter((d) => !d.archived || d.rate !== null),
)
const defaultOf = (classTypeId: string) =>
  rates.value?.defaults.find((d) => d.classType.id === classTypeId)?.rate ?? null

/** What one coach is paid per class type: their own rate, else the default, else none. */
function paidFor(coach: Rates['coaches'][number], classTypeId: string) {
  const own = coach.rates.find((r) => r.classTypeId === classTypeId)
  if (own) return { rate: own.rate, source: 'coach' as const }
  const base = defaultOf(classTypeId)
  return base === null
    ? { rate: null, source: 'none' as const }
    : { rate: base, source: 'default' as const }
}

/** `default:<type>` or `coach:<coach>:<type>` being edited. */
const editing = ref<string | null>(null)
const amount = ref('')
const busy = ref(false)
const error = ref<string | null>(null)
const typed = computed(() => money.toMinor(amount.value))

function edit(key: string, current: number | null) {
  editing.value = key
  amount.value = current === null ? '' : money.toMajor(current)
  error.value = null
}

async function save(rate: number | null) {
  const key = editing.value
  if (!key || busy.value) return
  busy.value = true
  error.value = null
  try {
    const [scope, a, b] = key.split(':') as [string, string, string | undefined]
    const { data, error: failure } =
      scope === 'default'
        ? await api.api.admin.rates.default.put({ classTypeId: a, rate })
        : await api.api.admin.rates.coach.put({ coachId: a, classTypeId: b as string, rate })
    if (data) {
      editing.value = null
      await load()
      return
    }
    error.value = errorField(failure) === 'rate' ? 'rate' : 'error'
  } finally {
    busy.value = false
  }
}

const field =
  'w-full rounded-lg border border-slate-300 px-3 py-2 aria-[invalid=true]:border-red-600 aria-[invalid=true]:ring-1 aria-[invalid=true]:ring-red-600'
</script>

<template>
  <section class="max-w-2xl">
    <h1 class="text-2xl font-semibold">{{ t('nav.coaches') }}</h1>
    <CoachTabs />
    <p class="mt-1 text-sm text-slate-600">{{ t('rates.intro') }}</p>
    <p v-if="!isOwner" class="mt-2 rounded-lg bg-slate-100 px-3 py-2 text-sm" data-test="owner-only">{{ t('rates.ownerOnly') }}</p>

    <p v-if="failed" role="alert" class="mt-4 text-sm text-red-700">{{ t('rates.loadFailed') }}</p>
    <div v-else-if="!rates" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <template v-else>
      <h2 class="mt-6 font-medium">{{ t('rates.defaults') }}</h2>
      <ul class="mt-2 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
        <li v-for="d in types" :key="d.classType.id" class="px-4 py-3" data-test="default">
          <form v-if="editing === `default:${d.classType.id}`" class="flex flex-col gap-2" novalidate @submit.prevent="typed !== null && save(typed)">
            <label class="flex flex-col gap-1 text-sm font-medium">
              {{ t('rates.perHour', { type: d.classType.name, currency: money.currency.value }) }}
              <input v-model="amount" name="rate" inputmode="numeric" :class="field" :aria-invalid="amount !== '' && typed === null" data-test="rate-input" />
            </label>
            <p v-if="error" role="alert" class="text-sm text-red-700">{{ t(`rates.error.${error}`) }}</p>
            <div class="flex flex-wrap gap-2">
              <button type="submit" :disabled="busy || typed === null" class="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-contrast disabled:opacity-60" data-test="save-rate">{{ t('classes.save') }}</button>
              <button v-if="d.rate !== null" type="button" :disabled="busy" class="rounded-lg border border-slate-300 px-3 py-2 text-sm" data-test="clear-rate" @click="save(null)">{{ t('rates.clearDefault') }}</button>
              <button type="button" class="px-3 py-2 text-sm text-slate-600" @click="editing = null">{{ t('members.edit.cancel') }}</button>
            </div>
          </form>
          <div v-else class="flex items-center justify-between gap-3">
            <span class="min-w-0">
              <span class="block font-medium">{{ d.classType.name }}</span>
              <span class="block text-sm tabular-nums" :class="d.rate === null ? 'text-amber-800' : 'text-slate-600'" data-test="default-rate">
                {{ d.rate === null ? t('rates.none') : t('rates.hourly', { amount: money.format(d.rate) }) }}
              </span>
            </span>
            <button v-if="isOwner" type="button" class="shrink-0 rounded-lg border border-slate-300 px-3 py-1 text-sm" data-test="edit-default" @click="edit(`default:${d.classType.id}`, d.rate)">
              {{ t('classes.types.editShort') }}
            </button>
          </div>
        </li>
      </ul>

      <h2 class="mt-6 font-medium">{{ t('rates.coaches') }}</h2>
      <p class="text-sm text-slate-600">{{ t('rates.coachesIntro') }}</p>
      <p v-if="rates.coaches.length === 0" class="mt-2 text-slate-500" data-test="no-coaches">{{ t('rates.noCoaches') }}</p>
      <article v-for="c in rates.coaches" :key="c.coach.id" class="mt-3 rounded-xl border border-slate-200 bg-white" data-test="coach">
        <h3 class="border-b border-slate-200 px-4 py-2 font-medium">{{ c.coach.name }}</h3>
        <ul class="divide-y divide-slate-100">
          <li v-for="d in types" :key="d.classType.id" class="px-4 py-2.5" data-test="coach-rate">
            <form v-if="editing === `coach:${c.coach.id}:${d.classType.id}`" class="flex flex-col gap-2" novalidate @submit.prevent="typed !== null && save(typed)">
              <label class="flex flex-col gap-1 text-sm font-medium">
                {{ t('rates.perHour', { type: d.classType.name, currency: money.currency.value }) }}
                <input v-model="amount" name="rate" inputmode="numeric" :class="field" :aria-invalid="amount !== '' && typed === null" data-test="rate-input" />
              </label>
              <p v-if="error" role="alert" class="text-sm text-red-700">{{ t(`rates.error.${error}`) }}</p>
              <div class="flex flex-wrap gap-2">
                <button type="submit" :disabled="busy || typed === null" class="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-contrast disabled:opacity-60" data-test="save-rate">{{ t('classes.save') }}</button>
                <button v-if="paidFor(c, d.classType.id).source === 'coach'" type="button" :disabled="busy" class="rounded-lg border border-slate-300 px-3 py-2 text-sm" data-test="clear-rate" @click="save(null)">{{ t('rates.useDefault') }}</button>
                <button type="button" class="px-3 py-2 text-sm text-slate-600" @click="editing = null">{{ t('members.edit.cancel') }}</button>
              </div>
            </form>
            <div v-else class="flex items-center justify-between gap-3">
              <span class="min-w-0 text-sm">
                <span class="block">{{ d.classType.name }}</span>
                <span class="block tabular-nums" :class="paidFor(c, d.classType.id).source === 'coach' ? 'font-medium' : paidFor(c, d.classType.id).source === 'none' ? 'text-amber-800' : 'text-slate-500'" data-test="paid">
                  <template v-if="paidFor(c, d.classType.id).rate === null">{{ t('rates.none') }}</template>
                  <template v-else>
                    {{ t('rates.hourly', { amount: money.format(paidFor(c, d.classType.id).rate as number) }) }}
                    · {{ t(`rates.source.${paidFor(c, d.classType.id).source}`) }}
                  </template>
                </span>
              </span>
              <button
                v-if="isOwner"
                type="button"
                class="shrink-0 rounded-lg border border-slate-300 px-3 py-1 text-sm"
                data-test="edit-coach-rate"
                @click="edit(`coach:${c.coach.id}:${d.classType.id}`, paidFor(c, d.classType.id).source === 'coach' ? paidFor(c, d.classType.id).rate : null)"
              >
                {{ t('classes.types.editShort') }}
              </button>
            </div>
          </li>
        </ul>
      </article>
    </template>
  </section>
</template>
