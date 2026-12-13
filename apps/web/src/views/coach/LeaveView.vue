<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { errorCode, errorField } from '@/api/errors'
import { useLocalDate } from '@/components/schedule/dates'

type Notice = NonNullable<
  Awaited<ReturnType<typeof api.api.coach.leave.get>>['data']
>['items'][number]
type Created = NonNullable<Awaited<ReturnType<typeof api.api.coach.leave.post>>['data']>
type Kind = Notice['kind']

/**
 * SCH-8: the coach tells the club they are away, for a day, some days or
 * some hours. It takes effect at once; staff are alerted and find cover.
 */
const { t } = useI18n()
const fmt = useLocalDate()
const KINDS: Kind[] = ['day', 'days', 'hours']

const items = ref<Notice[] | null>(null)
const failed = ref(false)
let loadedAt = Date.now()
async function load() {
  const { data } = await api.api.coach.leave.get({ query: {} })
  failed.value = !data
  items.value = data?.items ?? []
  loadedAt = Date.now()
}
void load()

const kind = ref<Kind>('day')
const date = ref('')
const endDate = ref('')
const startTime = ref('')
const endTime = ref('')
const reason = ref('')
const busy = ref(false)
const error = ref<string | null>(null)
const invalidField = ref<string | null>(null)
const sent = ref<Created | null>(null)

const ready = computed(
  () =>
    date.value !== '' &&
    reason.value.trim() !== '' &&
    (kind.value !== 'days' || endDate.value !== '') &&
    (kind.value !== 'hours' || (startTime.value !== '' && endTime.value !== '')),
)
const FIELDS = ['date', 'endDate', 'startTime', 'endTime', 'reason']

async function submit() {
  busy.value = true
  error.value = null
  invalidField.value = null
  sent.value = null
  try {
    const { data, error: failure } = await api.api.coach.leave.post({
      kind: kind.value,
      date: date.value,
      ...(kind.value === 'days' ? { endDate: endDate.value } : {}),
      ...(kind.value === 'hours' ? { startTime: startTime.value, endTime: endTime.value } : {}),
      reason: reason.value.trim(),
    })
    if (data) {
      sent.value = data
      date.value = endDate.value = startTime.value = endTime.value = reason.value = ''
      await load()
      return
    }
    const field = errorField(failure)
    if (field && FIELDS.includes(field)) {
      error.value = `field.${field}`
      invalidField.value = field
    } else error.value = 'error'
  } finally {
    busy.value = false
  }
}

const day = (d: string) => fmt(d, { weekday: 'long', day: 'numeric', month: 'long' })
const period = (n: Pick<Notice, 'kind' | 'startDate' | 'endDate' | 'startTime' | 'endTime'>) =>
  n.kind === 'days'
    ? `${day(n.startDate)} – ${day(n.endDate)}`
    : n.kind === 'hours'
      ? `${day(n.startDate)}, ${n.startTime}–${n.endTime}`
      : day(n.startDate)

/** Only leave that has not started can be withdrawn. */
const withdrawable = (n: Notice) => Date.parse(n.startsAt) > loadedAt
const confirming = ref<string | null>(null)
const withdrawError = ref<string | null>(null)
async function withdraw(id: string) {
  busy.value = true
  withdrawError.value = null
  try {
    const { data, error: failure } = await api.api.coach.leave.withdraw.post({ id })
    if (!data) withdrawError.value = errorCode(failure) === 'leave_started' ? 'started' : 'error'
    if (data && sent.value?.notice.id === id) sent.value = null
    await load()
  } finally {
    busy.value = false
    confirming.value = null
  }
}

const field =
  'rounded-lg border border-slate-300 px-3 py-2 aria-[invalid=true]:border-red-600 aria-[invalid=true]:ring-1 aria-[invalid=true]:ring-red-600'
</script>

<template>
  <section class="max-w-xl">
    <h1 class="text-2xl font-semibold">{{ t('nav.leave') }}</h1>
    <p class="mt-1 text-sm text-slate-600">{{ t('leave.intro') }}</p>

    <form class="mt-5 flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4" novalidate @submit.prevent="submit">
      <fieldset>
        <legend class="mb-1 text-sm font-medium">{{ t('leave.kind') }}</legend>
        <div class="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1">
          <label
            v-for="k in KINDS"
            :key="k"
            class="cursor-pointer rounded-md px-2 py-1.5 text-center text-sm has-[:checked]:bg-white has-[:checked]:font-medium has-[:checked]:shadow-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary"
          >
            <input v-model="kind" type="radio" name="kind" :value="k" class="sr-only" :data-test="`kind-${k}`" />
            {{ t(`leave.kinds.${k}`) }}
          </label>
        </div>
      </fieldset>

      <div class="grid grid-cols-2 gap-3">
        <label class="flex flex-col gap-1 text-sm font-medium" :class="kind === 'days' ? '' : 'col-span-2'">
          {{ kind === 'days' ? t('leave.from') : t('leave.date') }}
          <input v-model="date" type="date" name="date" :class="field" :aria-invalid="invalidField === 'date'" data-test="date" />
        </label>
        <label v-if="kind === 'days'" class="flex flex-col gap-1 text-sm font-medium">
          {{ t('leave.until') }}
          <input v-model="endDate" type="date" name="endDate" :min="date || undefined" :class="field" :aria-invalid="invalidField === 'endDate'" data-test="end-date" />
        </label>
        <template v-if="kind === 'hours'">
          <label class="flex flex-col gap-1 text-sm font-medium">
            {{ t('leave.startTime') }}
            <input v-model="startTime" type="time" name="startTime" :class="field" :aria-invalid="invalidField === 'startTime'" data-test="start-time" />
          </label>
          <label class="flex flex-col gap-1 text-sm font-medium">
            {{ t('leave.endTime') }}
            <input v-model="endTime" type="time" name="endTime" :class="field" :aria-invalid="invalidField === 'endTime'" data-test="end-time" />
          </label>
        </template>
      </div>

      <label class="flex flex-col gap-1 text-sm font-medium">
        {{ t('leave.reason') }}
        <textarea
          v-model="reason"
          rows="2"
          maxlength="200"
          name="reason"
          :class="field"
          :aria-invalid="invalidField === 'reason'"
          :placeholder="t('leave.reasonPlaceholder')"
          data-test="reason"
        />
      </label>

      <p v-if="error" role="alert" class="text-sm text-red-700" data-test="error">{{ t(`leave.error.${error}`) }}</p>
      <button
        type="submit"
        data-test="submit"
        :disabled="busy || !ready"
        class="rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60"
      >
        {{ t('leave.submit') }}
      </button>
    </form>

    <div v-if="sent" role="status" class="mt-4 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900" data-test="sent">
      <p class="font-medium">{{ t('leave.sent', { period: period(sent.notice) }) }}</p>
      <p v-if="sent.sessions.length === 0" class="mt-1" data-test="sent-none">{{ t('leave.noSessions') }}</p>
      <template v-else>
        <p class="mt-1">{{ t('leave.needCover', { n: sent.sessions.length }) }}</p>
        <ul class="mt-1 list-disc pl-5" data-test="sent-sessions">
          <li v-for="s in sent.sessions" :key="s.id">{{ day(s.date) }} {{ s.startTime }} · {{ s.class.name }}</li>
        </ul>
      </template>
    </div>

    <h2 class="mt-8 font-medium">{{ t('leave.mine') }}</h2>
    <p v-if="failed" role="alert" class="mt-2 text-sm text-red-700">{{ t('leave.loadFailed') }}</p>
    <p v-else-if="!items" class="mt-2 text-slate-500">{{ t('app.loading') }}</p>
    <p v-else-if="items.length === 0" class="mt-2 text-sm text-slate-500" data-test="empty">{{ t('leave.empty') }}</p>
    <p v-if="withdrawError" role="alert" class="mt-2 text-sm text-red-700" data-test="withdraw-error">{{ t(`leave.error.withdraw.${withdrawError}`) }}</p>
    <ul class="mt-2 flex flex-col gap-2">
      <li v-for="n in items" :key="n.id" class="rounded-xl border border-slate-200 bg-white px-4 py-3" data-test="notice">
        <p class="font-medium" data-test="period">{{ period(n) }}</p>
        <p class="text-sm text-slate-600" data-test="notice-reason">{{ n.reason }}</p>
        <template v-if="withdrawable(n)">
          <button
            v-if="confirming !== n.id"
            type="button"
            class="mt-2 text-sm font-medium text-red-700"
            data-test="withdraw"
            @click="confirming = n.id"
          >
            {{ t('leave.withdraw') }}
          </button>
          <div v-else class="mt-2 flex flex-wrap items-center gap-2" data-test="confirm-withdraw">
            <span class="text-sm">{{ t('leave.withdrawConfirm') }}</span>
            <button type="button" :disabled="busy" class="rounded-lg bg-red-700 px-3 py-1.5 text-sm font-medium text-white" data-test="withdraw-yes" @click="withdraw(n.id)">
              {{ t('leave.withdrawYes') }}
            </button>
            <button type="button" class="px-3 py-1.5 text-sm text-slate-600" data-test="withdraw-keep" @click="confirming = null">{{ t('leave.keep') }}</button>
          </div>
        </template>
        <p v-else class="mt-1 text-xs text-slate-500" data-test="started">{{ t('leave.started') }}</p>
      </li>
    </ul>
  </section>
</template>
