<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { errorCode } from '@/api/errors'
import MemberAvatar from './MemberAvatar.vue'

/** MEM-6: shows a Member's photo and uploads a new one (holders and admins share the route). */
const props = defineProps<{ memberId: string; name: string; url: string | null }>()
const emit = defineEmits<{ changed: [url: string] }>()

const MAX_BYTES = 5 * 1024 * 1024
const TYPES = ['image/jpeg', 'image/png', 'image/webp']
const { t } = useI18n()
const input = ref<HTMLInputElement>()
const busy = ref(false)
const error = ref<string | null>(null)

async function pick(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  target.value = '' // the same file can be picked again after an error
  if (!file) return
  error.value = null
  // Checked here to spare a 5 MB upload; the server checks the bytes again.
  if (!TYPES.includes(file.type)) {
    error.value = 'unsupported_image'
    return
  }
  if (file.size > MAX_BYTES) {
    error.value = 'file_too_large'
    return
  }
  busy.value = true
  try {
    const { data, error: failure } = await api.api.members.avatar.post({ id: props.memberId, file })
    if (data) emit('changed', data.avatarUrl)
    else {
      const code = errorCode(failure)
      error.value = code === 'unsupported_image' || code === 'file_too_large' ? code : 'error'
    }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="flex items-center gap-4">
    <MemberAvatar :name="name" :url="url" size="lg" />
    <div class="flex flex-col items-start gap-1">
      <button
        type="button"
        data-test="pick-avatar"
        :disabled="busy"
        class="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium disabled:opacity-60"
        @click="input?.click()"
      >
        {{ busy ? t('members.avatar.uploading') : url ? t('members.avatar.change') : t('members.avatar.add') }}
      </button>
      <input
        ref="input"
        type="file"
        name="avatar"
        accept="image/jpeg,image/png,image/webp"
        class="sr-only"
        tabindex="-1"
        aria-hidden="true"
        @change="pick"
      />
      <p class="text-xs text-slate-500">{{ t('members.avatar.hint') }}</p>
      <p v-if="error" role="alert" class="text-sm text-red-700">{{ t(`members.avatar.error.${error}`) }}</p>
    </div>
  </div>
</template>
