<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { errorCode } from '@/api/errors'
import MemberStatusBadge from '@/components/members/MemberStatus.vue'

type Session = NonNullable<Awaited<ReturnType<typeof api.api.admin.sessions.one.get>>['data']>
type Found = NonNullable<
  Awaited<ReturnType<typeof api.api.admin.members.get>>['data']
>['items'][number]

/** SCH-4: who is in a session. Staff add and remove Members here. */
const props = defineProps<{ session: Session }>()
const emit = defineEmits<{ changed: [session: Session] }>()
const { t } = useI18n()

const PRIVATE = 'private'
const editable = computed(() => props.session.status !== 'cancelled')
const full = computed(
  () => props.session.class.classType.id === PRIVATE && props.session.memberCount >= 1,
)
const over = computed(() => props.session.memberCount > props.session.capacity)

const q = ref('')
const found = ref<Found[] | null>(null)
const busy = ref(false)
/** The last change: who, and what it warned of; or an error key. */
const notice = ref<{ name: string; warnings: string[] } | null>(null)
const error = ref<string | null>(null)

let seq = 0
async function search() {
  const mine = ++seq
  const text = q.value.trim()
  if (!text) {
    found.value = null
    return
  }
  const { data } = await api.api.admin.members.get({ query: { q: text, limit: 8 } })
  if (mine !== seq) return // a newer search answered first
  found.value = data?.items ?? []
}
let timer: ReturnType<typeof setTimeout> | undefined
watch(q, () => {
  clearTimeout(timer)
  timer = setTimeout(search, 250)
})
onUnmounted(() => clearTimeout(timer))

const candidates = computed(() =>
  (found.value ?? []).filter((m) => !props.session.members.some((x) => x.id === m.id)),
)

const ERRORS = ['member_pending', 'private_full', 'session_cancelled']
async function add(m: Found) {
  busy.value = true
  error.value = null
  notice.value = null
  try {
    const { data, error: failure } = await api.api.admin.sessions.members.post({
      sessionId: props.session.id,
      memberId: m.id,
    })
    if (!data) {
      const code = errorCode(failure)
      error.value = code && ERRORS.includes(code) ? code : 'error'
      return
    }
    emit('changed', data.session)
    notice.value = { name: m.name, warnings: data.warnings }
    q.value = ''
    found.value = null
  } finally {
    busy.value = false
  }
}

async function remove(m: Session['members'][number]) {
  busy.value = true
  error.value = null
  notice.value = null
  try {
    const { data, error: failure } = await api.api.admin.sessions.members.remove.post({
      sessionId: props.session.id,
      memberId: m.id,
    })
    if (!data) {
      const code = errorCode(failure)
      error.value = code && ERRORS.includes(code) ? code : 'error'
      return
    }
    emit('changed', data.session)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section aria-labelledby="roster-title">
    <div class="flex items-baseline justify-between gap-3">
      <h2 id="roster-title" class="font-medium">{{ t('schedule.roster.title') }}</h2>
      <span class="text-sm tabular-nums" :class="over ? 'font-medium text-amber-700' : 'text-slate-500'" data-test="filled">
        {{ t('schedule.filled', { n: session.memberCount, capacity: session.capacity }) }}
      </span>
    </div>

    <p v-if="notice" role="status" data-test="notice" class="mt-2 rounded-lg px-3 py-2 text-sm" :class="notice.warnings.length ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-800'">
      {{ t('schedule.roster.added', { name: notice.name }) }}
      <span v-for="w in notice.warnings" :key="w" class="block" :data-test="`warning-${w}`">{{ t(`schedule.roster.warning.${w}`) }}</span>
    </p>
    <p v-if="error" role="alert" class="mt-2 text-sm text-red-700">{{ t(`schedule.roster.error.${error}`) }}</p>

    <p v-if="session.members.length === 0" class="mt-2 text-sm text-slate-500" data-test="no-members">
      {{ t('schedule.roster.empty') }}
    </p>
    <ul v-else class="mt-2 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
      <li v-for="m in session.members" :key="m.id" class="flex items-center gap-3 px-4 py-2.5" data-test="roster-member">
        <RouterLink :to="{ name: 'admin.members.detail', params: { id: m.id } }" class="min-w-0 flex-1">
          <span class="block truncate font-medium">{{ m.name }}</span>
          <span class="block text-sm text-slate-500 tabular-nums">{{ m.memberNo }}</span>
        </RouterLink>
        <span v-if="!m.covered" class="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800" data-test="uncovered">
          {{ t('schedule.roster.uncovered') }}
        </span>
        <MemberStatusBadge v-if="m.status !== 'active'" :status="m.status" />
        <button
          v-if="editable"
          type="button"
          data-test="remove"
          :disabled="busy"
          :aria-label="t('schedule.roster.remove', { name: m.name })"
          class="-mr-2 shrink-0 rounded-lg px-2 py-1 text-lg leading-none text-slate-400 hover:text-red-700"
          @click="remove(m)"
        >
          ×
        </button>
      </li>
    </ul>

    <template v-if="editable">
      <p v-if="full" class="mt-2 text-sm text-slate-500" data-test="private-full">{{ t('schedule.roster.privateFull') }}</p>
      <div v-else class="mt-3">
        <label class="block">
          <span class="sr-only">{{ t('schedule.roster.search') }}</span>
          <input
            v-model="q"
            type="search"
            name="member-search"
            :placeholder="t('schedule.roster.search')"
            class="w-full rounded-lg border border-slate-300 px-3 py-2"
          />
        </label>
        <p v-if="found && candidates.length === 0" class="mt-2 text-sm text-slate-500" data-test="no-results">
          {{ t('schedule.roster.noResults') }}
        </p>
        <ul v-else-if="found" class="mt-2 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
          <li v-for="m in candidates" :key="m.id">
            <button
              type="button"
              data-test="candidate"
              :disabled="busy || m.status === 'pending'"
              class="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
              @click="add(m)"
            >
              <span class="min-w-0 flex-1">
                <span class="block truncate font-medium">{{ m.name }}</span>
                <span class="block text-sm text-slate-500 tabular-nums">{{ m.memberNo }}</span>
              </span>
              <MemberStatusBadge v-if="m.status !== 'active'" :status="m.status" />
              <span v-if="m.status !== 'pending'" aria-hidden="true" class="text-primary">+</span>
            </button>
          </li>
        </ul>
      </div>
    </template>
  </section>
</template>
