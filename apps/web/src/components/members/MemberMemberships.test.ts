import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createAppI18n } from '@/i18n'
import { useBrandingStore } from '@/stores/branding'
import MemberMemberships from './MemberMemberships.vue'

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
  list: vi.fn<(o: { query: { memberId: string } }) => Promise<Reply>>(),
  assign: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  update: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  types: vi.fn<(o: { query: Record<string, unknown> }) => Promise<Reply>>(),
  credits: vi.fn<(o: { query: { memberId: string } }) => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: {
    api: {
      admin: {
        memberships: Object.assign(() => {}, {
          get: fake.list,
          post: fake.assign,
          patch: fake.update,
        }),
        'membership-types': Object.assign(() => {}, { get: fake.types }),
        credits: Object.assign(() => {}, { get: fake.credits }),
      },
    },
  },
}))

const TYPES = [
  {
    id: 'mt1',
    name: 'Bulanan',
    kind: 'period',
    priceMinor: 450000,
    validDays: null,
    archived: false,
  },
  {
    id: 'mt2',
    name: 'Paket 10',
    kind: 'pack',
    priceMinor: 2500000,
    validDays: 90,
    archived: false,
  },
]
const membership = (over: Record<string, unknown> = {}) => ({
  id: 'ms1',
  memberId: 'm1',
  type: { id: 'mt1', name: 'Bulanan', kind: 'period', archived: false },
  startDate: '2026-03-01',
  endDate: null,
  state: 'current',
  ...over,
})

/** 01:00 on 4 March 2026 in Jakarta, still 3 March in UTC: "today" is the club's. */
const NOW = new Date('2026-03-03T18:00:00Z')

async function render() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const branding = useBrandingStore()
  branding.settings = {
    ...branding.settings,
    timezone: 'Asia/Jakarta',
    currency: 'IDR',
    locale: 'id-ID',
  }
  const wrapper = mount(MemberMemberships, {
    props: { memberId: 'm1' },
    global: { plugins: [pinia, createAppI18n('en')] },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}
const fill = async (w: VueWrapper, selector: string, value: string) => {
  await w.get(selector).setValue(value)
  await flushPromises()
}
const value = (w: VueWrapper, selector: string) =>
  (w.get(selector).element as HTMLInputElement).value
const texts = (w: VueWrapper, selector: string) => w.findAll(selector).map((e) => e.text())

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  fake.types.mockResolvedValue(ok({ items: TYPES }))
  fake.credits.mockResolvedValue(
    ok({
      items: [
        {
          membershipId: 'p',
          name: 'Paket 10',
          startDate: '2026-04-01',
          endDate: '2026-06-29',
          granted: 10,
          used: 3,
          left: 7,
        },
      ],
    }),
  )
  fake.list.mockResolvedValue(
    ok({
      items: [
        membership({ id: 'old', startDate: '2026-01-01', endDate: '2026-02-28', state: 'ended' }),
        membership(),
        membership({
          id: 'p',
          type: { id: 'mt2', name: 'Paket 10', kind: 'pack', archived: false },
          startDate: '2026-04-01',
          endDate: '2026-06-29',
          state: 'upcoming',
        }),
      ],
    }),
  )
})
afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
  document.body.innerHTML = ''
})

describe('pack credits (BIL-7)', () => {
  test('a pack shows its credits left; others show none', async () => {
    const w = await render()
    expect(fake.credits).toHaveBeenCalledWith({ query: { memberId: 'm1' } })
    const rows = w.findAll('[data-test=membership]')
    expect(rows.map((r) => r.find('[data-test=credits]').exists())).toEqual([false, false, true])
    expect(texts(w, '[data-test=credits]')).toEqual(['7 of 10 sessions left'])
    expect(w.get('[data-test=credits]').classes()).toContain('text-slate-600')
  })

  test('a used-up pack is shown in red', async () => {
    fake.credits.mockResolvedValue(
      ok({
        items: [
          {
            membershipId: 'p',
            name: 'Paket 10',
            startDate: '2026-04-01',
            endDate: '2026-06-29',
            granted: 10,
            used: 10,
            left: 0,
          },
        ],
      }),
    )
    const w = await render()
    expect(texts(w, '[data-test=credits]')).toEqual(['0 of 10 sessions left'])
    expect(w.get('[data-test=credits]').classes()).toContain('text-red-700')
  })

  test('without a pack, credits are not asked for', async () => {
    fake.list.mockResolvedValue(ok({ items: [membership()] }))
    const w = await render()
    expect(fake.credits).not.toHaveBeenCalled()
    expect(w.find('[data-test=credits]').exists()).toBe(false)
  })

  test('credits reload after assigning', async () => {
    fake.list.mockResolvedValueOnce(ok({ items: [membership()] }))
    fake.assign.mockResolvedValue(
      ok({ membership: membership({ id: 'p' }), memberStatus: 'active' }),
    )
    const w = await render()
    expect(fake.credits).not.toHaveBeenCalled()
    await w.get('[data-test=assign]').trigger('click')
    await flushPromises()
    await fill(w, 'select[name=membershipTypeId]', 'mt2')
    await w.get('[data-test=membership-form]').trigger('submit')
    await flushPromises()
    expect(texts(w, '[data-test=credits]')).toEqual(['7 of 10 sessions left'])
  })
})

describe('member memberships (MSH-1…3)', () => {
  test('lists each with its kind, dates and state; ended ones cannot be ended again', async () => {
    const w = await render()
    expect(fake.list).toHaveBeenCalledWith({ query: { memberId: 'm1' } })
    expect(texts(w, '[data-test=state]')).toEqual(['Ended', 'Current', 'Upcoming'])
    expect(texts(w, '[data-test=dates]')).toEqual([
      '1 Jan 2026 – 28 Feb 2026',
      '1 Mar 2026 – ongoing',
      '1 Apr 2026 – 29 Jun 2026',
    ])
    const rows = w.findAll('[data-test=membership]')
    expect(rows[0]?.find('[data-test=end]').exists()).toBe(false)
    expect(rows[1]?.find('[data-test=end]').exists()).toBe(true)
  })

  test('none yet says assigning one activates the member', async () => {
    fake.list.mockResolvedValue(ok({ items: [] }))
    const w = await render()
    expect(w.get('[data-test=no-memberships]').text()).toContain('make the member active')
  })

  test('assigns a monthly membership from today, with an optional end, and reports the new status', async () => {
    fake.assign.mockResolvedValue(
      ok({ membership: membership(), memberStatus: 'active', activated: true }),
    )
    const w = await render()
    await w.get('[data-test=assign]').trigger('click')
    await flushPromises()
    expect(
      w
        .get('select[name=membershipTypeId]')
        .findAll('option')
        .map((o) => o.text().replace(/\s/g, ' ')),
    ).toEqual(['Choose a membership type', 'Bulanan · Rp 450.000', 'Paket 10 · Rp 2.500.000'])
    expect(value(w, 'input[name=startDate]')).toBe('2026-03-04')
    expect(w.get('[data-test=save-membership]').attributes('disabled')).toBeDefined()
    await fill(w, 'select[name=membershipTypeId]', 'mt1')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(fake.assign).toHaveBeenCalledWith({
      memberId: 'm1',
      membershipTypeId: 'mt1',
      startDate: '2026-03-04',
    })
    expect(w.emitted('status')).toEqual([['active']])
    expect(fake.list).toHaveBeenCalledTimes(2)
    expect(w.find('[data-test=membership-form]').exists()).toBe(false)

    await w.get('[data-test=assign]').trigger('click')
    await flushPromises()
    expect(fake.types).toHaveBeenCalledTimes(1)
    await fill(w, 'select[name=membershipTypeId]', 'mt1')
    await fill(w, 'input[name=endDate]', '2026-06-30')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(fake.assign).toHaveBeenLastCalledWith(expect.objectContaining({ endDate: '2026-06-30' }))
  })

  test('a pack shows when it ends instead of asking, and sends no end date', async () => {
    fake.assign.mockResolvedValue(
      ok({ membership: membership(), memberStatus: 'active', activated: false }),
    )
    const w = await render()
    await w.get('[data-test=assign]').trigger('click')
    await flushPromises()
    await fill(w, 'input[name=endDate]', '2026-12-31')
    await fill(w, 'select[name=membershipTypeId]', 'mt2')
    expect(w.find('input[name=endDate]').exists()).toBe(false)
    expect(w.get('[data-test=pack-end]').text()).toBe('Ends 1 Jun 2026')
    await fill(w, 'input[name=startDate]', '2026-03-10')
    expect(w.get('[data-test=pack-end]').text()).toBe('Ends 7 Jun 2026')
    expect(w.text()).toContain('invoiced when assigned')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(fake.assign).toHaveBeenCalledWith({
      memberId: 'm1',
      membershipTypeId: 'mt2',
      startDate: '2026-03-10',
    })
  })

  test('ending fills in today as the last day; editing keeps the dates; clearing sends null', async () => {
    fake.update.mockResolvedValue(
      ok({ membership: membership(), memberStatus: 'active', activated: false }),
    )
    const w = await render()
    await w.findAll('[data-test=end]')[0]?.trigger('click')
    expect(value(w, 'input[name=startDate]')).toBe('2026-03-01')
    expect(value(w, 'input[name=endDate]')).toBe('2026-03-04')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(fake.update).toHaveBeenCalledWith({
      id: 'ms1',
      startDate: '2026-03-01',
      endDate: '2026-03-04',
    })

    await w.findAll('[data-test=edit-dates]')[0]?.trigger('click')
    expect(value(w, 'input[name=endDate]')).toBe('2026-02-28')
    await fill(w, 'input[name=endDate]', '')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(fake.update).toHaveBeenLastCalledWith({
      id: 'old',
      startDate: '2026-01-01',
      endDate: null,
    })
  })

  test('a pack’s end date cannot be emptied', async () => {
    const w = await render()
    await w.findAll('[data-test=edit-dates]')[2]?.trigger('click')
    expect(w.text()).toContain('last day the pack')
    await fill(w, 'input[name=endDate]', '')
    expect(w.get('[data-test=save-membership]').attributes('disabled')).toBeDefined()
    await w.get('form').trigger('submit')
    expect(fake.update).not.toHaveBeenCalled()
  })

  test.each([
    [
      fail(422, 'validation_failed', [{ path: '/endDate', message: 'x' }]),
      'on or after the start date',
      'endDate',
    ],
    [
      fail(422, 'validation_failed', [{ path: '/membershipTypeId', message: 'x' }]),
      'not archived',
      'membershipTypeId',
    ],
    [fail(500), 'Something went wrong', null],
  ])('a refusal is explained (%#)', async (reply, text, field) => {
    fake.assign.mockResolvedValue(reply)
    const w = await render()
    await w.get('[data-test=assign]').trigger('click')
    await flushPromises()
    await fill(w, 'select[name=membershipTypeId]', 'mt1')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(w.get('[role=alert]').text()).toContain(text)
    if (field) expect(w.get(`[name=${field}]`).attributes('aria-invalid')).toBe('true')
    expect(w.emitted('status')).toBeUndefined()
  })

  test('without membership types, says who adds them', async () => {
    fake.types.mockResolvedValue(ok({ items: [] }))
    const w = await render()
    await w.get('[data-test=assign]').trigger('click')
    await flushPromises()
    expect(w.get('[data-test=no-types]').text()).toContain('The owner adds them')
  })
})
