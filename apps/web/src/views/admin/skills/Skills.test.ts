import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import App from '@/App.vue'
import { createAppI18n } from '@/i18n'
import { createAppRouter } from '@/router'
import { useSessionStore } from '@/stores/session'

type Reply = { data: unknown; error: { status: number; value?: unknown } | null }
type Fn = (b: Record<string, unknown>) => Promise<Reply>
const ok = (data: unknown): Reply => ({ data, error: null })
const fail = (status: number, code?: string, details?: unknown): Reply => ({
  data: null,
  error: {
    status,
    value: code ? { code, message: code, ...(details ? { details } : {}) } : undefined,
  },
})

const fake = vi.hoisted(() => {
  const endpoint = () => ({
    get: vi.fn<(o: { query: Record<string, unknown> }) => Promise<Reply>>(),
    post: vi.fn<Fn>(),
    patch: vi.fn<Fn>(),
    archive: vi.fn<Fn>(),
  })
  return {
    me: vi.fn<() => Promise<Reply>>(),
    levels: endpoint(),
    reorder: vi.fn<Fn>(),
    categories: endpoint(),
    skills: endpoint(),
  }
})
vi.mock('@/api/client', () => {
  const mount = (e: typeof fake.levels, extra = {}) =>
    Object.assign(() => {}, {
      get: e.get,
      post: e.post,
      patch: e.patch,
      archive: { post: e.archive },
      ...extra,
    })
  return {
    api: {
      api: {
        auth: { me: { get: fake.me }, logout: { post: async () => ok({ ok: true }) } },
        settings: { public: { get: async () => ok(null) } },
        admin: {
          levels: mount(fake.levels, { reorder: { post: fake.reorder } }),
          'skill-categories': mount(fake.categories),
          skills: mount(fake.skills),
        },
      },
    },
  }
})

const level = (id: string, name: string, position: number, archived = false) => ({
  id,
  name,
  position,
  archived,
})
const category = (id: string, name: string, archived = false) => ({ id, name, archived })
const LEVELS = [level('l1', 'Pemula 1', 1), level('l2', 'Pemula 2', 2), level('l3', 'Madya', 3)]
const CATEGORIES = [category('c1', 'Balok'), category('c2', 'Lantai')]
const skill = (
  id: string,
  name: string,
  cat = CATEGORIES[0],
  lvl: unknown = null,
  archived = false,
) => ({
  id,
  name,
  category: cat,
  level: lvl,
  archived,
})
const SKILLS = [
  skill('s1', 'Jalan di balok', CATEGORIES[0], LEVELS[0]),
  skill('s2', 'Kayang', CATEGORIES[1]),
  skill('s3', 'Roll depan', CATEGORIES[1], LEVELS[1]),
]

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
const texts = (w: VueWrapper, selector: string) => w.findAll(selector).map((e) => e.text())
const fill = async (w: VueWrapper, selector: string, value: string) => {
  await w.get(selector).setValue(value)
  await flushPromises()
}

beforeEach(() => {
  fake.levels.get.mockImplementation(async () => ok({ items: [...LEVELS] }))
  fake.categories.get.mockImplementation(async () => ok({ items: [...CATEGORIES] }))
  fake.skills.get.mockImplementation(async () => ok({ items: [...SKILLS] }))
})
afterEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = ''
})

describe('skills (CAT-4)', () => {
  test('grouped by category, with their level; the nav and tab are current', async () => {
    const { wrapper } = await open('/admin/skills')
    expect(texts(wrapper, '[data-test=category]')).toEqual(['Balok', 'Lantai'])
    expect(
      wrapper
        .findAll('[data-test=group]')
        .map((g) => g.findAll('[data-test=name]').map((n) => n.text())),
    ).toEqual([['Jalan di balok'], ['Kayang', 'Roll depan']])
    expect(texts(wrapper, '[data-test=level]')).toEqual(['Pemula 1', 'Pemula 2'])
    expect(wrapper.get('aside [aria-current="page"]').text()).toBe('Skills')
    expect(wrapper.get('[data-test="tab-admin.skills"]').attributes('aria-current')).toBe('page')
  })

  test('filter by level, or no level; archived on request', async () => {
    const { wrapper } = await open('/admin/skills')
    expect(fake.skills.get).toHaveBeenLastCalledWith({ query: {} })
    expect(
      wrapper
        .get('select[name=levelFilter]')
        .findAll('option')
        .map((o) => o.text()),
    ).toEqual(['All levels', 'Pemula 1', 'Pemula 2', 'Madya', 'No level'])
    await fill(wrapper, 'select[name=levelFilter]', 'l2')
    expect(fake.skills.get).toHaveBeenLastCalledWith({ query: { levelId: 'l2' } })
    await fill(wrapper, 'select[name=levelFilter]', 'none')
    await wrapper.get('input[name=archived]').setValue(true)
    await flushPromises()
    expect(fake.skills.get).toHaveBeenLastCalledWith({
      query: { includeArchived: true, levelId: 'none' },
    })
  })

  test('adds a skill in a category, with or without a level', async () => {
    fake.skills.post.mockResolvedValue(ok(SKILLS[0]))
    const { wrapper } = await open('/admin/skills')
    await wrapper.get('[data-test=new]').trigger('click')
    await fill(wrapper, 'input[name=name]', 'Handstand')
    expect(wrapper.get('[data-test=save]').attributes('disabled')).toBeDefined()
    await wrapper.get('form').trigger('submit')
    expect(fake.skills.post).not.toHaveBeenCalled()
    await fill(wrapper, 'select[name=categoryId]', 'c2')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.skills.post).toHaveBeenCalledWith({
      name: 'Handstand',
      categoryId: 'c2',
      levelId: null,
    })
    expect(wrapper.find('[data-test=form]').exists()).toBe(false)
    expect(fake.skills.get).toHaveBeenCalledTimes(2)

    await wrapper.get('[data-test=new]').trigger('click')
    await fill(wrapper, 'input[name=name]', 'Split')
    await fill(wrapper, 'select[name=categoryId]', 'c2')
    await fill(wrapper, 'select[name=levelId]', 'l3')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.skills.post).toHaveBeenLastCalledWith({
      name: 'Split',
      categoryId: 'c2',
      levelId: 'l3',
    })
  })

  test('edits a skill from its row; its archived category and level stay choosable', async () => {
    const old = skill('s9', 'Lompat', category('cx', 'Lama', true), level('lx', 'Dulu', 9, true))
    fake.skills.get.mockResolvedValue(ok({ items: [old] }))
    fake.skills.patch.mockResolvedValue(ok(old))
    const { wrapper } = await open('/admin/skills')
    expect(wrapper.get('[data-test=category]').text()).toBe('Lama (Archived)')
    await wrapper.get('[data-test=edit]').trigger('click')
    expect((wrapper.get('select[name=categoryId]').element as HTMLSelectElement).value).toBe('cx')
    expect((wrapper.get('select[name=levelId]').element as HTMLSelectElement).value).toBe('lx')
    expect(wrapper.get('select[name=levelId]').text()).toContain('Dulu (Archived)')
    await fill(wrapper, 'input[name=name]', 'Lompat jauh')
    await fill(wrapper, 'select[name=levelId]', '')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.skills.patch).toHaveBeenCalledWith({
      id: 's9',
      name: 'Lompat jauh',
      categoryId: 'cx',
      levelId: null,
    })
    // A new skill does not offer them.
    await wrapper.get('[data-test=new]').trigger('click')
    expect(wrapper.get('select[name=categoryId]').text()).not.toContain('Lama')
    expect(CATEGORIES).toHaveLength(2)
  })

  test.each([
    [fail(409, 'name_taken'), 'already has a skill with this name', 'name'],
    [
      fail(422, 'validation_failed', [{ path: '/levelId', message: 'x' }]),
      'Choose a level',
      'levelId',
    ],
    [fail(500), 'Something went wrong', null],
  ])('a refusal is explained (%#)', async (reply, text, field) => {
    fake.skills.post.mockResolvedValue(reply)
    const { wrapper } = await open('/admin/skills')
    await wrapper.get('[data-test=new]').trigger('click')
    await fill(wrapper, 'input[name=name]', 'X')
    await fill(wrapper, 'select[name=categoryId]', 'c1')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toContain(text)
    if (field) expect(wrapper.get(`[name=${field}]`).attributes('aria-invalid')).toBe('true')
  })

  test('archives and restores a skill', async () => {
    fake.skills.archive.mockResolvedValue(ok(SKILLS[0]))
    fake.skills.get.mockResolvedValue(ok({ items: [skill('s1', 'A', CATEGORIES[0], null, true)] }))
    const { wrapper } = await open('/admin/skills')
    await wrapper.get('[data-test=archive]').trigger('click')
    await flushPromises()
    expect(fake.skills.archive).toHaveBeenCalledWith({ id: 's1', archived: false })
  })

  test('without categories, adding waits and says where to start', async () => {
    fake.categories.get.mockResolvedValue(ok({ items: [] }))
    fake.skills.get.mockResolvedValue(ok({ items: [] }))
    const { wrapper } = await open('/admin/skills')
    expect(wrapper.get('[data-test=new]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-test=no-categories] a').attributes('href')).toBe(
      '/admin/skills/categories',
    )
    expect(wrapper.find('[data-test=empty]').exists()).toBe(true)
  })
})

describe('levels', () => {
  test('numbered in order; up and down send the whole new order', async () => {
    fake.reorder.mockResolvedValue(ok({ items: LEVELS }))
    fake.levels.get.mockResolvedValue(ok({ items: [...LEVELS, level('l4', 'Lama', 4, true)] }))
    const { wrapper } = await open('/admin/skills/levels')
    expect(texts(wrapper, '[data-test=name]')).toEqual(['Pemula 1', 'Pemula 2', 'Madya', 'Lama'])
    const ups = wrapper.findAll('[data-test=up]')
    const downs = wrapper.findAll('[data-test=down]')
    expect(ups).toHaveLength(3)
    expect(ups[0]?.attributes('disabled')).toBeDefined()
    expect(downs[2]?.attributes('disabled')).toBeDefined()
    expect(downs[1]?.attributes('disabled')).toBeUndefined()
    expect(ups[1]?.attributes('aria-label')).toBe('Move Pemula 2 up')

    await ups[2]?.trigger('click')
    await flushPromises()
    expect(fake.reorder).toHaveBeenLastCalledWith({ ids: ['l1', 'l3', 'l2'] })
    await wrapper.findAll('[data-test=down]')[0]?.trigger('click')
    await flushPromises()
    expect(fake.reorder).toHaveBeenLastCalledWith({ ids: ['l2', 'l1', 'l3'] })
    expect(fake.levels.get).toHaveBeenCalledTimes(3)
  })

  test('a refused reorder is explained and the list reloaded', async () => {
    fake.reorder.mockResolvedValue(fail(422, 'validation_failed'))
    const { wrapper } = await open('/admin/skills/levels')
    await wrapper.findAll('[data-test=down]')[0]?.trigger('click')
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toContain('order was not saved')
    expect(fake.levels.get).toHaveBeenCalledTimes(2)
  })

  test('adds, renames and archives; a taken name is explained', async () => {
    fake.levels.post.mockResolvedValue(ok(LEVELS[0]))
    fake.levels.patch.mockResolvedValue(fail(409, 'name_taken'))
    fake.levels.archive.mockResolvedValue(ok(LEVELS[0]))
    const { wrapper } = await open('/admin/skills/levels')
    await wrapper.get('[data-test=new]').trigger('click')
    await fill(wrapper, 'input[name=itemName]', 'Mahir')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.levels.post).toHaveBeenCalledWith({ name: 'Mahir' })
    expect(wrapper.find('[data-test=form]').exists()).toBe(false)

    await wrapper.findAll('[data-test=edit]')[1]?.trigger('click')
    expect((wrapper.get('input[name=itemName]').element as HTMLInputElement).value).toBe('Pemula 2')
    await fill(wrapper, 'input[name=itemName]', 'Madya')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.levels.patch).toHaveBeenCalledWith({ id: 'l2', name: 'Madya' })
    expect(wrapper.get('[role=alert]').text()).toContain('already used')
    expect(wrapper.get('input[name=itemName]').attributes('aria-invalid')).toBe('true')

    await wrapper.findAll('[data-test=archive]')[0]?.trigger('click')
    await flushPromises()
    expect(fake.levels.archive).toHaveBeenCalledWith({ id: 'l1', archived: true })
  })

  test('archived ones on request; none says so', async () => {
    fake.levels.get.mockResolvedValue(ok({ items: [] }))
    const { wrapper } = await open('/admin/skills/levels')
    expect(wrapper.find('[data-test=empty]').text()).toBe('No levels yet.')
    await wrapper.get('input[name=archived]').setValue(true)
    await flushPromises()
    expect(fake.levels.get).toHaveBeenLastCalledWith({ query: { includeArchived: true } })
  })
})

describe('skill categories', () => {
  test('listed without order buttons; added, renamed and restored', async () => {
    fake.categories.get.mockResolvedValue(
      ok({ items: [...CATEGORIES, category('c3', 'Lama', true)] }),
    )
    fake.categories.post.mockResolvedValue(ok(CATEGORIES[0]))
    fake.categories.patch.mockResolvedValue(ok(CATEGORIES[0]))
    fake.categories.archive.mockResolvedValue(ok(CATEGORIES[0]))
    const { wrapper } = await open('/admin/skills/categories')
    expect(texts(wrapper, '[data-test=name]')).toEqual(['Balok', 'Lantai', 'Lama'])
    expect(wrapper.find('[data-test=up]').exists()).toBe(false)
    expect(
      wrapper.get('[data-test="tab-admin.skills.categories"]').attributes('aria-current'),
    ).toBe('page')

    await wrapper.get('[data-test=new]').trigger('click')
    await fill(wrapper, 'input[name=itemName]', 'Palang')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.categories.post).toHaveBeenCalledWith({ name: 'Palang' })

    await wrapper.findAll('[data-test=edit]')[0]?.trigger('click')
    await fill(wrapper, 'input[name=itemName]', 'Balok keseimbangan')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.categories.patch).toHaveBeenCalledWith({ id: 'c1', name: 'Balok keseimbangan' })

    await wrapper.findAll('[data-test=archive]')[2]?.trigger('click')
    await flushPromises()
    expect(fake.categories.archive).toHaveBeenCalledWith({ id: 'c3', archived: false })
  })
})
