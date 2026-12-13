<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { byDate, useLocalDate } from '@/components/schedule/dates'

type Session = NonNullable<
  Awaited<ReturnType<typeof api.api.coach.sessions.get>>['data']
>['items'][number]

/**
 * SCH-5: the signed-in coach's sessions for the next four weeks, with who is in
 * each, and recent ones still waiting for attendance (SCH-6).
 */
const { t } = useI18n()
const fmt = useLocalDate()
const items = ref<Session[] | null>(null)
const failed = ref(false)

async function load() {
  const { data } = await api.api.coach.sessions.get({ query: {} })
  failed.value = !data
  items.value = data?.items ?? []
}
void load()

const days = computed(() => byDate(items.value ?? []))
/** SCH-6: a started session waits for attendance; a completed one shows it. */
const loadedAt = Date.now()
const attendance = (s: Session) =>
  s.status === 'completed'
    ? 'view'
    : s.status === 'scheduled' && Date.parse(s.startsAt) <= loadedAt
      ? 'take'
      : null
</script>

<template>
  <section class="max-w-2xl">
    <h1 class="text-2xl font-semibold">{{ t('nav.schedule') }}</h1>
    <p class="mt-1 text-sm text-slate-600">{{ t('schedule.mine.intro') }}</p>

    <p v-if="failed" role="alert" class="mt-4 text-sm text-red-700">{{ t('schedule.loadFailed') }}</p>
    <div v-else-if="!items" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <p v-else-if="items.length === 0" class="mt-4 text-slate-500" data-test="empty">{{ t('schedule.mine.empty') }}</p>

    <div v-for="d in days" :key="d.date" class="mt-5" data-test="day" :data-date="d.date">
      <h2 class="text-sm font-medium text-slate-700">{{ fmt(d.date, { weekday: 'long', day: 'numeric', month: 'long' }) }}</h2>
      <article
        v-for="s in d.items"
        :key="s.id"
        class="mt-2 rounded-xl border border-slate-200 bg-white px-4 py-3"
        :class="s.status === 'cancelled' ? 'opacity-60' : ''"
        data-test="session"
      >
        <div class="flex items-baseline justify-between gap-3">
          <span class="font-medium tabular-nums" data-test="time">{{ s.startTime }}–{{ s.endTime }}</span>
          <span v-if="s.status !== 'scheduled'" class="rounded-full bg-slate-200 px-2 py-0.5 text-xs text-slate-700" data-test="status">
            {{ t(`schedule.status.${s.status}`) }}
          </span>
          <span v-else class="text-sm text-slate-500 tabular-nums" data-test="filled">
            {{ t('schedule.filled', { n: s.memberCount, capacity: s.capacity }) }}
          </span>
        </div>
        <p class="font-medium">{{ s.class.name }}</p>
        <p v-if="s.coaches.length > 1" class="text-sm text-slate-500" data-test="coaches">
          {{ s.coaches.map((c) => c.name).join(', ') }}
        </p>
        <p v-if="s.members.length === 0" class="mt-1 text-sm text-slate-500" data-test="no-members">{{ t('schedule.roster.empty') }}</p>
        <ul v-else class="mt-2 flex flex-wrap gap-1.5">
          <li v-for="m in s.members" :key="m.id">
            <RouterLink
              :to="{ name: 'coach.members.detail', params: { id: m.id } }"
              class="inline-flex items-center gap-1.5 rounded-full border border-slate-300 py-1 pr-2.5 text-sm hover:bg-slate-50"
              :class="m.avatarUrl ? 'pl-1' : 'pl-2.5'"
              data-test="member"
            >
              <img v-if="m.avatarUrl" :src="m.avatarUrl" alt="" class="h-6 w-6 rounded-full object-cover" data-test="photo" />
              {{ m.name }}
            </RouterLink>
          </li>
        </ul>
        <RouterLink
          v-if="attendance(s)"
          :to="{ name: 'coach.attendance', params: { id: s.id } }"
          class="mt-3 inline-block rounded-lg px-4 py-2 text-sm font-medium"
          :class="attendance(s) === 'take' ? 'bg-primary text-primary-contrast' : 'border border-slate-300'"
          :data-test="`attendance-${attendance(s)}`"
        >
          {{ t(`attendance.${attendance(s)}`) }}
        </RouterLink>
      </article>
    </div>
  </section>
</template>
