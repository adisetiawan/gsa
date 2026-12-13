<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { api } from '@/api/client'
import { memberFailure } from '@/components/members/errors'
import MemberForm, { type MemberFormValue } from '@/components/members/MemberForm.vue'
import { useSessionStore } from '@/stores/session'

type Member = NonNullable<Awaited<ReturnType<typeof api.api.members.get>>['data']>['items'][number]

/** A holder adds another Member after registration: a kid, or themself if not yet added. */
const { t } = useI18n()
const router = useRouter()
const session = useSessionStore()
const members = ref<Member[]>([])
const busy = ref(false)
const error = ref<string | null>(null)
const invalidField = ref<string | undefined>()
const selfTaken = computed(() => members.value.some((m) => !m.isKid))

void api.api.members.get({ query: {} }).then(({ data }) => {
  members.value = data?.items ?? []
})

async function add(value: MemberFormValue) {
  busy.value = true
  error.value = null
  invalidField.value = undefined
  try {
    const { data, error: failure } = await api.api.members.post(value)
    if (data) {
      await router.push({ name: 'holder.member', params: { id: data.id } })
      return
    }
    const { key, field } = memberFailure(failure, ['self_exists'])
    error.value = key
    invalidField.value = field
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="max-w-xl">
    <RouterLink :to="{ name: 'home' }" class="text-sm text-primary">← {{ t('nav.home') }}</RouterLink>
    <h1 class="mt-2 text-2xl font-semibold">{{ t('members.home.add') }}</h1>
    <p class="mt-1 text-slate-500">{{ t('auth.register.pendingNote') }}</p>
    <div class="mt-5 rounded-xl border border-slate-200 bg-white p-4">
      <MemberForm
        :self-taken="selfTaken"
        :self-name="session.account?.name ?? ''"
        :busy="busy"
        :invalid-field="invalidField"
        :submit-label="t('auth.register.addMember')"
        @submit="add"
      >
        <template #error>
          <p v-if="error" role="alert" class="text-sm text-red-700">{{ t(`members.error.${error}`) }}</p>
        </template>
      </MemberForm>
    </div>
  </section>
</template>
