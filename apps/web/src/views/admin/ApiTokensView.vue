<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { useBrandingStore } from '@/stores/branding'

type Token = NonNullable<
  Awaited<ReturnType<(typeof api.api.admin)['api-tokens']['get']>>['data']
>['items'][number]

/** MCP-2: the signed-in admin's own API tokens for AI assistants (ADR 0009). */
const { t, locale } = useI18n()
const branding = useBrandingStore()
const tokens = ref<Token[] | null>(null)
const loadFailed = ref(false)

const name = ref('')
const days = ref<'' | '30' | '90' | '365'>('90')
const busy = ref(false)
const createError = ref<string | null>(null)
/** The new token, shown once until dismissed. */
const fresh = ref<{ token: string; name: string } | null>(null)
const copied = ref(false)
const revoking = ref<number | null>(null)
const revokeFailed = ref(false)

/** Where an assistant connects: this app's own address. */
const endpoint = `${window.location.origin}/mcp`

async function load() {
  const { data } = await api.api.admin['api-tokens'].get({ query: {} })
  loadFailed.value = !data
  tokens.value = data?.items ?? null
}
void load()

async function create() {
  busy.value = true
  createError.value = null
  try {
    const { data, error } = await api.api.admin['api-tokens'].post({
      name: name.value.trim(),
      ...(days.value ? { expiresInDays: Number(days.value) } : {}),
    })
    if (!data) {
      createError.value = t(error?.status === 422 ? 'apiTokens.nameNeeded' : 'apiTokens.failed')
      return
    }
    fresh.value = { token: data.token, name: data.item.name }
    copied.value = false
    name.value = ''
    tokens.value = [data.item, ...(tokens.value ?? [])]
  } finally {
    busy.value = false
  }
}

async function copy() {
  if (!fresh.value) return
  try {
    await navigator.clipboard.writeText(fresh.value.token)
    copied.value = true
  } catch {
    // No clipboard (an insecure page, or refused): the token stays selectable to copy by hand.
    copied.value = false
  }
}

async function revoke(id: number) {
  busy.value = true
  revokeFailed.value = false
  try {
    const { data } = await api.api.admin['api-tokens'].revoke.post({ id })
    if (!data) {
      revokeFailed.value = true
      return
    }
    tokens.value = (tokens.value ?? []).filter((x) => x.id !== id)
    revoking.value = null
  } finally {
    busy.value = false
  }
}

const date = (iso: string) =>
  new Intl.DateTimeFormat(locale.value === 'id' ? 'id-ID' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: branding.settings.timezone,
  }).format(new Date(iso))
</script>

<template>
  <section class="max-w-2xl">
    <h1 class="text-2xl font-semibold">{{ t('nav.ai') }}</h1>
    <p class="mt-1 text-slate-600">{{ t('apiTokens.intro') }}</p>
    <p class="mt-3 text-sm text-slate-600">
      {{ t('apiTokens.endpoint') }}
      <code data-test="endpoint" class="break-all rounded bg-slate-100 px-1.5 py-0.5 text-slate-800">{{ endpoint }}</code>
    </p>

    <div
      v-if="fresh"
      data-test="fresh"
      class="mt-6 rounded-xl border border-amber-300 bg-amber-50 p-4"
      role="status"
    >
      <p class="font-medium text-amber-900">{{ t('apiTokens.copyNow', { name: fresh.name }) }}</p>
      <input
        data-test="fresh-token"
        readonly
        :value="fresh.token"
        :aria-label="t('apiTokens.token')"
        class="mt-3 w-full rounded-lg border border-amber-300 bg-white px-3 py-2 font-mono text-sm"
        @focus="($event.target as HTMLInputElement).select()"
      />
      <div class="mt-3 flex flex-wrap items-center gap-2">
        <button
          data-test="copy"
          type="button"
          class="rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast"
          @click="copy"
        >
          {{ t('apiTokens.copy') }}
        </button>
        <button
          data-test="done"
          type="button"
          class="rounded-lg border border-slate-300 bg-white px-4 py-2 font-medium"
          @click="fresh = null"
        >
          {{ t('apiTokens.done') }}
        </button>
        <span v-if="copied" data-test="copied" class="text-sm text-emerald-700">{{ t('apiTokens.copied') }}</span>
      </div>
    </div>

    <form class="mt-6 rounded-xl border border-slate-200 bg-white p-4" @submit.prevent="create">
      <h2 class="font-semibold">{{ t('apiTokens.new') }}</h2>
      <div class="mt-3 grid gap-3 sm:grid-cols-[1fr_auto]">
        <label class="block text-sm">
          <span class="font-medium text-slate-700">{{ t('apiTokens.name') }}</span>
          <input
            v-model="name"
            data-test="name"
            required
            maxlength="60"
            :placeholder="t('apiTokens.namePlaceholder')"
            class="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
          />
        </label>
        <label class="block text-sm">
          <span class="font-medium text-slate-700">{{ t('apiTokens.expiry') }}</span>
          <select v-model="days" data-test="days" class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2">
            <option value="30">{{ t('apiTokens.days', { n: 30 }) }}</option>
            <option value="90">{{ t('apiTokens.days', { n: 90 }) }}</option>
            <option value="365">{{ t('apiTokens.days', { n: 365 }) }}</option>
            <option value="">{{ t('apiTokens.never') }}</option>
          </select>
        </label>
      </div>
      <p v-if="createError" role="alert" class="mt-3 text-sm text-red-700">{{ createError }}</p>
      <button
        data-test="create"
        type="submit"
        :disabled="busy || name.trim() === ''"
        class="mt-4 rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast disabled:opacity-60"
      >
        {{ t('apiTokens.create') }}
      </button>
    </form>

    <h2 class="mt-8 font-semibold">{{ t('apiTokens.yours') }}</h2>
    <p v-if="loadFailed" role="alert" class="mt-2 text-sm text-red-700">{{ t('apiTokens.loadFailed') }}</p>
    <div v-else-if="!tokens" class="mt-2 text-slate-500">{{ t('app.loading') }}</div>
    <p v-else-if="tokens.length === 0" data-test="empty" class="mt-2 text-slate-500">{{ t('apiTokens.none') }}</p>
    <ul v-else class="mt-2 space-y-3">
      <li
        v-for="tok in tokens"
        :key="tok.id"
        data-test="token"
        class="rounded-xl border border-slate-200 bg-white px-4 py-3"
      >
        <div class="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
          <div class="min-w-0">
            <p class="break-words font-medium" data-test="token-name">{{ tok.name }}</p>
            <p class="text-sm text-slate-500">
              <code class="font-mono">{{ tok.prefix }}…</code> ·
              {{ t('apiTokens.created', { date: date(tok.createdAt) }) }}
            </p>
            <p class="text-sm" data-test="token-status">
              <span v-if="tok.expired" class="font-medium text-red-700">{{ t('apiTokens.expired') }}</span>
              <span v-else-if="tok.expiresAt" class="text-slate-600">{{ t('apiTokens.expires', { date: date(tok.expiresAt) }) }}</span>
              <span v-else class="text-slate-600">{{ t('apiTokens.noExpiry') }}</span>
              <span class="text-slate-500">
                ·
                {{ tok.lastUsedAt ? t('apiTokens.lastUsed', { date: date(tok.lastUsedAt) }) : t('apiTokens.unused') }}
              </span>
            </p>
          </div>
          <button
            v-if="revoking !== tok.id"
            data-test="revoke"
            type="button"
            class="rounded-lg border border-red-300 px-3 py-1.5 text-sm font-medium text-red-700"
            @click="revoking = tok.id; revokeFailed = false"
          >
            {{ t('apiTokens.revoke') }}
          </button>
        </div>
        <div v-if="revoking === tok.id" class="mt-3 rounded-lg bg-red-50 p-3" data-test="revoke-box">
          <p class="text-sm text-red-800">{{ t('apiTokens.revokeConfirm') }}</p>
          <p v-if="revokeFailed" role="alert" class="mt-1 text-sm text-red-700">{{ t('apiTokens.failed') }}</p>
          <div class="mt-2 flex gap-2">
            <button
              data-test="revoke-yes"
              type="button"
              :disabled="busy"
              class="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-60"
              @click="revoke(tok.id)"
            >
              {{ t('apiTokens.revokeYes') }}
            </button>
            <button
              type="button"
              class="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium"
              @click="revoking = null"
            >
              {{ t('apiTokens.cancel') }}
            </button>
          </div>
        </div>
      </li>
    </ul>
  </section>
</template>
