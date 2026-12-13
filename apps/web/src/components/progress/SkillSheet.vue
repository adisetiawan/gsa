<script setup lang="ts">
import type { SkillStatus } from '@gsa/shared'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { errorField } from '@/api/errors'

type Sheet = NonNullable<Awaited<ReturnType<typeof api.api.progress.get>>['data']>
type Skill = Sheet['skills'][number]

/**
 * PRG-1, PRG-2: a Member's Level and skill statuses. `edit` for coaches and
 * staff; `read` for holders (PRG-3), showing the skills of the current Level.
 */
const props = defineProps<{ memberId: string; mode: 'edit' | 'read' }>()
const emit = defineEmits<{ changed: []; loaded: [sheet: Sheet] }>()
const { t } = useI18n()

const sheet = ref<Sheet | null>(null)
const failed = ref(false)
/** Level filter: a Level id, `none` (no Level), or `all`. */
const filter = ref('all')

async function load() {
  const { data } = await api.api.progress.get({ query: { memberId: props.memberId } })
  failed.value = !data
  sheet.value = data ?? null
  if (data) {
    emit('loaded', data)
    filter.value = data.level ? data.level.id : 'all'
  }
}
watch(() => props.memberId, load, { immediate: true })

const STATUSES: SkillStatus[] = ['not_started', 'learning', 'achieved']
const tone: Record<SkillStatus, string> = {
  not_started: 'bg-slate-100 text-slate-600',
  learning: 'bg-amber-100 text-amber-800',
  achieved: 'bg-emerald-100 text-emerald-800',
}

/** Skills shown, grouped by category in the order the API gives (by category name). */
const groups = computed(() => {
  const shown = (sheet.value?.skills ?? []).filter((s) =>
    filter.value === 'all'
      ? true
      : filter.value === 'none'
        ? s.level === null
        : s.level?.id === filter.value,
  )
  const byCategory = new Map<string, { name: string; skills: Skill[] }>()
  for (const s of shown) {
    const group = byCategory.get(s.category.id) ?? { name: s.category.name, skills: [] }
    group.skills.push(s)
    byCategory.set(s.category.id, group)
  }
  return [...byCategory.values()]
})
const counts = computed(() => {
  const all = groups.value.flatMap((g) => g.skills)
  return { achieved: all.filter((s) => s.status === 'achieved').length, total: all.length }
})

// Editing: one skill (its id) or the Level (`level`) at a time.
const editing = ref<string | null>(null)
const status = ref<SkillStatus>('not_started')
const levelId = ref('')
const note = ref('')
const busy = ref(false)
const error = ref<string | null>(null)

function editSkill(s: Skill) {
  editing.value = s.id
  status.value = s.status
  note.value = ''
  error.value = null
}
function editLevel() {
  editing.value = 'level'
  levelId.value = sheet.value?.level?.id ?? ''
  note.value = ''
  error.value = null
}

async function save() {
  if (!sheet.value || !editing.value || busy.value) return
  busy.value = true
  error.value = null
  try {
    if (editing.value === 'level') {
      const { data, error: failure } = await api.api.progress.level.post({
        memberId: props.memberId,
        levelId: levelId.value || null,
        ...(note.value.trim() ? { note: note.value } : {}),
      })
      if (!data) {
        error.value = errorField(failure) === 'levelId' ? 'level' : 'error'
        return
      }
      sheet.value.level = data.level
      filter.value = data.level ? data.level.id : 'all'
      if (data.changed) emit('changed')
    } else {
      const { data, error: failure } = await api.api.progress.skill.post({
        memberId: props.memberId,
        skillId: editing.value,
        status: status.value,
        ...(note.value.trim() ? { note: note.value } : {}),
      })
      if (!data) {
        error.value = errorField(failure) === 'skillId' ? 'skill' : 'error'
        return
      }
      sheet.value.skills = sheet.value.skills.map((s) => (s.id === data.skill.id ? data.skill : s))
      if (data.changed) emit('changed')
    }
    editing.value = null
  } finally {
    busy.value = false
  }
}

const chip = 'rounded-full px-3 py-1 text-sm border'
const field = 'rounded-lg border border-slate-300 px-3 py-2'
</script>

<template>
  <div>
    <p v-if="failed" role="alert" class="text-sm text-red-700">{{ t('progress.loadFailed') }}</p>
    <div v-else-if="!sheet" class="text-slate-500">{{ t('app.loading') }}</div>
    <template v-else>
      <!-- Level -->
      <div class="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
        <span class="min-w-0">
          <span class="block text-xs text-slate-500">{{ t('progress.level') }}</span>
          <span class="font-medium" data-test="level">{{ sheet.level?.name ?? t('progress.noLevel') }}</span>
        </span>
        <button
          v-if="mode === 'edit' && editing !== 'level'"
          type="button"
          data-test="edit-level"
          class="shrink-0 rounded-lg border border-slate-300 px-3 py-1 text-sm"
          @click="editLevel"
        >
          {{ t('progress.changeLevel') }}
        </button>
      </div>
      <form
        v-if="editing === 'level'"
        class="mt-2 flex flex-col gap-3 rounded-xl border border-primary bg-white p-4"
        data-test="level-form"
        @submit.prevent="save"
      >
        <label class="flex flex-col gap-1 text-sm font-medium">
          {{ t('progress.level') }}
          <select v-model="levelId" name="levelId" :class="field">
            <option value="">{{ t('progress.noLevel') }}</option>
            <option v-if="sheet.level?.archived" :value="sheet.level.id">
              {{ sheet.level.name }} ({{ t('classes.archived') }})
            </option>
            <option v-for="l in sheet.levels" :key="l.id" :value="l.id">{{ l.name }}</option>
          </select>
        </label>
        <label class="flex flex-col gap-1 text-sm font-medium">
          {{ t('progress.note') }}
          <textarea v-model="note" name="note" rows="2" maxlength="500" :class="field" />
        </label>
        <p v-if="error" role="alert" class="text-sm text-red-700">{{ t(`progress.error.${error}`) }}</p>
        <div class="flex gap-2">
          <button type="submit" data-test="save" :disabled="busy" class="rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast disabled:opacity-60">
            {{ t('classes.save') }}
          </button>
          <button type="button" class="px-3 py-2 text-sm text-slate-600" @click="editing = null">{{ t('members.edit.cancel') }}</button>
        </div>
      </form>

      <!-- Level filter (edit mode) -->
      <div v-if="mode === 'edit'" class="mt-4 flex flex-wrap gap-2" role="group" :aria-label="t('progress.filter')">
        <button
          v-for="f in [{ id: 'all', name: t('progress.allLevels') }, ...sheet.levels, { id: 'none', name: t('progress.withoutLevel') }]"
          :key="f.id"
          type="button"
          :data-test="`filter-${f.id}`"
          :aria-pressed="filter === f.id"
          :class="[chip, filter === f.id ? 'border-primary bg-primary-soft text-primary' : 'border-slate-300 bg-white']"
          @click="filter = f.id"
        >
          {{ f.name }}
        </button>
      </div>

      <p class="mt-4 text-sm text-slate-600" data-test="count">
        {{ t('progress.count', { achieved: counts.achieved, total: counts.total }) }}
      </p>
      <p v-if="groups.length === 0" class="mt-2 text-sm text-slate-500" data-test="no-skills">{{ t('progress.noSkills') }}</p>

      <section v-for="g in groups" :key="g.name" class="mt-4" data-test="category">
        <h3 class="text-sm font-medium text-slate-600">{{ g.name }}</h3>
        <ul class="mt-2 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
          <li v-for="s in g.skills" :key="s.id" class="px-4 py-3" data-test="skill">
            <div class="flex items-center gap-2">
              <span class="min-w-0 flex-1">
                <span class="font-medium">{{ s.name }}</span>
                <span v-if="s.note" class="block text-sm text-slate-500" data-test="skill-note">{{ s.note }}</span>
              </span>
              <span class="shrink-0 rounded-full px-2 py-0.5 text-xs" :class="tone[s.status]" data-test="status">
                {{ t(`progress.status.${s.status}`) }}
              </span>
              <button
                v-if="mode === 'edit' && editing !== s.id"
                type="button"
                data-test="edit-skill"
                class="shrink-0 rounded-lg border border-slate-300 px-3 py-1 text-sm"
                :aria-label="t('progress.updateSkill', { name: s.name })"
                @click="editSkill(s)"
              >
                {{ t('classes.types.editShort') }}
              </button>
            </div>
            <form v-if="editing === s.id" class="mt-3 flex flex-col gap-3" data-test="skill-form" @submit.prevent="save">
              <fieldset class="flex flex-wrap gap-2">
                <legend class="sr-only">{{ t('progress.statusLabel') }}</legend>
                <label
                  v-for="st in STATUSES"
                  :key="st"
                  :class="[chip, status === st ? 'border-primary bg-primary-soft text-primary' : 'border-slate-300']"
                >
                  <input v-model="status" type="radio" name="status" :value="st" class="sr-only" />
                  {{ t(`progress.status.${st}`) }}
                </label>
              </fieldset>
              <label class="flex flex-col gap-1 text-sm font-medium">
                {{ t('progress.noteForFamily') }}
                <textarea v-model="note" name="note" rows="2" maxlength="500" :class="field" />
              </label>
              <p v-if="error" role="alert" class="text-sm text-red-700">{{ t(`progress.error.${error}`) }}</p>
              <div class="flex gap-2">
                <button type="submit" data-test="save" :disabled="busy" class="rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast disabled:opacity-60">
                  {{ t('classes.save') }}
                </button>
                <button type="button" class="px-3 py-2 text-sm text-slate-600" @click="editing = null">{{ t('members.edit.cancel') }}</button>
              </div>
            </form>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>
