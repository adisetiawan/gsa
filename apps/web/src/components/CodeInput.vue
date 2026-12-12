<script setup lang="ts">
/**
 * A fixed-length digit code drawn as boxes. Underneath it is one real input,
 * so paste, autofill (`one-time-code`), password managers, backspace and
 * screen readers all behave as for a normal field. The boxes are decoration.
 */
import { computed, ref, useId } from 'vue'

const props = withDefaults(
  defineProps<{
    length: number
    /** Show dots instead of digits (PINs). */
    masked?: boolean
    autocomplete: string
    name: string
    label: string
    invalid?: boolean
    disabled?: boolean
  }>(),
  { masked: false, invalid: false, disabled: false },
)
const model = defineModel<string>({ default: '' })
const emit = defineEmits<{ complete: [value: string] }>()

const input = ref<HTMLInputElement>()
const focused = ref(false)
const id = useId()

function onInput(event: Event) {
  const el = event.target as HTMLInputElement
  const digits = el.value.replace(/\D/g, '').slice(0, props.length)
  el.value = digits
  model.value = digits
  if (digits.length === props.length) emit('complete', digits)
}

const boxes = computed(() =>
  Array.from({ length: props.length }, (_, i) => {
    const ch = model.value[i]
    return {
      text: ch === undefined ? '' : props.masked ? '•' : ch,
      // The box the next digit goes into (the last one when full).
      active: focused.value && i === Math.min(model.value.length, props.length - 1),
    }
  }),
)

defineExpose({ focus: () => input.value?.focus() })
</script>

<template>
  <div class="flex flex-col gap-1">
    <label :for="id" class="text-sm font-medium">{{ label }}</label>
    <div class="relative w-fit max-w-full">
      <div class="flex gap-2" aria-hidden="true">
        <span
          v-for="(box, i) in boxes"
          :key="i"
          class="flex h-12 w-11 min-w-0 shrink items-center justify-center rounded-lg border text-xl font-semibold tabular-nums"
          :class="[
            invalid ? 'border-red-600' : box.active ? 'border-primary ring-2 ring-primary/30' : 'border-slate-300',
            disabled ? 'bg-slate-100 text-slate-400' : 'bg-white',
          ]"
          data-test="box"
          >{{ box.text }}</span
        >
      </div>
      <input
        :id="id"
        ref="input"
        :value="model"
        :name="name"
        :type="masked ? 'password' : 'text'"
        inputmode="numeric"
        pattern="[0-9]*"
        :maxlength="length"
        :autocomplete="autocomplete"
        :aria-invalid="invalid || undefined"
        :disabled="disabled"
        required
        class="absolute inset-0 h-full w-full cursor-text opacity-0"
        @input="onInput"
        @focus="focused = true"
        @blur="focused = false"
      />
    </div>
  </div>
</template>
