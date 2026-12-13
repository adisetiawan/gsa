import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, test, vi } from 'vitest'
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
  list: vi.fn<() => Promise<Reply>>(),
  add: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  one: vi.fn<(o: { query: { id: string } }) => Promise<Reply>>(),
  update: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  avatar: vi.fn<(b: { id: string; file: File }) => Promise<Reply>>(),
  adminOne: vi.fn<(o: { query: { id: string } }) => Promise<Reply>>(),
  adminUpdate: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: {
    api: {
      auth: { me: { get: fake.me }, logout: { post: async () => ok({ ok: true }) } },
      settings: { public: { get: async () => ok(null) } },
      members: Object.assign(() => {}, {
        get: fake.list,
        post: fake.add,
        patch: fake.update,
        one: { get: fake.one },
        avatar: { post: fake.avatar },
      }),
      admin: {
        members: Object.assign(() => {}, { patch: fake.adminUpdate, one: { get: fake.adminOne } }),
        memberships: Object.assign(() => {}, {
          get: async () => ({ data: { items: [] }, error: null }),
        }),
      },
    },
  },
}))

const member = (over: Record<string, unknown> = {}) => ({
  id: 'm1',
  memberNo: 'GSA-0001',
  name: 'Nadia Putri',
  dateOfBirth: '2017-05-14',
  gender: 'female',
  isKid: true,
  medicalNotes: 'Asma ringan',
  emergencyName: 'Pak Andi',
  emergencyPhone: '+6281311112222',
  status: 'pending',
  avatarUrl: null,
  createdAt: '2026-03-04T00:00:00Z',
  ...over,
})

async function open(path: string, roles = ['holder']) {
  fake.me.mockResolvedValue(ok({ id: 'a1', name: 'Ibu Sari', phone: '+6281255550001', roles }))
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
const choose = async (w: VueWrapper, file: File) => {
  const input = w.get('input[name=avatar]')
  Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
  await input.trigger('change')
  await flushPromises()
}
const jpeg = (bytes = 1000) =>
  new File([new Uint8Array(bytes)], 'nadia.jpg', { type: 'image/jpeg' })

afterEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = ''
})

describe('holder home (MEM-5)', () => {
  test('lists the Account’s Members with photo or initials, linking to each', async () => {
    fake.list.mockResolvedValue(
      ok({
        items: [
          member(),
          member({
            id: 'm2',
            name: 'Ibu Sari',
            isKid: false,
            status: 'active',
            avatarUrl: '/api/members/avatar?file=x.webp',
          }),
        ],
      }),
    )
    const { wrapper } = await open('/')
    expect(wrapper.get('h1').text()).toBe('Hello, Ibu Sari')
    const rows = wrapper.findAll('[data-test=member]')
    expect(rows.map((r) => r.attributes('href'))).toEqual(['/members/m1', '/members/m2'])
    expect(rows[0]?.get('[data-test=avatar]').text()).toBe('NP')
    expect(rows[1]?.get('img').attributes('src')).toBe('/api/members/avatar?file=x.webp')
    expect(rows[0]?.get('[data-test=status]').text()).toBe('Pending')
    expect(wrapper.find('[data-test=pending-note]').exists()).toBe(true)
    expect(wrapper.get('[data-test=new]').attributes('href')).toBe('/members/new')
  })

  test('no Members yet says so', async () => {
    fake.list.mockResolvedValue(ok({ items: [] }))
    const { wrapper } = await open('/')
    expect(wrapper.find('[data-test=empty]').exists()).toBe(true)
    expect(wrapper.find('[data-test=pending-note]').exists()).toBe(false)
  })
})

describe('holder Member page', () => {
  test('the form starts from the Member, asks nothing about kid-or-adult, and saves only a change', async () => {
    fake.one.mockResolvedValue(ok(member()))
    fake.update.mockResolvedValue(ok(member({ name: 'Nadia Putri Ayu' })))
    const { wrapper } = await open('/members/m1')
    expect(fake.one).toHaveBeenCalledWith({ query: { id: 'm1' } })
    expect(wrapper.get('[data-test=progress]').attributes('href')).toBe('/members/m1/progress')
    expect(wrapper.find('[data-test=kind-kid]').exists()).toBe(false)
    expect((wrapper.get('input[name=name]').element as HTMLInputElement).value).toBe('Nadia Putri')
    expect((wrapper.get('textarea[name=medicalNotes]').element as HTMLTextAreaElement).value).toBe(
      'Asma ringan',
    )
    expect(wrapper.get('[data-test=add]').attributes('disabled')).toBeDefined()

    await type(wrapper, 'input[name=name]', 'Nadia Putri Ayu')
    expect(wrapper.get('[data-test=add]').attributes('disabled')).toBeUndefined()
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(fake.update).toHaveBeenCalledWith({
      id: 'm1',
      name: 'Nadia Putri Ayu',
      dateOfBirth: '2017-05-14',
      gender: 'female',
      medicalNotes: 'Asma ringan',
      emergencyName: 'Pak Andi',
      emergencyPhone: '+6281311112222',
    })
    expect(wrapper.get('h1').text()).toBe('Nadia Putri Ayu')
    expect(wrapper.find('[data-test=saved]').exists()).toBe(true)
    // The form now starts from what was saved: nothing to save again.
    expect(wrapper.get('[data-test=add]').attributes('disabled')).toBeDefined()
  })

  test('after saving, the form shows what the server stored (a normalised phone)', async () => {
    fake.one.mockResolvedValue(ok(member()))
    fake.update.mockResolvedValue(ok(member({ emergencyPhone: '+6281399998888' })))
    const { wrapper } = await open('/members/m1')
    await type(wrapper, 'input[name=emergencyPhone]', '0813 9999 8888')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect((wrapper.get('input[name=emergencyPhone]').element as HTMLInputElement).value).toBe(
      '+6281399998888',
    )
    expect(wrapper.get('[data-test=add]').attributes('disabled')).toBeDefined()
  })

  test('a refused field is named and marked', async () => {
    fake.one.mockResolvedValue(ok(member()))
    fake.update.mockResolvedValue(
      fail(422, 'validation_failed', [{ path: '/emergencyPhone', message: 'x' }]),
    )
    const { wrapper } = await open('/members/m1')
    await type(wrapper, 'input[name=emergencyPhone]', '12')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toBe('Not a valid emergency contact number.')
    expect(wrapper.get('input[name=emergencyPhone]').attributes('aria-invalid')).toBe('true')
  })

  test('another Account’s Member (404) says not found', async () => {
    fake.one.mockResolvedValue(fail(404, 'not_found'))
    const { wrapper } = await open('/members/zz')
    expect(wrapper.find('[data-test=missing]').exists()).toBe(true)
  })
})

describe('avatar picker (MEM-6)', () => {
  test('uploads the chosen photo and shows it', async () => {
    fake.one.mockResolvedValue(ok(member()))
    fake.avatar.mockResolvedValue(ok({ avatarUrl: '/api/members/avatar?file=new.webp' }))
    const { wrapper } = await open('/members/m1')
    expect(wrapper.get('[data-test=pick-avatar]').text()).toBe('Add photo')
    const file = jpeg()
    await choose(wrapper, file)
    expect(fake.avatar).toHaveBeenCalledWith({ id: 'm1', file })
    expect(wrapper.get('[data-test=avatar] img').attributes('src')).toBe(
      '/api/members/avatar?file=new.webp',
    )
    expect(wrapper.get('[data-test=pick-avatar]').text()).toBe('Change photo')
  })

  test.each([
    ['a GIF', new File(['x'], 'a.gif', { type: 'image/gif' }), 'Use a JPEG, PNG or WebP photo.'],
    ['over 5 MB', jpeg(5 * 1024 * 1024 + 1), 'The photo is larger than 5 MB.'],
  ])('%s is refused before uploading', async (_, file, message) => {
    fake.one.mockResolvedValue(ok(member()))
    const { wrapper } = await open('/members/m1')
    await choose(wrapper, file)
    expect(fake.avatar).not.toHaveBeenCalled()
    expect(wrapper.get('[role=alert]').text()).toBe(message)
  })

  test.each([
    [fail(422, 'unsupported_image'), 'Use a JPEG, PNG or WebP photo.'],
    [fail(500), 'The photo could not be uploaded. Try again.'],
  ])('a refused upload %o is explained', async (reply, message) => {
    fake.one.mockResolvedValue(ok(member()))
    fake.avatar.mockResolvedValue(reply)
    const { wrapper } = await open('/members/m1')
    await choose(wrapper, jpeg())
    expect(wrapper.get('[role=alert]').text()).toBe(message)
    expect(wrapper.find('[data-test=avatar] img').exists()).toBe(false)
  })
})

describe('holder adds a Member', () => {
  test('adds a kid and opens its page', async () => {
    fake.list.mockResolvedValue(ok({ items: [member({ isKid: false, name: 'Ibu Sari' })] }))
    fake.add.mockResolvedValue(ok(member({ id: 'm9', name: 'Dimas' })))
    fake.one.mockResolvedValue(ok(member({ id: 'm9', name: 'Dimas' })))
    const { wrapper, router } = await open('/members/new')
    expect(wrapper.get('[data-test=kind-self]').attributes('disabled')).toBeDefined()
    await type(wrapper, 'input[name=name]', 'Dimas')
    await type(wrapper, 'input[name=dateOfBirth]', '2019-07-07')
    await wrapper.get('[data-test=gender-male]').setValue(true)
    await type(wrapper, 'input[name=emergencyName]', 'Ibu Sari')
    await type(wrapper, 'input[name=emergencyPhone]', '0812 5555 0001')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.add).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Dimas', isKid: true, gender: 'male' }),
    )
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/members/m9'))
  })
})

test('a second own profile is explained', async () => {
  fake.list.mockResolvedValue(ok({ items: [] }))
  fake.add.mockResolvedValue(fail(409, 'self_exists'))
  const { wrapper } = await open('/members/new')
  await wrapper.get('[data-test=kind-self]').setValue(true)
  await type(wrapper, 'input[name=dateOfBirth]', '1988-01-02')
  await wrapper.get('[data-test=gender-female]').setValue(true)
  await type(wrapper, 'input[name=emergencyName]', 'Pak Andi')
  await type(wrapper, 'input[name=emergencyPhone]', '0813 1111 2222')
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(wrapper.get('[role=alert]').text()).toContain('Your own profile is already here')
})

describe('admin Member page: editing', () => {
  const detail = () => ({
    ...member(),
    holder: { id: 'a1', name: 'Ibu Sari', phone: '+6281255550001' },
    others: [],
  })

  test('edit opens the form; saving updates the page and closes it', async () => {
    fake.adminOne.mockResolvedValue(ok(detail()))
    fake.adminUpdate.mockResolvedValue(ok(member({ emergencyName: 'Ibu Sari' })))
    const { wrapper } = await open('/admin/members/m1', ['staff'])
    expect(wrapper.find('form').exists()).toBe(false)
    await wrapper.get('[data-test=edit]').trigger('click')
    await type(wrapper, 'input[name=emergencyName]', 'Ibu Sari')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.adminUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'm1', emergencyName: 'Ibu Sari' }),
    )
    expect(fake.adminUpdate.mock.calls[0]?.[0]).not.toHaveProperty('isKid')
    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.find('[data-test=saved]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Ibu Sari ·')
    // The holder link survives the save.
    expect(wrapper.get('[data-test=holder]').attributes('href')).toBe('/admin/accounts/a1')
  })

  test('cancel closes the form without saving; admins get the photo picker too', async () => {
    fake.adminOne.mockResolvedValue(ok(detail()))
    const { wrapper } = await open('/admin/members/m1', ['staff'])
    expect(wrapper.find('[data-test=pick-avatar]').exists()).toBe(true)
    await wrapper.get('[data-test=edit]').trigger('click')
    await wrapper.get('[data-test=cancel]').trigger('click')
    expect(wrapper.find('form').exists()).toBe(false)
    expect(fake.adminUpdate).not.toHaveBeenCalled()
  })
})
