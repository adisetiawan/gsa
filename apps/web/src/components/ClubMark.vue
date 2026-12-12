<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { useBrandingStore } from '@/stores/branding'
import { PLACEHOLDER_ICON } from '@/theme'

const { settings } = storeToRefs(useBrandingStore())
</script>

<template>
  <div class="flex min-w-0 items-center gap-2.5">
    <img :src="settings.logo ?? PLACEHOLDER_ICON" alt="" class="size-9 shrink-0 rounded-lg object-cover" />
    <span class="truncate font-semibold">{{ settings.clubName }}</span>
  </div>
</template>
