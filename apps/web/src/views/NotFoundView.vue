<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
</script>

<template>
  <main class="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
    <h1 class="text-2xl font-semibold">{{ t('notFound.title') }}</h1>
    <RouterLink to="/" class="text-primary underline">{{ t('notFound.back') }}</RouterLink>
  </main>
</template>
