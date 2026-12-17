import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createAppI18n } from '@/i18n'
import { useBrandingStore } from '@/stores/branding'
import ApiTokensView from './ApiTokensView.vue'

type Reply = { data: unknown; error: { status: number } | null }
const ok = (data: unknown): Reply => ({ data, error: null })

const fake = vi.hoisted(() => ({
  list: vi.fn<(o: { query: Record<string, never> }) => Promise<Reply>>(),
  create: vi.fn<(b: { name: string; expiresInDays?: number }) => Promise<Reply>>(),
  revoke: vi.fn<(b: { id: number }) => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: {
    api: {
      admin: {
        'api-tokens': { get: fake.list, post: fake.create, revoke: { post: fake.revoke } },
      },
    },
  },
}))

const token = (over: Record<string, unknown>) => ({
  id: 1,
  name: 'Claude',
  prefix: 'gsa_AbCd',
  createdAt: '2026-03-01T03:00:00.000Z',
  lastUsedAt: null,
  expiresAt: null,
  expired: false,
  ...over,
})
const LIST = [
  token({
    id: 3,
    name: 'Laptop',
    expiresAt: '2026-06-01T03:00:00.000Z',
    lastUsedAt: '2026-03-04T03:00:00.000Z',
  }),
  token({ id: 2, name: 'Lama', expiresAt: '2026-03-02T03:00:00.000Z', expired: true }),
  token({ id: 1, name: 'Server' }),
]

async function render() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const branding = useBrandingStore()
  branding.settings = { ...branding.settings, timezone: 'Asia/Jakarta' }
  const wrapper = mount(ApiTokensView, {
    global: { plugins: [pinia, createAppI18n('en')] },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}
const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

beforeEach(() => {
  fake.list.mockResolvedValue(ok({ items: LIST }))
})
afterEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = ''
})

describe('API tokens (MCP-2)', () => {
  test('the server address, and each token with its expiry and last use', async () => {
    const w = await render()
    expect(fake.list).toHaveBeenCalledWith({ query: {} })
    expect(w.get('[data-test=endpoint]').text()).toBe(`${window.location.origin}/mcp`)
    expect(w.findAll('[data-test=token-name]').map((e) => e.text())).toEqual([
      'Laptop',
      'Lama',
      'Server',
    ])
    expect(w.findAll('[data-test=token-status]').map((e) => squash(e.text()))).toEqual([
      'Expires 1 Jun 2026 · last used 4 Mar 2026',
      'Expired · never used',
      'No expiry · never used',
    ])
    expect(w.text()).toContain('gsa_AbCd…')
  })

  test('creating shows the token once, to copy; Done hides it for good', async () => {
    const created = token({ id: 4, name: 'Claude baru', expiresAt: '2026-06-02T03:00:00.000Z' })
    fake.create.mockResolvedValue(ok({ token: 'gsa_secret-value', item: created }))
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const w = await render()

    expect(w.get('[data-test=create]').attributes('disabled')).toBeDefined()
    await w.get('[data-test=name]').setValue('  Claude baru ')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(fake.create).toHaveBeenCalledWith({ name: 'Claude baru', expiresInDays: 90 })
    expect(w.get('[data-test=fresh]').text()).toContain('Copy the token for “Claude baru” now')
    expect((w.get('[data-test=fresh-token]').element as HTMLInputElement).value).toBe(
      'gsa_secret-value',
    )
    expect(w.findAll('[data-test=token-name]')[0]?.text()).toBe('Claude baru')
    expect((w.get('[data-test=name]').element as HTMLInputElement).value).toBe('')

    await w.get('[data-test=copy]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith('gsa_secret-value')
    expect(w.get('[data-test=copied]').text()).toBe('Copied.')

    await w.get('[data-test=done]').trigger('click')
    expect(w.find('[data-test=fresh]').exists()).toBe(false)
    expect(w.html()).not.toContain('gsa_secret-value')
  })

  test('no expiry sends none', async () => {
    fake.create.mockResolvedValue(ok({ token: 'gsa_x', item: token({ id: 9 }) }))
    const w = await render()
    await w.get('[data-test=name]').setValue('Server')
    await w.get('[data-test=days]').setValue('')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(fake.create).toHaveBeenCalledWith({ name: 'Server' })
  })

  test('a refused name says what to fix; nothing is shown', async () => {
    fake.create.mockResolvedValue({ data: null, error: { status: 422 } })
    const w = await render()
    await w.get('[data-test=name]').setValue('x')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(w.get('[role=alert]').text()).toBe('Give the token a name of up to 60 characters.')
    expect(w.find('[data-test=fresh]').exists()).toBe(false)
  })

  test('revoking asks first, then the token leaves the list', async () => {
    fake.revoke.mockResolvedValue(ok(LIST[1]))
    const w = await render()
    await w.findAll('[data-test=revoke]')[1]?.trigger('click')
    expect(w.get('[data-test=revoke-box]').text()).toContain('stop working at once')
    expect(fake.revoke).not.toHaveBeenCalled()
    await w.get('[data-test=revoke-yes]').trigger('click')
    await flushPromises()
    expect(fake.revoke).toHaveBeenCalledWith({ id: 2 })
    expect(w.findAll('[data-test=token-name]').map((e) => e.text())).toEqual(['Laptop', 'Server'])
    expect(w.find('[data-test=revoke-box]').exists()).toBe(false)
  })

  test('a failed revoke keeps the token and says so', async () => {
    fake.revoke.mockResolvedValue({ data: null, error: { status: 404 } })
    const w = await render()
    await w.findAll('[data-test=revoke]')[0]?.trigger('click')
    await w.get('[data-test=revoke-yes]').trigger('click')
    await flushPromises()
    expect(w.get('[data-test=revoke-box] [role=alert]').text()).toBe(
      'That did not work. Try again.',
    )
    expect(w.findAll('[data-test=token]')).toHaveLength(3)
  })

  test('none yet; or the list could not load', async () => {
    fake.list.mockResolvedValue(ok({ items: [] }))
    expect((await render()).get('[data-test=empty]').text()).toBe('No tokens yet.')
    document.body.innerHTML = ''
    fake.list.mockResolvedValue({ data: null, error: { status: 500 } })
    expect((await render()).get('[role=alert]').text()).toBe('Your tokens could not be loaded.')
  })
})
