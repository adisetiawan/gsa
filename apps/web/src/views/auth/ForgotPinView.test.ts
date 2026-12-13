import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import App from '@/App.vue'
import { createAppI18n } from '@/i18n'
import { createAppRouter } from '@/router'
import { usePinResetStore } from '@/stores/pinReset'
import { useSessionStore } from '@/stores/session'

type Reply = { data: unknown; error: { status: number; value?: unknown } | null }
const fake = vi.hoisted(() => ({
  me: vi.fn<() => Promise<Reply>>(),
  login: vi.fn<(body: { phone: string; pin: string }) => Promise<Reply>>(),
  request: vi.fn<(body: { phone: string }) => Promise<Reply>>(),
  verify: vi.fn<(body: { phone: string; code: string }) => Promise<Reply>>(),
  reset: vi.fn<(body: { grant: string; pin: string }) => Promise<Reply>>(),
  inviteVerify: vi.fn<(body: { phone: string; code: string }) => Promise<Reply>>(),
  inviteSetPin: vi.fn<(body: { grant: string; pin: string }) => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: {
    api: {
      auth: {
        me: { get: fake.me },
        login: { post: fake.login },
        logout: { post: async () => ({ data: { ok: true }, error: null }) },
        'forgot-pin': {
          request: { post: fake.request },
          verify: { post: fake.verify },
          reset: { post: fake.reset },
        },
        invite: { verify: { post: fake.inviteVerify }, 'set-pin': { post: fake.inviteSetPin } },
      },
      settings: { public: { get: async () => ({ data: null, error: null }) } },
      // The holder home a signed-in user lands on.
      members: Object.assign(() => {}, { get: async () => ({ data: { items: [] }, error: null }) }),
    },
  },
}))

const HOLDER = { id: 'a2', name: 'Pak Budi', phone: '+6281111111111', roles: ['holder'] }
const fail = (status: number, code?: string): Reply => ({
  data: null,
  error: { status, value: code ? { code, message: code } : undefined },
})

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

/** Phone sent, code screen showing. */
async function atCodeStep() {
  const opened = await open('/forgot-pin')
  await type(opened.wrapper, 'input[name=phone]', '0811 1111 1111')
  await opened.wrapper.get('form').trigger('submit')
  await flushPromises()
  return opened
}

beforeEach(() => {
  fake.me.mockResolvedValue(fail(401))
  fake.request.mockResolvedValue({ data: { expiresInSeconds: 300 }, error: null })
  fake.verify.mockResolvedValue({ data: { grant: 'g-1' }, error: null })
  fake.reset.mockResolvedValue({ data: HOLDER, error: null })
  fake.inviteVerify.mockResolvedValue({ data: { grant: 'inv-1' }, error: null })
  fake.inviteSetPin.mockResolvedValue({ data: HOLDER, error: null })
})
afterEach(() => {
  vi.resetAllMocks()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('forgot PIN', () => {
  test('number → code → new PIN signs in and lands on the role home', async () => {
    const { wrapper, router, session } = await atCodeStep()
    expect(fake.request).toHaveBeenCalledWith({ phone: '0811 1111 1111' })
    expect(wrapper.get('[data-test=sent]').text()).toContain('0811 1111 1111')
    expect(wrapper.get('input[name=code]').attributes('autocomplete')).toBe('one-time-code')

    // Six digits submit on their own.
    await type(wrapper, 'input[name=code]', '123456')
    expect(fake.verify).toHaveBeenCalledWith({ phone: '0811 1111 1111', code: '123456' })
    await at(router, 'set-pin')
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('input[name=new-pin]').element)

    await type(wrapper, 'input[name=new-pin]', '4321')
    expect(document.activeElement).toBe(wrapper.get('input[name=repeat-pin]').element)
    await type(wrapper, 'input[name=repeat-pin]', '4321')

    expect(fake.reset).toHaveBeenCalledWith({ grant: 'g-1', pin: '4321' })
    expect(session.account?.name).toBe('Pak Budi')
    // The spent grant does not linger in memory.
    expect(usePinResetStore().grant).toBeNull()
    await at(router, 'home')
  })

  test('the grant never appears in the URL', async () => {
    const { wrapper, router } = await atCodeStep()
    await type(wrapper, 'input[name=code]', '123456')
    await at(router, 'set-pin')
    expect(router.currentRoute.value.fullPath).toBe('/set-pin')
  })

  test.each([
    [fail(429, 'too_many_codes'), 'Too many codes requested. Try again in an hour.'],
    [fail(502, 'code_not_sent'), 'The code could not be sent. Try again later.'],
    [fail(422, 'invalid_phone'), 'That is not a valid phone number.'],
  ])('a refused request stays on the number step with a message', async (reply, message) => {
    fake.request.mockResolvedValue(reply)
    const { wrapper } = await atCodeStep()
    expect(alert(wrapper)).toBe(message)
    expect(wrapper.find('input[name=code]').exists()).toBe(false)
  })

  test('a wrong code says so and clears the boxes for another try', async () => {
    fake.verify.mockResolvedValue(fail(422, 'invalid_code'))
    const { wrapper, router } = await atCodeStep()

    await type(wrapper, 'input[name=code]', '000000')

    expect(alert(wrapper)).toBe('Wrong code. Check the WhatsApp message and try again.')
    expect((wrapper.get('input[name=code]').element as HTMLInputElement).value).toBe('')
    expect(wrapper.get('input[name=code]').attributes('aria-invalid')).toBe('true')
    expect(router.currentRoute.value.name).toBe('forgot-pin')
  })

  test('an expired or spent code asks for a new one', async () => {
    fake.verify.mockResolvedValue(fail(422, 'code_expired'))
    const { wrapper } = await atCodeStep()
    await type(wrapper, 'input[name=code]', '123456')
    expect(alert(wrapper)).toContain('Send a new code')
  })

  test('"send a new code" waits 60 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { wrapper } = await atCodeStep()
    const resend = () => wrapper.get('[data-test=resend]')
    expect(resend().attributes('disabled')).toBeDefined()
    expect(resend().text()).toBe('New code in 60s')

    await vi.advanceTimersByTimeAsync(59_000)
    expect(resend().attributes('disabled')).toBeDefined()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(resend().attributes('disabled')).toBeUndefined()

    await resend().trigger('click')
    await flushPromises()
    expect(fake.request).toHaveBeenCalledTimes(2)
    expect(resend().attributes('disabled')).toBeDefined()
  })

  test('another number goes back to the first step', async () => {
    const { wrapper } = await atCodeStep()
    await wrapper.get('[data-test=change]').trigger('click')
    expect(wrapper.find('input[name=phone]').exists()).toBe(true)
  })

  test('the number typed on the login page is carried over', async () => {
    const { wrapper, router } = await open('/login')
    await type(wrapper, 'input[name=phone]', '0811 1111 1111')
    await wrapper.get('[data-test=forgot]').trigger('click')
    await at(router, 'forgot-pin')
    await flushPromises()
    expect((wrapper.get('input[name=phone]').element as HTMLInputElement).value).toBe(
      '0811 1111 1111',
    )
  })
})

describe('set PIN', () => {
  test('opened without a verified code, it offers to start again', async () => {
    const { wrapper } = await open('/set-pin')
    expect(alert(wrapper)).toContain('expired')
    expect(wrapper.find('input[name=new-pin]').exists()).toBe(false)
    expect(wrapper.get('[data-test=restart]').attributes('href')).toBe('/forgot-pin')
  })

  test('PINs that differ are not sent', async () => {
    const { wrapper, router } = await atCodeStep()
    await type(wrapper, 'input[name=code]', '123456')
    await at(router, 'set-pin')
    await flushPromises()

    await type(wrapper, 'input[name=new-pin]', '4321')
    await type(wrapper, 'input[name=repeat-pin]', '4322')

    expect(fake.reset).not.toHaveBeenCalled()
    expect(alert(wrapper)).toBe('The PINs do not match.')
    expect((wrapper.get('input[name=repeat-pin]').element as HTMLInputElement).value).toBe('')
  })

  test('a grant that expired meanwhile offers to start again', async () => {
    fake.reset.mockResolvedValue(fail(422, 'grant_expired'))
    const { wrapper, router } = await atCodeStep()
    await type(wrapper, 'input[name=code]', '123456')
    await at(router, 'set-pin')
    await flushPromises()

    await type(wrapper, 'input[name=new-pin]', '4321')
    await type(wrapper, 'input[name=repeat-pin]', '4321')

    expect(alert(wrapper)).toContain('expired')
    expect(router.currentRoute.value.name).toBe('set-pin')
  })
})

describe('invite', () => {
  async function enterInvite(code = '654321') {
    const opened = await open('/invite')
    await type(opened.wrapper, 'input[name=phone]', '0811 1111 1111')
    await type(opened.wrapper, 'input[name=code]', code)
    return opened
  }

  test('number + invite code → choose a PIN, through the invite endpoints', async () => {
    const { wrapper, router, session } = await enterInvite()
    expect(fake.inviteVerify).toHaveBeenCalledWith({ phone: '0811 1111 1111', code: '654321' })
    expect(fake.verify).not.toHaveBeenCalled()
    await at(router, 'set-pin')
    await flushPromises()

    await type(wrapper, 'input[name=new-pin]', '2468')
    await type(wrapper, 'input[name=repeat-pin]', '2468')

    expect(fake.inviteSetPin).toHaveBeenCalledWith({ grant: 'inv-1', pin: '2468' })
    expect(fake.reset).not.toHaveBeenCalled()
    expect(session.account?.name).toBe('Pak Budi')
    await at(router, 'home')
  })

  test('the code waits for a phone number', async () => {
    const { wrapper } = await open('/invite')
    await type(wrapper, 'input[name=code]', '654321')
    expect(fake.inviteVerify).not.toHaveBeenCalled()
  })

  test('a wrong code says so and clears the boxes', async () => {
    fake.inviteVerify.mockResolvedValue(fail(422, 'invalid_code'))
    const { wrapper } = await enterInvite()
    expect(alert(wrapper)).toContain('Wrong code')
    expect((wrapper.get('input[name=code]').element as HTMLInputElement).value).toBe('')
  })

  test('an expired invite offers a new code through forgot-PIN, keeping the number', async () => {
    fake.inviteVerify.mockResolvedValue(fail(422, 'code_expired'))
    const { wrapper, router } = await enterInvite()
    expect(alert(wrapper)).toContain('expired')

    await wrapper.get('[data-test=new-code]').trigger('click')
    await at(router, 'forgot-pin')
    await flushPromises()
    expect((wrapper.get('input[name=phone]').element as HTMLInputElement).value).toBe(
      '0811 1111 1111',
    )
  })

  test('after an invite, a forgot-PIN code goes back to the forgot-PIN endpoints', async () => {
    const first = await enterInvite()
    await at(first.router, 'set-pin')
    first.wrapper.unmount()

    const { wrapper, router } = await atCodeStep()
    await type(wrapper, 'input[name=code]', '123456')
    await at(router, 'set-pin')
    await flushPromises()
    await type(wrapper, 'input[name=new-pin]', '4321')
    await type(wrapper, 'input[name=repeat-pin]', '4321')
    expect(fake.reset).toHaveBeenCalledWith({ grant: 'g-1', pin: '4321' })
  })
})
