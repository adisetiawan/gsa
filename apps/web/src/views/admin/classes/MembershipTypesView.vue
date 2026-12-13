<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { useMoney } from '@/components/money'
import { useSessionStore } from '@/stores/session'
import CatalogTabs from './CatalogTabs.vue'

type MembershipType = NonNullable<
  Awaited<ReturnType<(typeof api.api.admin)['membership-types']['get']>>['data']
>['items'][number]

/** CAT-3: what Members can buy. Staff read; only the owner changes them. */
const { t } = useI18n()
const session = useSessionStore()
const money = useMoney()
const isOwner = computed(() => session.roles.includes('owner'))
const showArchived = ref(false)
const items = ref<MembershipType[] | null>(null)
const failed = ref(false)

async function load() {
  const { data } = await api.api.admin['membership-types'].get({
    query: showArchived.value ? { includeArchived: true } : {},
  })
  failed.value = !data
  items.value = data?.items ?? []
}
watch(showArchived, load, { immediate: true })

function terms(m: MembershipType) {
  if (m.kind === 'pack')
    return t('membershipTypes.packTerms', { credits: m.credits ?? 0, days: m.validDays ?? 0 })
  return m.weeklyCap
    ? t('membershipTypes.periodCapped', { cap: m.weeklyCap })
    : t('membershipTypes.periodTerms')
}
</script>

<template>
  <section class="max-w-3xl">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h1 class="text-2xl font-semibold">{{ t('nav.classes') }}</h1>
      <RouterLink
        v-if="isOwner"
        :to="{ name: 'admin.classes.memberships.new' }"
        data-test="new"
        class="rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast"
      >
        {{ t('membershipTypes.new') }}
      </RouterLink>
    </div>
    <CatalogTabs />
    <p class="mt-3 text-sm text-slate-500">
      {{ t('membershipTypes.intro') }}
      <template v-if="!isOwner"> {{ t('membershipTypes.ownerOnly') }}</template>
    </p>

    <label class="mt-3 flex items-center gap-2 text-sm text-slate-600">
      <input v-model="showArchived" type="checkbox" name="archived" />
      {{ t('classes.showArchived') }}
    </label>

    <p v-if="failed" role="alert" class="mt-4 text-sm text-red-700">{{ t('classes.loadFailed') }}</p>
    <div v-else-if="!items" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <p v-else-if="items.length === 0" class="mt-4 text-slate-500" data-test="empty">{{ t('membershipTypes.empty') }}</p>
    <ul v-else class="mt-3 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
      <li v-for="m in items" :key="m.id" :class="m.archived ? 'opacity-60' : ''">
        <component
          :is="isOwner ? 'RouterLink' : 'div'"
          v-bind="isOwner ? { to: { name: 'admin.classes.memberships.detail', params: { id: m.id } } } : {}"
          class="flex flex-col gap-1 px-4 py-3"
          :class="isOwner ? 'hover:bg-slate-50' : ''"
          data-test="membership-type"
        >
          <span class="flex items-start justify-between gap-3">
            <span class="flex min-w-0 flex-wrap items-center gap-2">
              <span class="font-medium">{{ m.name }}</span>
              <span class="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600" data-test="kind">
                {{ t(`membershipTypes.kind.${m.kind}`) }}
              </span>
              <span v-if="m.archived" class="rounded-full bg-slate-200 px-2 py-0.5 text-xs">{{ t('classes.archived') }}</span>
            </span>
            <span class="shrink-0 whitespace-nowrap font-medium tabular-nums" data-test="price">{{ money.format(m.priceMinor) }}</span>
          </span>
          <span class="text-sm text-slate-500" data-test="terms">
            {{ terms(m) }} · {{ m.classTypes.map((c) => c.name).join(', ') }}
          </span>
        </component>
      </li>
    </ul>
  </section>
</template>
