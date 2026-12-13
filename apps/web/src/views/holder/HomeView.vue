<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import MemberAvatar from '@/components/members/MemberAvatar.vue'
import MemberStatusBadge from '@/components/members/MemberStatus.vue'
import { useSessionStore } from '@/stores/session'

type Member = NonNullable<Awaited<ReturnType<typeof api.api.members.get>>['data']>['items'][number]

/** MEM-5: the holder's home lists their own Members. Schedule, progress and invoices join later. */
const { t } = useI18n()
const session = useSessionStore()
const members = ref<Member[] | null>(null)
const failed = ref(false)

void api.api.members.get({ query: {} }).then(({ data }) => {
  failed.value = !data
  members.value = data?.items ?? []
})
</script>

<template>
  <section class="max-w-2xl">
    <h1 class="text-2xl font-semibold">{{ t('members.home.hello', { name: session.account?.name ?? '' }) }}</h1>
    <div class="mt-5 flex items-center justify-between gap-3">
      <h2 class="font-medium">{{ t('members.home.title') }}</h2>
      <RouterLink
        :to="{ name: 'holder.members.new' }"
        data-test="new"
        class="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium"
      >
        {{ t('members.home.add') }}
      </RouterLink>
    </div>

    <p v-if="failed" role="alert" class="mt-4 text-sm text-red-700">{{ t('members.home.loadFailed') }}</p>
    <div v-else-if="!members" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <p v-else-if="members.length === 0" class="mt-4 text-slate-500" data-test="empty">
      {{ t('members.home.empty') }}
    </p>
    <ul v-else class="mt-3 flex flex-col gap-2">
      <li v-for="m in members" :key="m.id">
        <RouterLink
          :to="{ name: 'holder.member', params: { id: m.id } }"
          class="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 hover:bg-slate-50"
          data-test="member"
        >
          <MemberAvatar :name="m.name" :url="m.avatarUrl" />
          <span class="min-w-0 flex-1">
            <span class="block truncate font-medium">{{ m.name }}</span>
            <span class="block text-sm text-slate-500 tabular-nums">{{ m.memberNo }}</span>
          </span>
          <MemberStatusBadge :status="m.status" />
        </RouterLink>
      </li>
    </ul>
    <p v-if="members?.some((m) => m.status === 'pending')" class="mt-3 text-sm text-slate-500" data-test="pending-note">
      {{ t('auth.register.pendingNote') }}
    </p>
  </section>
</template>
