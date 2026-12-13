<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { api } from '@/api/client'
import AvatarPicker from '@/components/members/AvatarPicker.vue'
import { memberFailure } from '@/components/members/errors'
import MemberForm, { type MemberFormValue } from '@/components/members/MemberForm.vue'
import MemberMemberships from '@/components/members/MemberMemberships.vue'
import MemberStatusBadge from '@/components/members/MemberStatus.vue'

type Member = NonNullable<Awaited<ReturnType<typeof api.api.admin.members.one.get>>['data']>

/** One Member, with its holder Account and that Account's other Members. */
const { t, locale } = useI18n()
const route = useRoute()

const member = ref<Member | null>(null)
const missing = ref(false)
const CREATED = ['invited', 'inviteFailed', 'added']
const notice = ref(
  CREATED.includes(String(route.query.created)) ? String(route.query.created) : null,
)

async function load() {
  member.value = null
  missing.value = false
  const { data } = await api.api.admin.members.one.get({ query: { id: String(route.params.id) } })
  if (data) member.value = data
  else missing.value = true
}
watch(() => route.params.id, load, { immediate: true })

// Profile editing (MEM-5 for admins)
const editing = ref(false)
const busy = ref(false)
const error = ref<string | null>(null)
const invalidField = ref<string | undefined>()
const saved = ref(false)

function startEditing() {
  editing.value = true
  saved.value = false
  error.value = null
  invalidField.value = undefined
}
const formValue = (m: Member): MemberFormValue => ({
  name: m.name,
  dateOfBirth: m.dateOfBirth,
  gender: m.gender,
  isKid: m.isKid,
  medicalNotes: m.medicalNotes,
  emergencyName: m.emergencyName,
  emergencyPhone: m.emergencyPhone,
})

async function save({ isKid: _, ...profile }: MemberFormValue) {
  if (!member.value) return
  busy.value = true
  error.value = null
  invalidField.value = undefined
  try {
    const { data, error: failure } = await api.api.admin.members.patch({
      id: member.value.id,
      ...profile,
    })
    if (data) {
      member.value = { ...member.value, ...data }
      editing.value = false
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

/** Whole years on the given date; dates are `YYYY-MM-DD`. */
function age(dob: string) {
  const now = new Date()
  const [y, m, day] = dob.split('-').map(Number) as [number, number, number]
  let years = now.getFullYear() - y
  if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < day)) years -= 1
  return years
}
const dateOf = (iso: string) =>
  new Intl.DateTimeFormat(locale.value === 'id' ? 'id-ID' : 'en-GB', {
    dateStyle: 'long',
    timeZone: 'UTC',
  }).format(new Date(`${iso}T00:00:00Z`))
</script>

<template>
  <section class="max-w-2xl">
    <RouterLink :to="{ name: 'admin.members' }" class="text-sm text-primary">← {{ t('nav.members') }}</RouterLink>

    <p v-if="missing" class="mt-4 text-slate-500" data-test="missing">{{ t('members.admin.missing') }}</p>
    <div v-else-if="!member" class="mt-4 text-slate-500">{{ t('app.loading') }}</div>
    <template v-else>
      <div class="mt-2 flex flex-wrap items-center gap-3">
        <h1 class="text-2xl font-semibold">{{ member.name }}</h1>
        <MemberStatusBadge :status="member.status" />
      </div>
      <p class="text-slate-500 tabular-nums" data-test="member-no">{{ member.memberNo }}</p>

      <div class="mt-4">
        <AvatarPicker
          :member-id="member.id"
          :name="member.name"
          :url="member.avatarUrl"
          @changed="(url) => member && (member.avatarUrl = url)"
        />
      </div>

      <p
        v-if="notice"
        role="status"
        data-test="notice"
        class="mt-4 rounded-lg px-3 py-2 text-sm"
        :class="notice === 'inviteFailed' ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-800'"
      >
        {{ t(`members.admin.created.${notice}`) }}
      </p>
      <p v-if="member.status === 'pending'" class="mt-4 text-sm text-slate-600" data-test="pending-hint">
        {{ t('members.admin.pendingDetail') }}
      </p>

      <RouterLink
        :to="{ name: 'admin.members.progress', params: { id: member.id } }"
        class="mt-6 flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 hover:bg-slate-50"
        data-test="progress"
      >
        <span class="font-medium">{{ t('progress.title') }}</span>
        <span aria-hidden="true" class="text-slate-400">›</span>
      </RouterLink>

      <MemberMemberships
        class="mt-6"
        :member-id="member.id"
        @status="(status) => member && (member.status = status)"
      />

      <div class="mt-6 flex items-center justify-between gap-3">
        <h2 class="font-medium">{{ t('members.edit.profile') }}</h2>
        <button
          v-if="!editing"
          type="button"
          data-test="edit"
          class="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium"
          @click="startEditing"
        >
          {{ t('members.edit.title') }}
        </button>
      </div>
      <p v-if="saved" role="status" class="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800" data-test="saved">
        {{ t('members.edit.saved') }}
      </p>
      <div v-if="editing" class="mt-3 rounded-xl border border-slate-200 bg-white p-4">
        <MemberForm
          :initial="formValue(member)"
          :busy="busy"
          :invalid-field="invalidField"
          :submit-label="t('members.edit.save')"
          @submit="save"
        >
          <template #error>
            <p v-if="error" role="alert" class="text-sm text-red-700">{{ t(`members.error.${error}`) }}</p>
          </template>
        </MemberForm>
        <button type="button" data-test="cancel" class="mt-2 w-full py-2 text-sm text-slate-600" @click="editing = false">
          {{ t('members.edit.cancel') }}
        </button>
      </div>
      <dl v-else class="mt-3 grid grid-cols-1 gap-x-6 gap-y-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-2">
        <div>
          <dt class="text-xs text-slate-500">{{ t('members.form.dateOfBirth') }}</dt>
          <dd data-test="dob">{{ dateOf(member.dateOfBirth) }} · {{ t('members.admin.age', { n: age(member.dateOfBirth) }) }}</dd>
        </div>
        <div>
          <dt class="text-xs text-slate-500">{{ t('members.form.gender') }}</dt>
          <dd>{{ t(`members.gender.${member.gender}`) }} · {{ member.isKid ? t('members.form.kid') : t('members.admin.adult') }}</dd>
        </div>
        <div class="sm:col-span-2">
          <dt class="text-xs text-slate-500">{{ t('members.admin.medical') }}</dt>
          <dd data-test="medical" class="whitespace-pre-line">{{ member.medicalNotes || '—' }}</dd>
        </div>
        <div class="sm:col-span-2">
          <dt class="text-xs text-slate-500">{{ t('members.form.emergency') }}</dt>
          <dd>
            {{ member.emergencyName }} ·
            <a :href="`tel:${member.emergencyPhone}`" class="text-primary tabular-nums" data-test="emergency">{{ member.emergencyPhone }}</a>
          </dd>
        </div>
      </dl>

      <h2 class="mt-6 font-medium">{{ t('members.admin.holder') }}</h2>
      <RouterLink
        :to="{ name: 'admin.accounts.detail', params: { id: member.holder.id } }"
        class="mt-2 block rounded-xl border border-slate-200 bg-white px-4 py-3 hover:bg-slate-50"
        data-test="holder"
      >
        <span class="font-medium">{{ member.holder.name }}</span>
        <span class="block text-sm text-slate-500 tabular-nums">{{ member.holder.phone }}</span>
      </RouterLink>

      <template v-if="member.others.length">
        <h2 class="mt-6 font-medium">{{ t('members.admin.others') }}</h2>
        <ul class="mt-2 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
          <li v-for="o in member.others" :key="o.id">
            <RouterLink
              :to="{ name: 'admin.members.detail', params: { id: o.id } }"
              class="flex items-center justify-between gap-3 px-4 py-3 hover:bg-slate-50"
              data-test="other"
            >
              <span>
                <span class="font-medium">{{ o.name }}</span>
                <span class="block text-sm text-slate-500 tabular-nums">{{ o.memberNo }}</span>
              </span>
              <MemberStatusBadge :status="o.status" />
            </RouterLink>
          </li>
        </ul>
      </template>
    </template>
  </section>
</template>
