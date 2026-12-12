<script setup lang="ts">
import { ref } from 'vue'
import CodeInput from './CodeInput.vue'

/** The 6-digit WhatsApp code (IDN-4). `one-time-code` lets phones offer the code they received. */
withDefaults(defineProps<{ label: string; invalid?: boolean; disabled?: boolean }>(), {
  invalid: false,
  disabled: false,
})
const model = defineModel<string>({ default: '' })
const emit = defineEmits<{ complete: [value: string] }>()
const inner = ref<InstanceType<typeof CodeInput>>()
defineExpose({ focus: () => inner.value?.focus() })
</script>

<template>
  <CodeInput
    ref="inner"
    v-model="model"
    :length="6"
    name="code"
    :label="label"
    autocomplete="one-time-code"
    :invalid="invalid"
    :disabled="disabled"
    @complete="emit('complete', $event)"
  />
</template>
