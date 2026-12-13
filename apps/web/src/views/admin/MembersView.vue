<script setup lang="ts">
import { MEMBER_STATUSES, type MemberStatus } from '@gsa/shared'
import { computed, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { api } from '@/api/client'
import MemberStatusBadge from '@/components/members/MemberStatus.vue'

type Page = NonNullable<Awaited<ReturnType<typeof api.api.admin.members.get>>['data']>

/** MEM-7: every Member; the pending tab is the new-registrations queue. */
const PAGE = 50
const { t } = useI18n()
const route = useRoute()
const router = useRouter()

const statusOf = (value: unknown): MemberStatus | '' =>
  MEMBER_STATUSES.includes(value as MemberStatus) ? (value as MemberStatus) : ''
// The tab lives in the URL, so the dashboard can link to `?status=pending`.
const status = computed(() => statusOf(route.query.status))
/** Membership type filter (`?type=`): Members holding one of that type that has not ended. */
const type = computed(() => (typeof route.query.type === 'string' ? route.query.type : ''))
const types = ref<{ id: string; name: string; archived: boolean }[]>([])
void api.api.admin['membership-types'].get({ query: {} }).then(({ data }) => {
  types.value = (data?.items ?? []).map(({ id, name, archived }) => ({ id, name, archived }))
})
const q = ref('')
const items = ref<Page['items'] | null>(null)
const total = ref(0)
const counts = ref<Page['counts']>({ pending: 0, active: 0, inactive: 0 })
const failed = ref(false)
const loadingMore = ref(false)

let seq = 0
async function load(offset = 0) {
  const mine = ++seq
  const { data, error } = await api.api.admin.members.get({
    query: {
      ...(q.value.trim() ? { q: q.value.trim() } : {}),
      ...(status.value ? { status: status.value } : {}),
      ...(type.value ? { membershipTypeId: type.value } : {}),
      limit: PAGE,
      offset,
    },
  })
  if (mine !== seq) return // a newer search answered first
  failed.value = Boolean(error)
  if (!data) return
  items.value = offset === 0 ? data.items : [...(items.value ?? []), ...data.items]
  total.value = data.total
  counts.value = data.counts
}

async function more() {
  loadingMore.value = true
  try {
    await load(items.value?.length ?? 0)
  } finally {
    loadingMore.value = false
  }
}

let timer: ReturnType<typeof setTimeout> | undefined
watch(q, () => {
  clearTimeout(timer)
  timer = setTimeout(() => load(), 250)
})
watch([status, type], () => load())
onUnmounted(() => clearTimeout(timer))
void load()

const tabs = computed(() => [
  {
    value: '' as const,
    label: t('members.admin.all'),
    count: counts.value.pending + counts.value.active + counts.value.inactive,
  },
  ...MEMBER_STATUSES.map((s) => ({
    value: s,
    label: t(`members.status.${s}`),
    count: counts.value[s],
  })),
])
const pick = (value: MemberStatus | '') =>
  router.replace({ query: { ...route.query, status: value || undefined } })
const pickType = (value: string) =>
  router.replace({ query: { ...route.query, type: value || undefined } })
</script>

<template>
  <section class="max-w-3xl">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h1 class="text-2xl font-semibold">{{ t('nav.members') }}</h1>
      <RouterLink
        :to="{ name: 'admin.members.new' }"
        data-test="new"
        class="rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast"
      >
        {{ t('members.admin.new') }}
      </RouterLink>
    </div>

    <label class="mt-5 block">
      <span class="sr-only">{{ t('members.admin.search') }}</span>
      <input
        v-model="q"
        name="q"
        type="search"
        :placeholder="t('members.admin.search')"
        class="w-full rounded-lg border border-slate-300 px-3 py-2"
      />
    </label>

    <nav :aria-label="t('members.admin.statusFilter')" class="mt-3 flex flex-wrap gap-1.5">
      <button
        v-for="tab in tabs"
        :key="tab.value"
        type="button"
        :data-test="`tab-${tab.value || 'all'}`"
        :aria-pressed="status === tab.value"
        class="shrink-0 rounded-full border px-3 py-1 text-sm"
        :class="status === tab.value ? 'border-primary bg-primary-soft font-medium text-primary' : 'border-slate-300 text-slate-600'"
        @click="pick(tab.value)"
      >
        {{ tab.label }}
        <span class="ml-1 tabular-nums" :class="tab.value === 'pending' && tab.count ? 'rounded-full bg-amber-500 px-1.5 text-white' : 'text-slate-400'">{{ tab.count }}</span>
      </button>
    </nav>
    <label v-if="types.length" class="mt-3 block">
      <span class="sr-only">{{ t('members.admin.typeFilter') }}</span>
      <select
        name="type"
        :value="type"
        class="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm sm:w-auto"
        @change="pickType(($event.target as HTMLSelectElement).value)"
      >
        <option value="">{{ t('members.admin.anyType') }}</option>
        <option v-for="mt in types" :key="mt.id" :value="mt.id">
          {{ mt.archived ? `${mt.name} (${t('classes.archived')})` : mt.name }}
        </option>
      </select>
    </label>
    <p v-if="status === 'pending'" class="mt-3 text-sm text-slate-500" data-test="pending-hint">
      {{ t('members.admin.pendingHint') }}
    </p>

    <p v-if="failed" role="alert" class="mt-4 text-sm text-red-700">{{ t('members.admin.loadFailed') }}</p>
    <div v-else-if="!items" class="mt-6 text-slate-500">{{ t('app.loading') }}</div>
    <p v-else-if="items.length === 0" class="mt-6 text-slate-500" data-test="empty">
      {{ t('members.admin.empty') }}
    </p>
    <template v-else>
      <ul class="mt-4 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
        <li v-for="m in items" :key="m.id">
          <RouterLink
            :to="{ name: 'admin.members.detail', params: { id: m.id } }"
            class="flex items-center justify-between gap-3 px-4 py-3 hover:bg-slate-50"
            data-test="member"
          >
            <span class="min-w-0">
              <span class="block truncate font-medium">{{ m.name }}</span>
              <span class="block truncate text-sm text-slate-500">
                <span class="tabular-nums">{{ m.memberNo }}</span> · {{ m.holder.name }}
                <span class="tabular-nums">{{ m.holder.phone }}</span>
              </span>
            </span>
            <MemberStatusBadge :status="m.status" />
          </RouterLink>
        </li>
      </ul>
      <p class="mt-3 text-center text-sm text-slate-500" data-test="shown">
        {{ t('members.admin.shown', { shown: items.length, total }) }}
      </p>
      <button
        v-if="items.length < total"
        type="button"
        data-test="load-more"
        :disabled="loadingMore"
        class="mx-auto mt-2 block rounded-lg border border-slate-300 px-4 py-2 text-sm disabled:opacity-60"
        @click="more"
      >
        {{ t('members.admin.more') }}
      </button>
    </template>
  </section>
</template>
