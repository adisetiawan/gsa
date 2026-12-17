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
  types: vi.fn<(o: { query: Record<string, unknown> }) => Promise<Reply>>(),
  list: vi.fn<(o: { query: Record<string, unknown> }) => Promise<Reply>>(),
  one: vi.fn<(o: { query: { id: string } }) => Promise<Reply>>(),
  create: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  update: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  archive: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  remove: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: {
    api: {
      auth: { me: { get: fake.me }, logout: { post: async () => ok({ ok: true }) } },
      settings: {
        public: {
          get: async () =>
            ok({
              clubName: 'Garuda',
              logo: null,
              primaryColor: '#4f46e5',
              timezone: 'Asia/Jakarta',
              currency: 'IDR',
              locale: 'id-ID',
            }),
        },
      },
      admin: {
        dashboard: Object.assign(() => {}, { get: async () => ({ data: null, error: null }) }),
        'class-types': Object.assign(() => {}, { get: fake.types }),
        'membership-types': Object.assign(() => {}, {
          get: fake.list,
          post: fake.create,
          patch: fake.update,
          one: { get: fake.one },
          archive: { post: fake.archive },
          delete: { post: fake.remove },
        }),
      },
    },
  },
}))

const TYPES = [
  { id: 'group', name: 'Group', defaultCapacity: 12, isBillable: true, archived: false },
  { id: 'private', name: 'Private 1-on-1', defaultCapacity: 1, isBillable: true, archived: false },
]
const monthly = (over: Record<string, unknown> = {}) => ({
  id: 'm1',
  name: 'Bulanan 2x',
  kind: 'period',
  priceMinor: 450000,
  period: 'month',
  weeklyCap: 2,
  credits: null,
  validDays: null,
  absentConsumesCredit: false,
  classTypes: [{ id: 'group', name: 'Group', archived: false }],
  archived: false,
  inUse: false,
  ...over,
})
const pack = (over: Record<string, unknown> = {}) =>
  monthly({
    id: 'p1',
    name: 'Paket 10',
    kind: 'pack',
    priceMinor: 2500000,
    period: null,
    weeklyCap: null,
    credits: 10,
    validDays: 90,
    classTypes: [{ id: 'private', name: 'Private 1-on-1', archived: false }],
    ...over,
  })

async function open(path: string, roles: string[] = ['owner']) {
  fake.me.mockResolvedValue(ok({ id: 'o1', name: 'Bu Ratna', phone: '+6281200000001', roles }))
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
const fill = async (w: VueWrapper, selector: string, value: string | number) => {
  await w.get(selector).setValue(value)
  await flushPromises()
}
const nbsp = (s: string) => s.replace(/\s/g, ' ')

beforeEach(() => {
  fake.types.mockImplementation(async () => ok({ items: [...TYPES] }))
  fake.list.mockResolvedValue(ok({ items: [monthly(), pack()] }))
})
afterEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = ''
})

describe('membership type list (CAT-3)', () => {
  test('price in the club currency, terms by kind, and the class types; owner rows link', async () => {
    const { wrapper } = await open('/admin/classes/memberships')
    const rows = wrapper.findAll('[data-test="membership-type"]')
    expect(rows.map((r) => r.get('[data-test="kind"]').text())).toEqual(['Monthly', 'Pack'])
    expect(nbsp(rows[0]?.get('[data-test="price"]').text() ?? '')).toBe('Rp 450.000')
    expect(rows[0]?.get('[data-test="terms"]').text()).toBe(
      'per month · up to 2 sessions/week · Group',
    )
    expect(rows[1]?.get('[data-test="terms"]').text()).toBe(
      '10 sessions · valid 90 days · Private 1-on-1',
    )
    expect(rows[0]?.attributes('href')).toBe('/admin/classes/memberships/m1')
    // The Classes nav item stays current on these pages.
    expect(wrapper.find('aside [aria-current="page"]').text()).toBe('Classes')
    expect(wrapper.find('[data-test="new"]').exists()).toBe(true)
    expect(
      wrapper.get('[data-test="tab-admin.classes.memberships"]').attributes('aria-current'),
    ).toBe('page')
  })

  test('uncapped monthly says per month only', async () => {
    fake.list.mockResolvedValue(ok({ items: [monthly({ weeklyCap: null })] }))
    const { wrapper } = await open('/admin/classes/memberships')
    expect(wrapper.get('[data-test="terms"]').text()).toBe('per month · Group')
  })

  test('staff see the list without links or the add button, and cannot open the form', async () => {
    const { wrapper, router } = await open('/admin/classes/memberships', ['staff'])
    expect(wrapper.findAll('[data-test="membership-type"]')).toHaveLength(2)
    expect(wrapper.get('[data-test="membership-type"]').element.tagName).toBe('DIV')
    expect(wrapper.find('[data-test="new"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Only the owner can change them.')
    await router.push('/admin/classes/memberships/new')
    expect(router.currentRoute.value.name).not.toBe('admin.classes.memberships.new')
  })

  test('archived ones on request; none says so', async () => {
    fake.list.mockResolvedValue(ok({ items: [] }))
    const { wrapper } = await open('/admin/classes/memberships')
    expect(wrapper.find('[data-test="empty"]').exists()).toBe(true)
    expect(fake.list).toHaveBeenLastCalledWith({ query: {} })
    await wrapper.get('input[name=archived]').setValue(true)
    await flushPromises()
    expect(fake.list).toHaveBeenLastCalledWith({ query: { includeArchived: true } })
  })
})

describe('membership type form', () => {
  test('a monthly type: price typed in rupiah, optional cap, class types', async () => {
    fake.create.mockResolvedValue(ok(monthly()))
    const { wrapper, router } = await open('/admin/classes/memberships/new')
    const save = () => wrapper.get('[data-test="save"]')
    await fill(wrapper, 'input[name=name]', 'Bulanan 2x')
    await fill(wrapper, 'input[name=priceMinor]', '450000')
    expect(nbsp(wrapper.get('[data-test="price-preview"]').text())).toBe('Rp 450.000')
    expect(save().attributes('disabled')).toBeDefined()
    await wrapper.get('[data-test="class-type-group"]').setValue(true)
    expect(save().attributes('disabled')).toBeUndefined()
    expect(wrapper.find('input[name=credits]').exists()).toBe(false)
    await wrapper.get('input[name=capped]').setValue(true)
    await fill(wrapper, 'input[name=weeklyCap]', '')
    expect(save().attributes('disabled')).toBeDefined()
    await fill(wrapper, 'input[name=weeklyCap]', 3)
    await save().trigger('submit')
    await flushPromises()
    expect(fake.create).toHaveBeenCalledWith({
      kind: 'period',
      name: 'Bulanan 2x',
      priceMinor: 450000,
      classTypeIds: ['group'],
      weeklyCap: 3,
    })
    expect(router.currentRoute.value.name).toBe('admin.classes.memberships')
  })

  test('a pack sends only pack fields; an uncapped monthly sends a null cap', async () => {
    // Refused, so the form stays for the second save.
    fake.create.mockResolvedValue(fail(500))
    const { wrapper } = await open('/admin/classes/memberships/new')
    await wrapper.get('[data-test="kind-pack"]').setValue(true)
    await fill(wrapper, 'input[name=name]', 'Paket 10')
    await fill(wrapper, 'input[name=priceMinor]', '2500000')
    await wrapper.get('[data-test="class-type-private"]').setValue(true)
    expect(wrapper.find('input[name=capped]').exists()).toBe(false)
    await fill(wrapper, 'input[name=credits]', 10)
    expect(wrapper.get('[data-test="save"]').attributes('disabled')).toBeDefined()
    await fill(wrapper, 'input[name=validDays]', 90)
    await wrapper.get('input[name=absentConsumesCredit]').setValue(true)
    await wrapper.get('[data-test="save"]').trigger('submit')
    await flushPromises()
    expect(fake.create).toHaveBeenCalledWith({
      kind: 'pack',
      name: 'Paket 10',
      priceMinor: 2500000,
      classTypeIds: ['private'],
      credits: 10,
      validDays: 90,
      absentConsumesCredit: true,
    })

    fake.create.mockClear()
    fake.create.mockResolvedValue(fail(500))
    await wrapper.get('[data-test="kind-period"]').setValue(true)
    await wrapper.get('[data-test="save"]').trigger('submit')
    await flushPromises()
    expect(fake.create).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'period', weeklyCap: null }),
    )
    expect(fake.create.mock.calls[0]?.[0]).not.toHaveProperty('credits')
  })

  test('a price that is not whole rupiah is refused before sending', async () => {
    const { wrapper } = await open('/admin/classes/memberships/new')
    await fill(wrapper, 'input[name=name]', 'X')
    await wrapper.get('[data-test="class-type-group"]').setValue(true)
    await fill(wrapper, 'input[name=priceMinor]', '450.5')
    expect(wrapper.get('input[name=priceMinor]').attributes('aria-invalid')).toBe('true')
    expect(wrapper.find('[data-test="price-preview"]').exists()).toBe(false)
    expect(wrapper.get('[data-test="save"]').attributes('disabled')).toBeDefined()
  })

  test('editing starts from the type, keeps its kind, and patches without it', async () => {
    fake.one.mockResolvedValue(
      ok(monthly({ classTypes: [{ id: 'old', name: 'Old type', archived: true }] })),
    )
    fake.update.mockResolvedValue(ok(monthly()))
    const { wrapper } = await open('/admin/classes/memberships/m1')
    expect(fake.one).toHaveBeenCalledWith({ query: { id: 'm1' } })
    expect((wrapper.get('input[name=name]').element as HTMLInputElement).value).toBe('Bulanan 2x')
    expect((wrapper.get('input[name=priceMinor]').element as HTMLInputElement).value).toBe('450000')
    expect((wrapper.get('input[name=weeklyCap]').element as HTMLInputElement).value).toBe('2')
    expect(wrapper.find('[data-test="kind-pack"]').exists()).toBe(false)
    expect(wrapper.get('[data-test="kind-fixed"]').text()).toContain('Monthly')
    expect(wrapper.get('[data-test="class-type-old"]').element).toHaveProperty('checked', true)
    expect(wrapper.text()).toContain('Old type (Archived)')
    await wrapper.get('input[name=capped]').setValue(false)
    await wrapper.get('[data-test="save"]').trigger('submit')
    await flushPromises()
    expect(fake.update).toHaveBeenCalledWith({
      id: 'm1',
      name: 'Bulanan 2x',
      priceMinor: 450000,
      classTypeIds: ['old'],
      weeklyCap: null,
    })
  })

  test('editing a pack fills its fields', async () => {
    fake.one.mockResolvedValue(ok(pack({ absentConsumesCredit: true })))
    const { wrapper } = await open('/admin/classes/memberships/p1')
    expect((wrapper.get('input[name=credits]').element as HTMLInputElement).value).toBe('10')
    expect((wrapper.get('input[name=validDays]').element as HTMLInputElement).value).toBe('90')
    expect(wrapper.get('input[name=absentConsumesCredit]').element).toHaveProperty('checked', true)
  })

  test.each([
    [fail(409, 'name_taken'), 'already has this name', 'name'],
    [
      fail(422, 'validation_failed', [{ path: '/credits', message: 'x' }]),
      'From 1 to 500 sessions.',
      'credits',
    ],
    [fail(500), 'Something went wrong', null],
  ])('a refusal is explained at its field (%#)', async (reply, text, field) => {
    fake.create.mockResolvedValue(reply)
    const { wrapper } = await open('/admin/classes/memberships/new')
    await wrapper.get('[data-test="kind-pack"]').setValue(true)
    await fill(wrapper, 'input[name=name]', 'Paket')
    await fill(wrapper, 'input[name=priceMinor]', '1000')
    await fill(wrapper, 'input[name=credits]', 10)
    await fill(wrapper, 'input[name=validDays]', 30)
    await wrapper.get('[data-test="class-type-group"]').setValue(true)
    await wrapper.get('[data-test="save"]').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toContain(text)
    if (field) expect(wrapper.get(`input[name=${field}]`).attributes('aria-invalid')).toBe('true')
  })

  test('archive and restore', async () => {
    fake.one.mockResolvedValue(ok(monthly()))
    fake.archive.mockResolvedValueOnce(ok(monthly({ archived: true })))
    fake.archive.mockResolvedValueOnce(ok(monthly()))
    const { wrapper } = await open('/admin/classes/memberships/m1')
    await wrapper.get('[data-test="archive"]').trigger('click')
    await flushPromises()
    expect(fake.archive).toHaveBeenLastCalledWith({ id: 'm1', archived: true })
    expect(wrapper.find('[data-test="archived-note"]').exists()).toBe(true)
    await wrapper.get('[data-test="archive"]').trigger('click')
    await flushPromises()
    expect(fake.archive).toHaveBeenLastCalledWith({ id: 'm1', archived: false })
    expect(wrapper.find('[data-test="archived-note"]').exists()).toBe(false)
  })

  test('delete asks first; a type in use offers no delete', async () => {
    fake.one.mockResolvedValue(ok(monthly()))
    fake.remove.mockResolvedValue(ok({ deleted: true }))
    const { wrapper, router } = await open('/admin/classes/memberships/m1')
    await wrapper.get('[data-test="delete"]').trigger('click')
    expect(fake.remove).not.toHaveBeenCalled()
    expect(wrapper.get('[data-test="confirm-delete"]').text()).toContain('Delete "Bulanan 2x"?')
    await wrapper.get('[data-test="delete-no"]').trigger('click')
    expect(wrapper.find('[data-test="confirm-delete"]').exists()).toBe(false)
    await wrapper.get('[data-test="delete"]').trigger('click')
    await wrapper.get('[data-test="delete-yes"]').trigger('click')
    await flushPromises()
    expect(fake.remove).toHaveBeenCalledWith({ id: 'm1' })
    expect(router.currentRoute.value.name).toBe('admin.classes.memberships')

    wrapper.unmount()
    fake.one.mockResolvedValue(ok(monthly({ inUse: true })))
    const used = await open('/admin/classes/memberships/m1')
    expect(used.wrapper.find('[data-test="delete"]').exists()).toBe(false)
    expect(used.wrapper.find('[data-test="in-use"]').exists()).toBe(true)
  })

  test('a delete refused as in use is explained', async () => {
    fake.one.mockResolvedValue(ok(monthly()))
    fake.remove.mockResolvedValue(fail(409, 'in_use'))
    const { wrapper } = await open('/admin/classes/memberships/m1')
    await wrapper.get('[data-test="delete"]').trigger('click')
    await wrapper.get('[data-test="delete-yes"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toContain('archive it instead')
  })

  test('an unknown type says so', async () => {
    fake.one.mockResolvedValue(fail(404, 'not_found'))
    const { wrapper } = await open('/admin/classes/memberships/nope')
    expect(wrapper.find('[data-test="missing"]').exists()).toBe(true)
  })
})
