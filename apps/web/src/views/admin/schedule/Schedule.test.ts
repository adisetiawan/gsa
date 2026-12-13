import { type DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createAppI18n } from '@/i18n'
import { createAppRouter } from '@/router'
import ScheduleView from './ScheduleView.vue'
import SessionFormView from './SessionFormView.vue'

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
  week: vi.fn<(o: { query: { week?: string } }) => Promise<Reply>>(),
  one: vi.fn<(o: { query: { id: string } }) => Promise<Reply>>(),
  create: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  update: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  remove: vi.fn<(b: { id: string }) => Promise<Reply>>(),
  classes: vi.fn<() => Promise<Reply>>(),
  coaches: vi.fn<() => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: {
    api: {
      admin: {
        sessions: Object.assign(() => {}, {
          get: fake.week,
          post: fake.create,
          patch: fake.update,
          one: { get: fake.one },
          delete: { post: fake.remove },
        }),
        classes: Object.assign(() => {}, { get: fake.classes }),
        accounts: Object.assign(() => {}, { get: fake.coaches }),
      },
    },
  },
}))

const BUDI = { id: 'a1', name: 'Coach Budi' }
const CITRA = { id: 'a2', name: 'Coach Citra' }
const GONE = { id: 'a3', name: 'Coach Dulu' }
const TUMBLING = {
  id: 'k1',
  name: 'Tumbling Dasar',
  durationMinutes: 90,
  capacity: 10,
  coaches: [BUDI, GONE],
  archived: false,
}
const BALOK = {
  id: 'k2',
  name: 'Balok',
  durationMinutes: 60,
  capacity: 6,
  coaches: [CITRA],
  archived: false,
}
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
  ...over,
})
const WEEK = (startDate = '2026-03-02', items: unknown[] = []) => ({
  startDate,
  endDate: startDate === '2026-03-02' ? '2026-03-08' : '2026-03-15',
  timezone: 'Asia/Jakarta',
  items,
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
const texts = (w: VueWrapper | DOMWrapper<Element>, sel: string) =>
  w.findAll(sel).map((e) => e.text())
const value = (w: VueWrapper, sel: string) => (w.get(sel).element as HTMLInputElement).value

beforeEach(() => {
  fake.week.mockImplementation(async ({ query }) =>
    ok(
      query.week === '2026-03-09'
        ? WEEK('2026-03-09')
        : WEEK('2026-03-02', [
            session({ id: 's0', date: '2026-03-02', startTime: '00:15', endTime: '01:45' }),
            session(),
            session({
              id: 's2',
              class: {
                id: 'k2',
                name: 'Balok',
                archived: false,
                classType: { id: 'private', name: 'Private' },
              },
              startTime: '18:00',
              endTime: '19:00',
              capacity: 1,
              coaches: [BUDI, CITRA],
              status: 'cancelled',
            }),
          ]),
    ),
  )
  fake.classes.mockImplementation(async () => ok({ items: [TUMBLING, BALOK] }))
  fake.coaches.mockImplementation(async () => ok({ items: [BUDI, CITRA] }))
})
afterEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = ''
})

describe('week grid (SCH-2)', () => {
  test('Monday to Sunday, each session under its club-local day', async () => {
    const { wrapper } = await open('/admin/schedule', ScheduleView)
    expect(fake.week).toHaveBeenCalledWith({ query: {} })
    expect(wrapper.get('[data-test=range]').text()).toBe('2 Mar – 8 Mar 2026')
    expect(wrapper.get('[data-test=timezone]').text()).toContain('Asia/Jakarta')
    const days = wrapper.findAll('[data-test=day]')
    expect(days.map((d) => d.attributes('data-date'))).toEqual([
      '2026-03-02',
      '2026-03-03',
      '2026-03-04',
      '2026-03-05',
      '2026-03-06',
      '2026-03-07',
      '2026-03-08',
    ])
    expect(days[0]?.get('h2').text()).toContain('Monday')
    expect(texts(days[0] as DOMWrapper<Element>, '[data-test=time]')).toEqual(['00:15–01:45'])
    expect(days[1]?.find('[data-test=none]').exists()).toBe(true)
    expect(texts(days[2] as DOMWrapper<Element>, '[data-test=time]')).toEqual([
      '16:00–17:30',
      '18:00–19:00',
    ])
    const cancelled = days[2]?.findAll('[data-test=session]')[1]
    expect(cancelled?.get('[data-test=status]').text()).toBe('Cancelled')
    expect(cancelled?.get('[data-test=coaches]').text()).toBe('Coach Budi, Coach Citra')
    expect(cancelled?.text()).toContain('Private · capacity 1')
    expect(days[2]?.findAll('[data-test=session]')[0]?.find('[data-test=status]').exists()).toBe(
      false,
    )
    expect(days[2]?.get('[data-test=session]').attributes('href')).toBe('/admin/schedule/s1')
    expect(days[3]?.get('[data-test=add]').attributes('href')).toBe(
      '/admin/schedule/new?date=2026-03-05',
    )
    expect(wrapper.get('[data-test=new]').attributes('href')).toBe(
      '/admin/schedule/new?date=2026-03-02',
    )
    expect(wrapper.find('[data-test=today]').exists()).toBe(false)
  })

  test('previous and next weeks live in the URL; "This week" returns', async () => {
    const { wrapper, router } = await open('/admin/schedule', ScheduleView)
    await wrapper.get('[data-test=next]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ week: '2026-03-09' })
    expect(fake.week).toHaveBeenLastCalledWith({ query: { week: '2026-03-09' } })
    expect(wrapper.get('[data-test=range]').text()).toBe('9 Mar – 15 Mar 2026')
    await wrapper.get('[data-test=prev]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ week: '2026-03-02' })
    await wrapper.get('[data-test=today]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({})
    expect(fake.week).toHaveBeenLastCalledWith({ query: {} })
  })

  test('a slow answer for an older week does not replace a newer one', async () => {
    let first: (r: Reply) => void = () => {}
    fake.week.mockImplementationOnce(() => new Promise((r) => (first = r)))
    const { wrapper, router } = await open('/admin/schedule', ScheduleView)
    await router.push({ query: { week: '2026-03-09' } })
    await flushPromises()
    first(ok(WEEK('2026-03-02')))
    await flushPromises()
    expect(wrapper.get('[data-test=range]').text()).toBe('9 Mar – 15 Mar 2026')
  })

  test('a load failure says so', async () => {
    fake.week.mockResolvedValue(fail(500))
    const { wrapper } = await open('/admin/schedule', ScheduleView)
    expect(wrapper.get('[role=alert]').text()).toContain('could not be loaded')
  })
})

describe('new session (SCH-1)', () => {
  test('the class fills in length, capacity and its coaches who still coach', async () => {
    fake.create.mockResolvedValue(ok(session({ date: '2026-03-05' })))
    const { wrapper, router } = await open('/admin/schedule/new?date=2026-03-05', SessionFormView)
    expect(value(wrapper, 'input[name=date]')).toBe('2026-03-05')
    expect(wrapper.get('[data-test=save]').attributes('disabled')).toBeDefined()
    await wrapper.get('input[name=startTime]').setValue('16:00')
    await wrapper.get('select[name=classId]').setValue('k1')
    expect(value(wrapper, 'input[name=endTime]')).toBe('17:30')
    expect(value(wrapper, 'input[name=capacity]')).toBe('10')
    expect((wrapper.get('[data-test=coach-a1]').element as HTMLInputElement).checked).toBe(true)
    expect(wrapper.find('[data-test=coach-a3]').exists()).toBe(false)
    expect(wrapper.get('legend').text()).toBe('Coaches')
    // Moving the start moves the end while it follows the class.
    await wrapper.get('input[name=startTime]').setValue('15:00')
    expect(value(wrapper, 'input[name=endTime]')).toBe('16:30')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.create).toHaveBeenCalledWith({
      classId: 'k1',
      date: '2026-03-05',
      startTime: '15:00',
      endTime: '16:30',
      capacity: 10,
      coachIds: ['a1'],
    })
    expect(router.currentRoute.value.fullPath).toBe('/admin/schedule?week=2026-03-05')
  })

  test('what staff change by hand stays when the class changes', async () => {
    const { wrapper } = await open('/admin/schedule/new?date=2026-03-05', SessionFormView)
    await wrapper.get('input[name=startTime]').setValue('16:00')
    await wrapper.get('select[name=classId]').setValue('k1')
    await wrapper.get('input[name=endTime]').setValue('16:45')
    await wrapper.get('input[name=capacity]').setValue(4)
    await wrapper.get('[data-test=coach-a2]').setValue(true)
    await wrapper.get('select[name=classId]').setValue('k2')
    expect(value(wrapper, 'input[name=endTime]')).toBe('16:45')
    expect(value(wrapper, 'input[name=capacity]')).toBe('4')
    expect((wrapper.get('[data-test=coach-a1]').element as HTMLInputElement).checked).toBe(true)
  })

  test('a default end past midnight is left for staff to fill', async () => {
    const { wrapper } = await open('/admin/schedule/new?date=2026-03-05', SessionFormView)
    await wrapper.get('input[name=startTime]').setValue('23:00')
    await wrapper.get('select[name=classId]').setValue('k1')
    expect(value(wrapper, 'input[name=endTime]')).toBe('')
    expect(wrapper.get('[data-test=save]').attributes('disabled')).toBeDefined()
  })

  test('a bad date in the link is ignored', async () => {
    const { wrapper } = await open('/admin/schedule/new?date=2026-02-30', SessionFormView)
    expect(value(wrapper, 'input[name=date]')).toBe('')
    await wrapper.get('input[name=startTime]').setValue('16:00')
    await wrapper.get('select[name=classId]').setValue('k1')
    expect(wrapper.get('[data-test=save]').attributes('disabled')).toBeDefined()
  })

  test.each([
    ['endTime', 'end after it starts'],
    ['coachIds', 'at least one coach'],
    ['classId', 'not archived'],
  ])('a refusal at %s is shown at the field', async (path, text) => {
    fake.create.mockResolvedValue(
      fail(422, 'validation_failed', [{ path: `/${path}`, message: 'x' }]),
    )
    const { wrapper } = await open('/admin/schedule/new?date=2026-03-05', SessionFormView)
    await wrapper.get('input[name=startTime]').setValue('16:00')
    await wrapper.get('select[name=classId]').setValue('k1')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toContain(text)
    expect(wrapper.get(`[aria-invalid=true]`).attributes('name') ?? 'fieldset').toBe(
      path === 'coachIds' ? 'fieldset' : path,
    )
  })
})

describe('editing a session', () => {
  test('loads it, keeps an archived class and a former coach, and saves every field', async () => {
    fake.one.mockResolvedValue(
      ok(
        session({
          class: {
            id: 'old',
            name: 'Lama',
            archived: true,
            classType: { id: 'group', name: 'Group' },
          },
          coaches: [GONE],
        }),
      ),
    )
    fake.update.mockResolvedValue(ok(session()))
    const { wrapper, router } = await open('/admin/schedule/s1', SessionFormView)
    expect(fake.one).toHaveBeenCalledWith({ query: { id: 's1' } })
    expect(wrapper.get('h1').text()).toBe('Edit session')
    expect(wrapper.findAll('select[name=classId] option').map((o) => o.text())).toContain(
      'Lama (Archived)',
    )
    expect((wrapper.get('[data-test=coach-a3]').element as HTMLInputElement).checked).toBe(true)
    expect(value(wrapper, 'input[name=endTime]')).toBe('17:30')
    // Picking another class no longer replaces the session's own values.
    await wrapper.get('select[name=classId]').setValue('k2')
    expect(value(wrapper, 'input[name=capacity]')).toBe('10')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(fake.update).toHaveBeenCalledWith({
      id: 's1',
      classId: 'k2',
      date: '2026-03-04',
      startTime: '16:00',
      endTime: '17:30',
      capacity: 10,
      coachIds: ['a3'],
    })
    expect(router.currentRoute.value.fullPath).toBe('/admin/schedule?week=2026-03-04')
  })

  test('delete asks first, then returns to the session’s week', async () => {
    fake.one.mockResolvedValue(ok(session()))
    fake.remove.mockResolvedValue(ok({ ok: true }))
    const { wrapper, router } = await open('/admin/schedule/s1', SessionFormView)
    expect(wrapper.get('[data-test=back]').attributes('href')).toBe(
      '/admin/schedule?week=2026-03-04',
    )
    await wrapper.get('[data-test=delete]').trigger('click')
    expect(fake.remove).not.toHaveBeenCalled()
    await wrapper.get('[data-test=delete-yes]').trigger('click')
    await flushPromises()
    expect(fake.remove).toHaveBeenCalledWith({ id: 's1' })
    expect(router.currentRoute.value.fullPath).toBe('/admin/schedule?week=2026-03-04')
  })

  test('a refused delete is explained', async () => {
    fake.one.mockResolvedValue(ok(session()))
    fake.remove.mockResolvedValue(fail(409, 'not_deletable'))
    const { wrapper } = await open('/admin/schedule/s1', SessionFormView)
    await wrapper.get('[data-test=delete]').trigger('click')
    await wrapper.get('[data-test=delete-yes]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toContain('Only a scheduled session')
  })

  test.each([
    ['cancelled', 'cannot be changed', true],
    ['completed', 'Changes are still recorded', false],
  ])('a %s session says so and cannot be deleted', async (status, note, locked) => {
    fake.one.mockResolvedValue(ok(session({ status })))
    const { wrapper } = await open('/admin/schedule/s1', SessionFormView)
    expect(wrapper.get('[data-test=status-note]').text()).toContain(note)
    expect(wrapper.find('[data-test=delete]').exists()).toBe(false)
    expect(wrapper.get('[data-test=save]').attributes('disabled') !== undefined).toBe(locked)
  })

  test('an unknown session says so', async () => {
    fake.one.mockResolvedValue(fail(404, 'not_found'))
    const { wrapper } = await open('/admin/schedule/nope', SessionFormView)
    expect(wrapper.find('[data-test=missing]').exists()).toBe(true)
  })
})
