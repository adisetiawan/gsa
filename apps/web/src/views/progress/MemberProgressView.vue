<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import type { api } from '@/api/client'
import MemberStatusBadge from '@/components/members/MemberStatus.vue'
import AttendanceHistory from '@/components/progress/AttendanceHistory.vue'
import ProgressTimeline from '@/components/progress/ProgressTimeline.vue'
import SkillSheet from '@/components/progress/SkillSheet.vue'

type Sheet = NonNullable<Awaited<ReturnType<typeof api.api.progress.get>>['data']>

/** PRG-1, PRG-2: a Member's skill sheet, for coaches (`coach`) and staff (`admin`). */
const props = defineProps<{ area: 'coach' | 'admin' }>()
const { t } = useI18n()
const route = useRoute()
const memberId = String(route.params.id)
const member = ref<Sheet['member'] | null>(null)
/** Bumped after each change, so the timeline reloads. */
const changes = ref(0)
const back =
  props.area === 'coach'
    ? { to: { name: 'coach.members' }, label: 'nav.members' }
    : {
        to: { name: 'admin.members.detail', params: { id: memberId } },
        label: 'progress.backToMember',
      }
</script>

<template>
  <section class="max-w-2xl">
    <RouterLink :to="back.to" class="text-sm text-primary" data-test="back">← {{ t(back.label) }}</RouterLink>
    <div class="mt-2 flex flex-wrap items-center gap-3">
      <h1 class="text-2xl font-semibold">{{ member?.name ?? t('progress.title') }}</h1>
      <MemberStatusBadge v-if="member" :status="member.status" />
    </div>
    <p v-if="member" class="text-slate-500 tabular-nums" data-test="member-no">{{ member.memberNo }}</p>

    <SkillSheet class="mt-4" :member-id="memberId" mode="edit" @loaded="(s) => (member = s.member)" @changed="changes++" />

    <h2 class="mt-8 font-medium">{{ t('progress.timeline.title') }}</h2>
    <ProgressTimeline class="mt-3" :member-id="memberId" :reload-key="changes" />

    <h2 class="mt-8 font-medium">{{ t('attendance.history.title') }}</h2>
    <AttendanceHistory class="mt-3" :member-id="memberId" />
  </section>
</template>
