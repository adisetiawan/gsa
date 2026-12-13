import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createAppI18n } from '@/i18n'
import { createAppRouter } from '@/router'
import InvoiceFormView from './InvoiceFormView.vue'
import InvoicesView from './InvoicesView.vue'
import InvoiceView from './InvoiceView.vue'

type Reply = { data: unknown; error: { status: number; value?: unknown } | null }
const ok = (data: unknown): Reply => ({ data, error: null })
const fail = (status: number, code?: string, path?: string): Reply => ({
  data: null,
  error: {
    status,
    value: code
      ? { code, message: code, ...(path ? { details: [{ path, message: 'x' }] } : {}) }
      : undefined,
  },
})

const fake = vi.hoisted(() => ({
  list: vi.fn<(o: { query: Record<string, unknown> }) => Promise<Reply>>(),
  one: vi.fn<(o: { query: { id: string } }) => Promise<Reply>>(),
  create: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  update: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  issue: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  void: vi.fn<(b: { id: string }) => Promise<Reply>>(),
  pay: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  search: vi.fn<(o: { query: Record<string, unknown> }) => Promise<Reply>>(),
  member: vi.fn<(o: { query: { id: string } }) => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: {
    api: {
      admin: {
        invoices: Object.assign(() => {}, {
          get: fake.list,
          post: fake.create,
          patch: fake.update,
          one: { get: fake.one },
          issue: { post: fake.issue },
          void: { post: fake.void },
          payments: { post: fake.pay },
        }),
        members: Object.assign(() => {}, { get: fake.search, one: { get: fake.member } }),
      },
    },
  },
}))

const SARI = { id: 'a1', name: 'Ibu Sari', phone: '+6281200000005' }
const AYU = { id: 'm1', name: 'Ayu' }
const ZAHRA = { id: 'm2', name: 'Zahra' }
const summary = (over: Record<string, unknown> = {}) => ({
  id: 'i1',
  number: 'INV-2026-0001',
  status: 'issued',
  account: SARI,
  issueDate: '2026-03-04',
  dueDate: '2026-03-11',
  total: 150_000,
  paid: 0,
  balance: 150_000,
  overdue: false,
  createdAt: '2026-03-04T03:00:00.000Z',
  ...over,
})
const detail = (over: Record<string, unknown> = {}) => ({
  ...summary(),
  lines: [
    {
      id: 'l1',
      kind: 'manual',
      description: 'Bulanan Maret',
      member: AYU,
      membershipId: null,
      amount: 165_000,
    },
    {
      id: 'l2',
      kind: 'manual',
      description: 'Diskon',
      member: null,
      membershipId: null,
      amount: -15_000,
    },
  ],
  payments: [],
  members: [AYU, ZAHRA],
  ...over,
})
const nbsp = (s: string | undefined) => (s ?? '').replace(/ /g, ' ')

async function open(path: string, component: unknown) {
  const router = createAppRouter(createMemoryHistory(), () => ['staff'])
  await router.push(path)
  // biome-ignore lint/suspicious/noExplicitAny: one helper mounts every view
  const wrapper = mount(component as any, {
    global: { plugins: [createPinia(), createAppI18n('en'), router] },
  })
  await flushPromises()
  return { wrapper, router }
}
const texts = (w: VueWrapper, sel: string) => w.findAll(sel).map((e) => nbsp(e.text()))

afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe('the invoice list (BIL-1)', () => {
  beforeEach(() => {
    fake.list.mockResolvedValue(
      ok({
        items: [
          summary({ overdue: true, paid: 50_000, balance: 100_000 }),
          summary({ id: 'i2', number: null, status: 'draft', issueDate: null, dueDate: null }),
          summary({ id: 'i3', number: 'INV-2026-0003', status: 'void' }),
          summary({ id: 'i4', number: 'INV-2026-0004', status: 'paid', paid: 150_000, balance: 0 }),
          summary({ id: 'i5', number: 'INV-2026-0005' }),
        ],
        total: 7,
        sums: { total: 450_000, paid: 200_000, balance: 250_000 },
      }),
    )
  })

  test('each invoice with its family, number, due date, amount and status; the sums', async () => {
    const { wrapper } = await open('/admin/billing', InvoicesView)
    expect(fake.list).toHaveBeenCalledWith({ query: { limit: 50, offset: 0 } })
    const rows = wrapper.findAll('[data-test=invoice]')
    expect(rows.map((r) => r.attributes('href'))).toEqual([
      '/admin/billing/i1',
      '/admin/billing/i2',
      '/admin/billing/i3',
      '/admin/billing/i4',
      '/admin/billing/i5',
    ])
    expect(rows[0]?.get('[data-test=account]').text()).toBe('Ibu Sari')
    expect(texts(wrapper, '[data-test=number]')).toEqual([
      'INV-2026-0001',
      'Draft',
      'INV-2026-0003',
      'INV-2026-0004',
      'INV-2026-0005',
    ])
    expect(rows[0]?.get('[data-test=due]').text()).toBe('due 11 Mar 2026')
    expect(rows[0]?.get('[data-test=due]').classes()).toContain('text-red-700')
    expect(rows[4]?.get('[data-test=due]').classes()).not.toContain('text-red-700')
    expect(rows[1]?.find('[data-test=due]').exists()).toBe(false)
    expect(texts(wrapper, '[data-test=status]')).toEqual([
      'Overdue',
      'Draft',
      'Void',
      'Paid',
      'Unpaid',
    ])
    expect(nbsp(rows[0]?.get('[data-test=amount]').text())).toBe('Rp 150.000')
    expect(nbsp(rows[0]?.get('[data-test=left]').text())).toBe('Rp 100.000 left')
    expect(rows[3]?.find('[data-test=left]').exists()).toBe(false)
    expect(rows[4]?.find('[data-test=left]').exists()).toBe(false)
    expect(rows[2]?.get('[data-test=amount]').classes()).toContain('line-through')
    expect(rows[4]?.get('[data-test=amount]').classes()).not.toContain('line-through')
    expect(nbsp(wrapper.get('[data-test=sum-total]').text())).toBe('Rp 450.000')
    expect(nbsp(wrapper.get('[data-test=sum-paid]').text())).toBe('Rp 200.000')
    expect(nbsp(wrapper.get('[data-test=sum-balance]').text())).toBe('Rp 250.000')
    expect(wrapper.get('[data-test=shown]').text()).toBe('5 of 7')
  })

  test('tabs live in the URL and filter; drafts and void show no sums', async () => {
    const { wrapper, router } = await open('/admin/billing', InvoicesView)
    expect(wrapper.get('[data-test=tab-all]').attributes('aria-pressed')).toBe('true')
    await wrapper.get('[data-test=tab-overdue]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ status: 'overdue' })
    expect(fake.list).toHaveBeenLastCalledWith({ query: { overdue: true, limit: 50, offset: 0 } })
    expect(wrapper.get('[data-test=tab-overdue]').attributes('aria-pressed')).toBe('true')
    await wrapper.get('[data-test=tab-paid]').trigger('click')
    await flushPromises()
    expect(fake.list).toHaveBeenLastCalledWith({ query: { status: 'paid', limit: 50, offset: 0 } })
    expect(wrapper.find('[data-test=sums]').exists()).toBe(true)
    for (const tab of ['draft', 'void']) {
      await wrapper.get(`[data-test=tab-${tab}]`).trigger('click')
      await flushPromises()
      expect(fake.list).toHaveBeenLastCalledWith({ query: { status: tab, limit: 50, offset: 0 } })
      expect(wrapper.find('[data-test=sums]').exists()).toBe(false)
    }
    await wrapper.get('[data-test=tab-all]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({})
  })

  test('an unknown status in the link shows all', async () => {
    await open('/admin/billing?status=bogus', InvoicesView)
    expect(fake.list).toHaveBeenCalledWith({ query: { limit: 50, offset: 0 } })
  })

  test('search waits for typing to pause, trims, and ignores a slower older answer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { wrapper } = await open('/admin/billing?status=issued', InvoicesView)
    let answer: (r: Reply) => void = () => {}
    fake.list.mockImplementationOnce(() => new Promise((r) => (answer = r)))
    await wrapper.get('input[name=q]').setValue('sa')
    vi.advanceTimersByTime(249)
    expect(fake.list).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    fake.list.mockResolvedValueOnce(
      ok({ items: [summary({ id: 'new' })], total: 1, sums: { total: 1, paid: 0, balance: 1 } }),
    )
    await wrapper.get('input[name=q]').setValue(' sari ')
    vi.advanceTimersByTime(250)
    await flushPromises()
    expect(fake.list).toHaveBeenLastCalledWith({
      query: { q: 'sari', status: 'issued', limit: 50, offset: 0 },
    })
    answer(ok({ items: [], total: 0, sums: { total: 0, paid: 0, balance: 0 } }))
    await flushPromises()
    expect(wrapper.findAll('[data-test=invoice]').map((r) => r.attributes('href'))).toEqual([
      '/admin/billing/new',
    ])
  })

  test('more appends the next page', async () => {
    const { wrapper } = await open('/admin/billing', InvoicesView)
    fake.list.mockResolvedValueOnce(
      ok({
        items: [summary({ id: 'i6' }), summary({ id: 'i7' })],
        total: 7,
        sums: { total: 0, paid: 0, balance: 0 },
      }),
    )
    await wrapper.get('[data-test=load-more]').trigger('click')
    await flushPromises()
    expect(fake.list).toHaveBeenLastCalledWith({ query: { limit: 50, offset: 5 } })
    expect(wrapper.findAll('[data-test=invoice]')).toHaveLength(7)
    expect(wrapper.find('[data-test=load-more]').exists()).toBe(false)
  })

  test('nothing, or a failure, says so', async () => {
    fake.list.mockResolvedValue(
      ok({ items: [], total: 0, sums: { total: 0, paid: 0, balance: 0 } }),
    )
    const { wrapper } = await open('/admin/billing', InvoicesView)
    expect(wrapper.get('[data-test=empty]').text()).toBe('No invoices here.')
    expect(wrapper.find('[data-test=sums]').exists()).toBe(false)
    expect(wrapper.find('[data-test=shown]').exists()).toBe(false)
    fake.list.mockResolvedValue(fail(500))
    const failed = (await open('/admin/billing', InvoicesView)).wrapper
    expect(failed.get('[role=alert]').text()).toBe('The invoices could not be loaded.')
  })
})

describe('one invoice (BIL-1, BIL-2, BIL-8)', () => {
  const at = async (over: Record<string, unknown> = {}) => {
    fake.one.mockResolvedValue(ok(detail(over)))
    return (await open('/admin/billing/i1', InvoiceView)).wrapper
  }

  test('a draft: lines with Members and discounts, the total, and issuing', async () => {
    const w = await at({ number: null, status: 'draft', issueDate: null, dueDate: '2026-03-20' })
    expect(fake.one).toHaveBeenCalledWith({ query: { id: 'i1' } })
    expect(w.get('[data-test=number]').text()).toBe('Draft')
    expect(nbsp(w.get('[data-test=account]').text())).toBe('Ibu Sari · +6281200000005')
    expect(w.find('[data-test=issued-on]').exists()).toBe(false)
    expect(w.get('[data-test=due-on]').text()).toBe('Due20 March 2026')
    expect(texts(w, '[data-test=line-description]')).toEqual(['Bulanan Maret', 'Diskon'])
    expect(texts(w, '[data-test=line-member]')).toEqual(['Ayu'])
    expect(texts(w, '[data-test=line-amount]')).toEqual(['Rp 165.000', '-Rp 15.000'])
    expect(w.findAll('[data-test=line-amount]')[1]?.classes()).toContain('text-emerald-700')
    expect(w.findAll('[data-test=line-amount]')[0]?.classes()).not.toContain('text-emerald-700')
    expect(nbsp(w.get('[data-test=total]').text())).toBe('Rp 150.000')
    expect(w.find('[data-test=paid]').exists()).toBe(false)
    expect(w.find('[data-test=pay-form]').exists()).toBe(false)
    expect(w.get('[data-test=edit]').attributes('href')).toBe('/admin/billing/i1/edit')

    fake.issue.mockResolvedValue(ok(detail()))
    await w.get('[data-test=issue-form]').trigger('submit')
    await flushPromises()
    expect(fake.issue).toHaveBeenCalledWith({ id: 'i1' })
    expect(w.get('[data-test=done]').text()).toBe('Invoice issued.')
    expect(w.get('[data-test=number]').text()).toBe('INV-2026-0001')
    expect(w.find('[data-test=issue-form]').exists()).toBe(false)
  })

  test('issuing with a due date; a refused date is marked', async () => {
    const w = await at({ number: null, status: 'draft', issueDate: null })
    await w.get('[data-test=issue-due]').setValue('2026-03-01')
    fake.issue.mockResolvedValue(fail(422, 'validation_failed', '/dueDate'))
    await w.get('[data-test=issue-form]').trigger('submit')
    await flushPromises()
    expect(fake.issue).toHaveBeenCalledWith({ id: 'i1', dueDate: '2026-03-01' })
    expect(w.get('[data-test=error]').text()).toBe('The due date cannot be before the issue date.')
    expect(w.get('[data-test=issue-due]').attributes('aria-invalid')).toBe('true')
    expect(w.find('[data-test=done]').exists()).toBe(false)
  })

  test('an issued one: payments, balance, and recording a payment', async () => {
    const w = await at({
      overdue: true,
      paid: 50_000,
      balance: 100_000,
      payments: [
        {
          id: 'p1',
          amount: 50_000,
          paidOn: '2026-03-05',
          method: 'Transfer BCA',
          recordedBy: { id: 's1', name: 'Staf Ani' },
          recordedAt: '2026-03-05T03:00:00.000Z',
        },
      ],
    })
    expect(w.get('[data-test=issued-on]').text()).toBe('Issued4 March 2026')
    expect(w.get('[data-test=due-on]').classes()).toContain('text-red-700')
    expect(w.get('[data-test=status]').text()).toBe('Overdue')
    expect(nbsp(w.get('[data-test=paid]').text())).toBe('Rp 50.000')
    expect(nbsp(w.get('[data-test=balance]').text())).toBe('Rp 100.000')
    expect(nbsp(w.get('[data-test=payment]').text())).toBe(
      '5 March 2026 · Transfer BCARecorded by Staf AniRp 50.000',
    )

    const ready = () => w.get('[data-test=pay]').attributes('disabled') === undefined
    expect(ready()).toBe(false)
    await w.get('[data-test=pay-all]').trigger('click')
    expect((w.get('[data-test=pay-amount]').element as HTMLInputElement).value).toBe('100000')
    expect(ready()).toBe(false)
    await w.get('[data-test=pay-method]').setValue('  ')
    expect(ready()).toBe(false)
    await w.get('[data-test=pay-method]').setValue(' Tunai ')
    expect(ready()).toBe(true)
    await w.get('[data-test=pay-amount]').setValue('0')
    expect(ready()).toBe(false)
    await w.get('[data-test=pay-amount]').setValue('12.5')
    expect(ready()).toBe(false)
    await w.get('[data-test=pay-amount]').setValue('40000')
    fake.pay.mockResolvedValue(ok(detail({ paid: 90_000, balance: 60_000 })))
    await w.get('[data-test=pay-form]').trigger('submit')
    await flushPromises()
    expect(fake.pay).toHaveBeenCalledWith({ invoiceId: 'i1', amount: 40_000, method: 'Tunai' })
    expect(w.get('[data-test=done]').text()).toBe('Payment recorded.')
    expect(nbsp(w.get('[data-test=balance]').text())).toBe('Rp 60.000')
    expect((w.get('[data-test=pay-amount]').element as HTMLInputElement).value).toBe('')
    expect((w.get('[data-test=pay-method]').element as HTMLInputElement).value).toBe('')

    await w.get('[data-test=pay-amount]').setValue('1000')
    await w.get('[data-test=pay-method]').setValue('Tunai')
    await w.get('[data-test=pay-date]').setValue('2026-03-02')
    fake.pay.mockResolvedValue(ok(detail({ status: 'paid', paid: 150_000, balance: 0 })))
    await w.get('[data-test=pay-form]').trigger('submit')
    await flushPromises()
    expect(fake.pay).toHaveBeenLastCalledWith({
      invoiceId: 'i1',
      amount: 1_000,
      method: 'Tunai',
      paidOn: '2026-03-02',
    })
    expect(w.find('[data-test=pay-form]').exists()).toBe(false)
    expect(w.find('[data-test=edit]').exists()).toBe(false)
    expect(w.find('[data-test=void]').exists()).toBe(false)
  })

  test.each([
    ['amount', 'pay-amount', 'Give an amount above 0, no more than the balance.'],
    ['paidOn', 'pay-date', 'The payment date cannot be in the future.'],
    ['method', 'pay-method', 'Say how it was paid (up to 60 characters).'],
  ])('a refused %s is marked and the form kept', async (path, test, message) => {
    const w = await at()
    await w.get('[data-test=pay-amount]').setValue('1000')
    await w.get('[data-test=pay-method]').setValue('Tunai')
    fake.pay.mockResolvedValue(fail(422, 'validation_failed', `/${path}`))
    await w.get('[data-test=pay-form]').trigger('submit')
    await flushPromises()
    expect(w.get('[data-test=error]').text()).toBe(message)
    expect(w.get(`[data-test=${test}]`).attributes('aria-invalid')).toBe('true')
    expect(w.findAll('[aria-invalid=true]')).toHaveLength(1)
    expect((w.get('[data-test=pay-amount]').element as HTMLInputElement).value).toBe('1000')
    fake.pay.mockResolvedValue(ok(detail({ paid: 1_000, balance: 149_000 })))
    await w.get('[data-test=pay-form]').trigger('submit')
    await flushPromises()
    expect(w.findAll('[aria-invalid=true]')).toHaveLength(0)
  })

  test('changed meanwhile: says so and shows it as it is now; other failures say so', async () => {
    const w = await at()
    await w.get('[data-test=pay-amount]').setValue('1000')
    await w.get('[data-test=pay-method]').setValue('Tunai')
    fake.pay.mockResolvedValue(fail(409, 'invoice_paid'))
    fake.one.mockResolvedValue(ok(detail({ status: 'paid', paid: 150_000, balance: 0 })))
    await w.get('[data-test=pay-form]').trigger('submit')
    await flushPromises()
    expect(w.get('[data-test=error]').text()).toBe(
      'The invoice changed meanwhile; this is how it is now.',
    )
    expect(w.get('[data-test=status]').text()).toBe('Paid')
    expect(fake.one).toHaveBeenCalledTimes(2)

    const other = await at()
    await other.get('[data-test=pay-amount]').setValue('1000')
    await other.get('[data-test=pay-method]').setValue('Tunai')
    fake.pay.mockResolvedValue(fail(422, 'validation_failed', '/invoiceId'))
    await other.get('[data-test=pay-form]').trigger('submit')
    await flushPromises()
    expect(other.get('[data-test=error]').text()).toBe('That did not work. Please try again.')
    expect(other.findAll('[aria-invalid=true]')).toHaveLength(0)
    fake.pay.mockResolvedValue(ok(detail({ paid: 1_000, balance: 149_000 })))
    await other.get('[data-test=pay-form]').trigger('submit')
    await flushPromises()
    expect(other.find('[data-test=error]').exists()).toBe(false)
  })

  test('voiding asks first, and warns when payments stop counting', async () => {
    const w = await at()
    await w.get('[data-test=void]').trigger('click')
    expect(w.get('[data-test=confirm-void]').text()).toContain(
      'no longer counts. This cannot be undone.',
    )
    await w.get('[data-test=void-keep]').trigger('click')
    expect(w.find('[data-test=confirm-void]').exists()).toBe(false)
    expect(fake.void).not.toHaveBeenCalled()
    await w.get('[data-test=void]').trigger('click')
    fake.void.mockResolvedValue(ok(detail({ status: 'void' })))
    await w.get('[data-test=void-yes]').trigger('click')
    await flushPromises()
    expect(fake.void).toHaveBeenCalledWith({ id: 'i1' })
    expect(w.get('[data-test=done]').text()).toBe('Invoice voided.')
    expect(w.find('[data-test=void-note]').exists()).toBe(true)
    expect(w.find('[data-test=edit]').exists()).toBe(false)
    expect(w.find('[data-test=pay-form]').exists()).toBe(false)
    expect(w.find('[data-test=confirm-void]').exists()).toBe(false)

    const failing = await at()
    await failing.get('[data-test=void]').trigger('click')
    fake.void.mockResolvedValue(fail(500))
    await failing.get('[data-test=void-yes]').trigger('click')
    await flushPromises()
    expect(failing.get('[data-test=error]').text()).toBe('That did not work. Please try again.')
    expect(failing.find('[data-test=confirm-void]').exists()).toBe(false)

    const part = await at({ paid: 1_000, balance: 149_000 })
    await part.get('[data-test=void]').trigger('click')
    expect(part.get('[data-test=confirm-void]').text()).toContain('Payments already recorded')
  })

  test('a paid invoice can only be read; an unknown one says so', async () => {
    const paid = await at({ status: 'paid', paid: 150_000, balance: 0 })
    expect(paid.find('[data-test=edit]').exists()).toBe(false)
    expect(paid.find('[data-test=void]').exists()).toBe(false)
    expect(paid.find('[data-test=issue-form]').exists()).toBe(false)
    expect(paid.find('[data-test=void-note]').exists()).toBe(false)
    fake.one.mockResolvedValue(fail(404, 'not_found'))
    const gone = (await open('/admin/billing/i1', InvoiceView)).wrapper
    expect(gone.get('[data-test=missing]').text()).toBe('This invoice could not be found.')
  })
})

describe('a new invoice (BIL-8)', () => {
  beforeEach(() => {
    fake.search.mockResolvedValue(
      ok({
        items: [{ id: AYU.id, name: 'Ayu', holder: SARI }],
        total: 1,
        counts: { pending: 0, active: 1, inactive: 0 },
      }),
    )
    fake.member.mockResolvedValue(ok({ id: ZAHRA.id, name: 'Zahra', holder: SARI, others: [AYU] }))
  })

  async function chosen() {
    fake.search.mockClear()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { wrapper, router } = await open('/admin/billing/new', InvoiceFormView)
    await wrapper.get('[data-test=find]').setValue('z')
    vi.advanceTimersByTime(300)
    expect(fake.search).not.toHaveBeenCalled()
    await wrapper.get('[data-test=find]').setValue(' za ')
    vi.advanceTimersByTime(249)
    expect(fake.search).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    await flushPromises()
    expect(fake.search).toHaveBeenCalledWith({ query: { q: 'za', limit: 8 } })
    await wrapper.get('[data-test=found]').trigger('click')
    await flushPromises()
    vi.useRealTimers()
    return { wrapper, router }
  }

  test('find the family through a Member; its Members fill the line picker', async () => {
    const { wrapper } = await chosen()
    expect(fake.member).toHaveBeenCalledWith({ query: { id: AYU.id } })
    expect(nbsp(wrapper.get('[data-test=account]').text())).toContain('Ibu Sari')
    expect(wrapper.find('[data-test=find]').exists()).toBe(false)
    const options = wrapper.get('[data-test=line-member]').findAll('option')
    expect(options.map((o) => o.text())).toEqual(['No Member', 'Ayu', 'Zahra'])
    expect((wrapper.get('[data-test=line-member]').element as HTMLSelectElement).value).toBe(
      ZAHRA.id,
    )
    await wrapper.get('[data-test=change]').trigger('click')
    expect(wrapper.find('[data-test=account]').exists()).toBe(false)
    expect(wrapper.find('[data-test=line-member]').exists()).toBe(false)
  })

  test('with one Member in the family, a new line is theirs', async () => {
    fake.member.mockResolvedValue(ok({ id: ZAHRA.id, name: 'Zahra', holder: SARI, others: [] }))
    const { wrapper } = await chosen()
    await wrapper.get('[data-test=add]').trigger('click')
    const picked = wrapper
      .findAll('[data-test=line-member]')
      .map((s) => (s.element as HTMLSelectElement).value)
    expect(picked).toEqual([ZAHRA.id, ZAHRA.id])
  })

  test('no match says so; a short search finds nothing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fake.search.mockResolvedValue(
      ok({ items: [], total: 0, counts: { pending: 0, active: 0, inactive: 0 } }),
    )
    const { wrapper } = await open('/admin/billing/new', InvoiceFormView)
    expect(wrapper.find('[data-test=none-found]').exists()).toBe(false)
    await wrapper.get('[data-test=find]').setValue('qq')
    vi.advanceTimersByTime(250)
    await flushPromises()
    expect(wrapper.get('[data-test=none-found]').text()).toBe('No Member matches.')
  })

  test('lines: a running total with discounts, add and remove; ready only when complete', async () => {
    const { wrapper } = await chosen()
    const ready = () => wrapper.get('[data-test=save]').attributes('disabled') === undefined
    expect(ready()).toBe(false)
    await wrapper.get('[data-test=line-description]').setValue('Seragam')
    expect(ready()).toBe(false)
    await wrapper.get('[data-test=line-amount]').setValue('150000')
    expect(ready()).toBe(true)
    expect(wrapper.get('[data-test=save-issue]').attributes('disabled')).toBeUndefined()
    await wrapper.get('[data-test=add]').trigger('click')
    expect(ready()).toBe(false)
    const second = wrapper.findAll('[data-test=line]')[1]
    expect(second?.get('[data-test=line-member]').element).toHaveProperty('value', '')
    await second?.get('[data-test=line-description]').setValue('Diskon')
    await second?.get('[data-test=line-amount]').setValue('-15000')
    expect(ready()).toBe(true)
    expect(nbsp(wrapper.get('[data-test=total]').text())).toBe('Rp 135.000')
    await second?.get('[data-test=line-amount]').setValue('-0')
    expect(ready()).toBe(false)
    await second?.get('[data-test=line-amount]').setValue('x')
    expect(ready()).toBe(false)
    expect(nbsp(wrapper.get('[data-test=total]').text())).toBe('Rp 150.000')
    await wrapper.findAll('[data-test=remove]')[1]?.trigger('click')
    expect(wrapper.findAll('[data-test=line]')).toHaveLength(1)
    expect(wrapper.find('[data-test=remove]').exists()).toBe(false)
    expect(ready()).toBe(true)
    await wrapper.get('[data-test=line-description]').setValue('  ')
    expect(ready()).toBe(false)
  })

  test('save as draft or issue at once; then the invoice opens', async () => {
    const { wrapper, router } = await chosen()
    await wrapper.get('[data-test=line-description]').setValue('  Seragam  ')
    await wrapper.get('[data-test=line-amount]').setValue('150000')
    await wrapper.get('[data-test=add]').trigger('click')
    const second = wrapper.findAll('[data-test=line]')[1]
    await second?.get('[data-test=line-description]').setValue('Diskon')
    await second?.get('[data-test=line-amount]').setValue('-15000')
    fake.create.mockResolvedValue(ok(detail({ id: 'i9' })))
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.create).toHaveBeenCalledWith({
      accountId: SARI.id,
      lines: [
        { description: 'Seragam', amount: 150_000, memberId: ZAHRA.id },
        { description: 'Diskon', amount: -15_000, memberId: null },
      ],
      issue: false,
    })
    expect(router.currentRoute.value.fullPath).toBe('/admin/billing/i9')

    const again = await chosen()
    await again.wrapper.get('[data-test=line-description]').setValue('Seragam')
    await again.wrapper.get('[data-test=line-amount]').setValue('150000')
    await again.wrapper.get('[data-test=due]').setValue('2026-03-31')
    await again.wrapper.get('[data-test=save-issue]').trigger('click')
    await flushPromises()
    expect(fake.create).toHaveBeenLastCalledWith({
      accountId: SARI.id,
      lines: [{ description: 'Seragam', amount: 150_000, memberId: ZAHRA.id }],
      dueDate: '2026-03-31',
      issue: true,
    })
    expect(again.router.currentRoute.value.fullPath).toBe('/admin/billing/i9')
  })

  test.each([
    ['/lines/1/amount', 1, 'amount', 'Line 2: give an amount other than 0.'],
    ['/lines/0/description', 0, 'description', 'Line 1: describe it (up to 200 characters).'],
    ['/lines/1/memberId', 1, 'member', 'Line 2: that Member is not in this family.'],
  ])('a refused line (%s) is marked', async (path, index, test, message) => {
    const { wrapper } = await chosen()
    await wrapper.get('[data-test=line-description]').setValue('A')
    await wrapper.get('[data-test=line-amount]').setValue('1')
    await wrapper.get('[data-test=add]').trigger('click')
    const second = wrapper.findAll('[data-test=line]')[1]
    await second?.get('[data-test=line-description]').setValue('B')
    await second?.get('[data-test=line-amount]').setValue('2')
    fake.create.mockResolvedValue(fail(422, 'validation_failed', path))
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[data-test=error]').text()).toBe(message)
    const marked = wrapper.findAll('[aria-invalid=true]')
    expect(marked).toHaveLength(1)
    expect(
      wrapper
        .findAll('[data-test=line]')
        [index]?.get(`[data-test=line-${test}]`)
        .attributes('aria-invalid'),
    ).toBe('true')
  })

  test('a refused total or due date is explained', async () => {
    const { wrapper } = await chosen()
    await wrapper.get('[data-test=line-description]').setValue('A')
    await wrapper.get('[data-test=line-amount]').setValue('1')
    fake.create.mockResolvedValue(fail(422, 'validation_failed', '/lines'))
    await wrapper.get('[data-test=save-issue]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-test=error]').text()).toContain('Check the lines')
    expect(wrapper.get('[data-test=total]').element.parentElement?.classList).toContain(
      'text-red-700',
    )
    await wrapper.get('[data-test=due]').setValue('2026-01-01')
    fake.create.mockResolvedValue(fail(422, 'validation_failed', '/dueDate'))
    await wrapper.get('[data-test=save-issue]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-test=due]').attributes('aria-invalid')).toBe('true')
    expect(wrapper.get('[data-test=total]').element.parentElement?.classList).not.toContain(
      'text-red-700',
    )
    fake.create.mockResolvedValue(fail(500))
    await wrapper.get('[data-test=save-issue]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-test=error]').text()).toBe('That did not work. Please try again.')
    expect(wrapper.findAll('[aria-invalid=true]')).toHaveLength(0)
  })
})

describe('editing an invoice (BIL-8)', () => {
  test('loads its lines (discounts with a minus) and saves them with the due date', async () => {
    fake.one.mockResolvedValue(ok(detail()))
    const { wrapper, router } = await open('/admin/billing/i1/edit', InvoiceFormView)
    expect(nbsp(wrapper.get('[data-test=account]').text())).toContain('Ibu Sari')
    expect(wrapper.find('[data-test=change]').exists()).toBe(false)
    expect(wrapper.find('[data-test=save-issue]').exists()).toBe(false)
    const amounts = wrapper
      .findAll('[data-test=line-amount]')
      .map((i) => (i.element as HTMLInputElement).value)
    expect(amounts).toEqual(['165000', '-15000'])
    expect((wrapper.get('[data-test=due]').element as HTMLInputElement).value).toBe('2026-03-11')
    const members = wrapper
      .findAll('[data-test=line-member]')
      .map((s) => (s.element as HTMLSelectElement).value)
    expect(members).toEqual([AYU.id, ''])
    expect(wrapper.get('[data-test=back]').attributes('href')).toBe('/admin/billing/i1')
    await wrapper.findAll('[data-test=line-amount]')[0]?.setValue('170000')
    fake.update.mockResolvedValue(ok(detail()))
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.update).toHaveBeenCalledWith({
      id: 'i1',
      lines: [
        { description: 'Bulanan Maret', amount: 170_000, memberId: AYU.id },
        { description: 'Diskon', amount: -15_000, memberId: null },
      ],
      dueDate: '2026-03-11',
    })
    expect(router.currentRoute.value.fullPath).toBe('/admin/billing/i1')
  })

  test('a draft without a due date sends none; a paid one meanwhile is explained', async () => {
    fake.one.mockResolvedValue(ok(detail({ status: 'draft', dueDate: null })))
    const { wrapper } = await open('/admin/billing/i1/edit', InvoiceFormView)
    fake.update.mockResolvedValue(fail(409, 'invoice_paid'))
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.update.mock.calls[0]?.[0]).not.toHaveProperty('dueDate')
    expect(wrapper.get('[data-test=error]').text()).toBe(
      'The invoice changed meanwhile; this is how it is now.',
    )
  })

  test.each(['paid', 'void'])('a %s invoice cannot be edited', async (status) => {
    fake.one.mockResolvedValue(ok(detail({ status })))
    const { wrapper } = await open('/admin/billing/i1/edit', InvoiceFormView)
    expect(wrapper.get('[data-test=load-failed]').text()).toContain('cannot be edited')
    expect(wrapper.find('form').exists()).toBe(false)
  })
})
