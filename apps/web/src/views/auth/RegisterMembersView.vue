<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { api } from '@/api/client'
import { errorCode, errorField } from '@/api/errors'
import MemberForm, { type MemberFormValue } from '@/components/members/MemberForm.vue'
import { homeFor } from '@/router'
import { useSessionStore } from '@/stores/session'

type Member = NonNullable<Awaited<ReturnType<typeof api.api.members.get>>['data']>['items'][number]

const { t } = useI18n()
const router = useRouter()
const session = useSessionStore()

const members = ref<Member[]>([])
const loaded = ref(false)
const busy = ref(false)
const error = ref<string | null>(null)
const invalidField = ref<string | undefined>()
const added = ref<string | null>(null)
const form = ref<InstanceType<typeof MemberForm>>()
const heading = ref<HTMLElement>()

const selfTaken = computed(() => members.value.some((m) => !m.isKid))

onMounted(async () => {
  const { data } = await api.api.members.get({ query: {} })
  if (data) members.value = data.items
  loaded.value = true
})

/** Field errors the API can give back, each with its own message. */
const FIELD_ERRORS = ['dateOfBirth', 'emergencyPhone', 'name', 'emergencyName']

async function add(value: MemberFormValue) {
  busy.value = true
  error.value = null
  invalidField.value = undefined
  added.value = null
  try {
    const { data, error: failure } = await api.api.members.post(value)
    if (data) {
      members.value.push(data)
      added.value = data.name
      form.value?.reset()
      await nextTick()
      heading.value?.focus()
      return
    }
    const code = errorCode(failure)
    const field = errorField(failure)
    if (code === 'self_exists') error.value = 'self_exists'
    else if (failure?.status === 422 && field && FIELD_ERRORS.includes(field)) {
      error.value = `field.${field}`
      invalidField.value = field
    } else error.value = 'error'
  } finally {
    busy.value = false
  }
}

async function done() {
  await router.replace(homeFor(session.roles))
}
</script>

<template>
  <h1 ref="heading" tabindex="-1" class="text-xl font-semibold outline-none">
    {{ t('auth.register.membersTitle') }}
  </h1>
  <p class="mt-1 text-sm text-slate-500" data-test="step">
    {{ t('auth.register.step', { n: 4, total: 4 }) }}
  </p>
  <p class="mt-3 text-sm text-slate-600">{{ t('auth.register.membersIntro') }}</p>

  <p
    v-if="added"
    role="status"
    data-test="added"
    class="mt-4 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800"
  >
    {{ t('auth.register.added', { name: added }) }}
  </p>

  <ul v-if="members.length" class="mt-4 divide-y divide-slate-200 rounded-xl border border-slate-200">
    <li v-for="m in members" :key="m.id" class="flex items-center justify-between gap-3 px-3 py-2" data-test="member">
      <div class="min-w-0">
        <p class="truncate font-medium">{{ m.name }}</p>
        <p class="text-xs text-slate-500">
          {{ m.memberNo }} · {{ m.isKid ? t('members.form.kid') : t('members.form.self') }}
        </p>
      </div>
      <span class="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">
        {{ t(`members.status.${m.status}`) }}
      </span>
    </li>
  </ul>

  <h2 class="mt-6 mb-3 font-medium">
    {{ members.length ? t('auth.register.addAnother') : t('auth.register.addFirst') }}
  </h2>
  <MemberForm
    ref="form"
    :self-taken="selfTaken"
    :self-name="session.account?.name ?? ''"
    :busy="busy"
    :invalid-field="invalidField"
    :submit-label="t('auth.register.addMember')"
    @submit="add"
  >
    <template #error>
      <p v-if="error" role="alert" class="text-sm text-red-700">
        {{ t(`auth.register.memberError.${error}`) }}
      </p>
    </template>
  </MemberForm>

  <div class="mt-6 border-t border-slate-200 pt-4">
    <p v-if="loaded && members.length" class="mb-3 text-sm text-slate-600" data-test="pending-note">
      {{ t('auth.register.pendingNote') }}
    </p>
    <button
      type="button"
      data-test="done"
      :disabled="!members.length"
      class="w-full rounded-lg border border-primary px-4 py-2.5 font-medium text-primary disabled:opacity-50"
      @click="done"
    >
      {{ t('auth.register.done') }}
    </button>
  </div>
</template>
