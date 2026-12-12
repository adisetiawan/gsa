<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'

const { t } = useI18n()
const route = useRoute()
</script>

<template>
  <section>
    <h1 class="text-2xl font-semibold">{{ route.meta.title ? t(route.meta.title) : '' }}</h1>
    <p class="mt-2 text-slate-500">{{ t('app.comingSoon') }}</p>
  </section>
</template>
