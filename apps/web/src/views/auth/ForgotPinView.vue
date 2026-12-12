<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import OtpInput from '@/components/OtpInput.vue'
import { type RequestResult, usePinResetStore, type VerifyResult } from '@/stores/pinReset'

/** Seconds before "send again" is offered. A number gets 3 codes an hour (IDN-4). */
const RESEND_AFTER_S = 60

const { t } = useI18n()
const router = useRouter()
const reset = usePinResetStore()

const step = ref<'phone' | 'code'>('phone')
const phone = ref(reset.phone)
const code = ref('')
const otpInput = ref<InstanceType<typeof OtpInput>>()
const busy = ref(false)
const requestError = ref<Exclude<RequestResult, 'ok'> | null>(null)
const verifyError = ref<Exclude<VerifyResult, 'ok'> | null>(null)

const wait = ref(0)
let timer: ReturnType<typeof setInterval> | undefined
function startCountdown() {
  clearInterval(timer)
  wait.value = RESEND_AFTER_S
  timer = setInterval(() => {
    wait.value -= 1
    if (wait.value <= 0) clearInterval(timer)
  }, 1000)
}
onBeforeUnmount(() => clearInterval(timer))

async function send() {
  if (busy.value || !phone.value) return
  busy.value = true
  requestError.value = null
  verifyError.value = null
  try {
    const outcome = await reset.request(phone.value)
    if (outcome !== 'ok') {
      requestError.value = outcome
      return
    }
    code.value = ''
    step.value = 'code'
    startCountdown()
    await nextTick()
    otpInput.value?.focus()
  } finally {
    busy.value = false
  }
}

async function verify() {
  if (busy.value || code.value.length !== 6) return
  busy.value = true
  verifyError.value = null
  try {
    const outcome = await reset.verify(code.value)
    if (outcome === 'ok') {
      await router.push({ name: 'set-pin' })
      return
    }
    verifyError.value = outcome
    code.value = ''
    await nextTick()
    otpInput.value?.focus()
  } finally {
    busy.value = false
  }
}

function changeNumber() {
  step.value = 'phone'
  requestError.value = null
  verifyError.value = null
}
</script>

<template>
  <h1 class="text-xl font-semibold">{{ t('auth.forgot.title') }}</h1>

  <form
    v-if="step === 'phone'"
    class="mt-6 flex flex-col gap-4"
    novalidate
    @submit.prevent="send"
  >
    <p class="text-sm text-slate-500">{{ t('auth.forgot.intro') }}</p>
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
    <p v-if="requestError" role="alert" class="text-sm text-red-700">
      {{ t(`auth.forgot.error.${requestError}`) }}
    </p>
    <button
      type="submit"
      :disabled="busy || !phone"
      class="rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60"
    >
      {{ t('auth.forgot.send') }}
    </button>
  </form>

  <form v-else class="mt-6 flex flex-col gap-4" novalidate @submit.prevent="verify">
    <p class="text-sm text-slate-500" data-test="sent">
      {{ t('auth.forgot.sent', { phone: reset.phone, minutes: 5 }) }}
    </p>
    <OtpInput
      ref="otpInput"
      v-model="code"
      :label="t('auth.forgot.code')"
      :invalid="verifyError === 'invalid_code'"
      @complete="verify"
    />
    <p v-if="verifyError || requestError" role="alert" class="text-sm text-red-700">
      {{
        verifyError ? t(`auth.forgot.error.${verifyError}`) : t(`auth.forgot.error.${requestError}`)
      }}
    </p>
    <button
      type="submit"
      :disabled="busy || code.length !== 6"
      class="rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60"
    >
      {{ t('auth.forgot.verify') }}
    </button>
    <div class="flex items-center justify-between gap-3 text-sm">
      <button type="button" class="text-primary" data-test="change" @click="changeNumber">
        {{ t('auth.forgot.changeNumber') }}
      </button>
      <button
        type="button"
        class="text-primary disabled:text-slate-400"
        :disabled="busy || wait > 0"
        data-test="resend"
        @click="send"
      >
        {{ wait > 0 ? t('auth.forgot.resendIn', { seconds: wait }) : t('auth.forgot.resend') }}
      </button>
    </div>
  </form>

  <RouterLink
    :to="{ name: 'login' }"
    class="mt-6 block text-center text-sm text-primary underline-offset-2 hover:underline"
  >
    {{ t('auth.backToLogin') }}
  </RouterLink>
</template>
