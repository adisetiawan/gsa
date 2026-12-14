import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import App from '@/App.vue'
import { createAppI18n } from '@/i18n'
import { createAppRouter } from '@/router'
import { useSessionStore } from '@/stores/session'

type Reply = { data: unknown; error: { status: number; value?: unknown } | null }
const ok = (data: unknown): Reply => ({ data, error: null })
const fail = (status: number): Reply => ({ data: null, error: { status } })

const fake = vi.hoisted(() => ({
  me: vi.fn<() => Promise<Reply>>(),
  list: vi.fn<(o: { query: Record<string, never> }) => Promise<Reply>>(),
  one: vi.fn<(o: { query: { id: string } }) => Promise<Reply>>(),
  credits: vi.fn<(o: { query: Record<string, never> }) => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: {
    api: {
      auth: { me: { get: fake.me }, logout: { post: async () => ok({ ok: true }) } },
      settings: { public: { get: async () => ok(null) } },
      invoices: Object.assign(() => {}, {
        get: fake.list,
        one: { get: fake.one },
        credits: { get: fake.credits },
      }),
    },
  },
}))

const summary = (over: Record<string, unknown> = {}) => ({
  id: 'i1',
  number: 'INV-2026-0001',
  status: 'issued',
  account: { id: 'a1', name: 'Ibu Sari', phone: '+6281255550001' },
  issueDate: '2026-03-04',
  dueDate: '2026-03-11',
  total: 450000,
  paid: 0,
  balance: 450000,
  overdue: false,
  createdAt: '2026-03-04T03:00:00Z',
  ...over,
})

async function open(path: string) {
  fake.me.mockResolvedValue(
    ok({ id: 'a1', name: 'Ibu Sari', phone: '+6281255550001', roles: ['holder'] }),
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
const texts = (w: ReturnType<typeof mount>, selector: string) =>
  w.findAll(selector).map((e) => e.text())

beforeEach(() => {
  fake.list.mockResolvedValue(
    ok({
      items: [
        summary({
          id: 'i3',
          number: 'INV-2026-0003',
          paid: 100000,
          balance: 350000,
          overdue: true,
        }),
        summary({ id: 'i2', number: 'INV-2026-0002', status: 'paid', paid: 450000, balance: 0 }),
        summary({ id: 'i1', status: 'void', total: 99000, balance: 99000 }),
      ],
      balance: 350000,
    }),
  )
  fake.credits.mockResolvedValue(
    ok({
      items: [
        {
          membershipId: 'p1',
          member: { id: 'm1', name: 'Ayu' },
          name: 'Paket 8x',
          startDate: '2026-03-01',
          endDate: '2026-03-30',
          left: 7,
        },
        {
          membershipId: 'p2',
          member: { id: 'm2', name: 'Zahra' },
          name: 'Paket 4x',
          startDate: '2026-03-01',
          endDate: '2026-04-10',
          left: 0,
        },
      ],
    }),
  )
})
afterEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = ''
})

describe('holder invoices (BIL-9)', () => {
  test('the Invoices tab shows what is left to pay, pack sessions left, and each invoice', async () => {
    const { wrapper: w } = await open('/invoices')
    expect(fake.list).toHaveBeenCalledWith({ query: {} })
    expect(fake.credits).toHaveBeenCalledWith({ query: {} })
    expect(w.get('[data-test=balance]').text()).toContain('Left to pay')
    expect(w.get('[data-test=balance-amount]').text()).toMatch(/350\.000/)
    expect(texts(w, '[data-test=pack]')).toEqual([
      'Ayu · Paket 8xValid until 30 Mar 20267left',
      'Zahra · Paket 4xValid until 10 Apr 20260left',
    ])
    expect(w.findAll('[data-test=pack-left]')[1]?.classes()).toContain('text-red-700')
    expect(texts(w, '[data-test=number]')).toEqual([
      'INV-2026-0003',
      'INV-2026-0002',
      'INV-2026-0001',
    ])
    expect(texts(w, '[data-test=status]')).toEqual(['Overdue', 'Paid', 'Void'])
    // Due only for unpaid ones, in red when overdue; what is left once partly paid.
    expect(w.findAll('[data-test=due]')).toHaveLength(1)
    expect(w.get('[data-test=due]').classes()).toContain('text-red-700')
    expect(w.get('[data-test=left]').text()).toMatch(/350\.000/)
    expect(w.findAll('[data-test=amount]')[2]?.classes()).toContain('line-through')
  })

  test('all paid, no packs, no invoices', async () => {
    fake.list.mockResolvedValue(ok({ items: [], balance: 0 }))
    fake.credits.mockResolvedValue(ok({ items: [] }))
    const { wrapper: w } = await open('/invoices')
    expect(w.get('[data-test=balance]').text()).toBe('Everything is paid. Thank you!')
    expect(w.find('[data-test=pack]').exists()).toBe(false)
    expect(w.get('[data-test=empty]').text()).toBe('No invoices yet.')
  })

  test('a failed load says so', async () => {
    fake.list.mockResolvedValue(fail(500))
    const { wrapper: w } = await open('/invoices')
    expect(w.get('[role=alert]').text()).toBe('The invoices could not be loaded.')
  })

  test('an invoice opens its page, as the WhatsApp link does', async () => {
    fake.one.mockResolvedValue(
      ok({
        ...summary({ paid: 100000, balance: 350000 }),
        lines: [
          {
            id: 'l1',
            kind: 'period',
            description: 'Bulanan · 1 Mar 2026 – 31 Mar 2026',
            member: { id: 'm1', name: 'Ayu' },
            membershipId: 'ms1',
            amount: 450000,
          },
          {
            id: 'l2',
            kind: 'discount',
            description: 'Diskon saudara 10% · Zahra',
            member: { id: 'm2', name: 'Zahra' },
            membershipId: null,
            amount: -45000,
          },
        ],
        payments: [{ id: 'p1', amount: 100000, paidOn: '2026-03-05', method: 'Transfer BCA' }],
      }),
    )
    const { wrapper: w, router } = await open('/invoices')
    const link = w.findAll('[data-test=invoice]')[0]
    expect(link?.attributes('href')).toBe('/invoices/i3')
    await router.push('/invoices/i3')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/invoices/i3')
    expect(fake.one).toHaveBeenCalledWith({ query: { id: 'i3' } })
    expect(w.get('[data-test=number]').text()).toBe('INV-2026-0001')
    expect(texts(w, '[data-test=line-description]')).toEqual([
      'Bulanan · 1 Mar 2026 – 31 Mar 2026',
      'Diskon saudara 10% · Zahra',
    ])
    expect(texts(w, '[data-test=line-member]')).toEqual(['Ayu', 'Zahra'])
    expect(w.findAll('[data-test=line-amount]')[1]?.classes()).toContain('text-emerald-700')
    expect(w.get('[data-test=balance]').text()).toMatch(/350\.000/)
    expect(w.get('[data-test=payment]').text()).toContain('Transfer BCA')
    expect(w.find('[data-test=void-note]').exists()).toBe(false)
  })

  test('a void invoice says it need not be paid, and shows no balance', async () => {
    fake.one.mockResolvedValue(ok({ ...summary({ status: 'void' }), lines: [], payments: [] }))
    const { wrapper: w } = await open('/invoices/i1')
    expect(w.get('[data-test=void-note]').text()).toBe(
      'This invoice was cancelled and does not need paying.',
    )
    expect(w.find('[data-test=balance]').exists()).toBe(false)
  })

  test('another family’s invoice is not found', async () => {
    fake.one.mockResolvedValue(fail(404))
    const { wrapper: w } = await open('/invoices/nope')
    expect(w.get('[data-test=missing]').text()).toBe('This invoice could not be found.')
    expect(w.get('[data-test=back]').attributes('href')).toBe('/invoices')
  })
})
