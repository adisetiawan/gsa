<script setup lang="ts">
import { ROLES, type Role } from '@gsa/shared'
import { onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import RoleBadges from '@/components/admin/RoleBadges.vue'

type Account = NonNullable<
  Awaited<ReturnType<typeof api.api.admin.accounts.get>>['data']
>['items'][number]

/** IDN-6…8: everyone who can sign in. */
const { t } = useI18n()
const q = ref('')
const role = ref<Role | ''>('')
const items = ref<Account[] | null>(null)
const failed = ref(false)

let seq = 0
async function load() {
  const mine = ++seq
  const { data, error } = await api.api.admin.accounts.get({
    query: {
      ...(q.value.trim() ? { q: q.value.trim() } : {}),
      ...(role.value ? { role: role.value } : {}),
    },
  })
  if (mine !== seq) return // a newer search answered first
  failed.value = Boolean(error)
  items.value = data?.items ?? []
}

let timer: ReturnType<typeof setTimeout> | undefined
watch(q, () => {
  clearTimeout(timer)
  timer = setTimeout(load, 250)
})
watch(role, load)
onUnmounted(() => clearTimeout(timer))
void load()
</script>

<template>
  <section class="max-w-3xl">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h1 class="text-2xl font-semibold">{{ t('nav.accounts') }}</h1>
      <RouterLink
        :to="{ name: 'admin.accounts.new' }"
        data-test="new"
        class="rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast"
      >
        {{ t('accounts.new') }}
      </RouterLink>
    </div>
    <p class="mt-1 text-slate-500">{{ t('accounts.intro') }}</p>

    <div class="mt-5 flex flex-col gap-2 sm:flex-row">
      <label class="flex-1">
        <span class="sr-only">{{ t('accounts.search') }}</span>
        <input
          v-model="q"
          name="q"
          type="search"
          :placeholder="t('accounts.search')"
          class="w-full rounded-lg border border-slate-300 px-3 py-2"
        />
      </label>
      <label>
        <span class="sr-only">{{ t('accounts.roleFilter') }}</span>
        <select v-model="role" name="role" class="w-full rounded-lg border border-slate-300 px-3 py-2">
          <option value="">{{ t('accounts.allRoles') }}</option>
          <option v-for="r in ROLES" :key="r" :value="r">{{ t(`roles.${r}`) }}</option>
        </select>
      </label>
    </div>

    <p v-if="failed" role="alert" class="mt-4 text-sm text-red-700">{{ t('accounts.loadFailed') }}</p>
    <div v-else-if="!items" class="mt-6 text-slate-500">{{ t('app.loading') }}</div>
    <p v-else-if="items.length === 0" class="mt-6 text-slate-500" data-test="empty">
      {{ t('accounts.empty') }}
    </p>
    <ul v-else class="mt-4 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
      <li v-for="a in items" :key="a.id">
        <RouterLink
          :to="{ name: 'admin.accounts.detail', params: { id: a.id } }"
          class="flex flex-col gap-1 px-4 py-3 hover:bg-slate-50 sm:flex-row sm:items-center sm:justify-between"
          data-test="account"
        >
          <span>
            <span class="font-medium">{{ a.name }}</span>
            <span class="block text-sm text-slate-500 tabular-nums">{{ a.phone }}</span>
          </span>
          <RoleBadges :roles="a.roles" :has-pin="a.hasPin" :locked="a.locked" />
        </RouterLink>
      </li>
    </ul>
  </section>
</template>
