<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import OtpInput from '@/components/OtpInput.vue'
import PinInput from '@/components/PinInput.vue'
import { usePinResetStore } from '@/stores/pinReset'
import {
  type RegisterCompleteResult,
  type RegisterRequestResult,
  type RegisterVerifyResult,
  useRegistrationStore,
} from '@/stores/registration'

/** Seconds before "send again" is offered. A number gets 3 codes an hour (IDN-4). */
const RESEND_AFTER_S = 60

const { t } = useI18n()
const router = useRouter()
const registration = useRegistrationStore()
const pinReset = usePinResetStore()

const step = ref<'phone' | 'code' | 'account'>('phone')
const phone = ref(registration.phone || pinReset.phone)
const code = ref('')
const name = ref('')
const pin = ref('')
const repeat = ref('')
const otpInput = ref<InstanceType<typeof OtpInput>>()
const nameInput = ref<HTMLInputElement>()
const pinInput = ref<InstanceType<typeof PinInput>>()
const repeatInput = ref<InstanceType<typeof PinInput>>()
const busy = ref(false)
const requestError = ref<Exclude<RegisterRequestResult, 'ok'> | null>(null)
const verifyError = ref<Exclude<RegisterVerifyResult, 'ok'> | null>(null)
const accountError = ref<Exclude<RegisterCompleteResult, 'ok'> | 'mismatch' | null>(null)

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
    const outcome = await registration.request(phone.value)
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
    const outcome = await registration.verify(code.value)
    if (outcome === 'ok') {
      step.value = 'account'
      await nextTick()
      nameInput.value?.focus()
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

async function focusRepeat() {
  await nextTick()
  repeatInput.value?.focus()
}

async function complete() {
  if (busy.value || !name.value || pin.value.length !== 4 || repeat.value.length !== 4) return
  if (pin.value !== repeat.value) {
    accountError.value = 'mismatch'
    repeat.value = ''
    await focusRepeat()
    return
  }
  busy.value = true
  accountError.value = null
  try {
    const outcome = await registration.complete(name.value, pin.value)
    if (outcome === 'ok') {
      await router.replace({ name: 'register.members' })
      return
    }
    accountError.value = outcome
  } finally {
    busy.value = false
  }
}

function changeNumber() {
  step.value = 'phone'
  requestError.value = null
  verifyError.value = null
}

/** The number already has an Account: carry it to login (and its forgot-PIN link). */
function toLogin() {
  pinReset.phone = registration.phone || phone.value
}

function restart() {
  step.value = 'phone'
  accountError.value = null
  pin.value = ''
  repeat.value = ''
}
</script>

<template>
  <h1 class="text-xl font-semibold">{{ t('auth.register.title') }}</h1>
  <p class="mt-1 text-sm text-slate-500" data-test="step">
    {{ t('auth.register.step', { n: step === 'phone' ? 1 : step === 'code' ? 2 : 3, total: 4 }) }}
  </p>

  <form
    v-if="step === 'phone'"
    class="mt-6 flex flex-col gap-4"
    novalidate
    @submit.prevent="send"
  >
    <p class="text-sm text-slate-500">{{ t('auth.register.intro') }}</p>
    <label class="flex flex-col gap-1 text-sm font-medium">
      {{ t('auth.phone') }}
      <input
        v-model.trim="phone"
        name="phone"
        type="tel"
        autocomplete="tel"
        inputmode="tel"
        required
        class="rounded-lg border border-slate-300 px-3 py-2"
      />
    </label>
    <div v-if="requestError" role="alert" class="text-sm text-red-700">
      {{ t(`auth.register.error.${requestError}`) }}
      <RouterLink
        v-if="requestError === 'phone_taken'"
        :to="{ name: 'login' }"
        class="mt-1 block font-medium text-primary underline"
        data-test="to-login"
        @click="toLogin"
      >
        {{ t('auth.register.toLogin') }}
      </RouterLink>
    </div>
    <button
      type="submit"
      :disabled="busy || !phone"
      class="rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60"
    >
      {{ t('auth.forgot.send') }}
    </button>
  </form>

  <form v-else-if="step === 'code'" class="mt-6 flex flex-col gap-4" novalidate @submit.prevent="verify">
    <p class="text-sm text-slate-500" data-test="sent">
      {{ t('auth.register.sent', { phone: registration.phone, minutes: 5 }) }}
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
        verifyError
          ? t(`auth.forgot.error.${verifyError}`)
          : t(`auth.register.error.${requestError}`)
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

  <form v-else class="mt-6 flex flex-col gap-4" novalidate @submit.prevent="complete">
    <label class="flex flex-col gap-1 text-sm font-medium">
      {{ t('auth.register.name') }}
      <input
        ref="nameInput"
        v-model.trim="name"
        name="name"
        autocomplete="name"
        maxlength="100"
        required
        class="rounded-lg border border-slate-300 px-3 py-2"
      />
    </label>
    <PinInput
      ref="pinInput"
      v-model="pin"
      name="new-pin"
      autocomplete="new-password"
      :label="t('auth.register.pin')"
      @complete="focusRepeat"
    />
    <PinInput
      ref="repeatInput"
      v-model="repeat"
      name="repeat-pin"
      autocomplete="new-password"
      :label="t('auth.setPin.repeat')"
      :invalid="accountError === 'mismatch'"
      @complete="complete"
    />
    <div v-if="accountError" role="alert" class="text-sm text-red-700">
      {{ t(`auth.register.error.${accountError}`) }}
      <RouterLink
        v-if="accountError === 'phone_taken'"
        :to="{ name: 'login' }"
        class="mt-1 block font-medium text-primary underline"
        data-test="to-login"
        @click="toLogin"
      >
        {{ t('auth.register.toLogin') }}
      </RouterLink>
      <button
        v-else-if="accountError === 'grant_expired'"
        type="button"
        class="mt-1 block font-medium text-primary underline"
        data-test="restart"
        @click="restart"
      >
        {{ t('auth.setPin.restart') }}
      </button>
    </div>
    <button
      type="submit"
      :disabled="busy || !name || pin.length !== 4 || repeat.length !== 4"
      class="rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60"
    >
      {{ t('auth.register.createAccount') }}
    </button>
  </form>

  <RouterLink
    :to="{ name: 'login' }"
    class="mt-6 block text-center text-sm text-primary underline-offset-2 hover:underline"
  >
    {{ t('auth.register.haveAccount') }}
  </RouterLink>
</template>
