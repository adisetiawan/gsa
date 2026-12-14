import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createAppI18n } from '@/i18n'
import { useBrandingStore } from '@/stores/branding'
import ReportView from './ReportView.vue'

type Reply = { data: unknown; error: { status: number } | null }
const ok = (data: unknown): Reply => ({ data, error: null })

const fake = vi.hoisted(() => ({
  report: vi.fn<(o: { query: { week?: string } }) => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: { api: { admin: { pay: { report: { get: fake.report } } } } },
}))

const totals = (sessions: number, minutes: number, amount: number, unrated = 0) => ({
  sessions,
  minutes,
  amount,
  unrated,
})
const WEEK = {
  startDate: '2026-03-02',
  endDate: '2026-03-08',
  timezone: 'Asia/Jakarta',
  coaches: [
    {
      coach: { id: 'c1', name: 'Coach Budi' },
      ...totals(4, 240, 550000),
      classTypes: [
        { classType: { id: 'group', name: 'Group' }, ...totals(2, 150, 250000) },
        { classType: { id: 'private', name: 'Private 1-on-1' }, ...totals(2, 90, 300000) },
      ],
    },
    {
      coach: { id: 'c2', name: 'Coach Dewi' },
      ...totals(2, 60, 0, 2),
      classTypes: [{ classType: { id: 'trial', name: 'Trial' }, ...totals(2, 60, 0, 2) }],
    },
  ],
  totals: totals(6, 300, 550000, 2),
}

async function render(path = '/admin/coaches', lang: 'en' | 'id' = 'en') {
  const pinia = createPinia()
  setActivePinia(pinia)
  const branding = useBrandingStore()
  branding.settings = { ...branding.settings, currency: 'IDR', locale: 'id-ID' }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/admin/coaches', name: 'admin.coaches', component: ReportView },
      {
        path: '/admin/coaches/rates',
        name: 'admin.coaches.rates',
        component: { template: '<p />' },
      },
    ],
  })
  await router.push(path)
  const wrapper = mount(ReportView, {
    global: { plugins: [pinia, createAppI18n(lang), router] },
    attachTo: document.body,
  })
  await flushPromises()
  return { wrapper, router }
}
const texts = (w: VueWrapper, selector: string) =>
  w.findAll(selector).map((e) => e.text().replace(/\s+/g, ' '))

beforeEach(() => {
  fake.report.mockResolvedValue(ok(WEEK))
})
afterEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = ''
})

describe('weekly coach report (PAY-3)', () => {
  test('this week by default: totals, each coach by class type, and sessions with no rate', async () => {
    const { wrapper: w } = await render()
    expect(fake.report).toHaveBeenCalledWith({ query: {} })
    expect(w.get('[data-test=range]').text()).toBe('2 Mar – 8 Mar 2026')
    expect(w.get('[data-test=totals]').text().replace(/\s+/g, ' ')).toBe(
      '6 sessions · 5 hRp 550.000',
    )
    expect(w.get('[data-test=unrated]').text()).toContain('2 sessions were paid 0')
    expect(texts(w, '[data-test=coach] h2')).toEqual(['Coach Budi', 'Coach Dewi'])
    expect(texts(w, '[data-test=coach-amount]')).toEqual(['Rp 550.000', 'Rp 0'])
    expect(texts(w, '[data-test=line]')).toEqual([
      'Group2 sessions · 2.5 h Rp 250.000',
      'Private 1-on-12 sessions · 1.5 h Rp 300.000',
      'Trial2 sessions · 1 h · no rateRp 0',
    ])
    expect(w.find('[data-test=this-week]').exists()).toBe(false)
  })

  test('hours in the reader’s language', async () => {
    const { wrapper: w } = await render('/admin/coaches', 'id')
    expect(texts(w, '[data-test=line]')[0]).toBe('Group2 sesi · 2,5 jam Rp 250.000')
    expect(w.get('[data-test=csv]').attributes('href')).toBe(
      '/api/admin/pay/report.csv?week=2026-03-02&lang=id',
    )
  })

  test('the CSV link downloads the week shown', async () => {
    const { wrapper: w } = await render()
    const link = w.get('[data-test=csv]')
    expect(link.attributes('href')).toBe('/api/admin/pay/report.csv?week=2026-03-02&lang=en')
    expect(link.attributes('download')).toBeDefined()
    expect(link.text()).toBe('Download CSV')
  })

  test('moving between weeks', async () => {
    const { wrapper: w, router } = await render()
    await w.get('[data-test=prev]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ week: '2026-02-23' })
    expect(fake.report).toHaveBeenLastCalledWith({ query: { week: '2026-02-23' } })
    await w.get('[data-test=next]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ week: '2026-03-09' })
    await w.get('[data-test=this-week]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({})
  })

  test('an empty week says so and offers no download', async () => {
    fake.report.mockResolvedValue(ok({ ...WEEK, coaches: [], totals: totals(0, 0, 0) }))
    const { wrapper: w } = await render('/admin/coaches?week=2026-03-11')
    expect(fake.report).toHaveBeenCalledWith({ query: { week: '2026-03-11' } })
    expect(w.get('[data-test=empty]').text()).toBe('No completed sessions this week.')
    expect(w.find('[data-test=csv]').exists()).toBe(false)
    expect(w.find('[data-test=unrated]').exists()).toBe(false)
  })

  test('a failed load says so', async () => {
    fake.report.mockResolvedValue({ data: null, error: { status: 500 } })
    const { wrapper: w } = await render()
    expect(w.get('[role=alert]').text()).toBe('The report could not be loaded.')
  })

  test('tabs to the rates', async () => {
    const { wrapper: w } = await render()
    expect(w.get('[data-test="tab-admin.coaches.rates"]').attributes('href')).toBe(
      '/admin/coaches/rates',
    )
  })
})
