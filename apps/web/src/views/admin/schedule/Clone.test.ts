import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createAppI18n } from '@/i18n'
import { createAppRouter } from '@/router'
import CloneView from './CloneView.vue'
import ScheduleView from './ScheduleView.vue'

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
  week: vi.fn<(o: { query: { week?: string } }) => Promise<Reply>>(),
  one: vi.fn<(o: { query: { id: string } }) => Promise<Reply>>(),
  preview: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  clone: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: {
    api: {
      admin: {
        sessions: Object.assign(() => {}, {
          get: fake.week,
          one: { get: fake.one },
          clone: Object.assign(() => {}, { post: fake.clone, preview: { post: fake.preview } }),
        }),
      },
    },
  },
}))

const BUDI = { id: 'a1', name: 'Coach Budi' }
const session = (over: Record<string, unknown> = {}) => ({
  id: 's1',
  class: {
    id: 'k1',
    name: 'Tumbling Dasar',
    archived: false,
    classType: { id: 'group', name: 'Group' },
  },
  date: '2026-03-04',
  startTime: '16:00',
  endTime: '17:30',
  startsAt: '2026-03-04T09:00:00.000Z',
  endsAt: '2026-03-04T10:30:00.000Z',
  durationMinutes: 90,
  capacity: 10,
  status: 'scheduled',
  coaches: [BUDI],
  memberCount: 2,
  onLeave: [] as string[],
  members: [],
  ...over,
})
const S2 = session({
  id: 's2',
  class: { id: 'k2', name: 'Balok', archived: false, classType: { id: 'group', name: 'Group' } },
  date: '2026-03-02',
  startTime: '09:00',
  endTime: '10:00',
  startsAt: '2026-03-02T02:00:00.000Z',
})
const copy = (over: Record<string, unknown> = {}) => ({
  sourceId: 's1',
  class: { id: 'k1', name: 'Tumbling Dasar' },
  date: '2026-03-11',
  startTime: '16:00',
  endTime: '17:30',
  startsAt: '2026-03-11T09:00:00.000Z',
  endsAt: '2026-03-11T10:30:00.000Z',
  capacity: 10,
  coaches: [BUDI],
  members: [],
  conflicts: [],
  ...over,
})

async function open(path: string, component: unknown) {
  const router = createAppRouter(createMemoryHistory(), () => ['staff'])
  await router.push(path)
  // biome-ignore lint/suspicious/noExplicitAny: one helper mounts both views
  const wrapper = mount(component as any, {
    global: { plugins: [createPinia(), createAppI18n('en'), router] },
    attachTo: document.body,
  })
  await flushPromises()
  return { wrapper, router }
}
const click = async (w: VueWrapper, sel: string) => {
  await w.get(sel).trigger('click')
  await flushPromises()
}

beforeEach(() => {
  fake.week.mockImplementation(async ({ query }) =>
    ok({
      startDate: query.week === '2026-03-09' ? '2026-03-09' : '2026-03-02',
      endDate: '2026-03-08',
      timezone: 'Asia/Jakarta',
      leave: [],
      items:
        query.week === '2026-03-09'
          ? []
          : [S2, session(), session({ id: 's3', startTime: '18:00', status: 'cancelled' })],
    }),
  )
  fake.one.mockImplementation(async ({ query }) =>
    query.id === 's1' ? ok(session()) : query.id === 's2' ? ok(S2) : fail(404, 'not_found'),
  )
})
afterEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = ''
})

describe('choosing sessions on the week grid', () => {
  test('select mode: tap to choose, cancelled ones cannot be, Next carries them', async () => {
    const { wrapper, router } = await open('/admin/schedule', ScheduleView)
    expect(wrapper.find('[data-test=select-bar]').exists()).toBe(false)
    await click(wrapper, '[data-test=select]')
    expect(wrapper.find('[data-test=select]').exists()).toBe(false)
    expect(wrapper.find('[data-test=select-hint]').exists()).toBe(true)
    const cards = wrapper.findAll('[data-test=session]')
    expect(cards.map((c) => c.element.tagName)).toEqual(['BUTTON', 'BUTTON', 'BUTTON'])
    expect(cards[2]?.attributes('disabled')).toBeDefined()
    expect(cards[0]?.attributes('disabled')).toBeUndefined()
    expect(wrapper.get('[data-test=clone-next]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-test=selected]').text()).toBe('No sessions chosen')
    await cards[1]?.trigger('click')
    await cards[0]?.trigger('click')
    expect(cards[0]?.attributes('aria-pressed')).toBe('true')
    expect(cards[0]?.classes()).toContain('ring-2')
    expect(wrapper.get('[data-test=selected]').text()).toBe('2 sessions chosen')
    await cards[1]?.trigger('click')
    expect(cards[1]?.attributes('aria-pressed')).toBe('false')
    expect(wrapper.get('[data-test=selected]').text()).toBe('1 session chosen')
    await cards[1]?.trigger('click')
    expect(router.currentRoute.value.name).toBe('admin.schedule')
    await click(wrapper, '[data-test=clone-next]')
    expect(router.currentRoute.value.name).toBe('admin.schedule.clone')
    expect(router.currentRoute.value.query).toEqual({ ids: 's2,s1', week: '2026-03-02' })
  })

  test('cancelling, or moving to another week, ends select mode', async () => {
    const { wrapper } = await open('/admin/schedule', ScheduleView)
    await click(wrapper, '[data-test=select]')
    await wrapper.findAll('[data-test=session]')[0]?.trigger('click')
    await click(wrapper, '[data-test=select-cancel]')
    expect(wrapper.find('[data-test=select-bar]').exists()).toBe(false)
    expect(wrapper.get('[data-test=session]').element.tagName).toBe('A')
    await click(wrapper, '[data-test=select]')
    expect(wrapper.get('[data-test=selected]').text()).toBe('No sessions chosen')
    await click(wrapper, '[data-test=next]')
    expect(wrapper.find('[data-test=select-bar]').exists()).toBe(false)
  })

  test('after a clone the grid says how many were made', async () => {
    const { wrapper } = await open('/admin/schedule?cloned=3', ScheduleView)
    expect(wrapper.get('[data-test=cloned]').text()).toBe('3 sessions created.')
    document.body.innerHTML = ''
    for (const bad of ['abc', '-1', '2.5']) {
      const plain = await open(`/admin/schedule?cloned=${bad}`, ScheduleView)
      expect(plain.wrapper.find('[data-test=cloned]').exists()).toBe(false)
      document.body.innerHTML = ''
    }
  })
})

describe('copy page (SCH-3)', () => {
  test('lists the chosen sessions in start order', async () => {
    const { wrapper } = await open('/admin/schedule/clone?ids=s1,s2&week=2026-03-02', CloneView)
    expect(fake.one).toHaveBeenCalledTimes(2)
    expect(wrapper.findAll('[data-test=source]').map((s) => s.text())).toEqual([
      expect.stringContaining('Balok'),
      expect.stringContaining('Tumbling Dasar'),
    ])
    expect(wrapper.get('[data-test=source]').text()).toContain('Monday 2 Mar · 09:00–10:00')
    expect(wrapper.get('[data-test=back]').attributes('href')).toBe(
      '/admin/schedule?week=2026-03-02',
    )
  })

  test('sessions that no longer exist say so; the others are still offered', async () => {
    const { wrapper } = await open('/admin/schedule/clone?ids=gone', CloneView)
    expect(wrapper.find('[data-test=missing]').exists()).toBe(true)
    document.body.innerHTML = ''
    const some = await open('/admin/schedule/clone?ids=s1,gone', CloneView)
    expect(some.wrapper.find('[data-test=missing]').exists()).toBe(false)
    expect(some.wrapper.findAll('[data-test=source]')).toHaveLength(1)
  })

  test('weekly: preview needs an end date, then shows each copy and its conflicts', async () => {
    fake.preview.mockResolvedValue(
      ok({
        copies: [
          copy(),
          copy({
            date: '2026-03-18',
            conflicts: [
              { kind: 'coach_busy', id: 'a1', name: 'Coach Budi' },
              { kind: 'over_capacity', members: 12, capacity: 10 },
            ],
          }),
        ],
      }),
    )
    const { wrapper } = await open('/admin/schedule/clone?ids=s1', CloneView)
    expect(wrapper.get('[data-test=preview]').attributes('disabled')).toBeDefined()
    await wrapper.get('input[name=until]').setValue('2026-03-18')
    await click(wrapper, '[data-test=preview]')
    expect(fake.preview).toHaveBeenCalledWith({ sessionIds: ['s1'], until: '2026-03-18' })
    expect(wrapper.get('[data-test=summary]').text()).toBe(
      '2 sessions will be created. 1 has a conflict.',
    )
    expect(wrapper.findAll('[data-test=copy-day] h3').map((h) => h.text())).toEqual([
      'Wednesday 11 March',
      'Wednesday 18 March',
    ])
    const [clean, clash] = wrapper.findAll('[data-test=copy]')
    expect(clean?.classes()).toContain('border-slate-200')
    expect(clash?.classes()).toContain('border-amber-300')
    expect(clash?.findAll('[data-test=conflict]').map((c) => c.text())).toEqual([
      '⚠ Coach Budi is in another session then',
      '⚠ 12 Members for 10 places',
    ])
    expect(wrapper.get('[data-test=confirm]').text()).toBe('Create 2 sessions')
  })

  test('without conflicts there is no conflict count', async () => {
    fake.preview.mockResolvedValue(ok({ copies: [copy()] }))
    const { wrapper } = await open('/admin/schedule/clone?ids=s1', CloneView)
    await wrapper.get('input[name=until]').setValue('2026-03-11')
    await click(wrapper, '[data-test=preview]')
    expect(wrapper.find('[data-test=conflict-count]').exists()).toBe(false)
    expect(wrapper.get('[data-test=confirm]').text()).toBe('Create 1 session')
  })

  test('changing anything after a preview asks for a new one', async () => {
    fake.preview.mockResolvedValue(ok({ copies: [copy()] }))
    const { wrapper } = await open('/admin/schedule/clone?ids=s1', CloneView)
    await wrapper.get('input[name=until]').setValue('2026-03-11')
    await click(wrapper, '[data-test=preview]')
    expect(wrapper.find('[data-test=confirm]').exists()).toBe(true)
    await wrapper.get('input[name=until]').setValue('2026-03-25')
    expect(wrapper.find('[data-test=confirm]').exists()).toBe(false)
    expect(wrapper.find('[data-test=preview]').exists()).toBe(true)
  })

  test('chosen dates: added once each, in order, removable', async () => {
    fake.preview.mockResolvedValue(ok({ copies: [copy()] }))
    const { wrapper } = await open('/admin/schedule/clone?ids=s1,s2', CloneView)
    await wrapper.get('input[value=dates]').setValue(true)
    expect(wrapper.find('input[name=until]').exists()).toBe(false)
    expect(wrapper.get('[data-test=add-date]').attributes('disabled')).toBeDefined()
    for (const d of ['2026-03-20', '2026-03-12', '2026-03-20']) {
      await wrapper.get('input[name=date]').setValue(d)
      await click(wrapper, '[data-test=add-date]')
    }
    expect(wrapper.findAll('[data-test=date]').map((d) => d.text())).toEqual([
      'Thu 12 Mar ×',
      'Fri 20 Mar ×',
    ])
    expect(value(wrapper, 'input[name=date]')).toBe('')
    expect(wrapper.findAll('[data-test=date]')[0]?.attributes('aria-label')).toBe('Remove 12 March')
    await click(wrapper, '[data-test=date]')
    expect(wrapper.findAll('[data-test=date]').map((d) => d.text())).toEqual(['Fri 20 Mar ×'])
    await click(wrapper, '[data-test=preview]')
    expect(fake.preview).toHaveBeenCalledWith({ sessionIds: ['s2', 's1'], dates: ['2026-03-20'] })
    await click(wrapper, '[data-test=date]')
    expect(wrapper.get('[data-test=preview]').attributes('disabled')).toBeDefined()
  })

  test('a weekly end before the next week leaves nothing to create', async () => {
    fake.preview.mockResolvedValue(ok({ copies: [] }))
    const { wrapper } = await open('/admin/schedule/clone?ids=s1', CloneView)
    await wrapper.get('input[name=until]').setValue('2026-03-05')
    await click(wrapper, '[data-test=preview]')
    expect(wrapper.find('[data-test=nothing]').exists()).toBe(true)
    expect(wrapper.find('[data-test=confirm]').exists()).toBe(false)
  })

  test('confirming creates the copies and returns to the first copy’s week', async () => {
    fake.preview.mockResolvedValue(ok({ copies: [copy(), copy({ date: '2026-03-18' })] }))
    fake.clone.mockResolvedValue(
      ok({
        copies: [
          { id: 'n1', ...copy() },
          { id: 'n2', ...copy({ date: '2026-03-18' }) },
        ],
      }),
    )
    const { wrapper, router } = await open('/admin/schedule/clone?ids=s1', CloneView)
    await wrapper.get('input[name=until]').setValue('2026-03-18')
    await click(wrapper, '[data-test=preview]')
    expect(fake.clone).not.toHaveBeenCalled()
    await click(wrapper, '[data-test=confirm]')
    expect(fake.clone).toHaveBeenCalledWith({ sessionIds: ['s1'], until: '2026-03-18' })
    expect(router.currentRoute.value.fullPath).toBe('/admin/schedule?week=2026-03-11&cloned=2')
  })

  test.each([
    ['preview', 'validation_failed', '/until', 'until', 'end date at most a year ahead'],
    ['preview', 'validation_failed', '/dates/1', 'date', 'Check the dates'],
    ['preview', 'validation_failed', '/sessionIds', null, 'can no longer be copied'],
    ['preview', 'session_cancelled', undefined, null, 'can no longer be copied'],
    ['clone', 'not_found', undefined, null, 'can no longer be copied'],
    ['clone', 'other', undefined, null, 'Something went wrong'],
  ])('a refused %s (%s %s) is explained', async (step, code, path, field, text) => {
    fake.preview.mockResolvedValue(
      step === 'preview' ? fail(422, code, path) : ok({ copies: [copy()] }),
    )
    fake.clone.mockResolvedValue(fail(409, code, path))
    const { wrapper, router } = await open('/admin/schedule/clone?ids=s1,s2', CloneView)
    if (field === 'date') {
      await wrapper.get('input[value=dates]').setValue(true)
      await wrapper.get('input[name=date]').setValue('2026-03-12')
      await click(wrapper, '[data-test=add-date]')
    } else await wrapper.get('input[name=until]').setValue('2026-03-18')
    await click(wrapper, '[data-test=preview]')
    if (step === 'clone') await click(wrapper, '[data-test=confirm]')
    expect(wrapper.get('[role=alert]').text()).toContain(text)
    if (field) expect(wrapper.get(`input[name=${field}]`).attributes('aria-invalid')).toBe('true')
    expect(router.currentRoute.value.name).toBe('admin.schedule.clone')
  })
})

const value = (w: VueWrapper, sel: string) => (w.get(sel).element as HTMLInputElement).value
