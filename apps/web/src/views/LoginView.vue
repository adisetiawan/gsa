<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { homeFor, safeRedirect } from '@/router'
import { type LoginResult, useSessionStore } from '@/stores/session'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const session = useSessionStore()

const phone = ref('')
const pin = ref('')
const busy = ref(false)
const result = ref<Exclude<LoginResult, 'ok'> | null>(null)

// Plain inputs for now; T12 brings the 4-box PIN input and forgot-PIN.
async function submit() {
  busy.value = true
  result.value = null
  try {
    const outcome = await session.login(phone.value, pin.value)
    if (outcome !== 'ok') {
      result.value = outcome
      pin.value = ''
      return
    }
    await router.replace(safeRedirect(route.query.redirect) ?? homeFor(session.roles))
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <h1 class="text-xl font-semibold">{{ t('auth.title') }}</h1>
  <p class="mt-1 text-sm text-slate-500">{{ t('auth.subtitle') }}</p>
  <form class="mt-6 flex flex-col gap-4" @submit.prevent="submit">
    <label class="flex flex-col gap-1 text-sm font-medium">
      {{ t('auth.phone') }}
      <input
        v-model="phone"
        name="phone"
        type="tel"
        autocomplete="tel"
        inputmode="tel"
        required
        class="rounded-lg border border-slate-300 px-3 py-2"
      />
    </label>
    <label class="flex flex-col gap-1 text-sm font-medium">
      {{ t('auth.pin') }}
      <input
        v-model="pin"
        name="pin"
        type="password"
        inputmode="numeric"
        pattern="[0-9]{4}"
        maxlength="4"
        autocomplete="current-password"
        required
        class="rounded-lg border border-slate-300 px-3 py-2"
      />
    </label>
    <p v-if="result" role="alert" class="text-sm text-red-700">{{ t(`auth.error.${result}`) }}</p>
    <button
      type="submit"
      :disabled="busy"
      class="rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60"
    >
      {{ t('auth.submit') }}
    </button>
  </form>
</template>
