<script setup lang="ts">
import { ref } from 'vue'
import CodeInput from './CodeInput.vue'

/** A 4-digit PIN (IDN-2), masked. `new-password` on set-PIN screens so managers offer to save it. */
withDefaults(
  defineProps<{
    label: string
    name?: string
    autocomplete?: 'current-password' | 'new-password'
    invalid?: boolean
    disabled?: boolean
  }>(),
  { name: 'pin', autocomplete: 'current-password', invalid: false, disabled: false },
)
const model = defineModel<string>({ default: '' })
const emit = defineEmits<{ complete: [value: string] }>()
const inner = ref<InstanceType<typeof CodeInput>>()
defineExpose({ focus: () => inner.value?.focus() })
</script>

<template>
  <CodeInput
    ref="inner"
    v-model="model"
    :length="4"
    masked
    :name="name"
    :label="label"
    :autocomplete="autocomplete"
    :invalid="invalid"
    :disabled="disabled"
    @complete="emit('complete', $event)"
  />
</template>
