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
  cancel: vi.fn<(b: { id: string; reason: string }) => Promise<Reply>>(),
  classes: vi.fn<() => Promise<Reply>>(),
  assign: vi.fn<(b: { sessionId: string; memberId: string }) => Promise<Reply>>(),
  unassign: vi.fn<(b: { sessionId: string; memberId: string }) => Promise<Reply>>(),
  search: vi.fn<(o: { query: Record<string, unknown> }) => Promise<Reply>>(),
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
          cancel: { post: fake.cancel },
          members: Object.assign(() => {}, {
            post: fake.assign,
            remove: { post: fake.unassign },
          }),
        }),
        members: Object.assign(() => {}, { get: fake.search }),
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
  memberCount: 0,
  onLeave: [] as string[],
  members: [] as unknown[],
  ...over,
})
const WEEK = (startDate = '2026-03-02', items: unknown[] = []) => ({
  startDate,
  endDate: startDate === '2026-03-02' ? '2026-03-08' : '2026-03-15',
  timezone: 'Asia/Jakarta',
  items,
  leave: [] as unknown[],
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
    expect(cancelled?.text()).toContain('Private · 0/1 members')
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

describe('cancelling a session (SCH-7)', () => {
  afterEach(() => vi.useRealTimers())
  const openAt = async (now: string, over: Record<string, unknown> = {}) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(now))
    fake.one.mockResolvedValue(ok(session(over)))
    return (await open('/admin/schedule/s1', SessionFormView)).wrapper
  }

  test('asks first, says who is told, sends the trimmed reason and shows the result', async () => {
    fake.cancel.mockResolvedValue(ok({ session: session({ status: 'cancelled' }), notified: 3 }))
    const w = await openAt('2026-03-04T08:00:00Z')
    expect(w.find('[data-test=confirm-cancel]').exists()).toBe(false)
    await w.get('[data-test=cancel]').trigger('click')
    expect(w.get('[data-test=confirm-cancel]').text()).toContain('get a WhatsApp message')
    await w.get('[data-test=cancel-keep]').trigger('click')
    expect(w.find('[data-test=confirm-cancel]').exists()).toBe(false)
    expect(fake.cancel).not.toHaveBeenCalled()
    await w.get('[data-test=cancel]').trigger('click')
    await w.get('[data-test=cancel-reason]').setValue('  Gedung tutup  ')
    await w.get('[data-test=cancel-yes]').trigger('click')
    await flushPromises()
    expect(fake.cancel).toHaveBeenCalledWith({ id: 's1', reason: 'Gedung tutup' })
    expect(w.get('[data-test=cancelled-now]').text()).toBe(
      'Session cancelled. 3 messages are being sent.',
    )
    expect(w.get('[data-test=status-note]').text()).toContain('cancelled')
    expect(w.find('[data-test=cancel]').exists()).toBe(false)
    expect(w.find('[data-test=delete]').exists()).toBe(false)
  })

  test('a failed try’s message goes when the next one works', async () => {
    fake.cancel.mockResolvedValueOnce(fail(500))
    fake.cancel.mockResolvedValueOnce(
      ok({ session: session({ status: 'cancelled' }), notified: 1 }),
    )
    const w = await openAt('2026-03-04T08:00:00Z')
    await w.get('[data-test=cancel]').trigger('click')
    await w.get('[data-test=cancel-yes]').trigger('click')
    await flushPromises()
    expect(w.find('[role=alert]').exists()).toBe(true)
    await w.get('[data-test=cancel]').trigger('click')
    await w.get('[data-test=cancel-yes]').trigger('click')
    await flushPromises()
    expect(w.find('[role=alert]').exists()).toBe(false)
    expect(w.get('[data-test=cancelled-now]').text()).toBe(
      'Session cancelled. 1 message is being sent.',
    )
  })

  test('a session that has ended: nobody is messaged, and the page says so', async () => {
    fake.cancel.mockResolvedValue(ok({ session: session({ status: 'cancelled' }), notified: 0 }))
    const w = await openAt('2026-03-04T10:30:00.000Z')
    await w.get('[data-test=cancel]').trigger('click')
    expect(w.get('[data-test=confirm-cancel]').text()).toContain('nobody is messaged')
    await w.get('[data-test=cancel-yes]').trigger('click')
    await flushPromises()
    expect(w.get('[data-test=cancelled-now]').text()).toBe(
      'Session cancelled. Nobody was messaged.',
    )
  })

  test('a minute before the end it still warns about messages', async () => {
    const w = await openAt('2026-03-04T10:29:59.999Z')
    await w.get('[data-test=cancel]').trigger('click')
    expect(w.get('[data-test=confirm-cancel]').text()).toContain('get a WhatsApp message')
  })

  test.each([
    ['not_cancellable', fail(409, 'not_cancellable'), 'Attendance was taken'],
    ['session_cancelled', fail(409, 'session_cancelled'), 'A cancelled session cannot be changed.'],
    ['anything else', fail(500), 'Something went wrong'],
  ])('%s: says so and closes the question', async (_, reply, message) => {
    fake.cancel.mockResolvedValue(reply)
    const w = await openAt('2026-03-04T08:00:00Z')
    await w.get('[data-test=cancel]').trigger('click')
    await w.get('[data-test=cancel-yes]').trigger('click')
    await flushPromises()
    expect(w.get('[role=alert]').text()).toContain(message)
    expect(w.find('[data-test=confirm-cancel]').exists()).toBe(false)
    expect(w.find('[data-test=cancelled-now]').exists()).toBe(false)
  })

  test('only a scheduled session offers it', async () => {
    expect(
      (await openAt('2026-03-05T00:00:00Z', { status: 'completed' }))
        .find('[data-test=cancel]')
        .exists(),
    ).toBe(false)
  })
})

describe('attendance link (SCH-6)', () => {
  afterEach(() => vi.useRealTimers())
  const at = async (now: string, over: Record<string, unknown> = {}) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(now))
    fake.one.mockResolvedValue(ok(session(over)))
    return (await open('/admin/schedule/s1', SessionFormView)).wrapper.find(
      '[data-test=attendance]',
    )
  }
  test('from the start: take it, or see it once submitted', async () => {
    const link = await at('2026-03-04T09:00:00.000Z')
    expect([link.text(), link.attributes('href')]).toEqual([
      'Take attendance',
      '/admin/schedule/s1/attendance',
    ])
    expect((await at('2026-03-05T00:00:00Z', { status: 'completed' })).text()).toBe('Attendance')
  })
  test('not before the start, nor for a cancelled session', async () => {
    expect((await at('2026-03-04T08:59:59.999Z')).exists()).toBe(false)
    expect((await at('2026-03-05T00:00:00Z', { status: 'cancelled' })).exists()).toBe(false)
  })
})

describe('needs cover (SCH-8)', () => {
  const LEAVE = (over: Record<string, unknown> = {}) => ({
    id: 'l1',
    coach: BUDI,
    kind: 'day',
    startDate: '2026-03-04',
    endDate: '2026-03-04',
    startTime: null,
    endTime: null,
    startsAt: '2026-03-03T17:00:00.000Z',
    endsAt: '2026-03-04T17:00:00.000Z',
    reason: 'Sakit',
    ...over,
  })

  test('a session with a coach on leave is marked; the week lists its leave with reasons', async () => {
    fake.week.mockResolvedValue(
      ok({
        ...WEEK('2026-03-02', [
          session({ onLeave: [BUDI.id] }),
          session({ id: 's2', startTime: '18:00' }),
        ]),
        leave: [
          LEAVE(),
          LEAVE({
            id: 'l2',
            coach: CITRA,
            kind: 'days',
            startDate: '2026-03-01',
            endDate: '2026-03-03',
            reason: 'Keluarga',
          }),
          LEAVE({
            id: 'l3',
            kind: 'hours',
            startDate: '2026-03-06',
            endDate: '2026-03-06',
            startTime: '13:00',
            endTime: '15:00',
            reason: 'Dokter',
          }),
        ],
      }),
    )
    const { wrapper } = await open('/admin/schedule', ScheduleView)
    const [flagged, other] = wrapper.findAll('[data-test=session]')
    expect(flagged?.get('[data-test=needs-cover]').text()).toBe('Needs cover')
    expect(flagged?.classes()).toContain('border-amber-400')
    expect(other?.find('[data-test=needs-cover]').exists()).toBe(false)
    expect(other?.classes()).toContain('border-slate-200')
    expect(wrapper.get('[data-test=leave] h2').text()).toBe('Coaches on leave this week')
    expect(texts(wrapper, '[data-test=leave-notice]')).toEqual([
      'Coach Budi · Wed 4 Mar · Sakit',
      'Coach Citra · Sun 1 Mar – Tue 3 Mar · Keluarga',
      'Coach Budi · Fri 6 Mar, 13:00–15:00 · Dokter',
    ])
  })

  test('no leave this week shows no list; a selected session shows as selected', async () => {
    fake.week.mockResolvedValue(ok(WEEK('2026-03-02', [session({ onLeave: [BUDI.id] })])))
    const { wrapper } = await open('/admin/schedule', ScheduleView)
    expect(wrapper.find('[data-test=leave]').exists()).toBe(false)
    await wrapper.get('[data-test=select]').trigger('click')
    await wrapper.get('[data-test=session]').trigger('click')
    expect(wrapper.get('[data-test=session]').classes()).toContain('border-primary')
    expect(wrapper.get('[data-test=session]').classes()).not.toContain('border-amber-400')
  })

  test('the session page names the coaches on leave and tags them', async () => {
    fake.one.mockResolvedValue(
      ok(session({ coaches: [BUDI, CITRA], onLeave: [CITRA.id, BUDI.id] })),
    )
    const { wrapper } = await open('/admin/schedule/s1', SessionFormView)
    expect(wrapper.get('[data-test=on-leave]').text()).toBe(
      'On leave: Coach Budi, Coach Citra. Choose another coach below, or cancel the session.',
    )
    expect(wrapper.findAll('[data-test=leave-tag]')).toHaveLength(2)
    fake.one.mockResolvedValue(ok(session({ coaches: [BUDI, CITRA], onLeave: [CITRA.id] })))
    const one = (await open('/admin/schedule/s1', SessionFormView)).wrapper
    expect(one.get('[data-test=on-leave]').text()).toContain('On leave: Coach Citra.')
    const tagged = one
      .findAll('fieldset label')
      .filter((l) => l.find('[data-test=leave-tag]').exists())
      .map((l) => l.text())
    expect(tagged).toEqual(['Coach Citra on leave'])
    fake.one.mockResolvedValue(ok(session()))
    const none = (await open('/admin/schedule/s1', SessionFormView)).wrapper
    expect(none.find('[data-test=on-leave]').exists()).toBe(false)
    expect(none.find('[data-test=leave-tag]').exists()).toBe(false)
  })
})

describe('who is in a session (SCH-4)', () => {
  const NADIA = { id: 'm1', name: 'Nadia', memberNo: 'GSA-0001', status: 'active', covered: true }
  const LAPSED = {
    id: 'm2',
    name: 'Bima',
    memberNo: 'GSA-0002',
    status: 'inactive',
    covered: false,
  }
  const typed = async (w: VueWrapper, text: string) => {
    await w.get('input[name=member-search]').setValue(text)
    await new Promise((r) => setTimeout(r, 300))
    await flushPromises()
  }
  const found = (items: unknown[]) => ok({ items, total: items.length, counts: {} })

  test('lists the Members with their count, flags and links', async () => {
    fake.one.mockResolvedValue(
      ok(session({ capacity: 1, memberCount: 2, members: [LAPSED, NADIA] })),
    )
    const { wrapper } = await open('/admin/schedule/s1', SessionFormView)
    expect(wrapper.get('[data-test=filled]').text()).toBe('2/1 members')
    expect(wrapper.get('[data-test=filled]').classes()).toContain('text-amber-700')
    const rows = wrapper.findAll('[data-test=roster-member]')
    expect(rows.map((r) => r.get('a').text())).toEqual(['BimaGSA-0002', 'NadiaGSA-0001'])
    expect(rows[0]?.get('a').attributes('href')).toBe('/admin/members/m2')
    expect(rows[0]?.get('[data-test=uncovered]').text()).toBe('No Membership')
    expect(rows[0]?.get('[data-test=status]').text()).toBe('Inactive')
    expect(rows[1]?.find('[data-test=uncovered]').exists()).toBe(false)
    expect(rows[1]?.find('[data-test=status]').exists()).toBe(false)
  })

  test('a new session has no roster yet; an empty one says so', async () => {
    const created = await open('/admin/schedule/new?date=2026-03-05', SessionFormView)
    expect(created.wrapper.find('#roster-title').exists()).toBe(false)
    created.wrapper.unmount()
    fake.one.mockResolvedValue(ok(session()))
    const { wrapper } = await open('/admin/schedule/s1', SessionFormView)
    expect(wrapper.find('[data-test=no-members]').exists()).toBe(true)
    expect(wrapper.get('[data-test=filled]').classes()).not.toContain('text-amber-700')
  })

  test('search finds Members not already in; pending ones cannot be picked', async () => {
    fake.one.mockResolvedValue(ok(session({ memberCount: 1, members: [NADIA] })))
    fake.search.mockResolvedValue(
      found([
        { id: 'm1', name: 'Nadia', memberNo: 'GSA-0001', status: 'active' },
        { id: 'm3', name: 'Naila', memberNo: 'GSA-0003', status: 'pending' },
        { id: 'm4', name: 'Nanda', memberNo: 'GSA-0004', status: 'active' },
      ]),
    )
    const { wrapper } = await open('/admin/schedule/s1', SessionFormView)
    await typed(wrapper, '  na ')
    expect(fake.search).toHaveBeenCalledWith({ query: { q: 'na', limit: 8 } })
    const picks = wrapper.findAll('[data-test=candidate]')
    expect(picks.map((p) => p.text())).toEqual(['NailaGSA-0003Pending', 'NandaGSA-0004+'])
    expect(picks[0]?.attributes('disabled')).toBeDefined()
    expect(picks[1]?.attributes('disabled')).toBeUndefined()
    await typed(wrapper, '')
    expect(wrapper.find('[data-test=candidate]').exists()).toBe(false)
    expect(fake.search).toHaveBeenCalledTimes(1)
  })

  test('a session exactly at capacity is not shown as over', async () => {
    fake.one.mockResolvedValue(ok(session({ capacity: 1, memberCount: 1, members: [NADIA] })))
    const { wrapper } = await open('/admin/schedule/s1', SessionFormView)
    expect(wrapper.get('[data-test=filled]').classes()).not.toContain('text-amber-700')
  })

  test('search waits for typing to pause, and ignores a slower older answer', async () => {
    fake.one.mockResolvedValue(ok(session()))
    let first: (r: Reply) => void = () => {}
    fake.search.mockImplementationOnce(() => new Promise((r) => (first = r)))
    fake.search.mockResolvedValue(
      found([{ id: 'm4', name: 'Nanda', memberNo: 'GSA-0004', status: 'active' }]),
    )
    const { wrapper } = await open('/admin/schedule/s1', SessionFormView)
    await wrapper.get('input[name=member-search]').setValue('n')
    await wrapper.get('input[name=member-search]').setValue('na')
    await typed(wrapper, 'nan')
    expect(fake.search).toHaveBeenCalledTimes(1)
    expect(fake.search).toHaveBeenCalledWith({ query: { q: 'nan', limit: 8 } })
    await typed(wrapper, 'nand')
    first(found([{ id: 'm9', name: 'Old', memberNo: 'GSA-0009', status: 'active' }]))
    await flushPromises()
    expect(wrapper.findAll('[data-test=candidate]').map((c) => c.text())).toEqual([
      'NandaGSA-0004+',
    ])
  })

  test('nobody else matching says so', async () => {
    fake.one.mockResolvedValue(ok(session({ memberCount: 1, members: [NADIA] })))
    fake.search.mockResolvedValue(found([{ ...NADIA }]))
    const { wrapper } = await open('/admin/schedule/s1', SessionFormView)
    await typed(wrapper, 'nadia')
    expect(wrapper.find('[data-test=no-results]').exists()).toBe(true)
  })

  test('adding shows who was added and what it warns of', async () => {
    fake.one.mockResolvedValue(ok(session({ capacity: 1, memberCount: 1, members: [NADIA] })))
    fake.search.mockResolvedValue(
      found([{ id: 'm2', name: 'Bima', memberNo: 'GSA-0002', status: 'inactive' }]),
    )
    fake.assign.mockResolvedValue(
      ok({
        session: session({ capacity: 1, memberCount: 2, members: [LAPSED, NADIA] }),
        added: true,
        warnings: ['over_capacity', 'no_membership'],
      }),
    )
    const { wrapper } = await open('/admin/schedule/s1', SessionFormView)
    await typed(wrapper, 'bima')
    await wrapper.get('[data-test=candidate]').trigger('click')
    await flushPromises()
    expect(fake.assign).toHaveBeenCalledWith({ sessionId: 's1', memberId: 'm2' })
    const notice = wrapper.get('[data-test=notice]')
    expect(notice.text()).toContain('Bima added.')
    expect(notice.get('[data-test=warning-over_capacity]').text()).toContain('over its capacity')
    expect(notice.get('[data-test=warning-no_membership]').text()).toContain(
      'No Membership of theirs',
    )
    expect(notice.classes()).toContain('bg-amber-50')
    expect(wrapper.findAll('[data-test=roster-member]')).toHaveLength(2)
    expect(value(wrapper, 'input[name=member-search]')).toBe('')
    expect(wrapper.find('[data-test=candidate]').exists()).toBe(false)
  })

  test('a clean add is shown as such', async () => {
    fake.one.mockResolvedValue(ok(session()))
    fake.search.mockResolvedValue(found([{ ...NADIA }]))
    fake.assign.mockResolvedValue(
      ok({ session: session({ memberCount: 1, members: [NADIA] }), added: true, warnings: [] }),
    )
    const { wrapper } = await open('/admin/schedule/s1', SessionFormView)
    await typed(wrapper, 'nadia')
    await wrapper.get('[data-test=candidate]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-test=notice]').classes()).toContain('bg-emerald-50')
    expect(wrapper.find('[data-test=warning-no_membership]').exists()).toBe(false)
  })

  test.each([
    ['member_pending', 'needs a Membership'],
    ['private_full', 'holds one Member'],
    ['session_cancelled', 'cannot be changed'],
    ['other', 'Something went wrong'],
  ])('a refused add (%s) is explained', async (code, text) => {
    fake.one.mockResolvedValue(ok(session()))
    fake.search.mockResolvedValue(found([{ ...NADIA }]))
    fake.assign.mockResolvedValue(fail(409, code))
    const { wrapper } = await open('/admin/schedule/s1', SessionFormView)
    await typed(wrapper, 'nadia')
    await wrapper.get('[data-test=candidate]').trigger('click')
    await flushPromises()
    expect(
      wrapper
        .get('#roster-title')
        .element.parentElement?.parentElement?.querySelector('[role=alert]')?.textContent,
    ).toContain(text)
    expect(wrapper.find('[data-test=notice]').exists()).toBe(false)
  })

  test('removing a Member', async () => {
    fake.one.mockResolvedValue(ok(session({ memberCount: 1, members: [NADIA] })))
    fake.unassign.mockResolvedValue(ok({ session: session(), removed: true }))
    const { wrapper } = await open('/admin/schedule/s1', SessionFormView)
    expect(wrapper.get('[data-test=remove]').attributes('aria-label')).toBe('Remove Nadia')
    await wrapper.get('[data-test=remove]').trigger('click')
    await flushPromises()
    expect(fake.unassign).toHaveBeenCalledWith({ sessionId: 's1', memberId: 'm1' })
    expect(wrapper.find('[data-test=roster-member]').exists()).toBe(false)
    expect(wrapper.get('[data-test=filled]').text()).toBe('0/10 members')
  })

  test('a refused remove is explained and keeps the Member', async () => {
    fake.one.mockResolvedValue(ok(session({ memberCount: 1, members: [NADIA] })))
    fake.unassign.mockResolvedValue(fail(409, 'session_cancelled'))
    const { wrapper } = await open('/admin/schedule/s1', SessionFormView)
    await wrapper.get('[data-test=remove]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('A cancelled session cannot be changed.')
    expect(wrapper.findAll('[data-test=roster-member]')).toHaveLength(1)
  })

  test('a full private session offers no search', async () => {
    const PRIVATE = {
      id: 'k2',
      name: 'Balok',
      archived: false,
      classType: { id: 'private', name: 'Private' },
    }
    fake.one.mockResolvedValue(
      ok(session({ class: PRIVATE, capacity: 1, memberCount: 1, members: [NADIA] })),
    )
    const { wrapper } = await open('/admin/schedule/s1', SessionFormView)
    expect(wrapper.find('input[name=member-search]').exists()).toBe(false)
    expect(wrapper.get('[data-test=private-full]').text()).toContain('one Member')
    expect(wrapper.find('[data-test=remove]').exists()).toBe(true)
  })

  test('an empty private session can be filled', async () => {
    const PRIVATE = {
      id: 'k2',
      name: 'Balok',
      archived: false,
      classType: { id: 'private', name: 'Private' },
    }
    fake.one.mockResolvedValue(ok(session({ class: PRIVATE, capacity: 1 })))
    const { wrapper } = await open('/admin/schedule/s1', SessionFormView)
    expect(wrapper.find('input[name=member-search]').exists()).toBe(true)
  })

  test('a cancelled session’s roster is read-only', async () => {
    fake.one.mockResolvedValue(
      ok(session({ status: 'cancelled', memberCount: 1, members: [NADIA] })),
    )
    const { wrapper } = await open('/admin/schedule/s1', SessionFormView)
    expect(wrapper.findAll('[data-test=roster-member]')).toHaveLength(1)
    expect(wrapper.find('[data-test=remove]').exists()).toBe(false)
    expect(wrapper.find('input[name=member-search]').exists()).toBe(false)
  })

  test('the week grid shows how full each session is', async () => {
    fake.week.mockResolvedValue(
      ok(
        WEEK('2026-03-02', [
          session({ memberCount: 10 }),
          session({ id: 's9', startTime: '18:00', memberCount: 11 }),
        ]),
      ),
    )
    const { wrapper } = await open('/admin/schedule', ScheduleView)
    const filled = wrapper.findAll('[data-test=filled]')
    expect(filled.map((f) => f.text())).toEqual(['10/10 members', '11/10 members'])
    expect(filled[0]?.classes()).not.toContain('text-amber-700')
    expect(filled[1]?.classes()).toContain('text-amber-700')
  })
})
