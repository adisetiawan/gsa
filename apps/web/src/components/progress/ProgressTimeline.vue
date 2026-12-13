<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { useBrandingStore } from '@/stores/branding'

type Entry = NonNullable<
  Awaited<ReturnType<typeof api.api.progress.history.get>>['data']
>['items'][number]

/**
 * PRG-1…3: progress history, newest first. `achievements` keeps what a family
 * celebrates: Levels reached and skills achieved.
 */
const props = defineProps<{ memberId: string; achievements?: boolean; reloadKey?: number }>()
const { t, locale } = useI18n()
const branding = useBrandingStore()

const items = ref<Entry[] | null>(null)
const failed = ref(false)
async function load() {
  const { data } = await api.api.progress.history.get({ query: { memberId: props.memberId } })
  failed.value = !data
  items.value = data?.items ?? []
}
watch(() => [props.memberId, props.reloadKey], load, { immediate: true })

const shown = computed(() =>
  (items.value ?? []).filter(
    (e) => !props.achievements || (e.kind === 'level' ? e.level !== null : e.status === 'achieved'),
  ),
)
const when = (iso: string) =>
  new Intl.DateTimeFormat(locale.value === 'id' ? 'id-ID' : 'en-GB', {
    dateStyle: 'medium',
    timeZone: branding.settings.timezone,
  }).format(new Date(iso))
const what = (e: Entry) =>
  e.kind === 'level'
    ? e.level
      ? t('progress.timeline.level', { level: e.level.name })
      : t('progress.timeline.levelCleared')
    : t('progress.timeline.skill', {
        skill: e.skill?.name ?? '',
        status: t(`progress.status.${e.status}`),
      })
</script>

<template>
  <div>
    <p v-if="failed" role="alert" class="text-sm text-red-700">{{ t('progress.loadFailed') }}</p>
    <div v-else-if="!items" class="text-slate-500">{{ t('app.loading') }}</div>
    <p v-else-if="shown.length === 0" class="text-sm text-slate-500" data-test="no-history">
      {{ achievements ? t('progress.timeline.noAchievements') : t('progress.timeline.empty') }}
    </p>
    <ol v-else class="flex flex-col gap-3 border-l-2 border-slate-200 pl-4">
      <li v-for="e in shown" :key="e.id" data-test="entry">
        <span class="block text-xs text-slate-500" data-test="when">
          {{ when(e.at) }}<template v-if="!achievements"> · {{ e.by.name }}</template>
        </span>
        <span class="block font-medium" data-test="what">{{ what(e) }}</span>
        <span v-if="e.note" class="block text-sm text-slate-600 whitespace-pre-line" data-test="note">{{ e.note }}</span>
      </li>
    </ol>
  </div>
</template>
