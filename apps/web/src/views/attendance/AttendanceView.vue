<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { api } from '@/api/client'
import { errorCode } from '@/api/errors'
import { useLocalDate } from '@/components/schedule/dates'

type Sheet = NonNullable<Awaited<ReturnType<typeof api.api.sessions.attendance.get>>['data']>
type Status = 'present' | 'absent'
type Mark = { status: Status | null; remark: string; open: boolean }

/**
 * SCH-6: the attendance sheet. The coach (or staff) marks everyone once the
 * session has started and submits; afterwards staff (`admin`) change it.
 */
const props = defineProps<{ area: 'coach' | 'admin' }>()
const { t } = useI18n()
const fmt = useLocalDate()
const route = useRoute()
const id = String(route.params.id)

const sheet = ref<Sheet | null>(null)
const failed = ref(false)
const marks = ref<Record<string, Mark>>({})
const busy = ref(false)
const error = ref<string | null>(null)
const saved = ref(false)

function show(s: Sheet) {
  sheet.value = s
  marks.value = Object.fromEntries(
    s.members.map((m) => [m.id, { status: m.status, remark: m.remark, open: m.remark !== '' }]),
  )
}
async function load() {
  const { data } = await api.api.sessions.attendance.get({ query: { id } })
  failed.value = !data
  if (data) show(data)
}
void load()

const session = computed(() => sheet.value?.session)
const cancelled = computed(() => session.value?.status === 'cancelled')
const submitted = computed(() => sheet.value?.submitted === true)
/** Submitted sessions have always started. */
const notStarted = computed(
  () => !!session.value && Date.parse(session.value.startsAt) > Date.now(),
)
/** Marks can be set: before submission by whoever opened it, after it by staff only. */
const editable = computed(
  () => !!sheet.value && !cancelled.value && (!submitted.value || props.area === 'admin'),
)
const unmarked = computed(
  () => sheet.value?.members.filter((m) => !marks.value[m.id]?.status).length ?? 0,
)
/** Staff edits: only the rows that differ from what was saved. */
const changed = computed(() =>
  (sheet.value?.members ?? []).filter((m) => {
    const x = marks.value[m.id]
    return !!x?.status && (x.status !== m.status || x.remark.trim() !== m.remark)
  }),
)
/** The button only shows once the session has started. */
const ready = computed(() => (submitted.value ? changed.value.length > 0 : unmarked.value === 0))

const set = (memberId: string, status: Status) => {
  const x = marks.value[memberId]
  if (x) x.status = status
  saved.value = false
}
const allPresent = () => {
  for (const x of Object.values(marks.value)) x.status ??= 'present'
  saved.value = false
}

const ERRORS = ['already_submitted', 'not_started', 'session_cancelled']
async function save() {
  const list = sheet.value
  if (!list || !ready.value) return
  busy.value = true
  error.value = null
  saved.value = false
  const rows = submitted.value ? changed.value : list.members
  const body = {
    sessionId: id,
    marks: rows.map((m) => ({
      memberId: m.id,
      status: marks.value[m.id]?.status as Status,
      remark: marks.value[m.id]?.remark.trim() ?? '',
    })),
  }
  try {
    const { data, error: failure } = submitted.value
      ? await api.api.sessions.attendance.patch(body)
      : await api.api.sessions.attendance.post(body)
    if (data) {
      show(data)
      saved.value = true
      return
    }
    const code = errorCode(failure)
    error.value = code && ERRORS.includes(code) ? code : 'failed'
    if (code === 'already_submitted') await load()
  } finally {
    busy.value = false
  }
}

const back = computed(() =>
  props.area === 'coach'
    ? { name: 'coach.schedule' }
    : { name: 'admin.schedule.detail', params: { id } },
)
</script>

<template>
  <section class="max-w-xl pb-24">
    <RouterLink :to="back" class="text-sm text-primary" data-test="back">
      ← {{ area === 'coach' ? t('nav.schedule') : t('schedule.edit') }}
    </RouterLink>
    <h1 class="mt-2 text-2xl font-semibold">{{ t('attendance.title') }}</h1>

    <p v-if="failed" role="alert" class="mt-4 text-sm text-red-700" data-test="load-failed">{{ t('attendance.loadFailed') }}</p>
    <div v-else-if="!sheet || !session" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <template v-else>
      <p class="mt-1 font-medium" data-test="session">{{ session.class.name }}</p>
      <p class="text-sm text-slate-600 tabular-nums">
        {{ fmt(session.date, { weekday: 'long', day: 'numeric', month: 'long' }) }} · {{ session.startTime }}–{{ session.endTime }}
      </p>

      <p v-if="cancelled" role="status" class="mt-4 rounded-lg bg-slate-100 px-3 py-2 text-sm" data-test="cancelled">{{ t('attendance.cancelled') }}</p>
      <p v-else-if="notStarted" role="status" class="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" data-test="not-started">
        {{ t('attendance.notStarted') }}
      </p>
      <p v-else-if="submitted" role="status" class="mt-4 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800" data-test="submitted">
        {{ area === 'admin' ? t('attendance.submittedStaff') : t('attendance.submitted') }}
      </p>

      <p v-if="sheet.members.length === 0" class="mt-4 text-slate-500" data-test="no-members">{{ t('attendance.noMembers') }}</p>
      <template v-else>
        <div v-if="editable && !submitted" class="mt-4 flex items-center justify-between gap-3">
          <span class="text-sm text-slate-600" aria-live="polite" data-test="unmarked">
            {{ unmarked ? t('attendance.unmarked', { n: unmarked }, unmarked) : t('attendance.allMarked') }}
          </span>
          <button
            v-if="unmarked"
            type="button"
            class="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium"
            data-test="all-present"
            @click="allPresent"
          >
            {{ t('attendance.allPresent') }}
          </button>
        </div>

        <ul class="mt-3 flex flex-col gap-2">
          <li
            v-for="m in sheet.members"
            :key="m.id"
            class="rounded-xl border border-slate-200 bg-white px-3 py-3"
            data-test="member"
            :data-id="m.id"
          >
            <div class="flex items-center gap-3">
              <img v-if="m.avatarUrl" :src="m.avatarUrl" alt="" class="h-10 w-10 shrink-0 rounded-full object-cover" data-test="photo" />
              <span v-else class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-200 font-medium text-slate-600" aria-hidden="true">
                {{ m.name.charAt(0) }}
              </span>
              <div class="min-w-0 flex-1">
                <p class="truncate font-medium" data-test="name">{{ m.name }}</p>
                <p v-if="!m.covered" class="text-xs text-amber-700" data-test="uncovered">{{ t('attendance.noMembership') }}</p>
              </div>
              <div v-if="editable" class="flex shrink-0 overflow-hidden rounded-lg border border-slate-300" role="group" :aria-label="m.name">
                <button
                  v-for="s in (['present', 'absent'] as const)"
                  :key="s"
                  type="button"
                  class="px-3 py-2 text-sm font-medium"
                  :class="
                    marks[m.id]?.status === s
                      ? s === 'present'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-700 text-white'
                      : 'bg-white text-slate-700'
                  "
                  :aria-pressed="marks[m.id]?.status === s"
                  :data-test="s"
                  @click="set(m.id, s)"
                >
                  {{ t(`attendance.status.${s}`) }}
                </button>
              </div>
              <span
                v-else-if="m.status"
                class="shrink-0 rounded-full px-2 py-0.5 text-xs"
                :class="m.status === 'present' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700'"
                data-test="mark"
              >
                {{ t(`attendance.status.${m.status}`) }}
              </span>
            </div>

            <template v-if="editable && marks[m.id]">
              <button
                v-if="!marks[m.id]?.open"
                type="button"
                class="mt-2 text-sm text-primary"
                data-test="add-remark"
                @click="(marks[m.id] as Mark).open = true"
              >
                + {{ t('attendance.addRemark') }}
              </button>
              <label v-else class="mt-2 block">
                <span class="sr-only">{{ t('attendance.remarkFor', { name: m.name }) }}</span>
                <textarea
                  v-model="(marks[m.id] as Mark).remark"
                  rows="2"
                  maxlength="500"
                  class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  :placeholder="t('attendance.remarkPlaceholder')"
                  data-test="remark"
                  @input="saved = false"
                />
              </label>
            </template>
            <p v-else-if="m.remark" class="mt-2 whitespace-pre-line text-sm text-slate-700" data-test="remark-text">{{ m.remark }}</p>
          </li>
        </ul>
      </template>

      <p v-if="error" role="alert" class="mt-4 text-sm text-red-700" data-test="error">{{ t(`attendance.error.${error}`) }}</p>
      <p v-if="saved" role="status" class="mt-4 text-sm text-emerald-700" data-test="saved">{{ t('attendance.saved') }}</p>

      <div v-if="editable && !notStarted" class="sticky bottom-20 z-10 mt-4 rounded-xl border border-slate-200 bg-white p-3 shadow-lg md:bottom-4">
        <p v-if="!submitted" class="mb-2 text-xs text-slate-500">{{ t('attendance.submitHint') }}</p>
        <button
          type="button"
          class="w-full rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60"
          :disabled="busy || !ready"
          data-test="save"
          @click="save"
        >
          {{ submitted ? t('attendance.save') : t('attendance.submit') }}
        </button>
      </div>
    </template>
  </section>
</template>
