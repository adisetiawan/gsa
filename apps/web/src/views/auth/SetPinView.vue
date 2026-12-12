<script setup lang="ts">
import { nextTick, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import PinInput from '@/components/PinInput.vue'
import { homeFor } from '@/router'
import { type ResetResult, usePinResetStore } from '@/stores/pinReset'
import { useSessionStore } from '@/stores/session'

const { t } = useI18n()
const router = useRouter()
const reset = usePinResetStore()
const session = useSessionStore()

const pin = ref('')
const repeat = ref('')
const pinInput = ref<InstanceType<typeof PinInput>>()
const repeatInput = ref<InstanceType<typeof PinInput>>()
const busy = ref(false)
const error = ref<Exclude<ResetResult, 'ok'> | 'mismatch' | null>(null)
/** Without a verified code (a reload, or opened directly) there is nothing to spend. */
const expired = ref(!reset.grant)

onMounted(() => pinInput.value?.focus())

async function focusRepeat() {
  await nextTick()
  repeatInput.value?.focus()
}

async function submit() {
  if (busy.value || pin.value.length !== 4 || repeat.value.length !== 4) return
  if (pin.value !== repeat.value) {
    error.value = 'mismatch'
    repeat.value = ''
    await focusRepeat()
    return
  }
  busy.value = true
  error.value = null
  try {
    const outcome = await reset.reset(pin.value)
    if (outcome === 'ok') {
      await router.replace(homeFor(session.roles))
      return
    }
    if (outcome === 'grant_expired') expired.value = true
    else error.value = outcome
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <h1 class="text-xl font-semibold">{{ t('auth.setPin.title') }}</h1>

  <div v-if="expired" class="mt-6 flex flex-col gap-4">
    <p role="alert" class="text-sm text-red-700">{{ t('auth.setPin.expired') }}</p>
    <RouterLink
      :to="{ name: 'forgot-pin' }"
      class="rounded-lg bg-primary px-4 py-2.5 text-center font-medium text-primary-contrast"
      data-test="restart"
    >
      {{ t('auth.setPin.restart') }}
    </RouterLink>
  </div>

  <form v-else class="mt-6 flex flex-col gap-4" novalidate @submit.prevent="submit">
    <p class="text-sm text-slate-500">{{ t('auth.setPin.intro') }}</p>
    <PinInput
      ref="pinInput"
      v-model="pin"
      name="new-pin"
      autocomplete="new-password"
      :label="t('auth.setPin.pin')"
      @complete="focusRepeat"
    />
    <PinInput
      ref="repeatInput"
      v-model="repeat"
      name="repeat-pin"
      autocomplete="new-password"
      :label="t('auth.setPin.repeat')"
      :invalid="error === 'mismatch'"
      @complete="submit"
    />
    <p v-if="error" role="alert" class="text-sm text-red-700">
      {{ t(`auth.setPin.error.${error}`) }}
    </p>
    <button
      type="submit"
      :disabled="busy || pin.length !== 4 || repeat.length !== 4"
      class="rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60"
    >
      {{ t('auth.setPin.submit') }}
    </button>
  </form>
</template>
