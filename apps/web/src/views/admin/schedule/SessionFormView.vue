<script setup lang="ts">
import { isLocalDate } from '@gsa/shared'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { api } from '@/api/client'
import { errorCode, errorField } from '@/api/errors'
import SessionRoster from '@/components/schedule/SessionRoster.vue'

type Session = NonNullable<Awaited<ReturnType<typeof api.api.admin.sessions.one.get>>['data']>
type Klass = NonNullable<
  Awaited<ReturnType<typeof api.api.admin.classes.get>>['data']
>['items'][number]

/** SCH-1, SCH-2: schedule a session (`?date=`), or edit or delete one (`:id`). */
const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const id = route.params.id ? String(route.params.id) : null

const existing = ref<Session | null>(null)
const missing = ref(false)
const classes = ref<
  Pick<Klass, 'id' | 'name' | 'durationMinutes' | 'capacity' | 'coaches' | 'archived'>[]
>([])
const coaches = ref<{ id: string; name: string }[]>([])

const classId = ref('')
const queryDate =
  typeof route.query.date === 'string' && isLocalDate(route.query.date) ? route.query.date : ''
const date = ref(queryDate)
const startTime = ref('')
const endTime = ref('')
const capacity = ref<number | ''>('')
const coachIds = ref<string[]>([])
/** Until changed by hand, end, capacity and coaches follow the chosen class. */
const touched = ref({ end: false, capacity: false, coaches: false })

const busy = ref(false)
const error = ref<string | null>(null)
const invalidField = ref<string | undefined>()
const confirmDelete = ref(false)
/** SCH-7: cancelling tells coaches and families, unless the session has ended. */
const confirmCancel = ref(false)
const reason = ref('')
const cancelledNow = ref<number | null>(null)
/** SCH-8: the session's coaches on leave during it; it needs cover until they are replaced. */
const onLeave = computed(() =>
  (existing.value?.coaches ?? [])
    .filter((c) => existing.value?.onLeave.includes(c.id))
    .map((c) => c.name),
)
const ended = computed(() => !!existing.value && Date.parse(existing.value.endsAt) <= Date.now())

async function load() {
  const [classRes, coachRes, sessionRes] = await Promise.all([
    api.api.admin.classes.get({ query: {} }),
    api.api.admin.accounts.get({ query: { role: 'coach' } }),
    id ? api.api.admin.sessions.one.get({ query: { id } }) : Promise.resolve(null),
  ])
  classes.value = [...(classRes.data?.items ?? [])]
  coaches.value = (coachRes.data?.items ?? []).map((a) => ({ id: a.id, name: a.name }))
  if (!sessionRes) return
  const s = sessionRes.data
  if (!s) {
    missing.value = true
    return
  }
  existing.value = s
  // An archived class, or a coach who lost the role, stays listed for the session that has it.
  if (!classes.value.some((c) => c.id === s.class.id))
    classes.value.push({
      id: s.class.id,
      name: s.class.name,
      archived: s.class.archived,
      durationMinutes: s.durationMinutes,
      capacity: s.capacity,
      coaches: s.coaches,
    })
  for (const c of s.coaches) if (!coaches.value.some((x) => x.id === c.id)) coaches.value.push(c)
  classId.value = s.class.id
  date.value = s.date
  startTime.value = s.startTime
  endTime.value = s.endTime
  capacity.value = s.capacity
  coachIds.value = s.coaches.map((c) => c.id)
  touched.value = { end: true, capacity: true, coaches: true }
}
void load()

const chosen = computed(() => classes.value.find((c) => c.id === classId.value))

/** `HH:mm` plus minutes, or '' past midnight. */
function plus(time: string, minutes: number) {
  const [h, m] = time.split(':').map(Number) as [number, number]
  const total = h * 60 + m + minutes
  return total >= 24 * 60
    ? ''
    : `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}
function applyDefaults() {
  const c = chosen.value
  if (!c) return
  if (!touched.value.end && startTime.value)
    endTime.value = plus(startTime.value, c.durationMinutes)
  if (!touched.value.capacity) capacity.value = c.capacity
  if (!touched.value.coaches)
    coachIds.value = c.coaches.map((x) => x.id).filter((x) => coaches.value.some((y) => y.id === x))
}

const ready = computed(
  () =>
    classId.value !== '' &&
    date.value !== '' &&
    startTime.value !== '' &&
    endTime.value !== '' &&
    capacity.value !== '' &&
    coachIds.value.length > 0,
)

const FIELDS = ['classId', 'date', 'startTime', 'endTime', 'capacity', 'coachIds']
async function save() {
  if (!ready.value || busy.value) return
  busy.value = true
  error.value = null
  invalidField.value = undefined
  const body = {
    classId: classId.value,
    date: date.value,
    startTime: startTime.value,
    endTime: endTime.value,
    capacity: Number(capacity.value),
    coachIds: coachIds.value,
  }
  try {
    const { data, error: failure } = id
      ? await api.api.admin.sessions.patch({ id, ...body })
      : await api.api.admin.sessions.post(body)
    if (data) {
      await router.push({ name: 'admin.schedule', query: { week: data.date } })
      return
    }
    const field = errorField(failure)
    if (errorCode(failure) === 'session_cancelled') error.value = 'cancelled'
    else if (failure?.status === 422 && field && FIELDS.includes(field)) {
      error.value = `field.${field}`
      invalidField.value = field
    } else error.value = 'error'
  } finally {
    busy.value = false
  }
}

async function remove() {
  if (!id || !existing.value) return
  busy.value = true
  try {
    const { data, error: failure } = await api.api.admin.sessions.delete.post({ id })
    if (data) {
      await router.push({ name: 'admin.schedule', query: { week: existing.value.date } })
      return
    }
    error.value = errorCode(failure) === 'not_deletable' ? 'notDeletable' : 'error'
    confirmDelete.value = false
  } finally {
    busy.value = false
  }
}

async function cancel() {
  if (!id || !existing.value) return
  busy.value = true
  error.value = null
  try {
    const { data, error: failure } = await api.api.admin.sessions.cancel.post({
      id,
      reason: reason.value.trim(),
    })
    if (data) {
      existing.value = data.session
      cancelledNow.value = data.notified
      return
    }
    const code = errorCode(failure)
    error.value =
      code === 'not_cancellable'
        ? 'notCancellable'
        : code === 'session_cancelled'
          ? 'cancelled'
          : 'error'
  } finally {
    busy.value = false
    confirmCancel.value = false
  }
}

const back = computed(() => ({
  name: 'admin.schedule',
  query: existing.value ? { week: existing.value.date } : date.value ? { week: date.value } : {},
}))
const field =
  'rounded-lg border border-slate-300 px-3 py-2 aria-[invalid=true]:border-red-600 aria-[invalid=true]:ring-1 aria-[invalid=true]:ring-red-600'
</script>

<template>
  <section class="max-w-xl">
    <RouterLink :to="back" class="text-sm text-primary" data-test="back">← {{ t('nav.schedule') }}</RouterLink>
    <h1 class="mt-2 text-2xl font-semibold">{{ id ? t('schedule.edit') : t('schedule.new') }}</h1>

    <p v-if="missing" class="mt-4 text-slate-500" data-test="missing">{{ t('schedule.missing') }}</p>
    <template v-else>
      <p v-if="cancelledNow !== null" role="status" class="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800" data-test="cancelled-now">
        {{ cancelledNow ? t('schedule.cancel.done', { n: cancelledNow }, cancelledNow) : t('schedule.cancel.doneQuiet') }}
      </p>
      <p v-if="existing && existing.status !== 'scheduled'" role="status" class="mt-3 rounded-lg bg-slate-100 px-3 py-2 text-sm" data-test="status-note">
        {{ t(`schedule.statusNote.${existing.status}`) }}
      </p>
      <p v-if="existing && onLeave.length > 0" role="status" class="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" data-test="on-leave">
        {{ t('schedule.onLeave', { names: onLeave.join(', ') }) }}
      </p>
      <RouterLink
        v-if="existing && existing.status !== 'cancelled' && Date.parse(existing.startsAt) <= Date.now()"
        :to="{ name: 'admin.schedule.attendance', params: { id: existing.id } }"
        class="mt-3 inline-block rounded-lg border border-slate-300 bg-white px-4 py-2 font-medium"
        data-test="attendance"
      >
        {{ existing.status === 'completed' ? t('attendance.view') : t('attendance.take') }}
      </RouterLink>
      <SessionRoster v-if="existing" class="mt-5" :session="existing" @changed="(s) => (existing = s)" />
      <h2 v-if="existing" class="mt-6 font-medium">{{ t('schedule.details') }}</h2>
      <form
        class="flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4"
        :class="existing ? 'mt-2' : 'mt-5'"
        novalidate
        @submit.prevent="save"
      >
        <label class="flex flex-col gap-1 text-sm font-medium">
          {{ t('schedule.class') }}
          <select v-model="classId" name="classId" required :class="field" :aria-invalid="invalidField === 'classId'" @change="applyDefaults">
            <option value="" disabled>{{ t('schedule.pickClass') }}</option>
            <option v-for="c in classes" :key="c.id" :value="c.id">
              {{ c.name }}{{ c.archived ? ` (${t('classes.archived')})` : '' }}
            </option>
          </select>
          <span v-if="classes.length === 0" class="text-xs font-normal text-slate-500" data-test="no-classes">{{ t('schedule.noClasses') }}</span>
        </label>
        <label class="flex flex-col gap-1 text-sm font-medium">
          {{ t('schedule.date') }}
          <input v-model="date" name="date" type="date" required :class="field" :aria-invalid="invalidField === 'date'" />
        </label>
        <div class="grid grid-cols-2 gap-3">
          <label class="flex flex-col gap-1 text-sm font-medium">
            {{ t('schedule.start') }}
            <input v-model="startTime" name="startTime" type="time" step="300" required :class="field" :aria-invalid="invalidField === 'startTime'" @input="applyDefaults" />
          </label>
          <label class="flex flex-col gap-1 text-sm font-medium">
            {{ t('schedule.end') }}
            <input
              v-model="endTime"
              name="endTime"
              type="time"
              step="300"
              required
              :class="field"
              :aria-invalid="invalidField === 'endTime'"
              @input="touched.end = true"
            />
          </label>
        </div>
        <label class="flex flex-col gap-1 text-sm font-medium">
          {{ t('classes.capacity') }}
          <input
            v-model.number="capacity"
            name="capacity"
            type="number"
            inputmode="numeric"
            min="1"
            max="100"
            required
            :class="field"
            :aria-invalid="invalidField === 'capacity'"
            @input="touched.capacity = true"
          />
        </label>
        <fieldset class="flex flex-col gap-1" :aria-invalid="invalidField === 'coachIds'">
          <legend class="mb-1 text-sm font-medium">{{ t('schedule.coaches') }}</legend>
          <p v-if="coaches.length === 0" class="text-sm text-slate-500">{{ t('classes.noCoaches') }}</p>
          <label v-for="c in coaches" :key="c.id" class="flex items-center gap-2 text-sm">
            <input v-model="coachIds" type="checkbox" name="coachIds" :value="c.id" :data-test="`coach-${c.id}`" @change="touched.coaches = true" />
            {{ c.name }}
            <span v-if="existing?.onLeave.includes(c.id)" class="rounded-full bg-amber-100 px-2 text-xs text-amber-900" data-test="leave-tag">{{ t('schedule.onLeaveTag') }}</span>
          </label>
        </fieldset>
        <p class="text-xs text-slate-500">{{ t('schedule.hint') }}</p>

        <p v-if="error" role="alert" class="text-sm text-red-700">{{ t(`schedule.error.${error}`) }}</p>
        <button
          type="submit"
          data-test="save"
          :disabled="busy || !ready || existing?.status === 'cancelled'"
          class="rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60"
        >
          {{ id ? t('classes.save') : t('schedule.create') }}
        </button>
      </form>

      <template v-if="existing?.status === 'scheduled'">
        <button
          v-if="!confirmCancel"
          type="button"
          data-test="cancel"
          class="mt-3 w-full rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium"
          @click="confirmCancel = true"
        >
          {{ t('schedule.cancel.start') }}
        </button>
        <div v-else class="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3" data-test="confirm-cancel">
          <p class="text-sm text-amber-900">{{ ended ? t('schedule.cancel.hintEnded') : t('schedule.cancel.hint') }}</p>
          <label class="mt-2 block text-sm">
            {{ t('schedule.cancel.reason') }}
            <textarea
              v-model="reason"
              rows="2"
              maxlength="200"
              class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
              :placeholder="t('schedule.cancel.reasonPlaceholder')"
              data-test="cancel-reason"
            />
          </label>
          <div class="mt-2 flex gap-2">
            <button type="button" data-test="cancel-yes" :disabled="busy" class="rounded-lg bg-amber-700 px-3 py-1.5 text-sm font-medium text-white" @click="cancel">
              {{ t('schedule.cancel.yes') }}
            </button>
            <button type="button" class="px-3 py-1.5 text-sm text-slate-600" data-test="cancel-keep" @click="confirmCancel = false">{{ t('schedule.cancel.keep') }}</button>
          </div>
        </div>
        <button
          v-if="!confirmDelete"
          type="button"
          data-test="delete"
          class="mt-3 w-full rounded-lg border border-slate-300 px-4 py-2 text-sm text-red-700"
          @click="confirmDelete = true"
        >
          {{ t('schedule.delete') }}
        </button>
        <div v-else class="mt-3 rounded-lg border border-red-200 bg-red-50 p-3" data-test="confirm-delete">
          <p class="text-sm text-red-800">{{ t('schedule.deleteConfirm') }}</p>
          <div class="mt-2 flex gap-2">
            <button type="button" data-test="delete-yes" :disabled="busy" class="rounded-lg bg-red-700 px-3 py-1.5 text-sm font-medium text-white" @click="remove">
              {{ t('schedule.deleteYes') }}
            </button>
            <button type="button" class="px-3 py-1.5 text-sm text-slate-600" @click="confirmDelete = false">{{ t('members.edit.cancel') }}</button>
          </div>
        </div>
      </template>
    </template>
  </section>
</template>
