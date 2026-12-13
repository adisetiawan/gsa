<script setup lang="ts">
import { addDays, fromUtc, type MemberStatus } from '@gsa/shared'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { errorField } from '@/api/errors'
import { useMoney } from '@/components/money'
import { useBrandingStore } from '@/stores/branding'

type Membership = NonNullable<
  Awaited<ReturnType<typeof api.api.admin.memberships.get>>['data']
>['items'][number]
type MembershipType = NonNullable<
  Awaited<ReturnType<(typeof api.api.admin)['membership-types']['get']>>['data']
>['items'][number]

/** MSH-1…3: a Member's Memberships on the admin member page; assign, change dates, end. */
const props = defineProps<{ memberId: string }>()
const emit = defineEmits<{ status: [status: MemberStatus] }>()
const { t, locale } = useI18n()
const money = useMoney()
const branding = useBrandingStore()
/** Today in the club timezone, the default start and end date. */
const today = () => fromUtc(new Date(), branding.settings.timezone).date

const items = ref<Membership[] | null>(null)
const failed = ref(false)
const types = ref<MembershipType[]>([])

/** BIL-7: credits per pack Membership id. */
const credits = ref<Record<string, { left: number; granted: number }>>({})

async function load() {
  const { data } = await api.api.admin.memberships.get({ query: { memberId: props.memberId } })
  failed.value = !data
  items.value = data?.items ?? []
  if (!items.value.some((m) => m.type.kind === 'pack')) return
  const { data: packs } = await api.api.admin.credits.get({ query: { memberId: props.memberId } })
  credits.value = Object.fromEntries(
    (packs?.items ?? []).map((p) => [p.membershipId, { left: p.left, granted: p.granted }]),
  )
}
watch(() => props.memberId, load, { immediate: true })

/** `assign`, a Membership id (editing its dates), or null. */
const editing = ref<string | null>(null)
const typeId = ref('')
const startDate = ref('')
const endDate = ref('')
const busy = ref(false)
const error = ref<string | null>(null)
const invalidField = ref<string | undefined>()

const chosen = computed(() => types.value.find((x) => x.id === typeId.value))
const editingKind = computed(() =>
  editing.value === 'assign'
    ? chosen.value?.kind
    : items.value?.find((m) => m.id === editing.value)?.type.kind,
)
/** A pack's end, from its validity. */
const packEnd = computed(() =>
  editing.value === 'assign' && chosen.value?.kind === 'pack' && startDate.value
    ? addDays(startDate.value, (chosen.value.validDays ?? 1) - 1)
    : null,
)

function reset() {
  error.value = null
  invalidField.value = undefined
}
async function startAssign() {
  reset()
  editing.value = 'assign'
  typeId.value = ''
  startDate.value = today()
  endDate.value = ''
  if (types.value.length === 0) {
    const { data } = await api.api.admin['membership-types'].get({ query: {} })
    types.value = data?.items ?? []
  }
}
function startEdit(m: Membership, ending = false) {
  reset()
  editing.value = m.id
  startDate.value = m.startDate
  endDate.value = ending ? today() : (m.endDate ?? '')
}

const ready = computed(
  () =>
    startDate.value !== '' &&
    (editing.value !== 'assign' || typeId.value !== '') &&
    !(editingKind.value === 'pack' && editing.value !== 'assign' && endDate.value === ''),
)

async function save() {
  if (!ready.value || busy.value || !editing.value) return
  busy.value = true
  reset()
  try {
    const { data, error: failure } =
      editing.value === 'assign'
        ? await api.api.admin.memberships.post({
            memberId: props.memberId,
            membershipTypeId: typeId.value,
            startDate: startDate.value,
            ...(chosen.value?.kind === 'period' && endDate.value ? { endDate: endDate.value } : {}),
          })
        : await api.api.admin.memberships.patch({
            id: editing.value,
            startDate: startDate.value,
            endDate: endDate.value || null,
          })
    if (data) {
      editing.value = null
      emit('status', data.memberStatus)
      await load()
      return
    }
    const field = errorField(failure)
    if (
      failure?.status === 422 &&
      field &&
      ['membershipTypeId', 'startDate', 'endDate'].includes(field)
    ) {
      error.value = `field.${field}`
      invalidField.value = field
    } else error.value = 'error'
  } finally {
    busy.value = false
  }
}

const formatDate = (iso: string) =>
  new Intl.DateTimeFormat(locale.value === 'id' ? 'id-ID' : 'en-GB', {
    dateStyle: 'medium',
    timeZone: 'UTC',
  }).format(new Date(`${iso}T00:00:00Z`))
const tone = {
  current: 'bg-emerald-100 text-emerald-800',
  upcoming: 'bg-sky-100 text-sky-800',
  ended: 'bg-slate-100 text-slate-600',
}
const field =
  'rounded-lg border border-slate-300 px-3 py-2 aria-[invalid=true]:border-red-600 aria-[invalid=true]:ring-1 aria-[invalid=true]:ring-red-600'
</script>

<template>
  <div>
    <div class="flex items-center justify-between gap-3">
      <h2 class="font-medium">{{ t('memberships.title') }}</h2>
      <button
        v-if="editing !== 'assign'"
        type="button"
        data-test="assign"
        class="rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-contrast"
        @click="startAssign"
      >
        {{ t('memberships.assign') }}
      </button>
    </div>

    <form
      v-if="editing"
      class="mt-3 flex flex-col gap-3 rounded-xl border border-primary bg-white p-4"
      data-test="membership-form"
      novalidate
      @submit.prevent="save"
    >
      <h3 class="font-medium">
        {{ editing === 'assign' ? t('memberships.assign') : t('memberships.editDates') }}
      </h3>
      <label v-if="editing === 'assign'" class="flex flex-col gap-1 text-sm font-medium">
        {{ t('memberships.type') }}
        <select v-model="typeId" name="membershipTypeId" required :class="field" :aria-invalid="invalidField === 'membershipTypeId'">
          <option value="" disabled>{{ t('memberships.pickType') }}</option>
          <option v-for="mt in types" :key="mt.id" :value="mt.id">
            {{ mt.name }} · {{ money.format(mt.priceMinor) }}
          </option>
        </select>
        <span v-if="types.length === 0" class="text-xs font-normal text-slate-500" data-test="no-types">
          {{ t('memberships.noTypes') }}
        </span>
      </label>
      <div class="grid grid-cols-2 gap-3">
        <label class="flex flex-col gap-1 text-sm font-medium">
          {{ t('memberships.start') }}
          <input v-model="startDate" name="startDate" type="date" required :class="field" :aria-invalid="invalidField === 'startDate'" />
        </label>
        <label v-if="!(editing === 'assign' && editingKind === 'pack')" class="flex flex-col gap-1 text-sm font-medium">
          {{ editingKind === 'pack' ? t('memberships.endPack') : t('memberships.end') }}
          <input
            v-model="endDate"
            name="endDate"
            type="date"
            :min="startDate"
            :required="editingKind === 'pack'"
            :class="field"
            :aria-invalid="invalidField === 'endDate'"
          />
        </label>
        <p v-else class="self-end pb-2 text-sm text-slate-600" data-test="pack-end">
          {{ packEnd ? t('memberships.packEnds', { date: formatDate(packEnd) }) : '' }}
        </p>
      </div>
      <p class="text-xs text-slate-500">
        {{
          editing === 'assign' && editingKind === 'pack'
            ? t('memberships.packHint')
            : editingKind === 'pack'
              ? t('memberships.endPackHint')
              : t('memberships.endHint')
        }}
      </p>
      <p v-if="error" role="alert" class="text-sm text-red-700">{{ t(`memberships.error.${error}`) }}</p>
      <div class="flex gap-2">
        <button
          type="submit"
          data-test="save-membership"
          :disabled="busy || !ready"
          class="rounded-lg bg-primary px-4 py-2 font-medium text-primary-contrast disabled:opacity-60"
        >
          {{ editing === 'assign' ? t('memberships.assignShort') : t('classes.save') }}
        </button>
        <button type="button" data-test="cancel-membership" class="px-3 py-2 text-sm text-slate-600" @click="editing = null">
          {{ t('members.edit.cancel') }}
        </button>
      </div>
    </form>

    <p v-if="failed" role="alert" class="mt-3 text-sm text-red-700">{{ t('memberships.loadFailed') }}</p>
    <div v-else-if="!items" class="mt-3 text-slate-500">{{ t('app.loading') }}</div>
    <p v-else-if="items.length === 0" class="mt-3 text-sm text-slate-500" data-test="no-memberships">
      {{ t('memberships.none') }}
    </p>
    <ul v-else class="mt-3 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
      <li
        v-for="m in items"
        :key="m.id"
        class="flex items-center gap-2 px-4 py-3"
        :class="m.state === 'ended' ? 'opacity-70' : ''"
        data-test="membership"
      >
        <span class="min-w-0 flex-1">
          <span class="flex flex-wrap items-center gap-2">
            <span class="font-medium">{{ m.type.name }}</span>
            <span class="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{{ t(`membershipTypes.kind.${m.type.kind}`) }}</span>
            <span class="rounded-full px-2 py-0.5 text-xs" :class="tone[m.state]" data-test="state">{{ t(`memberships.state.${m.state}`) }}</span>
          </span>
          <span class="block text-sm text-slate-500" data-test="dates">
            {{ formatDate(m.startDate) }} – {{ m.endDate ? formatDate(m.endDate) : t('memberships.ongoing') }}
          </span>
          <span v-if="credits[m.id]" class="block text-sm" :class="credits[m.id]?.left === 0 ? 'text-red-700' : 'text-slate-600'" data-test="credits">
            {{ t('memberships.creditsLeft', { left: credits[m.id]?.left, granted: credits[m.id]?.granted }) }}
          </span>
        </span>
        <span class="flex shrink-0 gap-2">
          <button
            v-if="m.state !== 'ended'"
            type="button"
            data-test="end"
            class="rounded-lg border border-slate-300 px-3 py-1 text-sm"
            @click="startEdit(m, true)"
          >
            {{ t('memberships.endShort') }}
          </button>
          <button type="button" data-test="edit-dates" class="rounded-lg border border-slate-300 px-3 py-1 text-sm" @click="startEdit(m)">
            {{ t('classes.types.editShort') }}
          </button>
        </span>
      </li>
    </ul>
  </div>
</template>
