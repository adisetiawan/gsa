<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { api } from '@/api/client'
import { errorCode, errorField } from '@/api/errors'

type Klass = NonNullable<Awaited<ReturnType<typeof api.api.admin.classes.one.get>>['data']>
type ClassType = Klass['classType']
type Level = NonNullable<Klass['level']>

/** CAT-2: add a class, or edit or archive one (`:id`). */
const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const id = route.params.id ? String(route.params.id) : null

const existing = ref<Klass | null>(null)
const missing = ref(false)
const types = ref<ClassType[]>([])
const coaches = ref<{ id: string; name: string }[]>([])
const levels = ref<Level[]>([])

const name = ref('')
const classTypeId = ref('')
const durationMinutes = ref(60)
const capacity = ref<number | ''>('')
/** Until the capacity is typed in, it follows the chosen type's default. */
const capacityTouched = ref(false)
const coachIds = ref<string[]>([])
/** '' for no level. */
const levelId = ref('')

const busy = ref(false)
const error = ref<string | null>(null)
const invalidField = ref<string | undefined>()

async function load() {
  const [typeRes, coachRes, levelRes, classRes] = await Promise.all([
    api.api.admin['class-types'].get({ query: {} }),
    api.api.admin.accounts.get({ query: { role: 'coach' } }),
    api.api.admin.levels.get({ query: {} }),
    id ? api.api.admin.classes.one.get({ query: { id } }) : Promise.resolve(null),
  ])
  types.value = [...(typeRes.data?.items ?? [])]
  coaches.value = (coachRes.data?.items ?? []).map((a) => ({ id: a.id, name: a.name }))
  levels.value = (levelRes.data?.items ?? []).map((l) => ({
    id: l.id,
    name: l.name,
    archived: l.archived,
  }))
  if (!classRes) return
  const k = classRes.data
  if (!k) {
    missing.value = true
    return
  }
  existing.value = k
  // An archived type stays selectable for the class that already has it.
  if (!types.value.some((x) => x.id === k.classType.id)) types.value.push(k.classType)
  // A coach who lost the role stays listed for the class that has them.
  for (const c of k.coaches) if (!coaches.value.some((x) => x.id === c.id)) coaches.value.push(c)
  // So does an archived level.
  if (k.level && !levels.value.some((x) => x.id === k.level?.id)) levels.value.push(k.level)
  levelId.value = k.level?.id ?? ''
  name.value = k.name
  classTypeId.value = k.classType.id
  durationMinutes.value = k.durationMinutes
  capacity.value = k.capacity
  capacityTouched.value = true
  coachIds.value = k.coaches.map((c) => c.id)
}
void load()

function pickType() {
  const type = types.value.find((x) => x.id === classTypeId.value)
  if (type && !capacityTouched.value) capacity.value = type.defaultCapacity
}

const ready = computed(
  () =>
    name.value.trim() !== '' &&
    classTypeId.value !== '' &&
    durationMinutes.value > 0 &&
    capacity.value !== '' &&
    coachIds.value.length > 0,
)

async function save() {
  if (!ready.value || busy.value) return
  busy.value = true
  error.value = null
  invalidField.value = undefined
  const body = {
    name: name.value,
    classTypeId: classTypeId.value,
    durationMinutes: Number(durationMinutes.value),
    capacity: Number(capacity.value),
    coachIds: coachIds.value,
    levelId: levelId.value || null,
  }
  try {
    const { data, error: failure } = id
      ? await api.api.admin.classes.patch({ id, ...body })
      : await api.api.admin.classes.post(body)
    if (data) {
      await router.push({ name: 'admin.classes' })
      return
    }
    const code = errorCode(failure)
    const field = errorField(failure)
    if (code === 'name_taken') {
      error.value = 'name_taken'
      invalidField.value = 'name'
    } else if (failure?.status === 422 && field && FIELDS.includes(field)) {
      error.value = `field.${field}`
      invalidField.value = field
    } else error.value = 'error'
  } finally {
    busy.value = false
  }
}
const FIELDS = ['name', 'classTypeId', 'durationMinutes', 'capacity', 'coachIds', 'levelId']

async function setArchived(archived: boolean) {
  if (!id) return
  busy.value = true
  try {
    const { data } = await api.api.admin.classes.archive.post({ id, archived })
    if (data) existing.value = data
    else error.value = 'error'
  } finally {
    busy.value = false
  }
}

const field =
  'rounded-lg border border-slate-300 px-3 py-2 aria-[invalid=true]:border-red-600 aria-[invalid=true]:ring-1 aria-[invalid=true]:ring-red-600'
</script>

<template>
  <section class="max-w-xl">
    <RouterLink :to="{ name: 'admin.classes' }" class="text-sm text-primary">← {{ t('nav.classes') }}</RouterLink>
    <h1 class="mt-2 text-2xl font-semibold">{{ id ? t('classes.edit') : t('classes.new') }}</h1>

    <p v-if="missing" class="mt-4 text-slate-500" data-test="missing">{{ t('classes.missing') }}</p>
    <template v-else>
      <p v-if="existing?.archived" role="status" class="mt-3 rounded-lg bg-slate-100 px-3 py-2 text-sm" data-test="archived-note">
        {{ t('classes.archivedNote') }}
      </p>
      <form class="mt-5 flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4" novalidate @submit.prevent="save">
        <label class="flex flex-col gap-1 text-sm font-medium">
          {{ t('classes.name') }}
          <input v-model="name" name="name" maxlength="80" required :class="field" :aria-invalid="invalidField === 'name'" />
        </label>
        <label class="flex flex-col gap-1 text-sm font-medium">
          {{ t('classes.type') }}
          <select
            v-model="classTypeId"
            name="classTypeId"
            required
            :class="field"
            :aria-invalid="invalidField === 'classTypeId'"
            @change="pickType"
          >
            <option value="" disabled>{{ t('classes.pickType') }}</option>
            <option v-for="type in types" :key="type.id" :value="type.id">
              {{ type.name }}{{ type.archived ? ` (${t('classes.archived')})` : '' }}
            </option>
          </select>
        </label>
        <label class="flex flex-col gap-1 text-sm font-medium">
          {{ t('classes.level') }}
          <select v-model="levelId" name="levelId" :class="field" :aria-invalid="invalidField === 'levelId'">
            <option value="">{{ t('classes.noLevel') }}</option>
            <option v-for="l in levels" :key="l.id" :value="l.id">
              {{ l.name }}{{ l.archived ? ` (${t('classes.archived')})` : '' }}
            </option>
          </select>
        </label>
        <div class="grid grid-cols-2 gap-3">
          <label class="flex flex-col gap-1 text-sm font-medium">
            {{ t('classes.duration') }}
            <input
              v-model.number="durationMinutes"
              name="durationMinutes"
              type="number"
              inputmode="numeric"
              min="15"
              max="480"
              step="5"
              required
              :class="field"
              :aria-invalid="invalidField === 'durationMinutes'"
            />
          </label>
          <label class="flex flex-col gap-1 text-sm font-medium">
            {{ t('classes.capacity') }}
            <input
              v-model.number="capacity"
              name="capacity"
              type="number"
              inputmode="numeric"
              min="1"
              max="100"
              required
              :class="field"
              :aria-invalid="invalidField === 'capacity'"
              @input="capacityTouched = true"
            />
          </label>
        </div>
        <fieldset class="flex flex-col gap-1" :aria-invalid="invalidField === 'coachIds'">
          <legend class="mb-1 text-sm font-medium">{{ t('classes.coaches') }}</legend>
          <p v-if="coaches.length === 0" class="text-sm text-slate-500" data-test="no-coaches">{{ t('classes.noCoaches') }}</p>
          <label v-for="c in coaches" :key="c.id" class="flex items-center gap-2 text-sm">
            <input v-model="coachIds" type="checkbox" name="coachIds" :value="c.id" :data-test="`coach-${c.id}`" />
            {{ c.name }}
          </label>
        </fieldset>

        <p v-if="error" role="alert" class="text-sm text-red-700">{{ t(`classes.error.${error}`) }}</p>
        <button
          type="submit"
          data-test="save"
          :disabled="busy || !ready"
          class="rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60"
        >
          {{ id ? t('classes.save') : t('classes.create') }}
        </button>
      </form>

      <button
        v-if="existing"
        type="button"
        data-test="archive"
        :disabled="busy"
        class="mt-3 w-full rounded-lg border border-slate-300 px-4 py-2 text-sm"
        @click="setArchived(!existing.archived)"
      >
        {{ existing.archived ? t('classes.unarchive') : t('classes.archive') }}
      </button>
    </template>
  </section>
</template>
