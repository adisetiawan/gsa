import type { Role } from '@gsa/shared'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createAppI18n } from '@/i18n'
import { createAppRouter } from '@/router'
import { useBrandingStore } from '@/stores/branding'
import { useSessionStore } from '@/stores/session'
import DashboardView from './DashboardView.vue'
import FailedMessagesView from './FailedMessagesView.vue'
import UncoveredView from './UncoveredView.vue'

type Reply = { data: unknown; error: { status: number } | null }
const ok = (data: unknown): Reply => ({ data, error: null })

const fake = vi.hoisted(() => ({
  overview: vi.fn<(o: { query: Record<string, never> }) => Promise<Reply>>(),
  uncovered: vi.fn<(o: { query: { limit: number } }) => Promise<Reply>>(),
  failed: vi.fn<(o: { query: Record<string, never> }) => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: {
    api: {
      admin: {
        dashboard: { get: fake.overview },
        credits: { uncovered: { get: fake.uncovered } },
        messages: { failed: { get: fake.failed } },
      },
    },
  },
}))

const OVERVIEW = {
  pendingRegistrations: 2,
  needsCover: {
    thisWeek: { startDate: '2026-03-02', count: 2 },
    nextWeek: { startDate: '2026-03-09', count: 0 },
  },
  invoices: { unpaid: { count: 3, balance: 530000 }, overdue: { count: 1, balance: 150000 } },
  uncoveredAttendance: 1,
  failedMessages: { count: 2 },
  gateway: 'working',
  coachHours: { startDate: '2026-03-02', sessions: 3, minutes: 150, amount: 250000, unrated: 1 },
  membersByType: [
    { membershipType: { id: 'mt1', name: 'Bulanan' }, archived: false, count: 1 },
    { membershipType: { id: 'mt2', name: 'Lama' }, archived: true, count: 4 },
  ],
}

async function render(component: object, roles: Role[] = ['owner']) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const branding = useBrandingStore()
  branding.settings = {
    ...branding.settings,
    currency: 'IDR',
    locale: 'id-ID',
    timezone: 'Asia/Jakarta',
  }
  useSessionStore().setAccount({ id: 'a1', name: 'Admin', roles })
  const router = createAppRouter(createMemoryHistory(), () => roles)
  const wrapper = mount(component, {
    global: { plugins: [pinia, createAppI18n('en'), router] },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}
const href = (w: VueWrapper, selector: string) => w.get(selector).attributes('href')
/** The visible words, one space between pieces of text, as a reader sees them. */
function words(el: Element) {
  const out: string[] = []
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const piece = walker.currentNode.textContent?.trim()
    if (piece) out.push(piece)
  }
  return out.join(' ').replace(/\s+/g, ' ')
}
const text = (w: VueWrapper, selector: string) => words(w.get(selector).element)

beforeEach(() => {
  fake.overview.mockResolvedValue(ok(OVERVIEW))
})
afterEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = ''
})

describe('admin dashboard (DSH-1)', () => {
  test('every card, with its count and the list it links to', async () => {
    const w = await render(DashboardView)
    expect(fake.overview).toHaveBeenCalledWith({ query: {} })
    expect(text(w, '[data-test=pending]')).toBe('New registrations 2')
    expect(href(w, '[data-test=pending]')).toBe('/admin/members?status=pending')
    expect(text(w, '[data-test=cover-this]')).toBe('2 this week')
    expect(href(w, '[data-test=cover-this]')).toBe('/admin/schedule')
    expect(href(w, '[data-test=cover-next]')).toBe('/admin/schedule?week=2026-03-09')
    expect(text(w, '[data-test=unpaid]')).toBe('3 unpaid invoices Rp 530.000')
    expect(href(w, '[data-test=unpaid]')).toBe('/admin/billing?status=issued')
    expect(text(w, '[data-test=overdue]')).toBe('One overdue invoice Rp 150.000')
    expect(href(w, '[data-test=overdue]')).toBe('/admin/billing?status=overdue')
    expect(text(w, '[data-test=uncovered]')).toBe('Attended without a membership 1')
    expect(href(w, '[data-test=uncovered]')).toBe('/admin/attendance/uncovered')
    expect(text(w, '[data-test=failed]')).toBe('Failed messages 2')
    expect(href(w, '[data-test=failed]')).toBe('/admin/messages')
    expect(text(w, '[data-test=gateway]')).toBe('WhatsApp Connected')
    expect(href(w, '[data-test=gateway]')).toBe('/admin/whatsapp')
    expect(text(w, '[data-test=hours]')).toBe(
      'Coach hours this week 2.5 h 3 sessions · 2.5 h · Rp 250.000 One session has no rate',
    )
    expect(href(w, '[data-test=hours]')).toBe('/admin/coaches')
    expect(w.findAll('[data-test=type]').map((li) => words(li.element))).toEqual([
      'Bulanan 1',
      'Lama (archived) 4',
    ])
    expect(w.get('[data-test=type] a').attributes('href')).toBe(
      '/admin/members?type=mt1&status=active',
    )
    expect(w.find('[data-test=gateway-alert]').exists()).toBe(false)
  })

  test('zero is shown quietly; nothing to warn about', async () => {
    fake.overview.mockResolvedValue(
      ok({
        ...OVERVIEW,
        pendingRegistrations: 0,
        coachHours: { ...OVERVIEW.coachHours, unrated: 0 },
        membersByType: [],
      }),
    )
    const w = await render(DashboardView)
    expect(w.get('[data-test=pending] .text-2xl').classes()).toContain('text-slate-400')
    expect(w.get('[data-test=cover-this] .text-2xl').classes()).toContain('text-amber-800')
    expect(w.find('[data-test=hours-unrated]').exists()).toBe(false)
    expect(w.get('[data-test=no-types]').text()).toBe('No membership types yet.')
  })

  test('WhatsApp down: the owner gets a link to fix it', async () => {
    fake.overview.mockResolvedValue(ok({ ...OVERVIEW, gateway: 'scan_qr' }))
    const w = await render(DashboardView)
    expect(text(w, '[data-test=gateway-alert]')).toBe(
      'WhatsApp is not connected (Waiting for QR scan): messages wait in the queue. Open WhatsApp',
    )
    expect(href(w, '[data-test=gateway-link]')).toBe('/admin/whatsapp')
  })

  test('staff see the state, but not a link to the owner’s WhatsApp page', async () => {
    fake.overview.mockResolvedValue(ok({ ...OVERVIEW, gateway: 'unreachable' }))
    const w = await render(DashboardView, ['staff'])
    expect(text(w, '[data-test=gateway-alert]')).toContain('Tell the owner.')
    expect(w.find('[data-test=gateway-link]').exists()).toBe(false)
    expect(w.get('[data-test=gateway]').element.tagName).toBe('DIV')
    expect(text(w, '[data-test=gateway]')).toBe('WhatsApp Gateway not responding')
  })

  test('a failed load says so', async () => {
    fake.overview.mockResolvedValue({ data: null, error: { status: 500 } })
    const w = await render(DashboardView)
    expect(w.get('[role=alert]').text()).toBe('This could not be loaded.')
  })
})

describe('attended without a membership', () => {
  test('newest first, each opening the Member', async () => {
    fake.uncovered.mockResolvedValue(
      ok({
        items: [
          {
            sessionId: 's2',
            startsAt: '2026-03-04T09:00:00.000Z',
            className: 'Tumbling',
            member: { id: 'm1', name: 'Ayu' },
            flaggedAt: '2026-03-04T10:00:00.000Z',
          },
        ],
        total: 1,
      }),
    )
    const w = await render(UncoveredView)
    expect(fake.uncovered).toHaveBeenCalledWith({ query: { limit: 200 } })
    expect(w.findAll('[data-test=item]').map((i) => words(i.element))).toEqual([
      'Ayu Tumbling · Wed 4 Mar, 16:00',
    ])
    expect(w.get('[data-test=item] a').attributes('href')).toBe('/admin/members/m1')
    expect(w.find('[data-test=more]').exists()).toBe(false)
  })

  test('nobody, or more than shown', async () => {
    fake.uncovered.mockResolvedValue(ok({ items: [], total: 0 }))
    const w = await render(UncoveredView)
    expect(w.get('[data-test=empty]').text()).toBe('Nobody attended without a membership.')
  })
})

describe('failed messages', () => {
  test('recipient, when, text and error; the count beyond the page', async () => {
    fake.failed.mockResolvedValue(
      ok({
        since: '2026-02-25T03:00:00.000Z',
        days: 7,
        total: 101,
        items: [
          {
            id: 9,
            type: 'invoice.issued',
            to: '+6281200000006',
            body: 'Tagihan INV-2026-0001\nRincian: https://x',
            attempts: 5,
            lastError: 'not on WhatsApp',
            createdAt: '2026-03-04T03:00:00.000Z',
          },
        ],
      }),
    )
    const w = await render(FailedMessagesView)
    expect(text(w, '[data-test=to]')).toBe('+6281200000006')
    expect(w.get('[data-test=body]').text()).toBe('Tagihan INV-2026-0001\nRincian: https://x')
    expect(text(w, '[data-test=error]')).toBe('not on WhatsApp')
    expect(text(w, '[data-test=message]')).toContain('4 Mar, 10:00')
    expect(text(w, '[data-test=more]')).toBe('Showing 1 of 101.')
  })

  test('none', async () => {
    fake.failed.mockResolvedValue(ok({ since: 'x', days: 7, total: 0, items: [] }))
    const w = await render(FailedMessagesView)
    expect(w.get('[data-test=empty]').text()).toBe('No failed messages.')
  })
})
