import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import App from '@/App.vue'
import { createAppI18n } from '@/i18n'
import { createAppRouter } from '@/router'
import { useSessionStore } from '@/stores/session'

type Reply = { data: unknown; error: { status: number; value?: unknown } | null }
const ok = (data: unknown): Reply => ({ data, error: null })
const fail = (status: number, code?: string, details?: unknown): Reply => ({
  data: null,
  error: {
    status,
    value: code ? { code, message: code, ...(details ? { details } : {}) } : undefined,
  },
})

const fake = vi.hoisted(() => ({
  me: vi.fn<() => Promise<Reply>>(),
  list: vi.fn<(o: { query: Record<string, unknown> }) => Promise<Reply>>(),
  one: vi.fn<(o: { query: { id: string } }) => Promise<Reply>>(),
  create: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  types: vi.fn<() => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: {
    api: {
      auth: { me: { get: fake.me }, logout: { post: async () => ok({ ok: true }) } },
      settings: { public: { get: async () => ok(null) } },
      members: Object.assign(() => {}, { get: async () => ok({ items: [] }) }),
      admin: {
        members: Object.assign(() => {}, {
          get: fake.list,
          post: fake.create,
          one: { get: fake.one },
        }),
        memberships: Object.assign(() => {}, {
          get: async () => ok({ items: [] }),
          post: async () =>
            ok({
              membership: {
                id: 'ms1',
                memberId: 'm1',
                type: { id: 'mt1', name: 'Bulanan', kind: 'period', archived: false },
                startDate: '2026-03-04',
                endDate: null,
                state: 'current',
              },
              memberStatus: 'active',
              activated: true,
            }),
        }),
        'membership-types': Object.assign(() => {}, { get: fake.types }),
        accounts: Object.assign(() => {}, {
          get: async () => ok({ items: [] }),
          one: { get: async () => fail(404, 'not_found') },
        }),
      },
    },
  },
}))

const member = (n: number, over: Record<string, unknown> = {}) => ({
  id: `m${n}`,
  memberNo: `GSA-000${n}`,
  name: `Member ${n}`,
  dateOfBirth: '2017-05-14',
  gender: 'female',
  isKid: true,
  medicalNotes: '',
  emergencyName: 'Pak Andi',
  emergencyPhone: '+6281311112222',
  status: 'pending',
  createdAt: '2026-03-04T00:00:00Z',
  holder: { id: 'a1', name: 'Ibu Sari', phone: '+6281255550001' },
  ...over,
})
const page = (
  items: unknown[],
  total = items.length,
  counts = { pending: 2, active: 1, inactive: 0 },
) => ok({ items, total, counts })

async function open(path: string, roles = ['staff']) {
  fake.me.mockResolvedValue(ok({ id: 'me', name: 'Staf Ani', phone: '+6281200000002', roles }))
  const pinia = createPinia()
  setActivePinia(pinia)
  const session = useSessionStore()
  const router = createAppRouter(
    createMemoryHistory(),
    () => (session.account ? session.roles : null),
    session.load(),
  )
  await router.push(path)
  const wrapper = mount(App, {
    global: { plugins: [pinia, createAppI18n('en'), router] },
    attachTo: document.body,
  })
  await flushPromises()
  return { wrapper, router }
}
const type = async (w: VueWrapper, selector: string, value: string) => {
  await w.get(selector).setValue(value)
  await flushPromises()
}

const BULANAN = {
  id: 'mt1',
  name: 'Bulanan',
  kind: 'period',
  priceMinor: 450000,
  validDays: null,
  archived: false,
}
beforeEach(() => {
  fake.types.mockImplementation(async () => ok({ items: [BULANAN] }))
  fake.list.mockResolvedValue(page([member(2), member(1, { status: 'active', name: 'Raka' })]))
})
afterEach(() => {
  vi.resetAllMocks()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('member list (MEM-7)', () => {
  test('each Member with number, holder and status, linking to its page; counts on the tabs', async () => {
    const { wrapper } = await open('/admin/members')
    expect(fake.list).toHaveBeenCalledWith({ query: { limit: 50, offset: 0 } })
    const rows = wrapper.findAll('[data-test=member]')
    expect(rows).toHaveLength(2)
    expect(rows[0]?.text()).toContain('Member 2')
    expect(rows[0]?.text()).toContain('GSA-0002')
    expect(rows[0]?.text()).toContain('Ibu Sari')
    expect(rows[0]?.get('[data-test=status]').text()).toBe('Pending')
    expect(rows[1]?.get('[data-test=status]').text()).toBe('Active')
    expect(rows[0]?.attributes('href')).toBe('/admin/members/m2')
    expect(wrapper.get('[data-test=tab-all]').text()).toBe('All 3')
    expect(wrapper.get('[data-test=tab-pending]').text()).toBe('Pending 2')
    expect(wrapper.get('[data-test=tab-all]').attributes('aria-pressed')).toBe('true')
  })

  test('the pending tab is the new-registrations queue, and lives in the URL', async () => {
    const { wrapper, router } = await open('/admin/members')
    expect(wrapper.find('[data-test=pending-hint]').exists()).toBe(false)
    await wrapper.get('[data-test=tab-pending]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.status).toBe('pending')
    expect(fake.list).toHaveBeenLastCalledWith({
      query: { status: 'pending', limit: 50, offset: 0 },
    })
    expect(wrapper.get('[data-test=tab-pending]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('[data-test=pending-hint]').exists()).toBe(true)
  })

  test('a link to ?status=pending opens on that tab; an unknown status means all', async () => {
    await open('/admin/members?status=pending')
    expect(fake.list).toHaveBeenCalledWith({ query: { status: 'pending', limit: 50, offset: 0 } })
    document.body.innerHTML = ''
    fake.list.mockClear()
    await open('/admin/members?status=nonsense')
    expect(fake.list).toHaveBeenCalledWith({ query: { limit: 50, offset: 0 } })
  })

  test('a membership type narrows the list, and lives in the URL', async () => {
    fake.types.mockImplementation(async () =>
      ok({ items: [BULANAN, { ...BULANAN, id: 'mt0', name: 'Lama', archived: true }] }),
    )
    const { wrapper, router } = await open('/admin/members?status=active')
    expect(wrapper.findAll('select[name=type] option').map((o) => o.text())).toEqual([
      'Any membership type',
      'Bulanan',
      'Lama (Archived)',
    ])
    await wrapper.get('select[name=type]').setValue('mt1')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ status: 'active', type: 'mt1' })
    expect(fake.list).toHaveBeenLastCalledWith({
      query: { status: 'active', membershipTypeId: 'mt1', limit: 50, offset: 0 },
    })
    await wrapper.get('select[name=type]').setValue('')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ status: 'active' })
  })

  test('a link with ?type= opens filtered; no types, no filter', async () => {
    await open('/admin/members?type=mt1')
    expect(fake.list).toHaveBeenCalledWith({
      query: { membershipTypeId: 'mt1', limit: 50, offset: 0 },
    })
    expect((document.querySelector('select[name=type]') as HTMLSelectElement).value).toBe('mt1')
    document.body.innerHTML = ''
    fake.types.mockImplementation(async () => ok({ items: [] }))
    const { wrapper } = await open('/admin/members')
    expect(wrapper.find('select[name=type]').exists()).toBe(false)
  })

  test('search waits for typing to pause', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { wrapper } = await open('/admin/members')
    fake.list.mockClear()
    await wrapper.get('input[name=q]').setValue('gsa-0002')
    expect(fake.list).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(250)
    expect(fake.list).toHaveBeenLastCalledWith({ query: { q: 'gsa-0002', limit: 50, offset: 0 } })
  })

  test('"load more" fetches the next page and appends it', async () => {
    fake.list.mockResolvedValueOnce(page([member(3), member(2)], 3))
    const { wrapper } = await open('/admin/members')
    expect(wrapper.get('[data-test=shown]').text()).toBe('2 of 3 members')
    fake.list.mockResolvedValueOnce(page([member(1)], 3))
    await wrapper.get('[data-test=load-more]').trigger('click')
    await flushPromises()
    expect(fake.list).toHaveBeenLastCalledWith({ query: { limit: 50, offset: 2 } })
    expect(wrapper.findAll('[data-test=member]')).toHaveLength(3)
    expect(wrapper.find('[data-test=load-more]').exists()).toBe(false)
  })

  test('nothing found says so', async () => {
    fake.list.mockResolvedValue(page([], 0, { pending: 0, active: 0, inactive: 0 }))
    const { wrapper } = await open('/admin/members')
    expect(wrapper.find('[data-test=empty]').exists()).toBe(true)
  })

  test('holders never reach the admin pages', async () => {
    const { router } = await open('/admin/members', ['holder'])
    expect(router.currentRoute.value.name).toBe('home')
    expect(fake.list).not.toHaveBeenCalled()
  })
})

describe('new member (MEM-4)', () => {
  async function fill(w: VueWrapper, holder = true) {
    if (holder) {
      await type(w, 'input[name=holderPhone]', '0857 1234 5678')
      await type(w, 'input[name=holderName]', 'Bu Tini')
    }
    await type(w, 'input[name=name]', 'Sinta')
    await type(w, 'input[name=dateOfBirth]', '2018-02-01')
    await w.get('[data-test=gender-female]').setValue(true)
    await type(w, 'input[name=emergencyName]', 'Pak Joko')
    await type(w, 'input[name=emergencyPhone]', '0813 2222 3333')
  }
  const submit = async (w: VueWrapper) => {
    await w.get('form').trigger('submit')
    await flushPromises()
  }

  test('the holder is needed too; the request carries holder and Member', async () => {
    fake.create.mockResolvedValue(
      ok({ member: member(5), holder: { id: 'a9', created: true }, invite: { sent: true } }),
    )
    fake.one.mockResolvedValue(ok({ ...member(5), others: [] }))
    const { wrapper, router } = await open('/admin/members/new')
    await fill(wrapper, false)
    expect(wrapper.get('[data-test=add]').attributes('disabled')).toBeDefined()
    await type(wrapper, 'input[name=holderPhone]', '0857 1234 5678')
    await type(wrapper, 'input[name=holderName]', 'Bu Tini')
    expect(wrapper.get('[data-test=add]').attributes('disabled')).toBeUndefined()
    await submit(wrapper)

    expect(fake.create).toHaveBeenCalledWith({
      holderPhone: '0857 1234 5678',
      holderName: 'Bu Tini',
      member: {
        name: 'Sinta',
        dateOfBirth: '2018-02-01',
        gender: 'female',
        isKid: true,
        medicalNotes: '',
        emergencyName: 'Pak Joko',
        emergencyPhone: '0813 2222 3333',
      },
    })
    await vi.waitFor(() =>
      expect(router.currentRoute.value.fullPath).toBe('/admin/members/m5?created=invited'),
    )
    await flushPromises()
    expect(wrapper.get('[data-test=notice]').text()).toContain('invited by WhatsApp')
  })

  test('an adult member is the holder: the name comes from the holder', async () => {
    const { wrapper } = await open('/admin/members/new')
    await type(wrapper, 'input[name=holderName]', 'Bu Tini')
    expect(wrapper.get('[data-test=kind-self]').element.closest('label')?.textContent).toContain(
      'Adult (the account holder)',
    )
    await wrapper.get('[data-test=kind-self]').setValue(true)
    await flushPromises()
    expect((wrapper.get('input[name=name]').element as HTMLInputElement).value).toBe('Bu Tini')
  })

  test.each([
    [{ created: false }, null, 'added', 'existing account'],
    [{ created: true }, { sent: false }, 'inviteFailed', 'not sent'],
  ])('result %o / invite %o → %s', async (holder, invite, created, text) => {
    fake.create.mockResolvedValue(
      ok({ member: member(5), holder: { id: 'a1', ...holder }, invite }),
    )
    fake.one.mockResolvedValue(ok({ ...member(5), others: [] }))
    const { wrapper, router } = await open('/admin/members/new')
    await fill(wrapper)
    await submit(wrapper)
    await vi.waitFor(() => expect(router.currentRoute.value.query.created).toBe(created))
    await flushPromises()
    expect(wrapper.get('[data-test=notice]').text()).toContain(text)
  })

  test.each([
    [fail(403, 'forbidden'), 'Only the owner can add members'],
    [fail(409, 'self_exists'), 'already has an adult profile'],
    [
      fail(422, 'invalid_phone', [{ path: '/phone', message: 'x' }]),
      "Not a valid account holder's number.",
    ],
    [
      fail(422, 'validation_failed', [{ path: '/dateOfBirth', message: 'x' }]),
      'Not a valid date of birth.',
    ],
  ])('%o is explained', async (reply, message) => {
    fake.create.mockResolvedValue(reply)
    const { wrapper } = await open('/admin/members/new')
    await fill(wrapper)
    await submit(wrapper)
    expect(wrapper.get('[role=alert]').text()).toContain(message)
  })
})

describe('member page', () => {
  test('profile, holder and the holder’s other Members', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-03-04T03:00:00Z') })
    fake.one.mockResolvedValue(
      ok({
        ...member(1, { medicalNotes: 'Asma ringan' }),
        others: [{ ...member(2, { name: 'Ibu Sari', isKid: false, status: 'active' }) }],
      }),
    )
    const { wrapper } = await open('/admin/members/m1')
    expect(fake.one).toHaveBeenCalledWith({ query: { id: 'm1' } })
    expect(wrapper.get('h1').text()).toBe('Member 1')
    expect(wrapper.get('[data-test=member-no]').text()).toBe('GSA-0001')
    expect(wrapper.get('[data-test=progress]').attributes('href')).toBe(
      '/admin/members/m1/progress',
    )
    expect(wrapper.get('[data-test=dob]').text()).toBe('14 May 2017 · 8 years')
    expect(wrapper.get('[data-test=medical]').text()).toBe('Asma ringan')
    expect(wrapper.get('[data-test=emergency]').attributes('href')).toBe('tel:+6281311112222')
    expect(wrapper.get('[data-test=holder]').attributes('href')).toBe('/admin/accounts/a1')
    expect(wrapper.find('[data-test=pending-hint]').exists()).toBe(true)
    const other = wrapper.get('[data-test=other]')
    expect(other.text()).toContain('Ibu Sari')
    expect(other.attributes('href')).toBe('/admin/members/m2')
  })

  test('assigning the first membership turns the badge active and drops the pending hint', async () => {
    fake.one.mockResolvedValue(ok({ ...member(1), others: [] }))
    const { wrapper } = await open('/admin/members/m1')
    expect(wrapper.get('h1 + [data-test=status]').text()).toBe('Pending')
    await wrapper.get('[data-test=assign]').trigger('click')
    await flushPromises()
    await wrapper.get('select[name=membershipTypeId]').setValue('mt1')
    await wrapper.get('[data-test=membership-form]').trigger('submit')
    await flushPromises()
    expect(wrapper.get('h1 + [data-test=status]').text()).toBe('Active')
    expect(wrapper.find('[data-test=pending-hint]').exists()).toBe(false)
  })

  test('an unknown id says so', async () => {
    fake.one.mockResolvedValue(fail(404, 'not_found'))
    const { wrapper } = await open('/admin/members/nope')
    expect(wrapper.find('[data-test=missing]').exists()).toBe(true)
  })
})
