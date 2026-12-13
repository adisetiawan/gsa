import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createAppI18n } from '@/i18n'
import { createAppRouter } from '@/router'
import LeaveView from './LeaveView.vue'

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
  mine: vi.fn<() => Promise<Reply>>(),
  create: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  withdraw: vi.fn<(b: { id: string }) => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: {
    api: {
      coach: {
        leave: Object.assign(() => {}, {
          get: fake.mine,
          post: fake.create,
          withdraw: { post: fake.withdraw },
        }),
      },
    },
  },
}))

/** Wednesday 4 March 2026, 10:00 in Jakarta. */
const NOW = '2026-03-04T03:00:00.000Z'
const BUDI = { id: 'a1', name: 'Coach Budi' }
const notice = (over: Record<string, unknown> = {}) => ({
  id: 'l1',
  coach: BUDI,
  kind: 'day',
  startDate: '2026-03-05',
  endDate: '2026-03-05',
  startTime: null,
  endTime: null,
  startsAt: '2026-03-04T17:00:00.000Z',
  endsAt: '2026-03-05T17:00:00.000Z',
  reason: 'Sakit',
  ...over,
})
const session = (over: Record<string, unknown> = {}) => ({
  id: 's1',
  class: {
    id: 'k1',
    name: 'Tumbling Dasar',
    archived: false,
    classType: { id: 'group', name: 'Group' },
  },
  date: '2026-03-05',
  startTime: '16:00',
  endTime: '17:00',
  startsAt: '2026-03-05T09:00:00.000Z',
  endsAt: '2026-03-05T10:00:00.000Z',
  durationMinutes: 60,
  capacity: 10,
  status: 'scheduled',
  coaches: [BUDI],
  memberCount: 2,
  onLeave: [BUDI.id],
  ...over,
})

async function open() {
  const router = createAppRouter(createMemoryHistory(), () => ['coach'])
  await router.push('/coach/leave')
  const wrapper = mount(LeaveView, {
    global: { plugins: [createPinia(), createAppI18n('en'), router] },
  })
  await flushPromises()
  return wrapper
}
const fill = async (w: VueWrapper, values: Record<string, string>) => {
  for (const [test, value] of Object.entries(values))
    await w.get(`[data-test=${test}]`).setValue(value)
}
const submit = (w: VueWrapper) => w.get('form').trigger('submit')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
  fake.mine.mockResolvedValue(ok({ items: [] }))
})
afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe('the coach’s leave (SCH-8)', () => {
  test('notices listed by period with their reasons; only those not started can be withdrawn', async () => {
    fake.mine.mockResolvedValue(
      ok({
        items: [
          notice({
            id: 'now',
            kind: 'hours',
            startDate: '2026-03-04',
            endDate: '2026-03-04',
            startTime: '09:00',
            endTime: '11:00',
            startsAt: '2026-03-04T02:00:00.000Z',
            reason: 'Dokter',
          }),
          notice({ id: 'soon', startsAt: '2026-03-04T03:00:00.001Z' }),
          notice({ id: 'trip', kind: 'days', endDate: '2026-03-07', reason: 'Keluarga' }),
        ],
      }),
    )
    const w = await open()
    const notices = w.findAll('[data-test=notice]')
    expect(notices.map((n) => n.get('[data-test=period]').text())).toEqual([
      'Wednesday 4 March, 09:00–11:00',
      'Thursday 5 March',
      'Thursday 5 March – Saturday 7 March',
    ])
    expect(notices.map((n) => n.get('[data-test=notice-reason]').text())).toEqual([
      'Dokter',
      'Sakit',
      'Keluarga',
    ])
    expect(notices.map((n) => n.find('[data-test=withdraw]').exists())).toEqual([false, true, true])
    expect(notices[0]?.get('[data-test=started]').text()).toContain('ask staff')
    expect(w.find('[data-test=empty]').exists()).toBe(false)
  })

  test('nothing coming up, or a failure, says so', async () => {
    expect((await open()).get('[data-test=empty]').text()).toBe('No leave coming up.')
    fake.mine.mockResolvedValue({ data: null, error: { status: 500 } })
    const w = await open()
    expect(w.get('[role=alert]').text()).toBe('Your leave could not be loaded.')
    expect(w.find('[data-test=empty]').exists()).toBe(false)
  })

  test('send is ready only with what the kind needs and a reason', async () => {
    const w = await open()
    const ready = () => w.get('[data-test=submit]').attributes('disabled') === undefined
    expect(w.find('[data-test=end-date]').exists()).toBe(false)
    expect(w.find('[data-test=start-time]').exists()).toBe(false)
    const dateLabel = () => w.get('[data-test=date]').element.parentElement
    expect(dateLabel()?.classList).toContain('col-span-2')
    await fill(w, { date: '2026-03-05' })
    expect(ready()).toBe(false)
    await fill(w, { reason: '   ' })
    expect(ready()).toBe(false)
    await fill(w, { reason: 'Sakit' })
    expect(ready()).toBe(true)
    await w.get('[data-test=kind-days]').setValue(true)
    expect(ready()).toBe(false)
    await fill(w, { 'end-date': '2026-03-07' })
    expect(ready()).toBe(true)
    expect(w.get('[data-test=end-date]').attributes('min')).toBe('2026-03-05')
    expect(dateLabel()?.classList).not.toContain('col-span-2')
    await w.get('[data-test=kind-hours]').setValue(true)
    expect(w.find('[data-test=end-date]').exists()).toBe(false)
    expect(ready()).toBe(false)
    await fill(w, { 'end-time': '15:00' })
    expect(ready()).toBe(false)
    await fill(w, { 'start-time': '13:00' })
    expect(ready()).toBe(true)
    await fill(w, { 'end-time': '' })
    expect(ready()).toBe(false)
    await fill(w, { 'end-time': '15:00' })
    await fill(w, { date: '' })
    expect(ready()).toBe(false)
  })

  test('sends only what the kind uses, trimmed; shows the sessions that need cover, clears the form and reloads', async () => {
    const w = await open()
    await w.get('[data-test=kind-days]').setValue(true)
    await fill(w, { date: '2026-03-05', 'end-date': '2026-03-07' })
    await w.get('[data-test=kind-hours]').setValue(true)
    await fill(w, { 'start-time': '13:00', 'end-time': '15:00' })
    await w.get('[data-test=kind-day]').setValue(true)
    await fill(w, { reason: '  Sakit  ' })
    fake.create.mockResolvedValue(
      ok({ notice: notice(), sessions: [session(), session({ id: 's2', startTime: '18:00' })] }),
    )
    fake.mine.mockResolvedValue(ok({ items: [notice()] }))
    await submit(w)
    await flushPromises()
    expect(fake.create).toHaveBeenCalledWith({ kind: 'day', date: '2026-03-05', reason: 'Sakit' })
    const sent = w.get('[data-test=sent]')
    expect(sent.text()).toContain('Leave sent for Thursday 5 March. Staff have been told.')
    expect(sent.text()).toContain('These 2 sessions need cover:')
    expect(sent.findAll('[data-test=sent-sessions] li').map((l) => l.text())).toEqual([
      'Thursday 5 March 16:00 · Tumbling Dasar',
      'Thursday 5 March 18:00 · Tumbling Dasar',
    ])
    expect((w.get('[data-test=date]').element as HTMLInputElement).value).toBe('')
    expect((w.get('[data-test=reason]').element as HTMLTextAreaElement).value).toBe('')
    expect(fake.mine).toHaveBeenCalledTimes(2)
    expect(w.findAll('[data-test=notice]')).toHaveLength(1)
  })

  test('a range sends its last day; hours send their times; one session, or none, is said so', async () => {
    const w = await open()
    fake.create.mockResolvedValue(
      ok({ notice: notice({ kind: 'days', endDate: '2026-03-07' }), sessions: [session()] }),
    )
    await w.get('[data-test=kind-days]').setValue(true)
    await fill(w, { date: '2026-03-05', 'end-date': '2026-03-07', reason: 'Pulang' })
    await submit(w)
    await flushPromises()
    expect(fake.create).toHaveBeenLastCalledWith({
      kind: 'days',
      date: '2026-03-05',
      endDate: '2026-03-07',
      reason: 'Pulang',
    })
    expect(w.get('[data-test=sent]').text()).toContain('Thursday 5 March – Saturday 7 March')
    expect(w.get('[data-test=sent]').text()).toContain('This session needs cover:')

    fake.create.mockResolvedValue(
      ok({
        notice: notice({ kind: 'hours', startTime: '13:00', endTime: '15:00' }),
        sessions: [],
      }),
    )
    await w.get('[data-test=kind-hours]').setValue(true)
    await fill(w, {
      date: '2026-03-05',
      'start-time': '13:00',
      'end-time': '15:00',
      reason: 'Dokter',
    })
    await submit(w)
    await flushPromises()
    expect(fake.create).toHaveBeenLastCalledWith({
      kind: 'hours',
      date: '2026-03-05',
      startTime: '13:00',
      endTime: '15:00',
      reason: 'Dokter',
    })
    expect(w.get('[data-test=sent]').text()).toContain('Thursday 5 March, 13:00–15:00')
    expect(w.get('[data-test=sent-none]').text()).toBe('None of your sessions fall in this time.')
    expect(w.find('[data-test=sent-sessions]').exists()).toBe(false)
  })

  test.each([
    ['date', 'date', 'not over, at most a year ahead'],
    ['endDate', 'end-date', 'at most 60 days'],
    ['startTime', 'start-time', 'Choose a start time.'],
    ['endTime', 'end-time', 'The end must be after the start'],
    ['reason', 'reason', 'up to 200 characters'],
  ])('a refused %s is marked and explained', async (path, test, message) => {
    const w = await open()
    await w.get('[data-test=kind-days]').setValue(true)
    await fill(w, { date: '2026-03-05', 'end-date': '2026-03-07', reason: 'x' })
    await w.get('[data-test=kind-hours]').setValue(true)
    await fill(w, { 'start-time': '13:00', 'end-time': '15:00' })
    if (path === 'endDate') await w.get('[data-test=kind-days]').setValue(true)
    fake.create.mockResolvedValue(fail(422, 'validation_failed', `/${path}`))
    await submit(w)
    await flushPromises()
    expect(w.get('[data-test=error]').text()).toContain(message)
    expect(w.get(`[data-test=${test}]`).attributes('aria-invalid')).toBe('true')
    expect(w.findAll('[aria-invalid=true]')).toHaveLength(1)
    expect((w.get('[data-test=reason]').element as HTMLTextAreaElement).value).toBe('x')
  })

  test('another failure is explained, and the message goes when a try works', async () => {
    const w = await open()
    await fill(w, { date: '2026-03-05', reason: 'x' })
    fake.create.mockResolvedValue(fail(422, 'validation_failed', '/kind'))
    await submit(w)
    await flushPromises()
    expect(w.get('[data-test=error]').text()).toBe('The leave could not be sent. Please try again.')
    expect(w.findAll('[aria-invalid=true]')).toHaveLength(0)
    fake.create.mockResolvedValue(fail(500))
    await submit(w)
    await flushPromises()
    expect(w.get('[data-test=error]').text()).toContain('could not be sent')
    fake.create.mockResolvedValue(fail(422, 'validation_failed', '/reason'))
    await submit(w)
    await flushPromises()
    fake.create.mockResolvedValue(ok({ notice: notice(), sessions: [] }))
    await fill(w, { date: '2026-03-05', reason: 'x' })
    await submit(w)
    await flushPromises()
    expect(w.find('[data-test=error]').exists()).toBe(false)
    expect(w.findAll('[aria-invalid=true]')).toHaveLength(0)
  })

  test('a failed send leaves the earlier result out', async () => {
    const w = await open()
    fake.create.mockResolvedValue(ok({ notice: notice(), sessions: [] }))
    await fill(w, { date: '2026-03-05', reason: 'x' })
    await submit(w)
    await flushPromises()
    expect(w.find('[data-test=sent]').exists()).toBe(true)
    fake.create.mockResolvedValue(fail(500))
    await fill(w, { date: '2026-03-06', reason: 'y' })
    await submit(w)
    await flushPromises()
    expect(w.find('[data-test=sent]').exists()).toBe(false)
  })
})

describe('withdrawing leave (SCH-8)', () => {
  beforeEach(() => {
    fake.mine.mockResolvedValue(
      ok({
        items: [
          notice(),
          notice({ id: 'l2', startDate: '2026-03-06', startsAt: '2026-03-05T17:00:00.000Z' }),
        ],
      }),
    )
  })

  test('asks first; keeping it asks nothing; withdrawing sends the id and reloads', async () => {
    const w = await open()
    await w.findAll('[data-test=withdraw]')[1]?.trigger('click')
    expect(w.findAll('[data-test=confirm-withdraw]')).toHaveLength(1)
    expect(w.findAll('[data-test=notice]')[1]?.find('[data-test=confirm-withdraw]').exists()).toBe(
      true,
    )
    await w.get('[data-test=withdraw-keep]').trigger('click')
    expect(w.find('[data-test=confirm-withdraw]').exists()).toBe(false)
    expect(fake.withdraw).not.toHaveBeenCalled()

    await w.findAll('[data-test=withdraw]')[1]?.trigger('click')
    fake.withdraw.mockResolvedValue(ok(notice({ id: 'l2' })))
    fake.mine.mockResolvedValue(ok({ items: [notice()] }))
    await w.get('[data-test=withdraw-yes]').trigger('click')
    await flushPromises()
    expect(fake.withdraw).toHaveBeenCalledWith({ id: 'l2' })
    expect(w.findAll('[data-test=notice]')).toHaveLength(1)
    expect(w.find('[data-test=confirm-withdraw]').exists()).toBe(false)
    expect(w.find('[data-test=withdraw-error]').exists()).toBe(false)
  })

  test('withdrawing the notice just sent clears its result; another one keeps it', async () => {
    const w = await open()
    fake.create.mockResolvedValue(ok({ notice: notice(), sessions: [] }))
    await fill(w, { date: '2026-03-05', reason: 'x' })
    await submit(w)
    await flushPromises()
    fake.withdraw.mockResolvedValue(ok(notice({ id: 'l2' })))
    await w.findAll('[data-test=withdraw]')[1]?.trigger('click')
    await w.get('[data-test=withdraw-yes]').trigger('click')
    await flushPromises()
    expect(w.find('[data-test=sent]').exists()).toBe(true)
    fake.withdraw.mockResolvedValue(ok(notice()))
    await w.findAll('[data-test=withdraw]')[0]?.trigger('click')
    await w.get('[data-test=withdraw-yes]').trigger('click')
    await flushPromises()
    expect(w.find('[data-test=sent]').exists()).toBe(false)
  })

  test('a refused withdrawal keeps the result and the list as they are', async () => {
    const w = await open()
    fake.create.mockResolvedValue(ok({ notice: notice(), sessions: [] }))
    await fill(w, { date: '2026-03-05', reason: 'x' })
    await submit(w)
    await flushPromises()
    fake.withdraw.mockResolvedValue(fail(500))
    await w.findAll('[data-test=withdraw]')[0]?.trigger('click')
    await w.get('[data-test=withdraw-yes]').trigger('click')
    await flushPromises()
    expect(w.find('[data-test=sent]').exists()).toBe(true)
    expect(w.get('[data-test=withdraw-error]').text()).toBe(
      'The leave could not be withdrawn. Please try again.',
    )
  })

  test('a refusal’s message goes when the next withdrawal works', async () => {
    const w = await open()
    fake.withdraw.mockResolvedValue(fail(500))
    await w.findAll('[data-test=withdraw]')[0]?.trigger('click')
    await w.get('[data-test=withdraw-yes]').trigger('click')
    await flushPromises()
    expect(w.find('[data-test=withdraw-error]').exists()).toBe(true)
    fake.withdraw.mockResolvedValue(ok(notice()))
    await w.findAll('[data-test=withdraw]')[0]?.trigger('click')
    await w.get('[data-test=withdraw-yes]').trigger('click')
    await flushPromises()
    expect(w.find('[data-test=withdraw-error]').exists()).toBe(false)
  })

  test('leave that has started meanwhile is explained, and the list reloads', async () => {
    const w = await open()
    fake.withdraw.mockResolvedValue(fail(409, 'leave_started'))
    await w.findAll('[data-test=withdraw]')[0]?.trigger('click')
    const calls = fake.mine.mock.calls.length
    await w.get('[data-test=withdraw-yes]').trigger('click')
    await flushPromises()
    expect(w.get('[data-test=withdraw-error]').text()).toContain('already started')
    expect(fake.mine.mock.calls.length).toBe(calls + 1)
    expect(w.find('[data-test=confirm-withdraw]').exists()).toBe(false)
  })

  test('a reload judges "started" from its own time', async () => {
    const w = await open()
    expect(w.findAll('[data-test=withdraw]')).toHaveLength(2)
    vi.setSystemTime(new Date('2026-03-04T17:00:00.000Z'))
    fake.withdraw.mockResolvedValue(fail(409, 'leave_started'))
    await w.findAll('[data-test=withdraw]')[0]?.trigger('click')
    await w.get('[data-test=withdraw-yes]').trigger('click')
    await flushPromises()
    expect(w.findAll('[data-test=withdraw]')).toHaveLength(1)
  })
})
