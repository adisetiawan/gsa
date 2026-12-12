<script setup lang="ts">
import type { Role } from '@gsa/shared'
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { api } from '@/api/client'
import { errorCode } from '@/api/errors'
import RolePicker from '@/components/admin/RolePicker.vue'

/** IDN-6: a new Account gets a WhatsApp invite to set its own PIN. */
const { t } = useI18n()
const router = useRouter()

const name = ref('')
const phone = ref('')
const roles = ref<Role[]>([])
const busy = ref(false)
const error = ref<string | null>(null)

async function submit() {
  if (busy.value) return
  if (roles.value.length === 0) {
    error.value = 'no_role'
    return
  }
  busy.value = true
  error.value = null
  try {
    const { data, error: failure } = await api.api.admin.accounts.post({
      name: name.value.trim(),
      phone: phone.value.trim(),
      roles: roles.value,
    })
    if (data) {
      await router.replace({
        name: 'admin.accounts.detail',
        params: { id: data.account.id },
        query: { invite: data.invite.sent ? 'sent' : 'failed' },
      })
      return
    }
    const code = errorCode(failure)
    error.value =
      code === 'phone_taken' || code === 'invalid_phone' || failure?.status === 403
        ? (code ?? 'forbidden')
        : 'error'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="max-w-xl">
    <RouterLink :to="{ name: 'admin.accounts' }" class="text-sm text-primary">
      ← {{ t('nav.accounts') }}
    </RouterLink>
    <h1 class="mt-2 text-2xl font-semibold">{{ t('accounts.new') }}</h1>
    <p class="mt-1 text-slate-500">{{ t('accounts.newIntro') }}</p>

    <form
      class="mt-6 flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-5"
      novalidate
      @submit.prevent="submit"
    >
      <label class="flex flex-col gap-1 text-sm font-medium">
        {{ t('accounts.name') }}
        <input
          v-model="name"
          name="name"
          required
          maxlength="100"
          autocomplete="off"
          class="rounded-lg border border-slate-300 px-3 py-2"
        />
      </label>
      <label class="flex flex-col gap-1 text-sm font-medium">
        {{ t('auth.phone') }}
        <input
          v-model="phone"
          name="phone"
          type="tel"
          inputmode="tel"
          autocomplete="off"
          required
          class="rounded-lg border border-slate-300 px-3 py-2"
        />
      </label>
      <RolePicker v-model="roles" />
      <p v-if="error" role="alert" class="text-sm text-red-700">{{ t(`accounts.error.${error}`) }}</p>
      <button
        type="submit"
        :disabled="busy || !name.trim() || !phone.trim()"
        class="rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60"
      >
        {{ t('accounts.create') }}
      </button>
    </form>
  </section>
</template>
