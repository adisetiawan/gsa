<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { api } from '@/api/client'
import { useBrandingStore } from '@/stores/branding'

type Page = NonNullable<Awaited<ReturnType<typeof api.api.admin.credits.uncovered.get>>['data']>

/** BIL-7, DSH-1: Members marked present with nothing covering the session, newest session first. */
const { t, locale } = useI18n()
const branding = useBrandingStore()
const page = ref<Page | null>(null)
const failed = ref(false)
async function load() {
  const { data } = await api.api.admin.credits.uncovered.get({ query: { limit: 200 } })
  failed.value = !data
  page.value = data ?? null
}
void load()
const when = (iso: string) =>
  new Intl.DateTimeFormat(locale.value === 'id' ? 'id-ID' : 'en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: branding.settings.timezone,
  }).format(new Date(iso))
</script>

<template>
  <section class="max-w-2xl">
    <RouterLink :to="{ name: 'admin.dashboard' }" class="text-sm text-slate-600 underline">{{ t('dashboard.back') }}</RouterLink>
    <h1 class="mt-2 text-2xl font-semibold">{{ t('dashboard.uncovered') }}</h1>
    <p class="mt-1 text-sm text-slate-600">{{ t('dashboard.uncoveredIntro') }}</p>
    <p v-if="failed" role="alert" class="mt-4 text-sm text-red-700">{{ t('dashboard.loadFailed') }}</p>
    <div v-else-if="!page" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <p v-else-if="page.items.length === 0" class="mt-4 text-slate-500" data-test="empty">{{ t('dashboard.uncoveredEmpty') }}</p>
    <template v-else>
      <ul class="mt-4 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
        <li v-for="i in page.items" :key="`${i.sessionId}:${i.member.id}`" data-test="item">
          <RouterLink :to="{ name: 'admin.members.detail', params: { id: i.member.id } }" class="block px-4 py-2.5">
            <span class="block font-medium">{{ i.member.name }}</span>
            <span class="block text-sm text-slate-600">{{ i.className }} · {{ when(i.startsAt) }}</span>
          </RouterLink>
        </li>
      </ul>
      <p v-if="page.total > page.items.length" class="mt-2 text-sm text-slate-500" data-test="more">
        {{ t('dashboard.showing', { shown: page.items.length, total: page.total }) }}
      </p>
    </template>
  </section>
</template>
