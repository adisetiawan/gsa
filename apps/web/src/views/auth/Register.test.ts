import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import App from '@/App.vue'
import { createAppI18n } from '@/i18n'
import { createAppRouter } from '@/router'
import { useRegistrationStore } from '@/stores/registration'
import { useSessionStore } from '@/stores/session'

type Reply = { data: unknown; error: { status: number; value?: unknown } | null }
const fake = vi.hoisted(() => ({
  me: vi.fn<() => Promise<Reply>>(),
  login: vi.fn<(body: unknown) => Promise<Reply>>(),
  request: vi.fn<(body: { phone: string }) => Promise<Reply>>(),
  verify: vi.fn<(body: { phone: string; code: string }) => Promise<Reply>>(),
  complete: vi.fn<(body: { grant: string; name: string; pin: string }) => Promise<Reply>>(),
  listMembers: vi.fn<(o: unknown) => Promise<Reply>>(),
  addMember: vi.fn<(body: Record<string, unknown>) => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: {
    api: {
      auth: {
        me: { get: fake.me },
        login: { post: fake.login },
        logout: { post: async () => ({ data: { ok: true }, error: null }) },
        register: {
          request: { post: fake.request },
          verify: { post: fake.verify },
          complete: { post: fake.complete },
        },
      },
      members: { get: fake.listMembers, post: fake.addMember },
      settings: { public: { get: async () => ({ data: null, error: null }) } },
    },
  },
}))

const SARI = { id: 'a9', name: 'Ibu Sari', phone: '+6281255550001', roles: ['holder'] }
const ok = (data: unknown): Reply => ({ data, error: null })
const fail = (status: number, code?: string, details?: unknown): Reply => ({
  data: null,
  error: {
    status,
    value: code ? { code, message: code, ...(details ? { details } : {}) } : undefined,
  },
})
const member = (over: Record<string, unknown> = {}) => ({
  id: 'm1',
  memberNo: 'GSA-0001',
  name: 'Nadia',
  dateOfBirth: '2017-05-14',
  gender: 'female',
  isKid: true,
  medicalNotes: '',
  emergencyName: 'Pak Andi',
  emergencyPhone: '+6281311112222',
  status: 'pending',
  createdAt: '2026-03-04T00:00:00Z',
  ...over,
})

async function open(path: string, signedIn: typeof SARI | null = null) {
  fake.me.mockResolvedValue(signedIn ? ok(signedIn) : fail(401))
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
  return { wrapper, router, session }
}

const type = async (w: VueWrapper, selector: string, value: string) => {
  await w.get(selector).setValue(value)
  await flushPromises()
}
const alert = (w: VueWrapper) => w.get('[role=alert]').text()
const at = (router: Awaited<ReturnType<typeof open>>['router'], name: string) =>
  vi.waitFor(() => expect(router.currentRoute.value.name).toBe(name))
const step = (w: VueWrapper) => w.get('[data-test=step]').text()

async function atAccountStep() {
  const opened = await open('/register')
  await type(opened.wrapper, 'input[name=phone]', '0812 5555 0001')
  await opened.wrapper.get('form').trigger('submit')
  await flushPromises()
  await type(opened.wrapper, 'input[name=code]', '123456')
  return opened
}

beforeEach(() => {
  fake.request.mockResolvedValue(ok({ expiresInSeconds: 300 }))
  fake.verify.mockResolvedValue(ok({ grant: 'reg-1' }))
  fake.complete.mockResolvedValue(ok(SARI))
  fake.listMembers.mockResolvedValue(ok({ items: [] }))
})
afterEach(() => {
  vi.resetAllMocks()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('register: steps 1–3', () => {
  test('number → code → name and PIN creates the Account and moves on to Members', async () => {
    const { wrapper, router, session } = await open('/register')
    expect(step(wrapper)).toBe('Step 1 of 4')

    await type(wrapper, 'input[name=phone]', '0812 5555 0001')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.request).toHaveBeenCalledWith({ phone: '0812 5555 0001' })
    expect(step(wrapper)).toBe('Step 2 of 4')
    expect(wrapper.get('[data-test=sent]').text()).toContain('0812 5555 0001')

    await type(wrapper, 'input[name=code]', '123456')
    expect(fake.verify).toHaveBeenCalledWith({ phone: '0812 5555 0001', code: '123456' })
    expect(step(wrapper)).toBe('Step 3 of 4')
    expect(document.activeElement?.getAttribute('name')).toBe('name')

    await type(wrapper, 'input[name=name]', 'Ibu Sari')
    await type(wrapper, 'input[name=new-pin]', '2468')
    await type(wrapper, 'input[name=repeat-pin]', '2468')

    expect(fake.complete).toHaveBeenCalledWith({ grant: 'reg-1', name: 'Ibu Sari', pin: '2468' })
    expect(session.account?.name).toBe('Ibu Sari')
    await at(router, 'register.members')
    expect(useRegistrationStore().grant).toBeNull()
  })

  test('a number with an Account is sent to login, number filled in', async () => {
    fake.request.mockResolvedValue(fail(409, 'phone_taken'))
    const { wrapper, router } = await open('/register')
    await type(wrapper, 'input[name=phone]', '0812 5555 0001')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(alert(wrapper)).toContain('already has an account')
    await wrapper.get('[data-test=to-login]').trigger('click')
    await at(router, 'login')
    await flushPromises()
    expect((wrapper.get('input[name=phone]').element as HTMLInputElement).value).toBe(
      '0812 5555 0001',
    )
  })

  test('a wrong code clears the boxes and stays on step 2', async () => {
    fake.verify.mockResolvedValue(fail(422, 'invalid_code'))
    const { wrapper } = await atAccountStep()
    expect(alert(wrapper)).toContain('Wrong code')
    expect(step(wrapper)).toBe('Step 2 of 4')
    expect((wrapper.get('input[name=code]').element as HTMLInputElement).value).toBe('')
  })

  test('different PINs are caught before anything is sent', async () => {
    const { wrapper } = await atAccountStep()
    await type(wrapper, 'input[name=name]', 'Ibu Sari')
    await type(wrapper, 'input[name=new-pin]', '2468')
    await type(wrapper, 'input[name=repeat-pin]', '1357')
    expect(alert(wrapper)).toBe('The PINs do not match.')
    expect(fake.complete).not.toHaveBeenCalled()
  })

  test('no name, no account', async () => {
    const { wrapper } = await atAccountStep()
    await type(wrapper, 'input[name=new-pin]', '2468')
    await type(wrapper, 'input[name=repeat-pin]', '2468')
    expect(fake.complete).not.toHaveBeenCalled()
  })

  test('an expired step starts again from the number', async () => {
    fake.complete.mockResolvedValue(fail(422, 'grant_expired'))
    const { wrapper } = await atAccountStep()
    await type(wrapper, 'input[name=name]', 'Ibu Sari')
    await type(wrapper, 'input[name=new-pin]', '2468')
    await type(wrapper, 'input[name=repeat-pin]', '2468')
    expect(alert(wrapper)).toContain('expired')
    await wrapper.get('[data-test=restart]').trigger('click')
    expect(step(wrapper)).toBe('Step 1 of 4')
  })

  test('an Account made meanwhile for the number points to login', async () => {
    fake.complete.mockResolvedValue(fail(409, 'phone_taken'))
    const { wrapper } = await atAccountStep()
    await type(wrapper, 'input[name=name]', 'Ibu Sari')
    await type(wrapper, 'input[name=new-pin]', '2468')
    await type(wrapper, 'input[name=repeat-pin]', '2468')
    expect(wrapper.find('[data-test=to-login]').exists()).toBe(true)
  })

  test('login links to registration and carries the number', async () => {
    const { wrapper, router } = await open('/login')
    await type(wrapper, 'input[name=phone]', '0812 5555 0001')
    await wrapper.get('[data-test=register]').trigger('click')
    await at(router, 'register')
    await flushPromises()
    expect((wrapper.get('input[name=phone]').element as HTMLInputElement).value).toBe(
      '0812 5555 0001',
    )
  })

  test('signed-in users are not shown registration; step 4 needs a sign-in', async () => {
    const signedIn = await open('/register', SARI)
    expect(signedIn.router.currentRoute.value.name).toBe('home')
    signedIn.wrapper.unmount()

    const out = await open('/register/members')
    expect(out.router.currentRoute.value.name).toBe('login')
  })
})

describe('register: step 4, Members', () => {
  async function fill(w: VueWrapper, over: { self?: boolean; name?: string } = {}) {
    if (over.self) await w.get('[data-test=kind-self]').setValue(true)
    if (over.name !== undefined) await type(w, 'input[name=name]', over.name)
    else if (!over.self) await type(w, 'input[name=name]', 'Nadia')
    await type(w, 'input[name=dateOfBirth]', '2017-05-14')
    await w.get('[data-test=gender-female]').setValue(true)
    await type(w, 'textarea[name=medicalNotes]', 'Asma ringan')
    await type(w, 'input[name=emergencyName]', 'Pak Andi')
    await type(w, 'input[name=emergencyPhone]', '0813 1111 2222')
  }

  test('adds a kid: listed as pending with its number, and the form clears for the next', async () => {
    fake.addMember.mockResolvedValue(ok(member()))
    const { wrapper } = await open('/register/members', SARI)
    expect(step(wrapper)).toBe('Step 4 of 4')
    expect(wrapper.get('[data-test=done]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-test=add]').attributes('disabled')).toBeDefined()

    await fill(wrapper)
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(fake.addMember).toHaveBeenCalledWith({
      name: 'Nadia',
      dateOfBirth: '2017-05-14',
      gender: 'female',
      isKid: true,
      medicalNotes: 'Asma ringan',
      emergencyName: 'Pak Andi',
      emergencyPhone: '0813 1111 2222',
    })
    const row = wrapper.get('[data-test=member]')
    expect(row.text()).toContain('Nadia')
    expect(row.text()).toContain('GSA-0001')
    expect(row.text()).toContain('Pending')
    expect(wrapper.get('[data-test=added]').text()).toBe('Nadia has been added.')
    expect(wrapper.find('[data-test=pending-note]').exists()).toBe(true)
    expect((wrapper.get('input[name=name]').element as HTMLInputElement).value).toBe('')
    expect(
      wrapper
        .findAll('input[type=radio][name^=gender]')
        .some((r) => (r.element as HTMLInputElement).checked),
    ).toBe(false)
    expect(wrapper.get('[data-test=done]').attributes('disabled')).toBeUndefined()
  })

  test('adding yourself fills in your name; once added, only kids can follow', async () => {
    fake.addMember.mockResolvedValue(ok(member({ name: 'Ibu Sari', isKid: false })))
    const { wrapper } = await open('/register/members', SARI)
    await wrapper.get('[data-test=kind-self]').setValue(true)
    await flushPromises()
    expect((wrapper.get('input[name=name]').element as HTMLInputElement).value).toBe('Ibu Sari')

    await fill(wrapper, { self: true })
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.addMember.mock.calls[0]?.[0]).toMatchObject({ name: 'Ibu Sari', isKid: false })
    expect(wrapper.get('[data-test=kind-self]').attributes('disabled')).toBeDefined()
    expect((wrapper.get('[data-test=kind-kid]').element as HTMLInputElement).checked).toBe(true)
  })

  test('Members added earlier are listed, and a self profile blocks another', async () => {
    fake.listMembers.mockResolvedValue(ok({ items: [member({ isKid: false, name: 'Ibu Sari' })] }))
    const { wrapper } = await open('/register/members', SARI)
    expect(wrapper.findAll('[data-test=member]')).toHaveLength(1)
    expect(wrapper.get('[data-test=kind-self]').attributes('disabled')).toBeDefined()
  })

  test('every field but the optional health notes is needed, gender included', async () => {
    const { wrapper } = await open('/register/members', SARI)
    await type(wrapper, 'input[name=name]', 'Nadia')
    await type(wrapper, 'input[name=dateOfBirth]', '2017-05-14')
    await type(wrapper, 'input[name=emergencyName]', 'Pak Andi')
    await type(wrapper, 'input[name=emergencyPhone]', '0813 1111 2222')
    const add = () => wrapper.get('[data-test=add]').attributes('disabled')
    expect(add()).toBeDefined()
    await wrapper.get('form').trigger('submit')
    expect(fake.addMember).not.toHaveBeenCalled()

    await wrapper.get('[data-test=gender-male]').setValue(true)
    expect(add()).toBeUndefined()
  })

  test('a refused field is named and marked', async () => {
    fake.addMember.mockResolvedValue(
      fail(422, 'validation_failed', [{ path: '/emergencyPhone', message: 'x' }]),
    )
    const { wrapper } = await open('/register/members', SARI)
    await fill(wrapper)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(alert(wrapper)).toBe('Not a valid emergency contact number.')
    expect(wrapper.get('input[name=emergencyPhone]').attributes('aria-invalid')).toBe('true')
    expect(wrapper.get('input[name=dateOfBirth]').attributes('aria-invalid')).toBe('false')
  })

  test('a second self profile is explained', async () => {
    fake.addMember.mockResolvedValue(fail(409, 'self_exists'))
    const { wrapper } = await open('/register/members', SARI)
    await fill(wrapper, { self: true })
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(alert(wrapper)).toContain('Another adult needs an account')
  })

  test('done goes to the holder home', async () => {
    fake.listMembers.mockResolvedValue(ok({ items: [member()] }))
    const { wrapper, router } = await open('/register/members', SARI)
    await wrapper.get('[data-test=done]').trigger('click')
    await at(router, 'home')
  })
})
