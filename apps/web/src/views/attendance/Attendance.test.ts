import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createAppI18n } from '@/i18n'
import { createAppRouter } from '@/router'
import AttendanceView from './AttendanceView.vue'

type Reply = { data: unknown; error: { status: number; value?: unknown } | null }
const ok = (data: unknown): Reply => ({ data, error: null })
const fail = (status: number, code?: string): Reply => ({
  data: null,
  error: { status, value: code ? { code, message: code } : undefined },
})

const fake = vi.hoisted(() => ({
  get: vi.fn<(o: { query: { id: string } }) => Promise<Reply>>(),
  post: vi.fn<(b: unknown) => Promise<Reply>>(),
  patch: vi.fn<(b: unknown) => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: {
    api: {
      sessions: {
        attendance: Object.assign(() => {}, { get: fake.get, post: fake.post, patch: fake.patch }),
      },
    },
  },
}))

/** 16:30 in Jakarta on 4 March 2026: the session started at 16:00. */
const NOW = new Date('2026-03-04T09:30:00Z')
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
  coaches: [{ id: 'a1', name: 'Coach Budi' }],
  memberCount: 3,
  onLeave: [] as string[],
  ...over,
})
const person = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  memberNo: `GSA-${id}`,
  avatarUrl: null,
  covered: true,
  status: null,
  remark: '',
  ...over,
})
const SHEET = (over: Record<string, unknown> = {}, people?: unknown[]) => ({
  session: session(),
  submitted: false,
  members: people ?? [
    person('m1', 'Ayu', { avatarUrl: '/api/members/avatar?file=a.webp' }),
    person('m2', 'Bima', { covered: false }),
    person('m3', 'Zahra'),
  ],
  ...over,
})
const DONE = () =>
  SHEET({ session: session({ status: 'completed' }), submitted: true }, [
    person('m1', 'Ayu', { status: 'present', remark: 'Roll depan rapi' }),
    person('m2', 'Bima', { status: 'absent' }),
  ])

async function open(area: 'coach' | 'admin' = 'coach') {
  const router = createAppRouter(createMemoryHistory(), () => [
    area === 'coach' ? 'coach' : 'staff',
  ])
  await router.push(
    area === 'coach' ? '/coach/sessions/s1/attendance' : '/admin/schedule/s1/attendance',
  )
  const w = mount(AttendanceView, {
    props: { area },
    global: { plugins: [createPinia(), createAppI18n('en'), router] },
  })
  await flushPromises()
  return w
}
const row = (w: VueWrapper, id: string) => w.get(`[data-test=member][data-id=${id}]`)
const pressed = (w: VueWrapper, id: string) =>
  row(w, id)
    .findAll('[aria-pressed=true]')
    .map((b) => b.attributes('data-test'))
const save = (w: VueWrapper) => w.get('[data-test=save]')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  fake.get.mockResolvedValue(ok(SHEET()))
})
afterEach(() => {
  vi.resetAllMocks()
  vi.useRealTimers()
})

describe('taking attendance (SCH-6)', () => {
  test('the session and its Members, with photos and a flag where no membership covers the date', async () => {
    const w = await open()
    expect(fake.get).toHaveBeenCalledWith({ query: { id: 's1' } })
    expect(w.get('[data-test=session]').text()).toBe('Tumbling Dasar')
    expect(w.text()).toContain('Wednesday 4 March · 16:00–17:30')
    expect(w.findAll('[data-test=name]').map((n) => n.text())).toEqual(['Ayu', 'Bima', 'Zahra'])
    expect(row(w, 'm1').find('[data-test=photo]').exists()).toBe(true)
    expect(row(w, 'm2').find('[data-test=photo]').exists()).toBe(false)
    expect(row(w, 'm2').find('[data-test=uncovered]').exists()).toBe(true)
    expect(row(w, 'm1').find('[data-test=uncovered]').exists()).toBe(false)
    expect(w.get('[data-test=back]').attributes('href')).toBe('/coach/schedule')
  })

  test('submit waits until everyone is marked; the rest can be marked present at once', async () => {
    const w = await open()
    expect(w.get('[data-test=unmarked]').text()).toBe('3 still to mark')
    expect(save(w).attributes('disabled')).toBeDefined()
    await row(w, 'm2').get('[data-test=absent]').trigger('click')
    expect(pressed(w, 'm2')).toEqual(['absent'])
    expect(w.get('[data-test=unmarked]').text()).toBe('2 still to mark')
    await row(w, 'm1').get('[data-test=present]').trigger('click')
    await row(w, 'm1').get('[data-test=absent]').trigger('click')
    expect(pressed(w, 'm1')).toEqual(['absent'])
    expect(save(w).attributes('disabled')).toBeDefined()
    await w.get('[data-test=all-present]').trigger('click')
    expect([pressed(w, 'm1'), pressed(w, 'm2'), pressed(w, 'm3')]).toEqual([
      ['absent'],
      ['absent'],
      ['present'],
    ])
    expect(w.get('[data-test=unmarked]').text()).toBe('Everyone is marked')
    expect(w.find('[data-test=all-present]').exists()).toBe(false)
    expect(save(w).attributes('disabled')).toBeUndefined()
  })

  test('submitting sends every mark with trimmed remarks; the coach then sees it read-only', async () => {
    fake.post.mockResolvedValue(ok(DONE()))
    const w = await open()
    expect(row(w, 'm1').find('[data-test=remark]').exists()).toBe(false)
    await row(w, 'm1').get('[data-test=add-remark]').trigger('click')
    await row(w, 'm1').get('[data-test=remark]').setValue('  Roll depan rapi  ')
    await w.get('[data-test=all-present]').trigger('click')
    await row(w, 'm2').get('[data-test=absent]').trigger('click')
    await save(w).trigger('click')
    await flushPromises()
    expect(fake.post).toHaveBeenCalledWith({
      sessionId: 's1',
      marks: [
        { memberId: 'm1', status: 'present', remark: 'Roll depan rapi' },
        { memberId: 'm2', status: 'absent', remark: '' },
        { memberId: 'm3', status: 'present', remark: '' },
      ],
    })
    expect(w.find('[data-test=saved]').exists()).toBe(true)
    expect(w.get('[data-test=submitted]').text()).toBe(
      'Attendance was submitted. Ask staff to change it.',
    )
    expect(w.find('[data-test=present]').exists()).toBe(false)
    expect(w.find('[data-test=save]').exists()).toBe(false)
    expect(row(w, 'm1').get('[data-test=mark]').text()).toBe('Present')
    expect(row(w, 'm1').get('[data-test=remark-text]').text()).toBe('Roll depan rapi')
    expect(row(w, 'm2').find('[data-test=remark-text]').exists()).toBe(false)
  })

  test('a session nobody is in can be submitted straight away', async () => {
    fake.get.mockResolvedValue(ok(SHEET({}, [])))
    fake.post.mockResolvedValue(
      ok(SHEET({ submitted: true, session: session({ status: 'completed' }) }, [])),
    )
    const w = await open()
    expect(w.find('[data-test=no-members]').exists()).toBe(true)
    await save(w).trigger('click')
    await flushPromises()
    expect(fake.post).toHaveBeenCalledWith({ sessionId: 's1', marks: [] })
  })

  test('before the start there is nothing to submit yet', async () => {
    fake.get.mockResolvedValue(
      ok(SHEET({ session: session({ startsAt: '2026-03-04T09:30:00.001Z' }) })),
    )
    const w = await open()
    expect(w.find('[data-test=not-started]').exists()).toBe(true)
    expect(w.find('[data-test=save]').exists()).toBe(false)
  })

  test('from the very start time it can be', async () => {
    fake.get.mockResolvedValue(
      ok(SHEET({ session: session({ startsAt: '2026-03-04T09:30:00.000Z' }) })),
    )
    const w = await open()
    expect(w.find('[data-test=not-started]').exists()).toBe(false)
    expect(w.find('[data-test=save]').exists()).toBe(true)
  })

  test('a cancelled session shows no marks to set', async () => {
    fake.get.mockResolvedValue(ok(SHEET({ session: session({ status: 'cancelled' }) })))
    const w = await open('admin')
    expect(w.find('[data-test=cancelled]').exists()).toBe(true)
    expect(w.find('[data-test=present]').exists()).toBe(false)
    expect(w.find('[data-test=save]').exists()).toBe(false)
  })

  test.each([
    ['not_started', fail(409, 'not_started'), 'The session has not started yet.'],
    ['session_cancelled', fail(409, 'session_cancelled'), 'This session was cancelled.'],
    ['anything else', fail(500), 'Attendance could not be saved. Try again.'],
    [
      'an unknown code',
      fail(422, 'validation_failed'),
      'Attendance could not be saved. Try again.',
    ],
  ])('%s: says so', async (_, reply, message) => {
    fake.post.mockResolvedValue(reply)
    const w = await open()
    await w.get('[data-test=all-present]').trigger('click')
    await save(w).trigger('click')
    await flushPromises()
    expect(w.get('[data-test=error]').text()).toBe(message)
    expect(w.find('[data-test=saved]').exists()).toBe(false)
    expect(fake.get).toHaveBeenCalledTimes(1)
  })

  test('someone else submitted first: says so and shows what they recorded', async () => {
    fake.post.mockResolvedValue(fail(409, 'already_submitted'))
    const w = await open()
    fake.get.mockResolvedValue(ok(DONE()))
    await w.get('[data-test=all-present]').trigger('click')
    await save(w).trigger('click')
    await flushPromises()
    expect(w.get('[data-test=error]').text()).toContain('already submitted')
    expect(fake.get).toHaveBeenCalledTimes(2)
    expect(w.findAll('[data-test=mark]').map((m) => m.text())).toEqual(['Present', 'Absent'])
  })

  test('a sheet that cannot be loaded says so', async () => {
    fake.get.mockResolvedValue(fail(404, 'not_found'))
    const w = await open()
    expect(w.find('[data-test=load-failed]').exists()).toBe(true)
  })
})

describe('staff change submitted attendance (SCH-6)', () => {
  beforeEach(() => {
    fake.get.mockResolvedValue(ok(DONE()))
  })

  test('the saved marks and remarks are shown and can be changed; back goes to the session', async () => {
    const w = await open('admin')
    expect(w.get('[data-test=submitted]').text()).toBe(
      'Attendance was submitted. Changes are recorded.',
    )
    expect(w.get('[data-test=back]').attributes('href')).toBe('/admin/schedule/s1')
    expect(pressed(w, 'm1')).toEqual(['present'])
    expect((row(w, 'm1').get('[data-test=remark]').element as HTMLTextAreaElement).value).toBe(
      'Roll depan rapi',
    )
    expect(row(w, 'm2').find('[data-test=remark]').exists()).toBe(false)
    expect(w.find('[data-test=unmarked]').exists()).toBe(false)
    expect(save(w).text()).toBe('Save changes')
    expect(save(w).attributes('disabled')).toBeDefined()
  })

  test('only changed rows are sent: a status, then a remark', async () => {
    const after = DONE()
    fake.patch.mockResolvedValue(ok(after))
    const w = await open('admin')
    await row(w, 'm1').get('[data-test=remark]').setValue(' Roll depan rapi ')
    expect(save(w).attributes('disabled')).toBeDefined()
    await row(w, 'm2').get('[data-test=present]').trigger('click')
    await save(w).trigger('click')
    await flushPromises()
    expect(fake.patch).toHaveBeenCalledWith({
      sessionId: 's1',
      marks: [{ memberId: 'm2', status: 'present', remark: '' }],
    })
    expect(fake.post).not.toHaveBeenCalled()
    expect(w.find('[data-test=saved]').exists()).toBe(true)
    await row(w, 'm2').get('[data-test=absent]').trigger('click')
    expect(w.find('[data-test=saved]').exists()).toBe(false)
    await row(w, 'm1').get('[data-test=remark]').setValue('Hebat')
    expect(w.find('[data-test=saved]').exists()).toBe(false)
    await save(w).trigger('click')
    await flushPromises()
    expect(fake.patch).toHaveBeenLastCalledWith({
      sessionId: 's1',
      marks: [{ memberId: 'm1', status: 'present', remark: 'Hebat' }],
    })
  })

  test('a Member added since, still unmarked, is left out until marked', async () => {
    fake.get.mockResolvedValue(
      ok({ ...DONE(), members: [...DONE().members, person('m4', 'Citra')] }),
    )
    const w = await open('admin')
    expect(pressed(w, 'm4')).toEqual([])
    await row(w, 'm4').get('[data-test=add-remark]').trigger('click')
    await row(w, 'm4').get('[data-test=remark]').setValue('Baru')
    expect(save(w).attributes('disabled')).toBeDefined()
    await row(w, 'm4').get('[data-test=absent]').trigger('click')
    expect(save(w).attributes('disabled')).toBeUndefined()
  })
})
