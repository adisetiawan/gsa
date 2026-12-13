<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { api } from '@/api/client'
import { errorCode, errorField } from '@/api/errors'
import { useMoney } from '@/components/money'

type MembershipType = NonNullable<
  Awaited<ReturnType<(typeof api.api.admin)['membership-types']['one']['get']>>['data']
>
type ClassType = { id: string; name: string; archived: boolean }

/** CAT-3, owner only: add a membership type, or edit, archive or delete one (`:id`). */
const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const money = useMoney()
const id = route.params.id ? String(route.params.id) : null

const existing = ref<MembershipType | null>(null)
const missing = ref(false)
const classTypes = ref<ClassType[]>([])

const name = ref('')
const kind = ref<'period' | 'pack'>('period')
const price = ref('')
const capped = ref(false)
const weeklyCap = ref<number | ''>(2)
const credits = ref<number | ''>('')
const validDays = ref<number | ''>('')
const absentConsumesCredit = ref(false)
const classTypeIds = ref<string[]>([])

const busy = ref(false)
const error = ref<string | null>(null)
const invalidField = ref<string | undefined>()
const confirmingDelete = ref(false)

async function load() {
  const [typeRes, res] = await Promise.all([
    api.api.admin['class-types'].get({ query: {} }),
    id ? api.api.admin['membership-types'].one.get({ query: { id } }) : Promise.resolve(null),
  ])
  classTypes.value = [...(typeRes.data?.items ?? [])]
  if (!res) return
  const m = res.data
  if (!m) {
    missing.value = true
    return
  }
  existing.value = m
  // A class type archived since stays listed (and ticked) for the type that covers it.
  for (const c of m.classTypes)
    if (!classTypes.value.some((x) => x.id === c.id)) classTypes.value.push(c)
  name.value = m.name
  kind.value = m.kind
  price.value = money.toMajor(m.priceMinor)
  capped.value = m.weeklyCap !== null
  weeklyCap.value = m.weeklyCap ?? 2
  credits.value = m.credits ?? ''
  validDays.value = m.validDays ?? ''
  absentConsumesCredit.value = m.absentConsumesCredit
  classTypeIds.value = m.classTypes.map((c) => c.id)
}
void load()

const priceMinor = computed(() => money.toMinor(price.value))
const ready = computed(
  () =>
    name.value.trim() !== '' &&
    priceMinor.value !== null &&
    classTypeIds.value.length > 0 &&
    (kind.value === 'period'
      ? !capped.value || weeklyCap.value !== ''
      : credits.value !== '' && validDays.value !== ''),
)

/** Only the fields of the chosen kind are sent. */
function body() {
  const common = {
    name: name.value,
    priceMinor: priceMinor.value as number,
    classTypeIds: classTypeIds.value,
  }
  return kind.value === 'period'
    ? { ...common, weeklyCap: capped.value ? Number(weeklyCap.value) : null }
    : {
        ...common,
        credits: Number(credits.value),
        validDays: Number(validDays.value),
        absentConsumesCredit: absentConsumesCredit.value,
      }
}

const FIELDS = ['name', 'priceMinor', 'classTypeIds', 'weeklyCap', 'credits', 'validDays']
function explain(failure: { status?: number; value?: unknown } | null | undefined) {
  const code = errorCode(failure)
  const field = errorField(failure)
  if (code === 'name_taken') {
    error.value = 'name_taken'
    invalidField.value = 'name'
  } else if (code === 'in_use') error.value = 'in_use'
  else if (failure?.status === 422 && field && FIELDS.includes(field)) {
    error.value = `field.${field}`
    invalidField.value = field
  } else error.value = 'error'
}

async function save() {
  if (!ready.value || busy.value) return
  busy.value = true
  error.value = null
  invalidField.value = undefined
  try {
    const { data, error: failure } = id
      ? await api.api.admin['membership-types'].patch({ id, ...body() })
      : await api.api.admin['membership-types'].post({ kind: kind.value, ...body() })
    if (data) await router.push({ name: 'admin.classes.memberships' })
    else explain(failure)
  } finally {
    busy.value = false
  }
}

async function setArchived(archived: boolean) {
  if (!id) return
  busy.value = true
  try {
    const { data, error: failure } = await api.api.admin['membership-types'].archive.post({
      id,
      archived,
    })
    if (data) existing.value = data
    else explain(failure)
  } finally {
    busy.value = false
  }
}

async function remove() {
  if (!id) return
  busy.value = true
  error.value = null
  try {
    const { data, error: failure } = await api.api.admin['membership-types'].delete.post({ id })
    if (data) await router.push({ name: 'admin.classes.memberships' })
    else {
      confirmingDelete.value = false
      explain(failure)
    }
  } finally {
    busy.value = false
  }
}

const field =
  'rounded-lg border border-slate-300 px-3 py-2 aria-[invalid=true]:border-red-600 aria-[invalid=true]:ring-1 aria-[invalid=true]:ring-red-600'
</script>

<template>
  <section class="max-w-xl">
    <RouterLink :to="{ name: 'admin.classes.memberships' }" class="text-sm text-primary">
      ← {{ t('classes.tabs.memberships') }}
    </RouterLink>
    <h1 class="mt-2 text-2xl font-semibold">{{ id ? t('membershipTypes.edit') : t('membershipTypes.new') }}</h1>

    <p v-if="missing" class="mt-4 text-slate-500" data-test="missing">{{ t('membershipTypes.missing') }}</p>
    <template v-else>
      <p v-if="existing?.archived" role="status" class="mt-3 rounded-lg bg-slate-100 px-3 py-2 text-sm" data-test="archived-note">
        {{ t('membershipTypes.archivedNote') }}
      </p>
      <form class="mt-5 flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4" novalidate @submit.prevent="save">
        <label class="flex flex-col gap-1 text-sm font-medium">
          {{ t('classes.name') }}
          <input v-model="name" name="name" maxlength="80" required :class="field" :aria-invalid="invalidField === 'name'" />
        </label>

        <fieldset v-if="!id" class="flex flex-col gap-2">
          <legend class="mb-1 text-sm font-medium">{{ t('membershipTypes.kindLabel') }}</legend>
          <label
            v-for="k in ['period', 'pack'] as const"
            :key="k"
            class="flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary-soft"
          >
            <input v-model="kind" type="radio" name="kind" :value="k" :data-test="`kind-${k}`" class="mt-0.5" />
            <span>
              <span class="font-medium">{{ t(`membershipTypes.kind.${k}`) }}</span>
              <span class="block text-xs text-slate-500">{{ t(`membershipTypes.kindHint.${k}`) }}</span>
            </span>
          </label>
        </fieldset>
        <p v-else class="text-sm text-slate-600" data-test="kind-fixed">
          {{ t(`membershipTypes.kind.${kind}`) }} · {{ t('membershipTypes.kindFixed') }}
        </p>

        <label class="flex flex-col gap-1 text-sm font-medium">
          {{ kind === 'pack' ? t('membershipTypes.pricePack', { currency: money.currency.value }) : t('membershipTypes.pricePeriod', { currency: money.currency.value }) }}
          <input
            v-model.trim="price"
            name="priceMinor"
            inputmode="decimal"
            autocomplete="off"
            required
            :class="field"
            :aria-invalid="invalidField === 'priceMinor' || (price !== '' && priceMinor === null)"
          />
          <span v-if="priceMinor !== null" class="text-xs font-normal text-slate-500" data-test="price-preview">
            {{ money.format(priceMinor) }}
          </span>
        </label>

        <template v-if="kind === 'period'">
          <label class="flex items-center gap-2 text-sm">
            <input v-model="capped" type="checkbox" name="capped" />
            {{ t('membershipTypes.capped') }}
          </label>
          <label v-if="capped" class="flex flex-col gap-1 text-sm font-medium">
            {{ t('membershipTypes.weeklyCap') }}
            <input
              v-model.number="weeklyCap"
              name="weeklyCap"
              type="number"
              inputmode="numeric"
              min="1"
              max="14"
              :class="field"
              :aria-invalid="invalidField === 'weeklyCap'"
            />
          </label>
        </template>
        <template v-else>
          <div class="grid grid-cols-2 gap-3">
            <label class="flex flex-col gap-1 text-sm font-medium">
              {{ t('membershipTypes.credits') }}
              <input
                v-model.number="credits"
                name="credits"
                type="number"
                inputmode="numeric"
                min="1"
                max="500"
                :class="field"
                :aria-invalid="invalidField === 'credits'"
              />
            </label>
            <label class="flex flex-col gap-1 text-sm font-medium">
              {{ t('membershipTypes.validDays') }}
              <input
                v-model.number="validDays"
                name="validDays"
                type="number"
                inputmode="numeric"
                min="1"
                max="1095"
                :class="field"
                :aria-invalid="invalidField === 'validDays'"
              />
            </label>
          </div>
          <label class="flex items-start gap-2 text-sm">
            <input v-model="absentConsumesCredit" type="checkbox" name="absentConsumesCredit" class="mt-0.5" />
            <span>
              {{ t('membershipTypes.absentConsumesCredit') }}
              <span class="block text-xs text-slate-500">{{ t('membershipTypes.absentHint') }}</span>
            </span>
          </label>
        </template>

        <fieldset class="flex flex-col gap-1">
          <legend class="mb-1 text-sm font-medium">{{ t('membershipTypes.classTypes') }}</legend>
          <label v-for="c in classTypes" :key="c.id" class="flex items-center gap-2 text-sm">
            <input
              v-model="classTypeIds"
              type="checkbox"
              name="classTypeIds"
              :value="c.id"
              :data-test="`class-type-${c.id}`"
              :aria-invalid="invalidField === 'classTypeIds'"
            />
            {{ c.name }}{{ c.archived ? ` (${t('classes.archived')})` : '' }}
          </label>
        </fieldset>

        <p v-if="id" class="text-xs text-slate-500">{{ t('membershipTypes.priceNote') }}</p>
        <p v-if="error" role="alert" class="text-sm text-red-700">{{ t(`membershipTypes.error.${error}`) }}</p>
        <button
          type="submit"
          data-test="save"
          :disabled="busy || !ready"
          class="rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60"
        >
          {{ id ? t('classes.save') : t('membershipTypes.create') }}
        </button>
      </form>

      <div v-if="existing" class="mt-3 flex flex-col gap-2">
        <button
          type="button"
          data-test="archive"
          :disabled="busy"
          class="w-full rounded-lg border border-slate-300 px-4 py-2 text-sm"
          @click="setArchived(!existing.archived)"
        >
          {{ existing.archived ? t('classes.unarchive') : t('classes.archive') }}
        </button>
        <p v-if="existing.inUse" class="text-xs text-slate-500" data-test="in-use">{{ t('membershipTypes.inUse') }}</p>
        <template v-else>
          <button
            v-if="!confirmingDelete"
            type="button"
            data-test="delete"
            class="w-full px-4 py-2 text-sm text-red-700"
            @click="confirmingDelete = true"
          >
            {{ t('membershipTypes.delete') }}
          </button>
          <div v-else class="rounded-lg border border-red-200 bg-red-50 p-3 text-sm" data-test="confirm-delete">
            <p>{{ t('membershipTypes.deleteConfirm', { name: existing.name }) }}</p>
            <div class="mt-2 flex gap-2">
              <button
                type="button"
                data-test="delete-yes"
                :disabled="busy"
                class="rounded-lg bg-red-700 px-3 py-1.5 font-medium text-white"
                @click="remove"
              >
                {{ t('membershipTypes.deleteYes') }}
              </button>
              <button type="button" class="px-3 py-1.5" data-test="delete-no" @click="confirmingDelete = false">
                {{ t('members.edit.cancel') }}
              </button>
            </div>
          </div>
        </template>
      </div>
    </template>
  </section>
</template>
