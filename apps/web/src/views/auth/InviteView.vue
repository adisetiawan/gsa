<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import OtpInput from '@/components/OtpInput.vue'
import { usePinResetStore, type VerifyResult } from '@/stores/pinReset'

/** IDN-6: the link in an admin's WhatsApp invite lands here. The code lives 72 hours. */
const { t } = useI18n()
const router = useRouter()
const reset = usePinResetStore()

const phone = ref(reset.phone)
const code = ref('')
const otpInput = ref<InstanceType<typeof OtpInput>>()
const busy = ref(false)
const error = ref<Exclude<VerifyResult, 'ok'> | null>(null)

async function verify() {
  if (busy.value || !phone.value || code.value.length !== 6) return
  busy.value = true
  error.value = null
  try {
    // Kept for forgot-PIN too: an expired invite gets a fresh code there.
    reset.phone = phone.value
    const outcome = await reset.verify(code.value, 'set_pin')
    if (outcome === 'ok') {
      await router.push({ name: 'set-pin' })
      return
    }
    error.value = outcome
    code.value = ''
    await nextTick()
    otpInput.value?.focus()
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <h1 class="text-xl font-semibold">{{ t('auth.invite.title') }}</h1>
  <form class="mt-6 flex flex-col gap-4" novalidate @submit.prevent="verify">
    <p class="text-sm text-slate-500">{{ t('auth.invite.intro') }}</p>
    <label class="flex flex-col gap-1 text-sm font-medium">
      {{ t('auth.phone') }}
      <input
        v-model.trim="phone"
        name="phone"
        type="tel"
        autocomplete="username tel"
        inputmode="tel"
        required
        class="rounded-lg border border-slate-300 px-3 py-2"
      />
    </label>
    <OtpInput
      ref="otpInput"
      v-model="code"
      :label="t('auth.invite.code')"
      :invalid="error === 'invalid_code'"
      @complete="verify"
    />
    <div v-if="error" role="alert" class="flex flex-col gap-1 text-sm text-red-700">
      <p>{{ t(`auth.invite.error.${error}`) }}</p>
      <RouterLink
        v-if="error === 'code_expired'"
        :to="{ name: 'forgot-pin' }"
        class="font-medium text-primary"
        data-test="new-code"
      >
        {{ t('auth.invite.newCode') }}
      </RouterLink>
    </div>
    <button
      type="submit"
      :disabled="busy || !phone || code.length !== 6"
      class="rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60"
    >
      {{ t('auth.forgot.verify') }}
    </button>
  </form>
  <RouterLink
    :to="{ name: 'login' }"
    class="mt-6 block text-center text-sm text-primary underline-offset-2 hover:underline"
  >
    {{ t('auth.backToLogin') }}
  </RouterLink>
</template>
