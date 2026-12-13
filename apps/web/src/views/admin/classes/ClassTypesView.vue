<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { errorCode } from '@/api/errors'
import CatalogTabs from './CatalogTabs.vue'

type ClassType = NonNullable<
  Awaited<ReturnType<(typeof api.api.admin)['class-types']['get']>>['data']
>['items'][number]
type Draft = { name: string; defaultCapacity: number | ''; isBillable: boolean }

/** CAT-1: the kinds of class, with default capacity and whether they are billable. */
const { t } = useI18n()
const showArchived = ref(false)
const items = ref<ClassType[] | null>(null)
const failed = ref(false)
/** The type being edited (its id), or `new`. */
const editing = ref<string | null>(null)
const draft = ref<Draft>({ name: '', defaultCapacity: '', isBillable: true })
const busy = ref(false)
const error = ref<string | null>(null)

async function load() {
  const { data } = await api.api.admin['class-types'].get({
    query: showArchived.value ? { includeArchived: true } : {},
  })
  failed.value = !data
  items.value = data?.items ?? []
}
watch(showArchived, load, { immediate: true })

function edit(type: ClassType | null) {
  error.value = null
  editing.value = type?.id ?? 'new'
  draft.value = type
    ? { name: type.name, defaultCapacity: type.defaultCapacity, isBillable: type.isBillable }
    : { name: '', defaultCapacity: '', isBillable: true }
}

async function save() {
  const d = draft.value
  if (busy.value || !d.name.trim() || d.defaultCapacity === '') return
  busy.value = true
  error.value = null
  const body = {
    name: d.name,
    defaultCapacity: Number(d.defaultCapacity),
    isBillable: d.isBillable,
  }
  try {
    const { data, error: failure } =
      editing.value === 'new'
        ? await api.api.admin['class-types'].post(body)
        : await api.api.admin['class-types'].patch({ id: editing.value as string, ...body })
    if (data) {
      editing.value = null
      await load()
      return
    }
    const code = errorCode(failure)
    error.value =
      code === 'name_taken' ? 'name_taken' : failure?.status === 422 ? 'invalid' : 'error'
  } finally {
    busy.value = false
  }
}

async function setArchived(type: ClassType, archived: boolean) {
  busy.value = true
  try {
    const { data } = await api.api.admin['class-types'].archive.post({ id: type.id, archived })
    if (data) await load()
  } finally {
    busy.value = false
  }
}

const field = 'rounded-lg border border-slate-300 px-3 py-2'
</script>

<template>
  <section class="max-w-3xl">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h1 class="text-2xl font-semibold">{{ t('nav.classes') }}</h1>
      <button
        type="button"
        data-test="new-type"
        class="rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast"
        @click="edit(null)"
      >
        {{ t('classes.types.new') }}
      </button>
    </div>
    <CatalogTabs />
    <p class="mt-3 text-sm text-slate-500">{{ t('classes.types.intro') }}</p>

    <label class="mt-3 flex items-center gap-2 text-sm text-slate-600">
      <input v-model="showArchived" type="checkbox" name="archived" />
      {{ t('classes.types.showArchived') }}
    </label>

    <form
      v-if="editing"
      class="mt-3 flex flex-col gap-3 rounded-xl border border-primary bg-white p-4"
      data-test="type-form"
      novalidate
      @submit.prevent="save"
    >
      <h2 class="font-medium">{{ editing === 'new' ? t('classes.types.new') : t('classes.types.edit') }}</h2>
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_8rem]">
        <label class="flex flex-col gap-1 text-sm font-medium">
          {{ t('classes.name') }}
          <input v-model="draft.name" name="typeName" maxlength="80" required :class="field" />
        </label>
        <label class="flex flex-col gap-1 text-sm font-medium">
          {{ t('classes.types.capacity') }}
          <input
            v-model.number="draft.defaultCapacity"
            name="defaultCapacity"
            type="number"
            inputmode="numeric"
            min="1"
            max="100"
            required
            :class="field"
          />
        </label>
      </div>
      <label class="flex items-center gap-2 text-sm">
        <input v-model="draft.isBillable" type="checkbox" name="isBillable" />
        {{ t('classes.types.billable') }}
      </label>
      <p v-if="error" role="alert" class="text-sm text-red-700">{{ t(`classes.types.error.${error}`) }}</p>
      <div class="flex gap-2">
        <button
          type="submit"
          data-test="save-type"
          :disabled="busy || !draft.name.trim() || draft.defaultCapacity === ''"
          class="rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast disabled:opacity-60"
        >
          {{ t('classes.save') }}
        </button>
        <button type="button" data-test="cancel" class="px-3 py-2 text-sm text-slate-600" @click="editing = null">
          {{ t('members.edit.cancel') }}
        </button>
      </div>
    </form>

    <p v-if="failed" role="alert" class="mt-4 text-sm text-red-700">{{ t('classes.loadFailed') }}</p>
    <div v-else-if="!items" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <ul v-else class="mt-3 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
      <li
        v-for="type in items"
        :key="type.id"
        class="flex flex-wrap items-center justify-between gap-2 px-4 py-3"
        :class="type.archived ? 'opacity-60' : ''"
        data-test="type"
      >
        <span>
          <span class="font-medium">{{ type.name }}</span>
          <span class="block text-sm text-slate-500">
            {{ t('classes.types.summary', { capacity: type.defaultCapacity }) }} ·
            {{ type.isBillable ? t('classes.types.isBillable') : t('classes.types.notBillable') }}
            <template v-if="type.archived"> · {{ t('classes.archived') }}</template>
          </span>
        </span>
        <span class="flex gap-2">
          <button type="button" data-test="edit-type" class="rounded-lg border border-slate-300 px-3 py-1 text-sm" @click="edit(type)">
            {{ t('classes.types.editShort') }}
          </button>
          <button
            type="button"
            data-test="archive-type"
            :disabled="busy"
            class="rounded-lg border border-slate-300 px-3 py-1 text-sm"
            @click="setArchived(type, !type.archived)"
          >
            {{ type.archived ? t('classes.unarchive') : t('classes.archive') }}
          </button>
        </span>
      </li>
    </ul>
  </section>
</template>
