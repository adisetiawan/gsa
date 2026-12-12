<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import ClubMark from '@/components/ClubMark.vue'
import LocaleSwitcher from '@/components/LocaleSwitcher.vue'
import NavIcon from '@/components/NavIcon.vue'
import { visibleNav } from '@/layouts/nav'
import { useSessionStore } from '@/stores/session'

const { t } = useI18n()
const route = useRoute()
const session = useSessionStore()
const router = useRouter()

async function logout() {
  await session.logout()
  await router.replace({ name: 'login' })
}
// The area's nav comes from the matched parent route (holder, coach or admin),
// minus pages the Account's roles cannot open (e.g. owner-only ones for staff).
const nav = computed(() =>
  visibleNav(route.matched.find((r) => r.meta.nav)?.meta.nav ?? [], session.roles),
)
</script>

<template>
  <div class="min-h-dvh md:flex">
    <!-- Desktop: sidebar -->
    <aside class="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-slate-200 bg-white p-4 md:flex">
      <ClubMark class="mb-6 px-2" />
      <nav class="flex flex-1 flex-col gap-1">
        <RouterLink
          v-for="item in nav"
          :key="item.name"
          :to="{ name: item.name }"
          class="flex items-center gap-3 rounded-lg px-3 py-2 text-slate-600 hover:bg-slate-100"
          exact-active-class="!bg-primary-soft !text-primary font-medium"
        >
          <NavIcon :path="item.icon" />
          {{ t(item.label) }}
        </RouterLink>
      </nav>
      <div class="flex items-center justify-between gap-2">
        <LocaleSwitcher />
        <button data-test="logout" type="button" class="rounded-lg px-2 py-1 text-sm text-slate-600 hover:bg-slate-100" @click="logout">
          {{ t('auth.logout') }}
        </button>
      </div>
    </aside>

    <!-- Mobile: top bar -->
    <header class="sticky top-0 z-10 flex items-center justify-between border-b border-slate-200 bg-white/90 px-4 py-3 backdrop-blur md:hidden">
      <ClubMark />
      <div class="flex items-center gap-2">
        <LocaleSwitcher />
        <button type="button" class="rounded-lg px-2 py-1 text-sm text-slate-600" @click="logout">
          {{ t('auth.logout') }}
        </button>
      </div>
    </header>

    <main class="flex-1 px-4 pt-6 pb-24 md:px-8 md:pb-8">
      <RouterView />
    </main>

    <!-- Mobile: bottom nav -->
    <nav
      class="fixed inset-x-0 bottom-0 z-10 grid border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden"
      :style="{ gridTemplateColumns: `repeat(${nav.length}, minmax(0, 1fr))` }"
    >
      <RouterLink
        v-for="item in nav"
        :key="item.name"
        :to="{ name: item.name }"
        class="flex min-w-0 flex-col items-center gap-0.5 px-0.5 py-2 text-[11px] text-slate-500"
        exact-active-class="!text-primary font-medium"
      >
        <NavIcon :path="item.icon" />
        <span class="max-w-full truncate">{{ t(item.label) }}</span>
      </RouterLink>
    </nav>
  </div>
</template>
