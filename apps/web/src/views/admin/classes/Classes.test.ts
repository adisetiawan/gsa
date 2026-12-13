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
  createType: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  updateType: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  archiveType: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  classes: vi.fn<(o: { query: Record<string, unknown> }) => Promise<Reply>>(),
  one: vi.fn<(o: { query: { id: string } }) => Promise<Reply>>(),
  create: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  update: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  archive: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  accounts: vi.fn<(o: { query: Record<string, unknown> }) => Promise<Reply>>(),
  levels: vi.fn<(o: { query: Record<string, unknown> }) => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: {
    api: {
      auth: { me: { get: fake.me }, logout: { post: async () => ok({ ok: true }) } },
      settings: { public: { get: async () => ok(null) } },
      admin: {
        'class-types': Object.assign(() => {}, {
          get: fake.types,
          post: fake.createType,
          patch: fake.updateType,
          archive: { post: fake.archiveType },
        }),
        classes: Object.assign(() => {}, {
          get: fake.classes,
          post: fake.create,
          patch: fake.update,
          one: { get: fake.one },
          archive: { post: fake.archive },
        }),
        accounts: Object.assign(() => {}, { get: fake.accounts }),
        levels: Object.assign(() => {}, { get: fake.levels }),
      },
    },
  },
}))

const type = (
  id: string,
  name: string,
  defaultCapacity: number,
  isBillable = true,
  archived = false,
) => ({
  id,
  name,
  defaultCapacity,
  isBillable,
  archived,
})
const TYPES = [
  type('group', 'Group', 12),
  type('private', 'Private 1-on-1', 1),
  type('trial', 'Trial', 6, false),
]
const klass = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  name: 'Balok Pemula',
  classType: TYPES[0],
  durationMinutes: 60,
  capacity: 12,
  level: null,
  coaches: [{ id: 'k1', name: 'Coach Dian' }],
  archived: false,
  ...over,
})

async function open(path: string) {
  fake.me.mockResolvedValue(
    ok({ id: 's1', name: 'Staf Ani', phone: '+6281200000002', roles: ['staff'] }),
  )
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
const value = (w: VueWrapper, selector: string) =>
  (w.get(selector).element as HTMLInputElement).value

const LEVELS = [
  { id: 'l1', name: 'Pemula 1', position: 1, archived: false },
  { id: 'l2', name: 'Pemula 2', position: 2, archived: false },
]

beforeEach(() => {
  fake.levels.mockImplementation(async () => ok({ items: [...LEVELS] }))
  fake.types.mockResolvedValue(ok({ items: TYPES }))
  fake.classes.mockResolvedValue(ok({ items: [klass()] }))
  fake.accounts.mockResolvedValue(
    ok({
      items: [
        { id: 'k1', name: 'Coach Dian' },
        { id: 'k2', name: 'Coach Eko' },
      ],
    }),
  )
})
afterEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = ''
})

describe('class list (CAT-2)', () => {
  test('each class with type, duration, capacity and coaches, linking to its page', async () => {
    const { wrapper } = await open('/admin/classes')
    expect(fake.classes).toHaveBeenCalledWith({ query: {} })
    const row = wrapper.get('[data-test=class]')
    expect(row.text()).toContain('Balok Pemula')
    expect(row.text()).toContain('Group')
    expect(row.text()).toContain('60 min · up to 12 members · Coach Dian')
    expect(row.attributes('href')).toBe('/admin/classes/c1')
    expect(wrapper.get('[data-test=new]').attributes('href')).toBe('/admin/classes/new')
  })

  test('a class with a level shows it', async () => {
    fake.classes.mockResolvedValue(
      ok({
        items: [
          klass({ level: { id: 'l1', name: 'Pemula 1', archived: false } }),
          klass({ id: 'c2' }),
        ],
      }),
    )
    const { wrapper } = await open('/admin/classes')
    expect(wrapper.findAll('[data-test=level]').map((l) => l.text())).toEqual(['Pemula 1'])
  })

  test('archived classes only on request, and marked', async () => {
    const { wrapper } = await open('/admin/classes')
    fake.classes.mockResolvedValue(ok({ items: [klass({ archived: true })] }))
    await wrapper.get('input[name=archived]').setValue(true)
    await flushPromises()
    expect(fake.classes).toHaveBeenLastCalledWith({ query: { includeArchived: true } })
    expect(wrapper.find('[data-test=archived]').exists()).toBe(true)
  })

  test('no classes says so', async () => {
    fake.classes.mockResolvedValue(ok({ items: [] }))
    const { wrapper } = await open('/admin/classes')
    expect(wrapper.find('[data-test=empty]').exists()).toBe(true)
  })
})

describe('class form', () => {
  test('a new class takes the type’s capacity until it is typed in, and needs a coach', async () => {
    fake.create.mockResolvedValue(ok(klass()))
    const { wrapper, router } = await open('/admin/classes/new')
    expect(fake.accounts).toHaveBeenCalledWith({ query: { role: 'coach' } })
    await fill(wrapper, 'input[name=name]', 'Balok Pemula')
    await fill(wrapper, 'select[name=classTypeId]', 'group')
    expect(value(wrapper, 'input[name=capacity]')).toBe('12')
    await fill(wrapper, 'select[name=classTypeId]', 'private')
    expect(value(wrapper, 'input[name=capacity]')).toBe('1')
    await fill(wrapper, 'input[name=capacity]', 3)
    await wrapper.get('input[name=capacity]').trigger('input')
    await fill(wrapper, 'select[name=classTypeId]', 'group')
    expect(value(wrapper, 'input[name=capacity]')).toBe('3')

    expect(wrapper.get('[data-test=save]').attributes('disabled')).toBeDefined()
    await wrapper.get('[data-test=coach-k2]').setValue(true)
    expect(wrapper.get('[data-test=save]').attributes('disabled')).toBeUndefined()
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.create).toHaveBeenCalledWith({
      name: 'Balok Pemula',
      classTypeId: 'group',
      durationMinutes: 60,
      capacity: 3,
      coachIds: ['k2'],
      levelId: null,
    })
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('admin.classes'))
  })

  test('a level is optional: picked, kept when archived, and cleared', async () => {
    fake.create.mockResolvedValue(ok(klass()))
    const { wrapper } = await open('/admin/classes/new')
    expect(value(wrapper, 'select[name=levelId]')).toBe('')
    expect(
      wrapper
        .get('select[name=levelId]')
        .findAll('option')
        .map((o) => o.text()),
    ).toEqual(['No level', 'Pemula 1', 'Pemula 2'])
    await fill(wrapper, 'input[name=name]', 'Balok')
    await fill(wrapper, 'select[name=classTypeId]', 'group')
    await fill(wrapper, 'select[name=levelId]', 'l2')
    await wrapper.get('[data-test=coach-k1]').setValue(true)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.create).toHaveBeenCalledWith(expect.objectContaining({ levelId: 'l2' }))
    wrapper.unmount()

    fake.one.mockResolvedValue(ok(klass({ level: { id: 'old', name: 'Lama', archived: true } })))
    fake.update.mockResolvedValue(fail(500))
    const edit = await open('/admin/classes/c1')
    expect(value(edit.wrapper, 'select[name=levelId]')).toBe('old')
    expect(edit.wrapper.get('select[name=levelId]').text()).toContain('Lama (Archived)')
    await fill(edit.wrapper, 'select[name=levelId]', '')
    await edit.wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.update).toHaveBeenCalledWith(expect.objectContaining({ levelId: null }))
    expect(LEVELS).toHaveLength(2)
  })

  test('editing starts from the class; an archived type stays selectable for it', async () => {
    fake.one.mockResolvedValue(ok(klass({ classType: type('old', 'Old type', 4, true, true) })))
    fake.update.mockResolvedValue(ok(klass()))
    const { wrapper } = await open('/admin/classes/c1')
    expect(fake.one).toHaveBeenCalledWith({ query: { id: 'c1' } })
    expect(value(wrapper, 'input[name=name]')).toBe('Balok Pemula')
    expect(value(wrapper, 'select[name=classTypeId]')).toBe('old')
    expect(wrapper.get('select[name=classTypeId]').text()).toContain('Old type (Archived)')
    expect((wrapper.get('[data-test=coach-k1]').element as HTMLInputElement).checked).toBe(true)
    // The saved capacity is kept when the type changes.
    await fill(wrapper, 'select[name=classTypeId]', 'trial')
    expect(value(wrapper, 'input[name=capacity]')).toBe('12')
    await fill(wrapper, 'input[name=durationMinutes]', 90)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'c1',
        classTypeId: 'trial',
        durationMinutes: 90,
        coachIds: ['k1'],
      }),
    )
  })

  test.each([
    [fail(409, 'name_taken'), 'Another class already has this name', 'name'],
    [
      fail(422, 'validation_failed', [{ path: '/durationMinutes', message: 'x' }]),
      'Between 15 minutes and 8 hours',
      'durationMinutes',
    ],
    [
      fail(422, 'validation_failed', [{ path: '/classTypeId', message: 'x' }]),
      'not archived',
      'classTypeId',
    ],
    [
      fail(422, 'validation_failed', [{ path: '/levelId', message: 'x' }]),
      'Choose a level',
      'levelId',
    ],
  ])('%o is explained at its field', async (reply, message, field) => {
    fake.one.mockResolvedValue(ok(klass()))
    fake.update.mockResolvedValue(reply)
    const { wrapper } = await open('/admin/classes/c1')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toContain(message)
    expect(wrapper.get(`[name=${field}]`).attributes('aria-invalid')).toBe('true')
  })

  test('archive and restore from the class page', async () => {
    fake.one.mockResolvedValue(ok(klass()))
    fake.archive
      .mockResolvedValueOnce(ok(klass({ archived: true })))
      .mockResolvedValueOnce(ok(klass()))
    const { wrapper } = await open('/admin/classes/c1')
    expect(wrapper.get('[data-test=archive]').text()).toBe('Archive')
    await wrapper.get('[data-test=archive]').trigger('click')
    await flushPromises()
    expect(fake.archive).toHaveBeenLastCalledWith({ id: 'c1', archived: true })
    expect(wrapper.find('[data-test=archived-note]').exists()).toBe(true)
    await wrapper.get('[data-test=archive]').trigger('click')
    await flushPromises()
    expect(fake.archive).toHaveBeenLastCalledWith({ id: 'c1', archived: false })
    expect(wrapper.find('[data-test=archived-note]').exists()).toBe(false)
  })

  test('without coach accounts, the form says where to add one', async () => {
    fake.accounts.mockResolvedValue(ok({ items: [] }))
    const { wrapper } = await open('/admin/classes/new')
    expect(wrapper.find('[data-test=no-coaches]').exists()).toBe(true)
  })

  test('an unknown class says so', async () => {
    fake.one.mockResolvedValue(fail(404, 'not_found'))
    const { wrapper } = await open('/admin/classes/zz')
    expect(wrapper.find('[data-test=missing]').exists()).toBe(true)
    expect(wrapper.find('form').exists()).toBe(false)
  })
})

describe('class types (CAT-1)', () => {
  test('lists types with capacity and billable; adds one', async () => {
    fake.createType.mockResolvedValue(ok(type('semi', 'Semi private', 3)))
    const { wrapper } = await open('/admin/classes/types')
    const rows = wrapper.findAll('[data-test=type]')
    expect(rows.map((r) => r.text().split('Default')[0]?.trim())).toEqual([
      'Group',
      'Private 1-on-1',
      'Trial',
    ])
    expect(rows[2]?.text()).toContain('Not billable')
    expect(rows[0]?.text()).toContain('Default capacity 12 · Billable')

    await wrapper.get('[data-test=new-type]').trigger('click')
    await fill(wrapper, 'input[name=typeName]', 'Semi private')
    await fill(wrapper, 'input[name=defaultCapacity]', 3)
    await wrapper.get('[data-test=type-form]').trigger('submit')
    await flushPromises()
    expect(fake.createType).toHaveBeenCalledWith({
      name: 'Semi private',
      defaultCapacity: 3,
      isBillable: true,
    })
    expect(wrapper.find('[data-test=type-form]').exists()).toBe(false)
    expect(fake.types).toHaveBeenCalledTimes(2)
  })

  test('edits a type from its row; a taken name is explained', async () => {
    fake.updateType
      .mockResolvedValueOnce(fail(409, 'name_taken'))
      .mockResolvedValueOnce(ok(type('trial', 'Coba', 6, true)))
    const { wrapper } = await open('/admin/classes/types')
    await wrapper.findAll('[data-test=edit-type]')[2]?.trigger('click')
    expect(value(wrapper, 'input[name=typeName]')).toBe('Trial')
    expect((wrapper.get('input[name=isBillable]').element as HTMLInputElement).checked).toBe(false)
    await fill(wrapper, 'input[name=typeName]', 'Group')
    await wrapper.get('[data-test=type-form]').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toContain('Another class type already has this name')
    await fill(wrapper, 'input[name=typeName]', 'Coba')
    await wrapper.get('input[name=isBillable]').setValue(true)
    await wrapper.get('[data-test=type-form]').trigger('submit')
    await flushPromises()
    expect(fake.updateType).toHaveBeenLastCalledWith({
      id: 'trial',
      name: 'Coba',
      defaultCapacity: 6,
      isBillable: true,
    })
  })

  test('archives a type, and shows archived ones on request', async () => {
    fake.archiveType.mockResolvedValue(ok(type('trial', 'Trial', 6, false, true)))
    const { wrapper } = await open('/admin/classes/types')
    await wrapper.findAll('[data-test=archive-type]')[2]?.trigger('click')
    await flushPromises()
    expect(fake.archiveType).toHaveBeenCalledWith({ id: 'trial', archived: true })
    await wrapper.get('input[name=archived]').setValue(true)
    await flushPromises()
    expect(fake.types).toHaveBeenLastCalledWith({ query: { includeArchived: true } })
  })

  test('the tabs link the two pages', async () => {
    const { wrapper } = await open('/admin/classes/types')
    expect(wrapper.get('[data-test="tab-admin.classes"]').attributes('href')).toBe('/admin/classes')
    expect(wrapper.get('[data-test="tab-admin.classes.types"]').attributes('aria-current')).toBe(
      'page',
    )
  })
})
