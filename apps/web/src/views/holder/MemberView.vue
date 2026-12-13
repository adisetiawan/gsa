<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { api } from '@/api/client'
import AvatarPicker from '@/components/members/AvatarPicker.vue'
import { memberFailure } from '@/components/members/errors'
import MemberForm, { type MemberFormValue } from '@/components/members/MemberForm.vue'
import MemberStatusBadge from '@/components/members/MemberStatus.vue'

type Member = NonNullable<Awaited<ReturnType<typeof api.api.members.one.get>>['data']>

/** MEM-5: one of the holder's own Members: photo and profile. */
const { t } = useI18n()
const route = useRoute()
const member = ref<Member | null>(null)
const missing = ref(false)
const busy = ref(false)
const error = ref<string | null>(null)
const invalidField = ref<string | undefined>()
const saved = ref(false)
/** Remounts the form from the saved Member. */
const formKey = ref(0)

async function load() {
  member.value = null
  missing.value = false
  const { data } = await api.api.members.one.get({ query: { id: String(route.params.id) } })
  if (data) member.value = data
  else missing.value = true
}
watch(() => route.params.id, load, { immediate: true })

const initial = computed<MemberFormValue | undefined>(() => {
  const m = member.value
  return m
    ? {
        name: m.name,
        dateOfBirth: m.dateOfBirth,
        gender: m.gender,
        isKid: m.isKid,
        medicalNotes: m.medicalNotes,
        emergencyName: m.emergencyName,
        emergencyPhone: m.emergencyPhone,
      }
    : undefined
})

async function save({ isKid: _, ...profile }: MemberFormValue) {
  if (!member.value) return
  busy.value = true
  error.value = null
  invalidField.value = undefined
  saved.value = false
  try {
    const { data, error: failure } = await api.api.members.patch({
      id: member.value.id,
      ...profile,
    })
    if (data) {
      member.value = data
      formKey.value++
      saved.value = true
      return
    }
    const { key, field } = memberFailure(failure)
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

    <p v-if="missing" class="mt-4 text-slate-500" data-test="missing">{{ t('members.admin.missing') }}</p>
    <div v-else-if="!member" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <template v-else>
      <div class="mt-2 flex flex-wrap items-center gap-3">
        <h1 class="text-2xl font-semibold">{{ member.name }}</h1>
        <MemberStatusBadge :status="member.status" />
      </div>
      <p class="text-slate-500 tabular-nums" data-test="member-no">{{ member.memberNo }}</p>

      <div class="mt-5">
        <AvatarPicker
          :member-id="member.id"
          :name="member.name"
          :url="member.avatarUrl"
          @changed="(url) => member && (member.avatarUrl = url)"
        />
      </div>

      <RouterLink
        :to="{ name: 'holder.progress', params: { id: member.id } }"
        class="mt-5 flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 hover:bg-slate-50"
        data-test="progress"
      >
        <span class="font-medium">{{ t('progress.title') }}</span>
        <span aria-hidden="true" class="text-slate-400">›</span>
      </RouterLink>

      <h2 class="mt-6 font-medium">{{ t('members.edit.title') }}</h2>
      <p v-if="saved" role="status" class="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800" data-test="saved">
        {{ t('members.edit.saved') }}
      </p>
      <div class="mt-3 rounded-xl border border-slate-200 bg-white p-4">
        <MemberForm
          :key="formKey"
          :initial="initial"
          :busy="busy"
          :invalid-field="invalidField"
          :submit-label="t('members.edit.save')"
          @submit="save"
        >
          <template #error>
            <p v-if="error" role="alert" class="text-sm text-red-700">{{ t(`members.error.${error}`) }}</p>
          </template>
        </MemberForm>
      </div>
    </template>
  </section>
</template>
