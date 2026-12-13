<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { errorCode } from '@/api/errors'
import SkillTabs from './SkillTabs.vue'

/**
 * CAT-4: Levels (ordered, with up and down) or skill categories. Both are a
 * list of names that can be added, renamed, archived and restored.
 */
const props = defineProps<{ kind: 'levels' | 'categories' }>()
type Item = { id: string; name: string; archived: boolean }

const { t } = useI18n()
const ordered = props.kind === 'levels'
const calls =
  props.kind === 'levels'
    ? {
        list: (includeArchived: boolean) =>
          api.api.admin.levels.get({ query: includeArchived ? { includeArchived: true } : {} }),
        create: (name: string) => api.api.admin.levels.post({ name }),
        rename: (id: string, name: string) => api.api.admin.levels.patch({ id, name }),
        archive: (id: string, archived: boolean) =>
          api.api.admin.levels.archive.post({ id, archived }),
      }
    : {
        list: (includeArchived: boolean) =>
          api.api.admin['skill-categories'].get({
            query: includeArchived ? { includeArchived: true } : {},
          }),
        create: (name: string) => api.api.admin['skill-categories'].post({ name }),
        rename: (id: string, name: string) => api.api.admin['skill-categories'].patch({ id, name }),
        archive: (id: string, archived: boolean) =>
          api.api.admin['skill-categories'].archive.post({ id, archived }),
      }

const showArchived = ref(false)
const items = ref<Item[] | null>(null)
const failed = ref(false)
/** The item being renamed (its id), or `new`. */
const editing = ref<string | null>(null)
const draft = ref('')
const busy = ref(false)
const error = ref<string | null>(null)

async function load() {
  const { data } = await calls.list(showArchived.value)
  failed.value = !data
  items.value = data?.items ?? []
}
watch(showArchived, load, { immediate: true })

function edit(item: Item | null) {
  error.value = null
  editing.value = item?.id ?? 'new'
  draft.value = item?.name ?? ''
}

async function save() {
  if (busy.value || !draft.value.trim()) return
  busy.value = true
  error.value = null
  try {
    const { data, error: failure } =
      editing.value === 'new'
        ? await calls.create(draft.value)
        : await calls.rename(editing.value as string, draft.value)
    if (data) {
      editing.value = null
      await load()
    } else error.value = errorCode(failure) === 'name_taken' ? 'name_taken' : 'error'
  } finally {
    busy.value = false
  }
}

async function setArchived(item: Item, archived: boolean) {
  busy.value = true
  try {
    const { data } = await calls.archive(item.id, archived)
    if (data) await load()
    else error.value = 'error'
  } finally {
    busy.value = false
  }
}

/** Levels only: swap with the neighbour, among the active ones. */
async function move(index: number, by: -1 | 1) {
  const active = (items.value ?? []).filter((i) => !i.archived).map((i) => i.id)
  const other = index + by
  if (busy.value || other < 0 || other >= active.length) return
  ;[active[index], active[other]] = [active[other] as string, active[index] as string]
  busy.value = true
  error.value = null
  try {
    const { data } = await api.api.admin.levels.reorder.post({ ids: active })
    if (!data) error.value = 'order'
    await load()
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="max-w-3xl">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h1 class="text-2xl font-semibold">{{ t('nav.skills') }}</h1>
      <button
        type="button"
        data-test="new"
        class="rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast"
        @click="edit(null)"
      >
        {{ t(`skills.${kind}.new`) }}
      </button>
    </div>
    <SkillTabs />
    <p class="mt-3 text-sm text-slate-500">{{ t(`skills.${kind}.intro`) }}</p>

    <label class="mt-3 flex items-center gap-2 text-sm text-slate-600">
      <input v-model="showArchived" type="checkbox" name="archived" />
      {{ t('classes.showArchived') }}
    </label>

    <form
      v-if="editing"
      class="mt-3 flex flex-col gap-3 rounded-xl border border-primary bg-white p-4"
      data-test="form"
      novalidate
      @submit.prevent="save"
    >
      <label class="flex flex-col gap-1 text-sm font-medium">
        {{ editing === 'new' ? t(`skills.${kind}.new`) : t(`skills.${kind}.edit`) }}
        <input
          v-model="draft"
          name="itemName"
          maxlength="80"
          required
          class="rounded-lg border border-slate-300 px-3 py-2"
          :aria-invalid="error === 'name_taken'"
        />
      </label>
      <p v-if="error && error !== 'order'" role="alert" class="text-sm text-red-700">
        {{ t(`skills.error.${error}`) }}
      </p>
      <div class="flex gap-2">
        <button
          type="submit"
          data-test="save"
          :disabled="busy || !draft.trim()"
          class="rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast disabled:opacity-60"
        >
          {{ t('classes.save') }}
        </button>
        <button type="button" data-test="cancel" class="px-3 py-2 text-sm text-slate-600" @click="editing = null">
          {{ t('members.edit.cancel') }}
        </button>
      </div>
    </form>

    <p v-if="error === 'order'" role="alert" class="mt-3 text-sm text-red-700">{{ t('skills.error.order') }}</p>
    <p v-if="failed" role="alert" class="mt-4 text-sm text-red-700">{{ t('classes.loadFailed') }}</p>
    <div v-else-if="!items" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <p v-else-if="items.length === 0" class="mt-4 text-slate-500" data-test="empty">{{ t(`skills.${kind}.empty`) }}</p>
    <ol v-else class="mt-3 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
      <li
        v-for="(item, index) in items"
        :key="item.id"
        class="flex items-center gap-2 px-4 py-3"
        :class="item.archived ? 'opacity-60' : ''"
        data-test="item"
      >
        <span class="flex min-w-0 flex-1 items-center gap-3">
          <span v-if="ordered && !item.archived" class="w-6 text-right text-sm tabular-nums text-slate-500">{{ index + 1 }}.</span>
          <span class="font-medium" data-test="name">{{ item.name }}</span>
          <span v-if="item.archived" class="rounded-full bg-slate-200 px-2 py-0.5 text-xs">{{ t('classes.archived') }}</span>
        </span>
        <span class="flex shrink-0 gap-2">
          <template v-if="ordered && !item.archived">
            <button
              type="button"
              data-test="up"
              :disabled="busy || index === 0"
              :aria-label="t('skills.levels.up', { name: item.name })"
              class="rounded-lg border border-slate-300 px-2.5 py-1 text-sm disabled:opacity-40"
              @click="move(index, -1)"
            >
              ↑
            </button>
            <button
              type="button"
              data-test="down"
              :disabled="busy || items[index + 1] === undefined || items[index + 1]?.archived"
              :aria-label="t('skills.levels.down', { name: item.name })"
              class="rounded-lg border border-slate-300 px-2.5 py-1 text-sm disabled:opacity-40"
              @click="move(index, 1)"
            >
              ↓
            </button>
          </template>
          <button type="button" data-test="edit" class="rounded-lg border border-slate-300 px-3 py-1 text-sm" @click="edit(item)">
            {{ t('classes.types.editShort') }}
          </button>
          <button
            type="button"
            data-test="archive"
            :disabled="busy"
            class="rounded-lg border border-slate-300 px-3 py-1 text-sm"
            @click="setArchived(item, !item.archived)"
          >
            {{ item.archived ? t('classes.unarchive') : t('classes.archive') }}
          </button>
        </span>
      </li>
    </ol>
  </section>
</template>
