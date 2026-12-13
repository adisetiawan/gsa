import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createAppI18n } from '@/i18n'
import { createAppRouter } from '@/router'
import CoachSchedule from './coach/ScheduleView.vue'
import HolderSchedule from './holder/ScheduleView.vue'

type Reply = { data: unknown; error: { status: number } | null }
const ok = (data: unknown): Reply => ({ data, error: null })

const fake = vi.hoisted(() => ({
  mine: vi.fn<() => Promise<Reply>>(),
  upcoming: vi.fn<() => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: {
    api: {
      coach: { sessions: Object.assign(() => {}, { get: fake.mine }) },
      sessions: { upcoming: Object.assign(() => {}, { get: fake.upcoming }) },
    },
  },
}))

const BUDI = { id: 'a1', name: 'Coach Budi' }
const coachSession = (over: Record<string, unknown> = {}) => ({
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
  members: [
    { id: 'm1', name: 'Ayu', memberNo: 'GSA-0001', avatarUrl: '/api/members/avatar?file=a.webp' },
    { id: 'm2', name: 'Zahra', memberNo: 'GSA-0002', avatarUrl: null },
  ],
  ...over,
})

async function open(component: unknown, roles: string[]) {
  const router = createAppRouter(createMemoryHistory(), () => roles as never)
  await router.push(roles.includes('coach') ? '/coach/schedule' : '/schedule')
  // biome-ignore lint/suspicious/noExplicitAny: one helper mounts both views
  const wrapper = mount(component as any, {
    global: { plugins: [createPinia(), createAppI18n('en'), router] },
  })
  await flushPromises()
  return wrapper
}

afterEach(() => vi.resetAllMocks())

describe('coach schedule (SCH-5)', () => {
  test('sessions grouped by club-local day, each Member linking to their skill sheet', async () => {
    fake.mine.mockResolvedValue(
      ok({
        items: [
          coachSession(),
          coachSession({
            id: 's2',
            startTime: '18:00',
            endTime: '19:00',
            members: [],
            memberCount: 0,
            coaches: [BUDI, { id: 'a2', name: 'Coach Citra' }],
          }),
          coachSession({ id: 's3', date: '2026-03-06', status: 'cancelled' }),
        ],
      }),
    )
    const w = await open(CoachSchedule, ['coach'])
    const days = w.findAll('[data-test=day]')
    expect(days.map((d) => d.attributes('data-date'))).toEqual(['2026-03-04', '2026-03-06'])
    expect(days[0]?.get('h2').text()).toBe('Wednesday 4 March')
    const [first, second] = days[0]?.findAll('[data-test=session]') ?? []
    expect(first?.get('[data-test=time]').text()).toBe('16:00–17:30')
    expect(first?.get('[data-test=filled]').text()).toBe('2/10 members')
    expect(first?.find('[data-test=coaches]').exists()).toBe(false)
    const links = first?.findAll('[data-test=member]') ?? []
    expect(links.map((l) => [l.text(), l.attributes('href')])).toEqual([
      ['Ayu', '/coach/members/m1'],
      ['Zahra', '/coach/members/m2'],
    ])
    expect(links[0]?.get('[data-test=photo]').attributes('src')).toBe(
      '/api/members/avatar?file=a.webp',
    )
    expect(links[0]?.get('[data-test=photo]').attributes('alt')).toBe('')
    expect(links[1]?.find('[data-test=photo]').exists()).toBe(false)
    expect(second?.get('[data-test=coaches]').text()).toBe('Coach Budi, Coach Citra')
    expect(second?.find('[data-test=no-members]').exists()).toBe(true)
    const cancelled = days[1]?.get('[data-test=session]')
    expect(cancelled?.get('[data-test=status]').text()).toBe('Cancelled')
    expect(cancelled?.find('[data-test=filled]').exists()).toBe(false)
    expect(cancelled?.classes()).toContain('opacity-60')
    expect(first?.classes()).not.toContain('opacity-60')
  })

  test('days are the club’s dates wherever the browser is (here, west of UTC)', async () => {
    const tz = process.env.TZ
    process.env.TZ = 'America/New_York'
    try {
      fake.mine.mockResolvedValue(ok({ items: [coachSession()] }))
      const w = await open(CoachSchedule, ['coach'])
      expect(w.get('h2').text()).toBe('Wednesday 4 March')
    } finally {
      process.env.TZ = tz
    }
  })

  test('nothing coming up, or a failure, says so', async () => {
    fake.mine.mockResolvedValue(ok({ items: [] }))
    expect((await open(CoachSchedule, ['coach'])).find('[data-test=empty]').exists()).toBe(true)
    fake.mine.mockResolvedValue({ data: null, error: { status: 500 } })
    expect((await open(CoachSchedule, ['coach'])).get('[role=alert]').text()).toContain(
      'could not be loaded',
    )
  })
})

describe('coach schedule: attendance (SCH-6)', () => {
  afterEach(() => vi.useRealTimers())
  test('a started session waits for attendance, a completed one shows it; nothing for later or cancelled ones', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-03-04T09:00:00.000Z'))
    fake.mine.mockResolvedValue(
      ok({
        items: [
          coachSession({
            id: 'done',
            date: '2026-03-03',
            startsAt: '2026-03-03T09:00:00.000Z',
            status: 'completed',
          }),
          coachSession(),
          coachSession({ id: 'later', startTime: '16:01', startsAt: '2026-03-04T09:00:00.001Z' }),
          coachSession({
            id: 'off',
            date: '2026-03-03',
            startTime: '10:00',
            startsAt: '2026-03-03T03:00:00.000Z',
            status: 'cancelled',
          }),
        ],
      }),
    )
    const w = await open(CoachSchedule, ['coach'])
    const links = w.findAll('[data-test=session]').map((s) => {
      const a = s.find('[data-test^=attendance-]')
      return a.exists() ? [a.attributes('data-test'), a.text(), a.attributes('href')] : null
    })
    // Only these two of the four sessions have a link.
    expect(links.filter(Boolean)).toEqual([
      ['attendance-view', 'Attendance', '/coach/sessions/done/attendance'],
      ['attendance-take', 'Take attendance', '/coach/sessions/s1/attendance'],
    ])
    expect(links).toHaveLength(4)
  })
})

describe('holder schedule (SCH-5)', () => {
  const upcoming = (over: Record<string, unknown> = {}) => ({
    id: 's1',
    class: { id: 'k1', name: 'Tumbling Dasar', classType: { id: 'group', name: 'Group' } },
    date: '2026-03-05',
    startTime: '16:00',
    endTime: '17:30',
    status: 'scheduled',
    coaches: [BUDI],
    members: [
      { id: 'm1', name: 'Ayu' },
      { id: 'm2', name: 'Zahra' },
    ],
    ...over,
  })

  test('their Members’ sessions by day, with coaches and which Members', async () => {
    fake.upcoming.mockResolvedValue(
      ok({
        items: [
          upcoming(),
          upcoming({
            id: 's2',
            date: '2026-03-07',
            status: 'cancelled',
            members: [{ id: 'm1', name: 'Ayu' }],
          }),
        ],
      }),
    )
    const w = await open(HolderSchedule, ['holder'])
    const days = w.findAll('[data-test=day]')
    expect(days.map((d) => d.get('h2').text())).toEqual(['Thursday 5 March', 'Saturday 7 March'])
    const first = days[0]?.get('[data-test=session]')
    expect(first?.get('[data-test=time]').text()).toBe('16:00–17:30')
    expect(first?.text()).toContain('Tumbling Dasar')
    expect(first?.get('[data-test=coaches]').text()).toBe('Coach Budi')
    expect(first?.get('[data-test=members]').text()).toBe('Ayu, Zahra')
    expect(first?.find('[data-test=status]').exists()).toBe(false)
    expect(days[1]?.get('[data-test=status]').text()).toBe('Cancelled')
    expect(days[1]?.get('[data-test=session]').classes()).toContain('opacity-60')
  })

  test('nothing coming up, or a failure, says so', async () => {
    fake.upcoming.mockResolvedValue(ok({ items: [] }))
    expect((await open(HolderSchedule, ['holder'])).find('[data-test=empty]').exists()).toBe(true)
    fake.upcoming.mockResolvedValue({ data: null, error: { status: 500 } })
    expect((await open(HolderSchedule, ['holder'])).get('[role=alert]').text()).toContain(
      'could not be loaded',
    )
  })
})
