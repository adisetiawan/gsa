<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import MemberStatusBadge from '@/components/members/MemberStatus.vue'

type Row = NonNullable<
  Awaited<ReturnType<typeof api.api.progress.members.get>>['data']
>['items'][number]

/** PRG-1, PRG-2: coaches find a Member to record progress for. */
const { t } = useI18n()
const q = ref('')
const items = ref<Row[] | null>(null)
const failed = ref(false)

let seq = 0
async function load() {
  const mine = ++seq
  const text = q.value.trim()
  const { data } = await api.api.progress.members.get({ query: text ? { q: text } : {} })
  if (mine !== seq) return // a newer search answered first
  failed.value = !data
  items.value = data?.items ?? []
}
let timer: ReturnType<typeof setTimeout> | undefined
watch(q, () => {
  clearTimeout(timer)
  timer = setTimeout(load, 250)
})
void load()
</script>

<template>
  <section class="max-w-2xl">
    <h1 class="text-2xl font-semibold">{{ t('nav.members') }}</h1>
    <p class="mt-1 text-sm text-slate-600">{{ t('progress.coachIntro') }}</p>
    <input
      v-model="q"
      type="search"
      name="q"
      :placeholder="t('progress.search')"
      :aria-label="t('progress.search')"
      class="mt-4 w-full rounded-lg border border-slate-300 px-3 py-2"
    />
    <p v-if="failed" role="alert" class="mt-4 text-sm text-red-700">{{ t('progress.loadFailed') }}</p>
    <div v-else-if="!items" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <p v-else-if="items.length === 0" class="mt-4 text-slate-500" data-test="empty">{{ t('progress.noMembers') }}</p>
    <ul v-else class="mt-3 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
      <li v-for="m in items" :key="m.id">
        <RouterLink
          :to="{ name: 'coach.members.detail', params: { id: m.id } }"
          class="flex items-center gap-3 px-4 py-3 hover:bg-slate-50"
          data-test="member"
        >
          <span class="min-w-0 flex-1">
            <span class="block font-medium">{{ m.name }}</span>
            <span class="block text-sm text-slate-500 tabular-nums">
              {{ m.memberNo }} · {{ m.level?.name ?? t('progress.noLevel') }}
            </span>
          </span>
          <MemberStatusBadge :status="m.status" />
        </RouterLink>
      </li>
    </ul>
  </section>
</template>
