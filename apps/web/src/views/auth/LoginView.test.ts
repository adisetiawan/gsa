import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import App from '@/App.vue'
import { createAppI18n } from '@/i18n'
import { createAppRouter } from '@/router'
import { useSessionStore } from '@/stores/session'

type Reply = { data: unknown; error: { status: number } | null }
const fake = vi.hoisted(() => ({
  me: vi.fn<() => Promise<Reply>>(),
  login: vi.fn<(body: { phone: string; pin: string }) => Promise<Reply>>(),
  logout: vi.fn<() => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: {
    api: {
      auth: { me: { get: fake.me }, login: { post: fake.login }, logout: { post: fake.logout } },
      settings: { public: { get: async () => ({ data: null, error: null }) } },
      members: Object.assign(() => {}, { get: async () => ({ data: { items: [] }, error: null }) }),
      admin: {
        whatsapp: Object.assign(() => {}, {
          get: async () => ({ data: { state: 'not_configured', account: null }, error: null }),
        }),
        // The admin page a signed-in owner may land on.
        dashboard: Object.assign(() => {}, {
          get: async () => ({ data: null, error: null }),
        }),
        members: Object.assign(() => {}, {
          get: async () => ({
            data: { items: [], total: 0, counts: { pending: 0, active: 0, inactive: 0 } },
            error: null,
          }),
        }),
        'membership-types': Object.assign(() => {}, {
          get: async () => ({ data: { items: [] }, error: null }),
        }),
      },
    },
  },
}))

const OWNER = { id: 'a1', name: 'Ibu Rina', phone: '+6281234567890', roles: ['owner'] }

async function open(path: string) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const session = useSessionStore()
  const router = createAppRouter(
    createMemoryHistory(),
    () => (session.account ? session.roles : null),
    session.load(),
  )
  await router.push(path)
  const wrapper = mount(App, { global: { plugins: [pinia, createAppI18n('en'), router] } })
  await flushPromises()
  return { wrapper, router, session }
}

async function signIn(wrapper: Awaited<ReturnType<typeof open>>['wrapper'], pin = '1234') {
  await wrapper.get('input[name=phone]').setValue('0812 3456 7890')
  await wrapper.get('input[name=pin]').setValue(pin)
  await wrapper.get('form').trigger('submit')
  await flushPromises()
}

beforeEach(() => {
  fake.me.mockResolvedValue({ data: null, error: { status: 401 } })
  fake.logout.mockResolvedValue({ data: { ok: true }, error: null })
})
afterEach(() => vi.resetAllMocks())

describe('login', () => {
  test('signs in and lands on the role home', async () => {
    fake.login.mockResolvedValue({ data: OWNER, error: null })
    const { wrapper, router } = await open('/login')

    await signIn(wrapper)

    expect(fake.login).toHaveBeenCalledWith({ phone: '0812 3456 7890', pin: '1234' })
    // The first visit to a lazily loaded page takes a moment longer than a flush.
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('admin.dashboard'))
  })

  test.each([
    [['coach'], 'coach.today'],
    [['holder'], 'home'],
    [['holder', 'coach'], 'coach.today'],
    [['staff', 'holder'], 'admin.dashboard'],
  ])('roles %j land on %s', async (roles, home) => {
    fake.login.mockResolvedValue({ data: { ...OWNER, roles }, error: null })
    const { wrapper, router } = await open('/login')
    await signIn(wrapper)
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe(home))
  })

  test('the fourth PIN digit signs in without pressing the button', async () => {
    fake.login.mockResolvedValue({ data: OWNER, error: null })
    const { wrapper, router } = await open('/login')
    await wrapper.get('input[name=phone]').setValue('0812 3456 7890')
    await wrapper.get('input[name=pin]').setValue('123')
    await flushPromises()
    expect(fake.login).not.toHaveBeenCalled()

    await wrapper.get('input[name=pin]').setValue('1234')
    await flushPromises()

    expect(fake.login).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('admin.dashboard'))
  })

  test('without a phone number the PIN does not submit', async () => {
    const { wrapper } = await open('/login')
    await wrapper.get('input[name=pin]').setValue('1234')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.login).not.toHaveBeenCalled()
  })

  test('goes back to the page that asked for sign-in', async () => {
    fake.login.mockResolvedValue({ data: OWNER, error: null })
    const { wrapper, router } = await open('/admin/whatsapp')
    expect(router.currentRoute.value.name).toBe('login')

    await signIn(wrapper)

    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/admin/whatsapp'))
  })

  test('an off-site redirect is ignored', async () => {
    fake.login.mockResolvedValue({ data: OWNER, error: null })
    const { wrapper, router } = await open('/login?redirect=//evil.example/x')
    await signIn(wrapper)
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('admin.dashboard'))
  })

  test.each([
    [401, 'Wrong phone number or PIN.'],
    [429, 'Too many attempts. Wait 15 minutes and try again.'],
    [500, 'Something went wrong. Try again.'],
  ])('a %i shows a message and clears the PIN', async (status, message) => {
    fake.login.mockResolvedValue({ data: null, error: { status } })
    const { wrapper, router } = await open('/login')

    await signIn(wrapper, '0000')

    expect(wrapper.get('[role=alert]').text()).toBe(message)
    expect((wrapper.get('input[name=pin]').element as HTMLInputElement).value).toBe('')
    expect(router.currentRoute.value.name).toBe('login')
  })
})

describe('session', () => {
  test('an existing session is restored before the first page is guarded', async () => {
    // The server answers only after navigation has started.
    let answer: (r: Reply) => void = () => {}
    fake.me.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    setTimeout(() => answer({ data: OWNER, error: null }), 20)

    const { router } = await open('/admin/whatsapp')

    expect(router.currentRoute.value.name).toBe('admin.whatsapp')
  })

  test('signing out ends the session and returns to login', async () => {
    fake.me.mockResolvedValue({ data: OWNER, error: null })
    const { wrapper, router, session } = await open('/admin/members')

    await wrapper.get('[data-test=logout]').trigger('click')
    await flushPromises()

    expect(fake.logout).toHaveBeenCalled()
    expect(session.account).toBeNull()
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('login'))
  })
})
