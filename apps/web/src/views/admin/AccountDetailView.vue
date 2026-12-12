<script setup lang="ts">
import { isAdmin, type Role } from '@gsa/shared'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { api } from '@/api/client'
import { errorCode } from '@/api/errors'
import RoleBadges from '@/components/admin/RoleBadges.vue'
import RolePicker from '@/components/admin/RolePicker.vue'
import OtpInput from '@/components/OtpInput.vue'
import { useSessionStore } from '@/stores/session'

type Account = NonNullable<Awaited<ReturnType<typeof api.api.admin.accounts.one.get>>['data']>

/** IDN-6…8: one Account. Admins never see or set a PIN. */
const { t } = useI18n()
const route = useRoute()
const session = useSessionStore()

const account = ref<Account | null>(null)
const missing = ref(false)
const isOwner = computed(() => session.roles.includes('owner'))
/** Staff manage coach and holder Accounts only (the API enforces it too). */
const canEdit = computed(
  () => account.value !== null && (isOwner.value || !isAdmin(account.value.roles)),
)

// Edit
const name = ref('')
const roles = ref<Role[]>([])
const saving = ref(false)
const saveResult = ref<string | null>(null)

// Invite and PIN reset
const notice = ref<string | null>(
  route.query.invite === 'sent'
    ? 'inviteSent'
    : route.query.invite === 'failed'
      ? 'inviteFailed'
      : null,
)
const inviting = ref(false)
const confirmingReset = ref(false)
const handover = ref<{ code: string; hours: number } | null>(null)

// Phone change
const newPhone = ref('')
const phoneCode = ref('')
const phoneStep = ref<'idle' | 'number' | 'code'>('idle')
const phoneBusy = ref(false)
const phoneError = ref<string | null>(null)

function show(next: Account) {
  account.value = next
  name.value = next.name
  roles.value = [...next.roles]
}

async function load() {
  const { data } = await api.api.admin.accounts.one.get({ query: { id: String(route.params.id) } })
  missing.value = !data
  if (data) show(data)
}
watch(() => route.params.id, load, { immediate: true })

const dirty = computed(
  () =>
    account.value !== null &&
    (name.value.trim() !== account.value.name ||
      [...roles.value].sort().join() !== [...account.value.roles].sort().join()),
)

async function save() {
  if (!account.value || saving.value) return
  if (roles.value.length === 0) {
    saveResult.value = 'no_role'
    return
  }
  saving.value = true
  saveResult.value = null
  try {
    const { data, error } = await api.api.admin.accounts.patch({
      id: account.value.id,
      name: name.value.trim(),
      roles: roles.value,
    })
    if (data) {
      show(data)
      saveResult.value = 'saved'
    } else saveResult.value = errorCode(error) === 'last_owner' ? 'last_owner' : 'error'
  } finally {
    saving.value = false
  }
}

async function resendInvite() {
  if (!account.value) return
  inviting.value = true
  try {
    const { data, error } = await api.api.admin.accounts.invite.post({ id: account.value.id })
    notice.value = data?.sent
      ? 'inviteSent'
      : error?.status === 429
        ? 'tooManyCodes'
        : 'inviteFailed'
  } finally {
    inviting.value = false
  }
}

async function resetPin() {
  if (!account.value) return
  inviting.value = true
  handover.value = null
  try {
    const { data } = await api.api.admin.accounts['reset-pin'].post({ id: account.value.id })
    confirmingReset.value = false
    if (!data) {
      notice.value = 'resetFailed'
      return
    }
    notice.value = data.sent ? 'resetSent' : 'resetNotSent'
    if (!data.sent && data.code) {
      handover.value = { code: data.code, hours: Math.round((data.expiresInSeconds ?? 0) / 3600) }
    }
    await load()
  } finally {
    inviting.value = false
  }
}

async function sendPhoneCode() {
  if (!account.value || phoneBusy.value || !newPhone.value.trim()) return
  phoneBusy.value = true
  phoneError.value = null
  try {
    const { data, error } = await api.api.admin.accounts.phone.code.post({
      id: account.value.id,
      phone: newPhone.value.trim(),
    })
    if (data) {
      phoneStep.value = 'code'
      phoneCode.value = ''
      return
    }
    const code = errorCode(error)
    phoneError.value =
      code === 'phone_taken' || code === 'same_phone' || code === 'invalid_phone'
        ? code
        : error?.status === 429
          ? 'too_many_codes'
          : error?.status === 502
            ? 'code_not_sent'
            : 'error'
  } finally {
    phoneBusy.value = false
  }
}

async function changePhone() {
  if (!account.value || phoneBusy.value || phoneCode.value.length !== 6) return
  phoneBusy.value = true
  phoneError.value = null
  try {
    const { data, error } = await api.api.admin.accounts.phone.post({
      id: account.value.id,
      phone: newPhone.value.trim(),
      code: phoneCode.value,
    })
    if (data) {
      show(data)
      phoneStep.value = 'idle'
      newPhone.value = ''
      notice.value = 'phoneChanged'
      return
    }
    const code = errorCode(error)
    phoneError.value = code === 'invalid_code' || code === 'code_expired' ? code : 'error'
    phoneCode.value = ''
  } finally {
    phoneBusy.value = false
  }
}
</script>

<template>
  <section class="max-w-xl">
    <RouterLink :to="{ name: 'admin.accounts' }" class="text-sm text-primary">
      ← {{ t('nav.accounts') }}
    </RouterLink>

    <p v-if="missing" class="mt-6 text-slate-500" data-test="missing">{{ t('accounts.missing') }}</p>
    <div v-else-if="!account" class="mt-6 text-slate-500">{{ t('app.loading') }}</div>

    <template v-else>
      <h1 class="mt-2 text-2xl font-semibold">{{ account.name }}</h1>
      <p class="text-slate-500 tabular-nums" data-test="phone">{{ account.phone }}</p>
      <div class="mt-2">
        <RoleBadges :roles="account.roles" :has-pin="account.hasPin" :locked="account.locked" />
      </div>

      <p
        v-if="notice"
        role="status"
        data-test="notice"
        class="mt-4 rounded-lg px-3 py-2 text-sm"
        :class="
          ['inviteFailed', 'resetNotSent', 'resetFailed', 'tooManyCodes'].includes(notice)
            ? 'bg-amber-50 text-amber-900'
            : 'bg-emerald-50 text-emerald-900'
        "
      >
        {{ t(`accounts.notice.${notice}`) }}
      </p>

      <div
        v-if="handover"
        data-test="handover"
        class="mt-4 rounded-xl border-2 border-amber-300 bg-amber-50 p-4"
      >
        <p class="text-sm text-amber-900">{{ t('accounts.handover', { hours: handover.hours }) }}</p>
        <p class="mt-2 text-center text-3xl font-semibold tracking-[0.3em] tabular-nums">
          {{ handover.code }}
        </p>
      </div>

      <p v-if="!canEdit" class="mt-4 text-sm text-slate-600" data-test="owner-only">
        {{ t('accounts.ownerOnly') }}
      </p>

      <!-- Details -->
      <form
        v-if="canEdit"
        class="mt-6 flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-5"
        novalidate
        @submit.prevent="save"
      >
        <h2 class="font-semibold">{{ t('accounts.details') }}</h2>
        <label class="flex flex-col gap-1 text-sm font-medium">
          {{ t('accounts.name') }}
          <input
            v-model="name"
            name="name"
            required
            maxlength="100"
            class="rounded-lg border border-slate-300 px-3 py-2"
          />
        </label>
        <RolePicker v-model="roles" />
        <p
          v-if="saveResult"
          :role="saveResult === 'saved' ? 'status' : 'alert'"
          class="text-sm"
          :class="saveResult === 'saved' ? 'text-emerald-700' : 'text-red-700'"
        >
          {{ t(`accounts.save.${saveResult}`) }}
        </p>
        <button
          type="submit"
          data-test="save"
          :disabled="saving || !dirty || !name.trim()"
          class="self-start rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast disabled:opacity-60"
        >
          {{ t('accounts.saveButton') }}
        </button>
      </form>

      <!-- Sign-in -->
      <div
        v-if="canEdit"
        class="mt-4 flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-5"
      >
        <h2 class="font-semibold">{{ t('accounts.signIn') }}</h2>
        <p class="text-sm text-slate-600">
          {{ account.hasPin ? t('accounts.hasPinHint') : t('accounts.noPinHint') }}
        </p>
        <div class="flex flex-wrap gap-2">
          <button
            v-if="!account.hasPin"
            type="button"
            data-test="resend"
            :disabled="inviting"
            class="rounded-lg border border-slate-300 px-4 py-2 font-medium disabled:opacity-60"
            @click="resendInvite"
          >
            {{ t('accounts.resendInvite') }}
          </button>
          <button
            v-if="isOwner && !confirmingReset"
            type="button"
            data-test="reset"
            class="rounded-lg border border-red-300 px-4 py-2 font-medium text-red-700"
            @click="confirmingReset = true"
          >
            {{ t('accounts.resetPin') }}
          </button>
        </div>
        <div v-if="confirmingReset" class="flex flex-col gap-3 rounded-lg bg-red-50 p-3">
          <p class="text-sm text-red-800">{{ t('accounts.resetConfirm', { name: account.name }) }}</p>
          <div class="flex gap-2">
            <button
              type="button"
              data-test="reset-confirm"
              :disabled="inviting"
              class="rounded-lg bg-red-600 px-4 py-2 font-medium text-white disabled:opacity-60"
              @click="resetPin"
            >
              {{ t('accounts.resetYes') }}
            </button>
            <button
              type="button"
              class="rounded-lg border border-slate-300 px-4 py-2 font-medium"
              @click="confirmingReset = false"
            >
              {{ t('whatsapp.cancel') }}
            </button>
          </div>
        </div>
      </div>

      <!-- Phone number (IDN-8) -->
      <div
        v-if="canEdit"
        class="mt-4 flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-5"
      >
        <h2 class="font-semibold">{{ t('accounts.phoneTitle') }}</h2>
        <p class="text-sm text-slate-600">{{ t('accounts.phoneHint') }}</p>
        <button
          v-if="phoneStep === 'idle'"
          type="button"
          data-test="change-phone"
          class="self-start rounded-lg border border-slate-300 px-4 py-2 font-medium"
          @click="phoneStep = 'number'"
        >
          {{ t('accounts.changePhone') }}
        </button>
        <form
          v-if="phoneStep === 'number'"
          class="flex flex-col gap-3"
          novalidate
          @submit.prevent="sendPhoneCode"
        >
          <label class="flex flex-col gap-1 text-sm font-medium">
            {{ t('accounts.newPhone') }}
            <input
              v-model="newPhone"
              name="new-phone"
              type="tel"
              inputmode="tel"
              autocomplete="off"
              class="rounded-lg border border-slate-300 px-3 py-2"
            />
          </label>
          <button
            type="submit"
            :disabled="phoneBusy || !newPhone.trim()"
            class="self-start rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast disabled:opacity-60"
          >
            {{ t('auth.forgot.send') }}
          </button>
        </form>
        <form
          v-if="phoneStep === 'code'"
          class="flex flex-col gap-3"
          novalidate
          @submit.prevent="changePhone"
        >
          <p class="text-sm text-slate-600">{{ t('accounts.phoneCodeSent', { phone: newPhone }) }}</p>
          <OtpInput
            v-model="phoneCode"
            :label="t('auth.forgot.code')"
            :invalid="phoneError === 'invalid_code'"
            @complete="changePhone"
          />
          <button
            type="submit"
            :disabled="phoneBusy || phoneCode.length !== 6"
            class="self-start rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast disabled:opacity-60"
          >
            {{ t('accounts.changePhone') }}
          </button>
        </form>
        <p v-if="phoneError" role="alert" class="text-sm text-red-700">
          {{ t(`accounts.phoneError.${phoneError}`) }}
        </p>
        <button
          v-if="phoneStep !== 'idle'"
          type="button"
          class="self-start text-sm text-primary"
          @click="((phoneStep = 'idle'), (phoneError = null))"
        >
          {{ t('whatsapp.cancel') }}
        </button>
      </div>
    </template>
  </section>
</template>
