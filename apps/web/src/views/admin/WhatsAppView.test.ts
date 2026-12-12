import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createAppI18n } from '@/i18n'
import WhatsAppView from './WhatsAppView.vue'

type Status = { state: string; account: { phone: string | null; name: string } | null }
type Reply<T> = { data: T | null; error: { status: number } | null }

const ok = <T>(data: T): Reply<T> => ({ data, error: null })
const fake = vi.hoisted(() => ({
  status: vi.fn<() => Promise<Reply<Status>>>(),
  qr: vi.fn<() => Promise<Reply<{ image: string }>>>(),
  start: vi.fn<() => Promise<Reply<Status>>>(),
  logout: vi.fn<() => Promise<Reply<Status>>>(),
}))

vi.mock('@/api/client', () => {
  const whatsapp = Object.assign(() => {}, {
    get: fake.status,
    qr: { get: fake.qr },
    start: { post: fake.start },
    logout: { post: fake.logout },
  })
  return { api: { api: { admin: { whatsapp } } } }
})

const render = async (initial: Status) => {
  fake.status.mockResolvedValue(ok(initial))
  const wrapper = mount(WhatsAppView, { global: { plugins: [createAppI18n('en')] } })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.useFakeTimers()
  fake.qr.mockResolvedValue(ok({ image: 'data:image/png;base64,AAAA' }))
})
afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe('WhatsAppView', () => {
  test('connected: shows the paired number and no QR', async () => {
    const wrapper = await render({
      state: 'working',
      account: { phone: '+6281111111111', name: 'Garuda Gym' },
    })

    expect(wrapper.get('[data-test=state]').text()).toBe('Connected')
    expect(wrapper.get('[data-test=phone]').text()).toBe('+6281111111111')
    expect(wrapper.find('[data-test=qr]').exists()).toBe(false)
    expect(fake.qr).not.toHaveBeenCalled()
  })

  test('pairing: shows the QR and refreshes it while waiting', async () => {
    const wrapper = await render({ state: 'scan_qr', account: null })

    expect(wrapper.get('[data-test=qr]').attributes('src')).toBe('data:image/png;base64,AAAA')
    expect(fake.qr).toHaveBeenCalledTimes(1)

    fake.qr.mockResolvedValue(ok({ image: 'data:image/png;base64,BBBB' }))
    await vi.advanceTimersByTimeAsync(15_000)

    expect(wrapper.get('[data-test=qr]').attributes('src')).toBe('data:image/png;base64,BBBB')
  })

  test('once the scan succeeds the QR goes away', async () => {
    const wrapper = await render({ state: 'scan_qr', account: null })
    fake.status.mockResolvedValue(ok({ state: 'working', account: { phone: null, name: 'G' } }))

    await vi.advanceTimersByTimeAsync(3_000)

    expect(wrapper.get('[data-test=state]').text()).toBe('Connected')
    expect(wrapper.find('[data-test=qr]').exists()).toBe(false)
    const calls = fake.qr.mock.calls.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fake.qr.mock.calls.length).toBe(calls)
  })

  test('stopped: Start starts the session and shows the new state', async () => {
    const wrapper = await render({ state: 'stopped', account: null })
    fake.start.mockResolvedValue(ok({ state: 'scan_qr', account: null }))
    fake.status.mockResolvedValue(ok({ state: 'scan_qr', account: null }))

    await wrapper.get('[data-test=start]').trigger('click')
    await flushPromises()

    expect(fake.start).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-test=state]').text()).toBe('Waiting for QR scan')
    expect(wrapper.find('[data-test=qr]').exists()).toBe(true)
  })

  test('logout asks first, then unlinks', async () => {
    const wrapper = await render({ state: 'working', account: { phone: '+62811', name: 'G' } })

    await wrapper.get('[data-test=logout]').trigger('click')
    expect(fake.logout).not.toHaveBeenCalled()

    fake.logout.mockResolvedValue(ok({ state: 'starting', account: null }))
    fake.status.mockResolvedValue(ok({ state: 'starting', account: null }))
    await wrapper.get('[data-test=logout-confirm]').trigger('click')
    await flushPromises()

    expect(fake.logout).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-test=state]').text()).toBe('Connecting')
  })

  test('a failed action shows an error', async () => {
    const wrapper = await render({ state: 'stopped', account: null })
    fake.start.mockResolvedValue({ data: null, error: { status: 502 } })

    await wrapper.get('[data-test=start]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[role=alert]').text()).toContain('did not work')
  })

  test.each([
    ['unreachable', 'Gateway not responding'],
    ['not_configured', 'Not set up'],
  ])('%s is explained', async (state, label) => {
    const wrapper = await render({ state, account: null })
    expect(wrapper.get('[data-test=state]').text()).toBe(label)
    expect(wrapper.find('[data-test=start]').exists()).toBe(false)
  })

  test('a status reply arriving after the page is left does not restart polling', async () => {
    const wrapper = await render({ state: 'scan_qr', account: null })
    let answer: (r: Reply<Status>) => void = () => {}
    fake.status.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    await vi.advanceTimersByTimeAsync(3_000) // the next poll is now in flight

    wrapper.unmount()
    answer(ok({ state: 'scan_qr', account: null }))
    await flushPromises()
    const calls = fake.status.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)

    expect(fake.status.mock.calls.length).toBe(calls)
  })

  test('stops polling when the page is left', async () => {
    const wrapper = await render({ state: 'scan_qr', account: null })
    wrapper.unmount()
    const calls = fake.status.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fake.status.mock.calls.length).toBe(calls)
  })
})
