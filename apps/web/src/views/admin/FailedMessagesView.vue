<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { api } from '@/api/client'
import { useBrandingStore } from '@/stores/branding'

type Page = NonNullable<Awaited<ReturnType<typeof api.api.admin.messages.failed.get>>['data']>

/** DSH-1, ADR 0008: WhatsApp messages that failed for good in the last days, newest first. */
const { t, locale } = useI18n()
const branding = useBrandingStore()
const page = ref<Page | null>(null)
const failed = ref(false)
async function load() {
  const { data } = await api.api.admin.messages.failed.get({ query: {} })
  failed.value = !data
  page.value = data ?? null
}
void load()
const when = (iso: string) =>
  new Intl.DateTimeFormat(locale.value === 'id' ? 'id-ID' : 'en-GB', {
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
    <h1 class="mt-2 text-2xl font-semibold">{{ t('dashboard.failedMessages') }}</h1>
    <p class="mt-1 text-sm text-slate-600">{{ t('dashboard.failedIntro', { days: page?.days ?? 7 }) }}</p>
    <p v-if="failed" role="alert" class="mt-4 text-sm text-red-700">{{ t('dashboard.loadFailed') }}</p>
    <div v-else-if="!page" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <p v-else-if="page.items.length === 0" class="mt-4 text-slate-500" data-test="empty">{{ t('dashboard.failedEmpty') }}</p>
    <template v-else>
      <ul class="mt-4 space-y-3">
        <li v-for="m in page.items" :key="m.id" class="rounded-xl border border-slate-200 bg-white px-4 py-3" data-test="message">
          <p class="flex flex-wrap justify-between gap-x-3 text-sm">
            <span class="font-medium tabular-nums" data-test="to">{{ m.to }}</span>
            <span class="text-slate-500">{{ when(m.createdAt) }}</span>
          </p>
          <p class="mt-1 whitespace-pre-line break-words text-sm text-slate-700" data-test="body">{{ m.body }}</p>
          <p v-if="m.lastError" class="mt-1 text-sm text-red-700" data-test="error">{{ m.lastError }}</p>
        </li>
      </ul>
      <p v-if="page.total > page.items.length" class="mt-2 text-sm text-slate-500" data-test="more">
        {{ t('dashboard.showing', { shown: page.items.length, total: page.total }) }}
      </p>
    </template>
  </section>
</template>
