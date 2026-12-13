<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import CatalogTabs from './CatalogTabs.vue'

type Klass = NonNullable<
  Awaited<ReturnType<typeof api.api.admin.classes.get>>['data']
>['items'][number]

/** CAT-2: the classes sessions are made from. */
const { t } = useI18n()
const showArchived = ref(false)
const items = ref<Klass[] | null>(null)
const failed = ref(false)

async function load() {
  const { data } = await api.api.admin.classes.get({
    query: showArchived.value ? { includeArchived: true } : {},
  })
  failed.value = !data
  items.value = data?.items ?? []
}
watch(showArchived, load, { immediate: true })
</script>

<template>
  <section class="max-w-3xl">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h1 class="text-2xl font-semibold">{{ t('nav.classes') }}</h1>
      <RouterLink
        :to="{ name: 'admin.classes.new' }"
        data-test="new"
        class="rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast"
      >
        {{ t('classes.new') }}
      </RouterLink>
    </div>
    <CatalogTabs />

    <label class="mt-4 flex items-center gap-2 text-sm text-slate-600">
      <input v-model="showArchived" type="checkbox" name="archived" />
      {{ t('classes.showArchived') }}
    </label>

    <p v-if="failed" role="alert" class="mt-4 text-sm text-red-700">{{ t('classes.loadFailed') }}</p>
    <div v-else-if="!items" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <p v-else-if="items.length === 0" class="mt-4 text-slate-500" data-test="empty">{{ t('classes.empty') }}</p>
    <ul v-else class="mt-3 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
      <li v-for="c in items" :key="c.id">
        <RouterLink
          :to="{ name: 'admin.classes.detail', params: { id: c.id } }"
          class="flex flex-col gap-1 px-4 py-3 hover:bg-slate-50"
          :class="c.archived ? 'opacity-60' : ''"
          data-test="class"
        >
          <span class="flex flex-wrap items-center gap-2">
            <span class="font-medium">{{ c.name }}</span>
            <span class="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{{ c.classType.name }}</span>
            <span v-if="c.level" class="rounded-full bg-primary-soft px-2 py-0.5 text-xs text-primary" data-test="level">
              {{ c.level.name }}
            </span>
            <span v-if="c.archived" class="rounded-full bg-slate-200 px-2 py-0.5 text-xs" data-test="archived">
              {{ t('classes.archived') }}
            </span>
          </span>
          <span class="text-sm text-slate-500">
            {{ t('classes.summary', { minutes: c.durationMinutes, capacity: c.capacity }) }} ·
            {{ c.coaches.map((x) => x.name).join(', ') }}
          </span>
        </RouterLink>
      </li>
    </ul>
  </section>
</template>
