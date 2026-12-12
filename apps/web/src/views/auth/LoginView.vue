<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import PinInput from '@/components/PinInput.vue'
import { homeFor, safeRedirect } from '@/router'
import { usePinResetStore } from '@/stores/pinReset'
import { type LoginResult, useSessionStore } from '@/stores/session'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const session = useSessionStore()
const reset = usePinResetStore()

const phone = ref(reset.phone)
const pin = ref('')
const pinInput = ref<InstanceType<typeof PinInput>>()
const busy = ref(false)
const result = ref<Exclude<LoginResult, 'ok'> | null>(null)

async function submit() {
  if (busy.value || !phone.value || pin.value.length !== 4) return
  busy.value = true
  result.value = null
  try {
    const outcome = await session.login(phone.value, pin.value)
    if (outcome !== 'ok') {
      result.value = outcome
      pin.value = ''
      await nextTick()
      pinInput.value?.focus()
      return
    }
    await router.replace(safeRedirect(route.query.redirect) ?? homeFor(session.roles))
  } finally {
    busy.value = false
  }
}

/** Carry the number over (to forgot-PIN or registration), so the user does not type it twice. */
function forgot() {
  reset.phone = phone.value
}
</script>

<template>
  <h1 class="text-xl font-semibold">{{ t('auth.title') }}</h1>
  <p class="mt-1 text-sm text-slate-500">{{ t('auth.subtitle') }}</p>
  <form class="mt-6 flex flex-col gap-4" novalidate @submit.prevent="submit">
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
    <PinInput
      ref="pinInput"
      v-model="pin"
      :label="t('auth.pin')"
      :invalid="result === 'invalid'"
      @complete="submit"
    />
    <p v-if="result" role="alert" class="text-sm text-red-700">{{ t(`auth.error.${result}`) }}</p>
    <button
      type="submit"
      :disabled="busy || !phone || pin.length !== 4"
      class="rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60"
    >
      {{ t('auth.submit') }}
    </button>
    <RouterLink
      :to="{ name: 'forgot-pin' }"
      class="self-center text-sm text-primary underline-offset-2 hover:underline"
      data-test="forgot"
      @click="forgot"
    >
      {{ t('auth.forgotLink') }}
    </RouterLink>
  </form>
  <p class="mt-6 border-t border-slate-200 pt-4 text-center text-sm text-slate-600">
    {{ t('auth.register.noAccount') }}
    <RouterLink
      :to="{ name: 'register' }"
      class="font-medium text-primary underline-offset-2 hover:underline"
      data-test="register"
      @click="forgot"
    >
      {{ t('auth.register.link') }}
    </RouterLink>
  </p>
</template>
