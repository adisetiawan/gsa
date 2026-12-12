<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
</script>

<template>
  <h1 class="text-xl font-semibold">{{ t('auth.title') }}</h1>
  <p class="mt-1 text-sm text-slate-500">{{ t('auth.subtitle') }}</p>
  <!-- Phone + PIN form arrives with T10/T13. -->
  <form class="mt-6 flex flex-col gap-4" @submit.prevent>
    <label class="flex flex-col gap-1 text-sm font-medium">
      {{ t('auth.phone') }}
      <input type="tel" autocomplete="tel" inputmode="tel" disabled class="rounded-lg border border-slate-300 px-3 py-2 disabled:bg-slate-50" />
    </label>
    <label class="flex flex-col gap-1 text-sm font-medium">
      {{ t('auth.pin') }}
      <input type="password" inputmode="numeric" maxlength="4" autocomplete="current-password" disabled class="rounded-lg border border-slate-300 px-3 py-2 disabled:bg-slate-50" />
    </label>
    <button type="submit" disabled class="rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-contrast disabled:opacity-60">
      {{ t('auth.submit') }}
    </button>
    <p class="text-center text-sm text-slate-500">{{ t('auth.notYet') }}</p>
  </form>
</template>
