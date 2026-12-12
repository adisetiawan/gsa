<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import ClubMark from '@/components/ClubMark.vue'
import LocaleSwitcher from '@/components/LocaleSwitcher.vue'
import NavIcon from '@/components/NavIcon.vue'
import { type NavItem, visibleNav } from '@/layouts/nav'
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

/** An item is current on its own page and on pages under it (`admin.accounts.detail`). */
const isActive = (item: NavItem) =>
  typeof route.name === 'string' &&
  (route.name === item.name || route.name.startsWith(`${item.name}.`))

/**
 * The phone bar fits 5 slots. A longer nav (the admin area) shows its first 4
 * and a "More" button that opens a sheet with the rest.
 */
const BAR_SLOTS = 5
const bar = computed(() =>
  nav.value.length <= BAR_SLOTS ? nav.value : nav.value.slice(0, BAR_SLOTS - 1),
)
const overflow = computed(() => nav.value.slice(bar.value.length))
const overflowActive = computed(() => overflow.value.some(isActive))

const moreOpen = ref(false)
const moreButton = ref<HTMLButtonElement>()
const sheet = ref<HTMLElement>()

async function openMore() {
  moreOpen.value = true
  await nextTick()
  sheet.value?.querySelector('a')?.focus()
}
function closeMore(returnFocus = false) {
  if (!moreOpen.value) return
  moreOpen.value = false
  if (returnFocus) moreButton.value?.focus()
}
// Leaving the page (a link in the sheet, or any navigation) closes it.
watch(
  () => route.fullPath,
  () => closeMore(),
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
          class="flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-slate-100"
          :class="isActive(item) ? 'bg-primary-soft font-medium text-primary hover:bg-primary-soft' : 'text-slate-600'"
          :aria-current="isActive(item) ? 'page' : undefined"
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
      :aria-label="t('nav.label')"
      class="fixed inset-x-0 bottom-0 z-20 grid border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden"
      :style="{ gridTemplateColumns: `repeat(${bar.length + (overflow.length ? 1 : 0)}, minmax(0, 1fr))` }"
      @keydown.esc="closeMore(true)"
    >
      <RouterLink
        v-for="item in bar"
        :key="item.name"
        :to="{ name: item.name }"
        class="flex min-w-0 flex-col items-center gap-0.5 px-0.5 py-2 text-[11px]"
        :class="isActive(item) ? 'font-medium text-primary' : 'text-slate-500'"
        :aria-current="isActive(item) ? 'page' : undefined"
      >
        <NavIcon :path="item.icon" />
        <span class="max-w-full truncate">{{ t(item.label) }}</span>
      </RouterLink>
      <button
        v-if="overflow.length"
        ref="moreButton"
        type="button"
        data-test="more"
        aria-controls="more-sheet"
        :aria-expanded="moreOpen"
        class="flex min-w-0 flex-col items-center gap-0.5 px-0.5 py-2 text-[11px]"
        :class="overflowActive || moreOpen ? 'font-medium text-primary' : 'text-slate-500'"
        @click="moreOpen ? closeMore() : openMore()"
      >
        <NavIcon path="M5 12h.01M12 12h.01M19 12h.01" />
        <span class="max-w-full truncate">{{ t('nav.more') }}</span>
      </button>

      <div
        v-if="moreOpen"
        id="more-sheet"
        ref="sheet"
        data-test="more-sheet"
        class="absolute inset-x-0 bottom-full rounded-t-2xl border-t border-slate-200 bg-white p-2 shadow-lg"
      >
        <RouterLink
          v-for="item in overflow"
          :key="item.name"
          :to="{ name: item.name }"
          class="flex items-center gap-3 rounded-lg px-3 py-3"
          :class="isActive(item) ? 'bg-primary-soft font-medium text-primary' : 'text-slate-700'"
          :aria-current="isActive(item) ? 'page' : undefined"
        >
          <NavIcon :path="item.icon" />
          {{ t(item.label) }}
        </RouterLink>
      </div>
    </nav>
    <!-- Tapping outside the sheet closes it. -->
    <div
      v-if="moreOpen"
      data-test="more-backdrop"
      class="fixed inset-0 z-10 bg-slate-900/20 md:hidden"
      aria-hidden="true"
      @click="closeMore()"
    />
  </div>
</template>
