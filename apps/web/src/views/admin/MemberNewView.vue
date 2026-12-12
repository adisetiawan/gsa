<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { api } from '@/api/client'
import { errorCode, errorField } from '@/api/errors'
import MemberForm, { type MemberFormValue } from '@/components/members/MemberForm.vue'

/** MEM-4: a walk-in, entered by staff. No OTP; a new holder gets the set-PIN invite. */
const { t } = useI18n()
const router = useRouter()

const holderPhone = ref('')
const holderName = ref('')
const busy = ref(false)
const error = ref<string | null>(null)
const invalidField = ref<string | undefined>()

const MEMBER_FIELDS = ['dateOfBirth', 'emergencyPhone', 'name', 'emergencyName']

async function create(member: MemberFormValue) {
  busy.value = true
  error.value = null
  invalidField.value = undefined
  try {
    const { data, error: failure } = await api.api.admin.members.post({
      holderPhone: holderPhone.value,
      holderName: holderName.value,
      member,
    })
    if (data) {
      await router.push({
        name: 'admin.members.detail',
        params: { id: data.member.id },
        query: {
          created: data.holder.created ? (data.invite?.sent ? 'invited' : 'inviteFailed') : 'added',
        },
      })
      return
    }
    const code = errorCode(failure)
    const field = errorField(failure)
    if (code === 'self_exists' || code === 'forbidden' || code === 'invalid_phone')
      error.value = code
    else if (failure?.status === 422 && field && MEMBER_FIELDS.includes(field)) {
      error.value = `field.${field}`
      invalidField.value = field
    } else error.value = 'error'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="max-w-xl">
    <RouterLink :to="{ name: 'admin.members' }" class="text-sm text-primary">← {{ t('nav.members') }}</RouterLink>
    <h1 class="mt-2 text-2xl font-semibold">{{ t('members.admin.new') }}</h1>
    <p class="mt-1 text-slate-500">{{ t('members.admin.newIntro') }}</p>

    <div class="mt-5 rounded-xl border border-slate-200 bg-white p-4">
      <MemberForm
        :self-taken="false"
        :self-name="holderName"
        :self-label="t('members.admin.adult')"
        :ready="holderPhone.trim() !== '' && holderName.trim() !== ''"
        :busy="busy"
        :invalid-field="invalidField"
        :submit-label="t('members.admin.create')"
        @submit="create"
      >
        <template #before>
          <fieldset class="flex flex-col gap-3 border-b border-slate-200 pb-4">
            <legend class="mb-1 text-sm font-medium">{{ t('members.admin.holder') }}</legend>
            <p class="text-xs text-slate-500">{{ t('members.admin.holderHint') }}</p>
            <label class="flex flex-col gap-1 text-sm">
              {{ t('members.admin.holderPhone') }}
              <input
                v-model.trim="holderPhone"
                name="holderPhone"
                type="tel"
                inputmode="tel"
                autocomplete="off"
                maxlength="32"
                required
                class="rounded-lg border border-slate-300 px-3 py-2"
                :aria-invalid="error === 'invalid_phone'"
              />
            </label>
            <label class="flex flex-col gap-1 text-sm">
              {{ t('members.admin.holderName') }}
              <input
                v-model="holderName"
                name="holderName"
                autocomplete="off"
                maxlength="100"
                required
                class="rounded-lg border border-slate-300 px-3 py-2"
              />
            </label>
          </fieldset>
        </template>
        <template #error>
          <p v-if="error" role="alert" class="text-sm text-red-700">
            {{ t(`members.admin.error.${error}`) }}
          </p>
        </template>
      </MemberForm>
    </div>
  </section>
</template>
