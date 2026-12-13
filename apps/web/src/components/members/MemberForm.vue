<script setup lang="ts">
import { GENDERS, type Gender } from '@gsa/shared'
import { computed, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'

export type MemberFormValue = {
  name: string
  dateOfBirth: string
  gender: Gender
  isKid: boolean
  medicalNotes: string
  emergencyName: string
  emergencyPhone: string
}

const props = withDefaults(
  defineProps<{
    /** The Account already has its own (adult) Member: only kids can be added. */
    selfTaken?: boolean
    /** Filled in as the name when the user adds themself. */
    selfName?: string
    busy?: boolean
    /** A field the API refused (`dateOfBirth`, `emergencyPhone`, …), shown at that field. */
    invalidField?: string
    submitLabel: string
    /** Label of the adult option: "Myself" for a holder, "Adult (the account holder)" for staff. */
    selfLabel?: string
    /** Fields in the `before` slot are filled in too. */
    ready?: boolean
    /**
     * Edit an existing Member: the form starts from it, kid-or-adult is not
     * asked (it cannot change), and saving needs a change.
     */
    initial?: MemberFormValue
  }>(),
  { ready: true, selfTaken: false, selfName: '' },
)
const emit = defineEmits<{ submit: [value: MemberFormValue] }>()

const { t } = useI18n()
const id = useId()

/** Gender starts unpicked: a choice, not a default. */
type Draft = Omit<MemberFormValue, 'gender'> & { gender: Gender | '' }

const blank = (): Draft => ({
  name: '',
  dateOfBirth: '',
  gender: '',
  isKid: true,
  medicalNotes: '',
  emergencyName: '',
  emergencyPhone: '',
})
const form = ref<Draft>(props.initial ? { ...props.initial } : blank())
const changed = computed(
  () =>
    !props.initial ||
    (Object.keys(props.initial) as (keyof MemberFormValue)[]).some(
      (k) => form.value[k] !== props.initial?.[k],
    ),
)

watch(
  () => form.value.isKid,
  (isKid) => {
    if (!isKid && !form.value.name) form.value.name = props.selfName
    if (isKid && form.value.name === props.selfName) form.value.name = ''
  },
)

/** Local date, so a child born today can be added. */
const today = computed(() => {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
})

const complete = computed(
  () =>
    props.ready &&
    changed.value &&
    form.value.name.trim() !== '' &&
    form.value.dateOfBirth !== '' &&
    form.value.gender !== '' &&
    form.value.emergencyName.trim() !== '' &&
    form.value.emergencyPhone.trim() !== '',
)

function submit() {
  const { gender, ...rest } = form.value
  if (props.busy || !complete.value || gender === '') return
  emit('submit', { ...rest, gender })
}

/** Ready for the next Member. */
function reset() {
  form.value = blank()
}
defineExpose({ reset })

const field =
  'rounded-lg border border-slate-300 px-3 py-2 aria-[invalid=true]:border-red-600 aria-[invalid=true]:ring-1 aria-[invalid=true]:ring-red-600'
</script>

<template>
  <form class="flex flex-col gap-4" novalidate @submit.prevent="submit">
    <slot name="before" />
    <fieldset v-if="!initial" class="flex flex-col gap-2">
      <legend class="mb-1 text-sm font-medium">{{ t('members.form.who') }}</legend>
      <div class="grid grid-cols-2 gap-2">
        <label
          class="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary-soft"
        >
          <input v-model="form.isKid" type="radio" name="kind" :value="true" data-test="kind-kid" />
          {{ t('members.form.kid') }}
        </label>
        <label
          class="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary-soft has-[:disabled]:opacity-50"
          :class="selfTaken ? 'cursor-not-allowed' : 'cursor-pointer'"
        >
          <input
            v-model="form.isKid"
            type="radio"
            name="kind"
            :value="false"
            :disabled="selfTaken"
            data-test="kind-self"
          />
          {{ selfLabel ?? t('members.form.self') }}
        </label>
      </div>
      <p v-if="selfTaken" class="text-xs text-slate-500">{{ t('members.form.selfTaken') }}</p>
    </fieldset>

    <label class="flex flex-col gap-1 text-sm font-medium">
      {{ t('members.form.name') }}
      <input
        v-model="form.name"
        name="name"
        autocomplete="off"
        maxlength="100"
        required
        :class="field"
        :aria-invalid="invalidField === 'name'"
      />
    </label>

    <label class="flex flex-col gap-1 text-sm font-medium">
      {{ t('members.form.dateOfBirth') }}
      <input
        v-model="form.dateOfBirth"
        name="dateOfBirth"
        type="date"
        min="1900-01-01"
        :max="today"
        required
        :class="field"
        :aria-invalid="invalidField === 'dateOfBirth'"
      />
    </label>

    <fieldset class="flex flex-col gap-1">
      <legend class="mb-1 text-sm font-medium">{{ t('members.form.gender') }}</legend>
      <div class="flex gap-4">
        <label v-for="g in GENDERS" :key="g" class="flex items-center gap-2 text-sm">
          <input
            v-model="form.gender"
            type="radio"
            :name="`gender-${id}`"
            :value="g"
            :data-test="`gender-${g}`"
          />
          {{ t(`members.gender.${g}`) }}
        </label>
      </div>
    </fieldset>

    <label class="flex flex-col gap-1 text-sm font-medium">
      {{ t('members.form.medicalNotes') }}
      <span class="text-xs font-normal text-slate-500">{{ t('members.form.medicalHint') }}</span>
      <textarea
        v-model="form.medicalNotes"
        name="medicalNotes"
        rows="2"
        maxlength="1000"
        :class="field"
      />
    </label>

    <fieldset class="flex flex-col gap-3">
      <legend class="mb-1 text-sm font-medium">{{ t('members.form.emergency') }}</legend>
      <label class="flex flex-col gap-1 text-sm">
        {{ t('members.form.emergencyName') }}
        <input
          v-model="form.emergencyName"
          name="emergencyName"
          autocomplete="off"
          maxlength="100"
          required
          :class="field"
          :aria-invalid="invalidField === 'emergencyName'"
        />
      </label>
      <label class="flex flex-col gap-1 text-sm">
        {{ t('members.form.emergencyPhone') }}
        <input
          v-model.trim="form.emergencyPhone"
          name="emergencyPhone"
          type="tel"
          inputmode="tel"
          autocomplete="off"
          maxlength="32"
          required
          :class="field"
          :aria-invalid="invalidField === 'emergencyPhone'"
        />
      </label>
    </fieldset>

    <slot name="error" />

    <button
      type="submit"
      :disabled="busy || !complete"
      data-test="add"
      class="rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60"
    >
      {{ submitLabel }}
    </button>
  </form>
</template>
