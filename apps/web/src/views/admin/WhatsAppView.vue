<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'

type Status = NonNullable<Awaited<ReturnType<typeof api.api.admin.whatsapp.get>>['data']>

const { t } = useI18n()
const status = ref<Status | null>(null)
const qr = ref<string | null>(null)
const busy = ref(false)
const confirmingLogout = ref(false)
const actionError = ref<string | null>(null)

/** While pairing or connecting the state changes within seconds; otherwise check now and then. */
const POLL_FAST_MS = 3_000
const POLL_SLOW_MS = 30_000
/** WhatsApp rotates the pairing code about every 20 seconds. */
const QR_REFRESH_MS = 15_000

let pollTimer: ReturnType<typeof setTimeout> | undefined
let qrTimer: ReturnType<typeof setInterval> | undefined
let stopped = false

const state = computed(() => status.value?.state ?? null)

async function loadQr() {
  const { data } = await api.api.admin.whatsapp.qr.get({ query: {} })
  // A 409 means the session moved on (e.g. just paired); the next status poll shows it.
  qr.value = data?.image ?? null
}

function apply(next: Status) {
  status.value = next
  if (next.state === 'scan_qr') {
    if (!qrTimer) {
      void loadQr()
      qrTimer = setInterval(loadQr, QR_REFRESH_MS)
    }
  } else {
    clearInterval(qrTimer)
    qrTimer = undefined
    qr.value = null
  }
}

async function refresh() {
  clearTimeout(pollTimer)
  const { data } = await api.api.admin.whatsapp.get({ query: {} })
  if (data) apply(data)
  if (stopped) return
  const fast = data?.state === 'starting' || data?.state === 'scan_qr'
  pollTimer = setTimeout(refresh, fast ? POLL_FAST_MS : POLL_SLOW_MS)
}

async function act(call: () => Promise<{ data: Status | null; error: unknown }>) {
  busy.value = true
  actionError.value = null
  try {
    const { data, error } = await call()
    if (data) apply(data)
    if (error) actionError.value = t('whatsapp.actionFailed')
  } finally {
    busy.value = false
    confirmingLogout.value = false
    void refresh()
  }
}

const start = () => act(() => api.api.admin.whatsapp.start.post({}))
const logout = () => act(() => api.api.admin.whatsapp.logout.post({}))

onMounted(refresh)
onUnmounted(() => {
  stopped = true
  clearTimeout(pollTimer)
  clearInterval(qrTimer)
})

const badge: Record<Status['state'], string> = {
  working: 'bg-emerald-100 text-emerald-800',
  scan_qr: 'bg-amber-100 text-amber-800',
  starting: 'bg-sky-100 text-sky-800',
  stopped: 'bg-slate-100 text-slate-700',
  failed: 'bg-red-100 text-red-800',
  unreachable: 'bg-red-100 text-red-800',
  not_configured: 'bg-slate-100 text-slate-700',
}
</script>

<template>
  <section class="max-w-xl">
    <h1 class="text-2xl font-semibold">{{ t('nav.whatsapp') }}</h1>
    <p class="mt-1 text-slate-500">{{ t('whatsapp.intro') }}</p>

    <div v-if="!status" class="mt-6 text-slate-500">{{ t('app.loading') }}</div>

    <div v-else class="mt-6 rounded-xl border border-slate-200 bg-white p-5">
      <div class="flex items-center justify-between gap-3">
        <span class="text-sm font-medium text-slate-600">{{ t('whatsapp.status') }}</span>
        <span data-test="state" class="rounded-full px-2.5 py-0.5 text-sm font-medium" :class="badge[status.state]">
          {{ t(`whatsapp.state.${status.state}`) }}
        </span>
      </div>

      <p data-test="hint" class="mt-4 text-sm text-slate-600">{{ t(`whatsapp.hint.${status.state}`) }}</p>

      <dl v-if="status.account" class="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt class="text-slate-500">{{ t('whatsapp.number') }}</dt>
        <dd data-test="phone" class="font-medium">{{ status.account.phone ?? '—' }}</dd>
        <dt class="text-slate-500">{{ t('whatsapp.name') }}</dt>
        <dd class="font-medium">{{ status.account.name || '—' }}</dd>
      </dl>

      <div v-if="state === 'scan_qr'" class="mt-4 flex justify-center">
        <img
          v-if="qr"
          data-test="qr"
          :src="qr"
          :alt="t('whatsapp.qrAlt')"
          class="size-64 rounded-lg border border-slate-200"
        />
        <div v-else class="flex size-64 items-center justify-center text-sm text-slate-500">
          {{ t('app.loading') }}
        </div>
      </div>

      <p v-if="actionError" role="alert" class="mt-4 text-sm text-red-700">{{ actionError }}</p>

      <div class="mt-5 flex flex-wrap gap-2">
        <button
          v-if="state === 'stopped' || state === 'failed'"
          data-test="start"
          type="button"
          :disabled="busy"
          class="rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast disabled:opacity-60"
          @click="start"
        >
          {{ t('whatsapp.start') }}
        </button>

        <button
          v-if="state === 'unreachable'"
          data-test="retry"
          type="button"
          class="rounded-lg border border-slate-300 px-4 py-2 font-medium"
          @click="refresh"
        >
          {{ t('whatsapp.retry') }}
        </button>

        <template v-if="state === 'working'">
          <button
            v-if="!confirmingLogout"
            data-test="logout"
            type="button"
            class="rounded-lg border border-red-300 px-4 py-2 font-medium text-red-700"
            @click="confirmingLogout = true"
          >
            {{ t('whatsapp.logout') }}
          </button>
          <div v-else class="flex w-full flex-col gap-3 rounded-lg bg-red-50 p-3">
            <p class="text-sm text-red-800">{{ t('whatsapp.logoutConfirm') }}</p>
            <div class="flex gap-2">
              <button
                data-test="logout-confirm"
                type="button"
                :disabled="busy"
                class="rounded-lg bg-red-600 px-4 py-2 font-medium text-white disabled:opacity-60"
                @click="logout"
              >
                {{ t('whatsapp.logoutYes') }}
              </button>
              <button
                type="button"
                class="rounded-lg border border-slate-300 px-4 py-2 font-medium"
                @click="confirmingLogout = false"
              >
                {{ t('whatsapp.cancel') }}
              </button>
            </div>
          </div>
        </template>
      </div>
    </div>
  </section>
</template>
