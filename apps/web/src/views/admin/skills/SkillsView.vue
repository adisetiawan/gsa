<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { errorCode, errorField } from '@/api/errors'
import SkillTabs from './SkillTabs.vue'

type Skill = NonNullable<
  Awaited<ReturnType<typeof api.api.admin.skills.get>>['data']
>['items'][number]
type Ref = { id: string; name: string; archived: boolean }

/** CAT-4: skills by category, each optionally tied to a Level. */
const { t } = useI18n()
const showArchived = ref(false)
/** '' all levels, a level id, or `none`. */
const levelFilter = ref('')
const items = ref<Skill[] | null>(null)
const failed = ref(false)
const categories = ref<Ref[]>([])
const levels = ref<Ref[]>([])

/** The skill being edited (its id), or `new`. */
const editing = ref<string | null>(null)
const draft = ref({ name: '', categoryId: '', levelId: '' })
/** Pickers for the form: active ones, plus an archived one the skill already has. */
const categoryOptions = ref<Ref[]>([])
const levelOptions = ref<Ref[]>([])
const busy = ref(false)
const error = ref<string | null>(null)
const invalidField = ref<string | undefined>()

async function loadRefs() {
  const [c, l] = await Promise.all([
    api.api.admin['skill-categories'].get({ query: {} }),
    api.api.admin.levels.get({ query: {} }),
  ])
  categories.value = (c.data?.items ?? []).map(({ id, name, archived }) => ({ id, name, archived }))
  levels.value = (l.data?.items ?? []).map(({ id, name, archived }) => ({ id, name, archived }))
}
async function load() {
  const { data } = await api.api.admin.skills.get({
    query: {
      ...(showArchived.value ? { includeArchived: true } : {}),
      ...(levelFilter.value ? { levelId: levelFilter.value } : {}),
    },
  })
  failed.value = !data
  items.value = data?.items ?? []
}
void loadRefs()
watch([showArchived, levelFilter], load, { immediate: true })

/** The list comes sorted by category, then name. */
const groups = computed(() => {
  const byCategory = new Map<string, { category: Skill['category']; skills: Skill[] }>()
  for (const s of items.value ?? []) {
    const group = byCategory.get(s.category.id) ?? { category: s.category, skills: [] }
    group.skills.push(s)
    byCategory.set(s.category.id, group)
  }
  return [...byCategory.values()]
})

function edit(skill: Skill | null) {
  error.value = null
  invalidField.value = undefined
  editing.value = skill?.id ?? 'new'
  draft.value = {
    name: skill?.name ?? '',
    categoryId: skill?.category.id ?? '',
    levelId: skill?.level?.id ?? '',
  }
  const keep = <T extends Ref>(list: Ref[], own: T | null | undefined) =>
    own && !list.some((x) => x.id === own.id) ? [...list, own] : [...list]
  categoryOptions.value = keep(categories.value, skill?.category)
  levelOptions.value = keep(levels.value, skill?.level)
}

const FIELDS = ['name', 'categoryId', 'levelId']
async function save() {
  const d = draft.value
  if (busy.value || !d.name.trim() || !d.categoryId) return
  busy.value = true
  error.value = null
  invalidField.value = undefined
  const body = { name: d.name, categoryId: d.categoryId, levelId: d.levelId || null }
  try {
    const { data, error: failure } =
      editing.value === 'new'
        ? await api.api.admin.skills.post(body)
        : await api.api.admin.skills.patch({ id: editing.value as string, ...body })
    if (data) {
      editing.value = null
      await load()
      return
    }
    const code = errorCode(failure)
    const field = errorField(failure)
    if (code === 'name_taken') {
      error.value = 'skill_taken'
      invalidField.value = 'name'
    } else if (failure?.status === 422 && field && FIELDS.includes(field)) {
      error.value = `field.${field}`
      invalidField.value = field
    } else error.value = 'error'
  } finally {
    busy.value = false
  }
}

async function setArchived(skill: Skill, archived: boolean) {
  busy.value = true
  try {
    const { data } = await api.api.admin.skills.archive.post({ id: skill.id, archived })
    if (data) await load()
  } finally {
    busy.value = false
  }
}

const field =
  'rounded-lg border border-slate-300 px-3 py-2 aria-[invalid=true]:border-red-600 aria-[invalid=true]:ring-1 aria-[invalid=true]:ring-red-600'
</script>

<template>
  <section class="max-w-3xl">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h1 class="text-2xl font-semibold">{{ t('nav.skills') }}</h1>
      <button
        type="button"
        data-test="new"
        :disabled="categories.length === 0"
        class="rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast disabled:opacity-60"
        @click="edit(null)"
      >
        {{ t('skills.new') }}
      </button>
    </div>
    <SkillTabs />
    <p class="mt-3 text-sm text-slate-500">{{ t('skills.intro') }}</p>
    <p v-if="items && categories.length === 0" class="mt-2 text-sm" data-test="no-categories">
      {{ t('skills.noCategories') }}
      <RouterLink :to="{ name: 'admin.skills.categories' }" class="text-primary underline">
        {{ t('skills.tabs.categories') }}
      </RouterLink>
    </p>

    <div class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
      <label class="flex items-center gap-2 text-sm text-slate-600">
        {{ t('skills.filterLevel') }}
        <select v-model="levelFilter" name="levelFilter" class="rounded-lg border border-slate-300 px-2 py-1">
          <option value="">{{ t('skills.allLevels') }}</option>
          <option v-for="l in levels" :key="l.id" :value="l.id">{{ l.name }}</option>
          <option value="none">{{ t('skills.noLevel') }}</option>
        </select>
      </label>
      <label class="flex items-center gap-2 text-sm text-slate-600">
        <input v-model="showArchived" type="checkbox" name="archived" />
        {{ t('classes.showArchived') }}
      </label>
    </div>

    <form
      v-if="editing"
      class="mt-3 flex flex-col gap-3 rounded-xl border border-primary bg-white p-4"
      data-test="form"
      novalidate
      @submit.prevent="save"
    >
      <h2 class="font-medium">{{ editing === 'new' ? t('skills.new') : t('skills.edit') }}</h2>
      <label class="flex flex-col gap-1 text-sm font-medium">
        {{ t('classes.name') }}
        <input v-model="draft.name" name="name" maxlength="80" required :class="field" :aria-invalid="invalidField === 'name'" />
      </label>
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label class="flex flex-col gap-1 text-sm font-medium">
          {{ t('skills.category') }}
          <select v-model="draft.categoryId" name="categoryId" required :class="field" :aria-invalid="invalidField === 'categoryId'">
            <option value="" disabled>{{ t('skills.pickCategory') }}</option>
            <option v-for="c in categoryOptions" :key="c.id" :value="c.id">
              {{ c.name }}{{ c.archived ? ` (${t('classes.archived')})` : '' }}
            </option>
          </select>
        </label>
        <label class="flex flex-col gap-1 text-sm font-medium">
          {{ t('classes.level') }}
          <select v-model="draft.levelId" name="levelId" :class="field" :aria-invalid="invalidField === 'levelId'">
            <option value="">{{ t('skills.noLevel') }}</option>
            <option v-for="l in levelOptions" :key="l.id" :value="l.id">
              {{ l.name }}{{ l.archived ? ` (${t('classes.archived')})` : '' }}
            </option>
          </select>
        </label>
      </div>
      <p v-if="error" role="alert" class="text-sm text-red-700">{{ t(`skills.error.${error}`) }}</p>
      <div class="flex gap-2">
        <button
          type="submit"
          data-test="save"
          :disabled="busy || !draft.name.trim() || !draft.categoryId"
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
    <p v-else-if="items.length === 0" class="mt-4 text-slate-500" data-test="empty">{{ t('skills.empty') }}</p>
    <div v-for="g in groups" v-else :key="g.category.id" class="mt-4" data-test="group">
      <h2 class="mb-1.5 text-sm font-semibold text-slate-600" data-test="category">
        {{ g.category.name }}<template v-if="g.category.archived"> ({{ t('classes.archived') }})</template>
      </h2>
      <ul class="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
        <li
          v-for="s in g.skills"
          :key="s.id"
          class="flex items-center gap-2 px-4 py-2.5"
          :class="s.archived ? 'opacity-60' : ''"
          data-test="skill"
        >
          <span class="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <span class="font-medium" data-test="name">{{ s.name }}</span>
            <span v-if="s.level" class="rounded-full bg-primary-soft px-2 py-0.5 text-xs text-primary" data-test="level">
              {{ s.level.name }}
            </span>
            <span v-if="s.archived" class="rounded-full bg-slate-200 px-2 py-0.5 text-xs">{{ t('classes.archived') }}</span>
          </span>
          <span class="flex shrink-0 gap-2">
            <button type="button" data-test="edit" class="rounded-lg border border-slate-300 px-3 py-1 text-sm" @click="edit(s)">
              {{ t('classes.types.editShort') }}
            </button>
            <button
              type="button"
              data-test="archive"
              :disabled="busy"
              class="rounded-lg border border-slate-300 px-3 py-1 text-sm"
              @click="setArchived(s, !s.archived)"
            >
              {{ s.archived ? t('classes.unarchive') : t('classes.archive') }}
            </button>
          </span>
        </li>
      </ul>
    </div>
  </section>
</template>
