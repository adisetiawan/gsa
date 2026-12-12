<script setup lang="ts">
import ClubMark from '@/components/ClubMark.vue'
import LocaleSwitcher from '@/components/LocaleSwitcher.vue'
</script>

<template>
  <div class="flex min-h-dvh flex-col items-center justify-center px-4 py-10">
    <div class="w-full max-w-sm">
      <div class="mb-6 flex items-center justify-between">
        <ClubMark />
        <LocaleSwitcher />
      </div>
      <main class="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <RouterView />
      </main>
    </div>
  </div>
</template>
