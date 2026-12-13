<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import type { api } from '@/api/client'
import AttendanceHistory from '@/components/progress/AttendanceHistory.vue'
import ProgressTimeline from '@/components/progress/ProgressTimeline.vue'
import SkillSheet from '@/components/progress/SkillSheet.vue'

type Sheet = NonNullable<Awaited<ReturnType<typeof api.api.progress.get>>['data']>

/** PRG-3: a holder's view of one of their Members' progress. Read-only. */
const { t } = useI18n()
const route = useRoute()
const memberId = String(route.params.id)
const member = ref<Sheet['member'] | null>(null)
</script>

<template>
  <section class="max-w-xl">
    <RouterLink :to="{ name: 'holder.member', params: { id: memberId } }" class="text-sm text-primary" data-test="back">
      ← {{ member?.name ?? t('nav.home') }}
    </RouterLink>
    <h1 class="mt-2 text-2xl font-semibold">{{ t('progress.title') }}</h1>

    <SkillSheet class="mt-4" :member-id="memberId" mode="read" @loaded="(s) => (member = s.member)" />

    <h2 class="mt-8 font-medium">{{ t('progress.timeline.achievements') }}</h2>
    <ProgressTimeline class="mt-3" :member-id="memberId" achievements />

    <h2 class="mt-8 font-medium">{{ t('attendance.history.title') }}</h2>
    <AttendanceHistory class="mt-3" :member-id="memberId" />
  </section>
</template>
