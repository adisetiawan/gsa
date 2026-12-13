<script setup lang="ts">
import { isLocalDate } from '@gsa/shared'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { api } from '@/api/client'
import { errorCode, errorField } from '@/api/errors'
import { byDate, useLocalDate } from '@/components/schedule/dates'

type Source = NonNullable<Awaited<ReturnType<typeof api.api.admin.sessions.one.get>>['data']>
type Copy = NonNullable<
  Awaited<ReturnType<typeof api.api.admin.sessions.clone.preview.post>>['data']
>['copies'][number]

/** SCH-3: copy the chosen sessions to other dates, after a preview with its conflicts. */
const { t } = useI18n()
const fmt = useLocalDate()
const route = useRoute()
const router = useRouter()

const ids = (typeof route.query.ids === 'string' ? route.query.ids.split(',') : []).filter(Boolean)
const week = typeof route.query.week === 'string' ? route.query.week : undefined
const sources = ref<Source[] | null>(null)
const missing = ref(false)

async function load() {
  const found = await Promise.all(
    ids.map((id) => api.api.admin.sessions.one.get({ query: { id } })),
  )
  const ok = found.map((r) => r.data).filter((s): s is Source => Boolean(s))
  missing.value = ok.length === 0
  sources.value = ok.sort((a, b) => a.startsAt.localeCompare(b.startsAt))
}
void load()

const mode = ref<'weekly' | 'dates'>('weekly')
const until = ref('')
const dates = ref<string[]>([])
const nextDate = ref('')
function addDate() {
  if (isLocalDate(nextDate.value) && !dates.value.includes(nextDate.value))
    dates.value = [...dates.value, nextDate.value].sort()
  nextDate.value = ''
}
const removeDate = (d: string) => {
  dates.value = dates.value.filter((x) => x !== d)
}

const request = computed(() => {
  const sessionIds = (sources.value ?? []).map((s) => s.id)
  if (sessionIds.length === 0) return null
  if (mode.value === 'weekly') return until.value ? { sessionIds, until: until.value } : null
  return dates.value.length > 0 ? { sessionIds, dates: dates.value } : null
})

const copies = ref<Copy[] | null>(null)
const busy = ref(false)
const error = ref<string | null>(null)
// Anything changed makes the preview stale: staff confirm only what they saw.
watch(request, () => {
  copies.value = null
  error.value = null
})

function failure(value: { value?: unknown } | null) {
  const code = errorCode(value)
  const field = errorField(value)
  if (code === 'validation_failed' && field === 'dates') return 'dates'
  if (code === 'validation_failed' && field === 'until') return 'until'
  if (code === 'validation_failed' && field === 'sessionIds') return 'sources'
  if (code === 'session_cancelled' || code === 'not_found') return 'sources'
  return 'error'
}

async function preview() {
  if (!request.value) return
  busy.value = true
  error.value = null
  try {
    const { data, error: failed } = await api.api.admin.sessions.clone.preview.post(request.value)
    if (data) copies.value = data.copies
    else error.value = failure(failed)
  } finally {
    busy.value = false
  }
}

async function confirm() {
  if (!request.value || !copies.value?.length) return
  busy.value = true
  error.value = null
  try {
    const { data, error: failed } = await api.api.admin.sessions.clone.post(request.value)
    if (!data) {
      error.value = failure(failed)
      return
    }
    await router.push({
      name: 'admin.schedule',
      query: { week: data.copies[0]?.date, cloned: String(data.copies.length) },
    })
  } finally {
    busy.value = false
  }
}

const days = computed(() => byDate(copies.value ?? []))
const withConflicts = computed(() => (copies.value ?? []).filter((c) => c.conflicts.length).length)
const conflictText = (c: Copy['conflicts'][number]) =>
  c.kind === 'over_capacity'
    ? t('schedule.clone.conflict.over_capacity', { n: c.members, capacity: c.capacity })
    : t(`schedule.clone.conflict.${c.kind}`, { name: c.name })
</script>

<template>
  <section class="max-w-2xl">
    <RouterLink :to="{ name: 'admin.schedule', query: week ? { week } : {} }" class="text-sm text-primary" data-test="back">
      ← {{ t('nav.schedule') }}
    </RouterLink>
    <h1 class="mt-2 text-2xl font-semibold">{{ t('schedule.clone.title') }}</h1>

    <p v-if="missing" class="mt-4 text-slate-500" data-test="missing">{{ t('schedule.clone.missing') }}</p>
    <div v-else-if="!sources" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <template v-else>
      <h2 class="mt-4 text-sm font-medium text-slate-700">{{ t('schedule.clone.sources', { n: sources.length }, sources.length) }}</h2>
      <ul class="mt-2 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
        <li v-for="s in sources" :key="s.id" class="px-4 py-2.5" data-test="source">
          <span class="block text-sm text-slate-600 tabular-nums">
            {{ fmt(s.date, { weekday: 'long', day: 'numeric', month: 'short' }) }} · {{ s.startTime }}–{{ s.endTime }}
          </span>
          <span class="block font-medium">{{ s.class.name }}</span>
          <span class="block text-xs text-slate-500">
            {{ s.coaches.map((c) => c.name).join(', ') }} · {{ t('schedule.filled', { n: s.memberCount, capacity: s.capacity }) }}
          </span>
        </li>
      </ul>

      <fieldset class="mt-5 rounded-xl border border-slate-200 bg-white p-4">
        <legend class="px-1 text-sm font-medium">{{ t('schedule.clone.when') }}</legend>
        <label class="flex items-center gap-2 text-sm">
          <input v-model="mode" type="radio" name="mode" value="weekly" />
          {{ t('schedule.clone.weekly') }}
        </label>
        <label v-if="mode === 'weekly'" class="mt-2 ml-6 flex flex-col gap-1 text-sm">
          {{ t('schedule.clone.until') }}
          <input
            v-model="until"
            type="date"
            name="until"
            :aria-invalid="error === 'until'"
            class="rounded-lg border border-slate-300 px-3 py-2"
          />
        </label>
        <label class="mt-3 flex items-center gap-2 text-sm">
          <input v-model="mode" type="radio" name="mode" value="dates" />
          {{ t('schedule.clone.onDates') }}
        </label>
        <div v-if="mode === 'dates'" class="mt-2 ml-6">
          <div class="flex gap-2">
            <input
              v-model="nextDate"
              type="date"
              name="date"
              :aria-label="t('schedule.clone.addDate')"
              :aria-invalid="error === 'dates'"
              class="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <button type="button" data-test="add-date" :disabled="!nextDate" class="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:opacity-60" @click="addDate">
              {{ t('schedule.clone.add') }}
            </button>
          </div>
          <ul v-if="dates.length" class="mt-2 flex flex-wrap gap-1.5">
            <li v-for="d in dates" :key="d">
              <button
                type="button"
                data-test="date"
                class="rounded-full border border-slate-300 px-2.5 py-1 text-sm tabular-nums"
                :aria-label="t('schedule.clone.removeDate', { date: fmt(d, { day: 'numeric', month: 'long' }) })"
                @click="removeDate(d)"
              >
                {{ fmt(d, { weekday: 'short', day: 'numeric', month: 'short' }) }} ×
              </button>
            </li>
          </ul>
        </div>
      </fieldset>

      <p v-if="error" role="alert" class="mt-3 text-sm text-red-700">{{ t(`schedule.clone.error.${error}`) }}</p>

      <button
        v-if="!copies"
        type="button"
        data-test="preview"
        :disabled="busy || !request"
        class="mt-4 w-full rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60"
        @click="preview"
      >
        {{ t('schedule.clone.preview') }}
      </button>

      <template v-else>
        <p v-if="copies.length === 0" class="mt-4 text-slate-500" data-test="nothing">{{ t('schedule.clone.nothing') }}</p>
        <template v-else>
          <p class="mt-5 text-sm" data-test="summary">
            {{ t('schedule.clone.summary', { n: copies.length }, copies.length) }}
            <span v-if="withConflicts" class="font-medium text-amber-700" data-test="conflict-count">
              {{ t('schedule.clone.withConflicts', { n: withConflicts }, withConflicts) }}
            </span>
          </p>
          <div v-for="d in days" :key="d.date" class="mt-3" data-test="copy-day">
            <h3 class="text-sm font-medium text-slate-700">{{ fmt(d.date, { weekday: 'long', day: 'numeric', month: 'long' }) }}</h3>
            <div
              v-for="c in d.items"
              :key="`${c.sourceId}-${c.date}`"
              class="mt-1.5 rounded-lg border bg-white px-3 py-2"
              :class="c.conflicts.length ? 'border-amber-300' : 'border-slate-200'"
              data-test="copy"
            >
              <span class="text-sm tabular-nums text-slate-600">{{ c.startTime }}–{{ c.endTime }}</span>
              <span class="ml-2 font-medium">{{ c.class.name }}</span>
              <ul v-if="c.conflicts.length" class="mt-1 text-sm text-amber-800">
                <li v-for="(x, i) in c.conflicts" :key="i" data-test="conflict">⚠ {{ conflictText(x) }}</li>
              </ul>
            </div>
          </div>
          <button
            type="button"
            data-test="confirm"
            :disabled="busy"
            class="mt-5 w-full rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60"
            @click="confirm"
          >
            {{ t('schedule.clone.confirm', { n: copies.length }, copies.length) }}
          </button>
        </template>
      </template>
    </template>
  </section>
</template>
