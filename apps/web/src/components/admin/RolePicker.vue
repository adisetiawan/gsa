<script setup lang="ts">
import { ROLES, type Role } from '@gsa/shared'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useSessionStore } from '@/stores/session'

/** Role checkboxes. Staff only see coach and holder (IDN-7, staff manage those only). */
const model = defineModel<Role[]>({ required: true })
defineProps<{ disabled?: boolean }>()
const { t } = useI18n()
const session = useSessionStore()

const options = computed(() =>
  session.roles.includes('owner') ? ROLES : ROLES.filter((r) => r === 'coach' || r === 'holder'),
)

function toggle(role: Role, on: boolean) {
  model.value = on
    ? ROLES.filter((r) => r === role || model.value.includes(r))
    : model.value.filter((r) => r !== role)
}
</script>

<template>
  <fieldset class="flex flex-col gap-2" :disabled="disabled">
    <legend class="mb-1 text-sm font-medium">{{ t('accounts.roles') }}</legend>
    <label v-for="role in options" :key="role" class="flex items-start gap-2 text-sm">
      <input
        type="checkbox"
        :name="`role-${role}`"
        :checked="model.includes(role)"
        class="mt-0.5 size-4 accent-[var(--color-primary)]"
        @change="toggle(role, ($event.target as HTMLInputElement).checked)"
      />
      <span>
        <span class="font-medium">{{ t(`roles.${role}`) }}</span>
        <span class="block text-slate-500">{{ t(`accounts.roleHint.${role}`) }}</span>
      </span>
    </label>
  </fieldset>
</template>
