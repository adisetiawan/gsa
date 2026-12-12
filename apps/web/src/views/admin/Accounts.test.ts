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
const fail = (status: number, code?: string): Reply => ({
  data: null,
  error: { status, value: code ? { code, message: code } : undefined },
})

const fake = vi.hoisted(() => ({
  me: vi.fn<() => Promise<Reply>>(),
  list: vi.fn<(o: { query: Record<string, string> }) => Promise<Reply>>(),
  one: vi.fn<(o: { query: { id: string } }) => Promise<Reply>>(),
  create: vi.fn<(b: unknown) => Promise<Reply>>(),
  update: vi.fn<(b: unknown) => Promise<Reply>>(),
  invite: vi.fn<(b: unknown) => Promise<Reply>>(),
  reset: vi.fn<(b: unknown) => Promise<Reply>>(),
  phoneCode: vi.fn<(b: unknown) => Promise<Reply>>(),
  phone: vi.fn<(b: unknown) => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: {
    api: {
      auth: { me: { get: fake.me }, logout: { post: async () => ok({ ok: true }) } },
      settings: { public: { get: async () => ok(null) } },
      admin: {
        accounts: Object.assign(() => {}, {
          get: fake.list,
          post: fake.create,
          patch: fake.update,
          one: { get: fake.one },
          invite: { post: fake.invite },
          'reset-pin': { post: fake.reset },
          phone: Object.assign(() => {}, { post: fake.phone, code: { post: fake.phoneCode } }),
        }),
      },
    },
  },
}))

const me = (roles: string[]) => ({ id: 'me', name: 'Me', phone: '+6281200000000', roles })
const COACH = {
  id: 'c1',
  name: 'Coach Dodi',
  phone: '+6281200000003',
  roles: ['coach'],
  hasPin: true,
  locked: false,
  createdAt: '2026-03-01T00:00:00Z',
}
const STAFF = { ...COACH, id: 's1', name: 'Staf Ani', roles: ['staff'] }

async function open(path: string, roles: string[]) {
  fake.me.mockResolvedValue(ok(me(roles)))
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
  await vi.waitFor(() => expect(wrapper.find('main section').exists()).toBe(true))
  await flushPromises()
  return { wrapper, router }
}
const checked = (w: VueWrapper) =>
  w
    .findAll('fieldset input[type=checkbox]')
    .map((c) => [c.attributes('name'), (c.element as HTMLInputElement).checked])

beforeEach(() => {
  fake.list.mockResolvedValue(ok({ items: [COACH, STAFF] }))
  fake.one.mockImplementation(async ({ query }) =>
    query.id === 's1' ? ok(STAFF) : query.id === 'c1' ? ok(COACH) : fail(404, 'not_found'),
  )
})
afterEach(() => {
  vi.resetAllMocks()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('list', () => {
  test('shows each Account with roles and PIN/lock state, and links to it', async () => {
    fake.list.mockResolvedValue(ok({ items: [{ ...COACH, hasPin: false, locked: true }] }))
    const { wrapper } = await open('/admin/accounts', ['staff'])

    const row = wrapper.get('[data-test=account]')
    expect(row.text()).toContain('Coach Dodi')
    expect(row.text()).toContain('+6281200000003')
    expect(row.find('[data-test=no-pin]').exists()).toBe(true)
    expect(row.find('[data-test=locked]').exists()).toBe(true)
    expect(row.attributes('href')).toBe('/admin/accounts/c1')
  })

  test('search waits for typing to pause; the role filter applies at once', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { wrapper } = await open('/admin/accounts', ['staff'])
    fake.list.mockClear()

    await wrapper.get('input[name=q]').setValue('dod')
    expect(fake.list).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(250)
    expect(fake.list).toHaveBeenLastCalledWith({ query: { q: 'dod' } })

    await wrapper.get('select[name=role]').setValue('coach')
    expect(fake.list).toHaveBeenLastCalledWith({ query: { q: 'dod', role: 'coach' } })
  })

  test('an empty result says so', async () => {
    fake.list.mockResolvedValue(ok({ items: [] }))
    const { wrapper } = await open('/admin/accounts', ['owner'])
    expect(wrapper.find('[data-test=empty]').exists()).toBe(true)
  })
})

describe('new account', () => {
  test('staff are offered coach and holder only', async () => {
    const { wrapper } = await open('/admin/accounts/new', ['staff'])
    expect(checked(wrapper).map(([n]) => n)).toEqual(['role-coach', 'role-holder'])
  })

  test('the owner is offered every role', async () => {
    const { wrapper } = await open('/admin/accounts/new', ['owner'])
    expect(checked(wrapper).map(([n]) => n)).toEqual([
      'role-owner',
      'role-staff',
      'role-coach',
      'role-holder',
    ])
  })

  test('creates the Account and opens it, saying whether the invite went out', async () => {
    fake.create.mockResolvedValue(ok({ account: COACH, invite: { sent: false } }))
    const { wrapper, router } = await open('/admin/accounts/new', ['staff'])

    await wrapper.get('input[name=name]').setValue('Coach Dodi')
    await wrapper.get('input[name=phone]').setValue('0812 0000 0003')
    await wrapper.get('input[name=role-coach]').setValue(true)
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(fake.create).toHaveBeenCalledWith({
      name: 'Coach Dodi',
      phone: '0812 0000 0003',
      roles: ['coach'],
    })
    await vi.waitFor(() =>
      expect(router.currentRoute.value.fullPath).toBe('/admin/accounts/c1?invite=failed'),
    )
    await flushPromises()
    expect(wrapper.get('[data-test=notice]').text()).toContain('could not be sent')
  })

  test('no role, or a taken number, is explained', async () => {
    fake.create.mockResolvedValue(fail(409, 'phone_taken'))
    const { wrapper } = await open('/admin/accounts/new', ['staff'])
    await wrapper.get('input[name=name]').setValue('X')
    await wrapper.get('input[name=phone]').setValue('0812 0000 0003')

    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toBe('Choose at least one role.')
    expect(fake.create).not.toHaveBeenCalled()

    await wrapper.get('input[name=role-holder]').setValue(true)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toContain('already has an account')
  })
})

describe('account page', () => {
  test('staff cannot edit a staff Account; the page says so', async () => {
    const { wrapper } = await open('/admin/accounts/s1', ['staff'])
    expect(wrapper.find('[data-test=owner-only]').exists()).toBe(true)
    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.find('[data-test=reset]').exists()).toBe(false)
  })

  test('renames and changes roles; save is enabled only after a change', async () => {
    fake.update.mockResolvedValue(ok({ ...COACH, name: 'Coach D.', roles: ['coach', 'holder'] }))
    const { wrapper } = await open('/admin/accounts/c1', ['staff'])
    expect(wrapper.get('[data-test=save]').attributes('disabled')).toBeDefined()

    await wrapper.get('input[name=name]').setValue('Coach D.')
    await wrapper.get('input[name=role-holder]').setValue(true)
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(fake.update).toHaveBeenCalledWith({
      id: 'c1',
      name: 'Coach D.',
      roles: ['coach', 'holder'],
    })
    expect(wrapper.get('h1').text()).toBe('Coach D.')
    expect(wrapper.text()).toContain('Saved.')
  })

  test('the last owner is explained', async () => {
    fake.one.mockResolvedValue(ok({ ...COACH, roles: ['owner'] }))
    fake.update.mockResolvedValue(fail(409, 'last_owner'))
    const { wrapper } = await open('/admin/accounts/c1', ['owner'])
    await wrapper.get('input[name=role-owner]').setValue(false)
    await wrapper.get('input[name=role-staff]').setValue(true)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toBe('The club needs at least one owner.')
  })

  test('an Account without a PIN can be sent the invite again', async () => {
    fake.one.mockResolvedValue(ok({ ...COACH, hasPin: false }))
    fake.invite.mockResolvedValue(ok({ sent: true }))
    const { wrapper } = await open('/admin/accounts/c1', ['staff'])
    await wrapper.get('[data-test=resend]').trigger('click')
    await flushPromises()
    expect(fake.invite).toHaveBeenCalledWith({ id: 'c1' })
    expect(wrapper.get('[data-test=notice]').text()).toBe('Invite sent by WhatsApp.')
  })

  test('only the owner sees reset PIN, and it asks first', async () => {
    const staff = await open('/admin/accounts/c1', ['staff'])
    expect(staff.wrapper.find('[data-test=reset]').exists()).toBe(false)
    // This Account has a PIN: there is no invite to resend.
    expect(staff.wrapper.find('[data-test=resend]').exists()).toBe(false)
    staff.wrapper.unmount()

    fake.reset.mockResolvedValue(ok({ sent: true, code: null }))
    const { wrapper } = await open('/admin/accounts/c1', ['owner'])
    await wrapper.get('[data-test=reset]').trigger('click')
    expect(fake.reset).not.toHaveBeenCalled()
    await wrapper.get('[data-test=reset-confirm]').trigger('click')
    await flushPromises()
    expect(fake.reset).toHaveBeenCalledWith({ id: 'c1' })
    expect(wrapper.get('[data-test=notice]').text()).toBe('PIN cleared and a new invite sent.')
    expect(wrapper.find('[data-test=handover]').exists()).toBe(false)
  })

  test('when WhatsApp fails, the reset shows the code to hand over', async () => {
    fake.reset.mockResolvedValue(ok({ sent: false, code: '482913', expiresInSeconds: 259200 }))
    const { wrapper } = await open('/admin/accounts/c1', ['owner'])
    await wrapper.get('[data-test=reset]').trigger('click')
    await wrapper.get('[data-test=reset-confirm]').trigger('click')
    await flushPromises()
    const box = wrapper.get('[data-test=handover]')
    expect(box.text()).toContain('482913')
    expect(box.text()).toContain('72 hours')
  })

  test('changing the number: code to the new number, then confirm', async () => {
    fake.phoneCode.mockResolvedValue(ok({ expiresInSeconds: 300 }))
    fake.phone.mockResolvedValue(ok({ ...COACH, phone: '+6285700001111' }))
    const { wrapper } = await open('/admin/accounts/c1', ['staff'])

    await wrapper.get('[data-test=change-phone]').trigger('click')
    await wrapper.get('input[name=new-phone]').setValue('0857 0000 1111')
    await (wrapper.get('input[name=new-phone]').element as HTMLInputElement).form?.requestSubmit()
    await flushPromises()
    expect(fake.phoneCode).toHaveBeenCalledWith({ id: 'c1', phone: '0857 0000 1111' })

    await wrapper.get('input[name=code]').setValue('123456')
    await flushPromises()
    expect(fake.phone).toHaveBeenCalledWith({ id: 'c1', phone: '0857 0000 1111', code: '123456' })
    expect(wrapper.get('[data-test=phone]').text()).toBe('+6285700001111')
    expect(wrapper.get('[data-test=notice]').text()).toContain('Number changed')
  })

  test('a taken number is explained before any code', async () => {
    fake.phoneCode.mockResolvedValue(fail(409, 'phone_taken'))
    const { wrapper } = await open('/admin/accounts/c1', ['staff'])
    await wrapper.get('[data-test=change-phone]').trigger('click')
    await wrapper.get('input[name=new-phone]').setValue('0812 0000 0002')
    await (wrapper.get('input[name=new-phone]').element as HTMLInputElement).form?.requestSubmit()
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toBe('Another account already uses this number.')
    expect(wrapper.find('input[name=code]').exists()).toBe(false)
  })

  test('an unknown id says so', async () => {
    const { wrapper } = await open('/admin/accounts/nope', ['owner'])
    expect(wrapper.find('[data-test=missing]').exists()).toBe(true)
  })
})
