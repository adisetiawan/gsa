<script setup lang="ts">
import { computed } from 'vue'

/** A Member's photo, or their initials on a tinted circle. */
const props = withDefaults(
  defineProps<{ name: string; url: string | null; size?: 'sm' | 'lg' }>(),
  {
    size: 'sm',
  },
)
const initials = computed(() =>
  props.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join(''),
)
</script>

<template>
  <span
    class="inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary-soft font-medium text-primary"
    :class="size === 'lg' ? 'size-24 text-2xl' : 'size-11 text-sm'"
    data-test="avatar"
  >
    <img v-if="url" :src="url" alt="" class="size-full object-cover" />
    <span v-else aria-hidden="true">{{ initials }}</span>
  </span>
</template>
