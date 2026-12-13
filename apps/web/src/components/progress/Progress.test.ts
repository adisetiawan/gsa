import { flushPromises, mount, RouterLinkStub, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createAppI18n } from '@/i18n'
import { useBrandingStore } from '@/stores/branding'
import MembersView from '@/views/coach/MembersView.vue'
import AttendanceHistory from './AttendanceHistory.vue'
import ProgressTimeline from './ProgressTimeline.vue'
import SkillSheet from './SkillSheet.vue'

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
  sheet: vi.fn<(o: { query: { memberId: string } }) => Promise<Reply>>(),
  history: vi.fn<(o: { query: { memberId: string } }) => Promise<Reply>>(),
  members: vi.fn<(o: { query: { q?: string } }) => Promise<Reply>>(),
  level: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  skill: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  attendance: vi.fn<(o: { query: { memberId: string } }) => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: {
    api: {
      progress: Object.assign(() => {}, {
        get: fake.sheet,
        history: { get: fake.history },
        members: { get: fake.members },
        level: { post: fake.level },
        skill: { post: fake.skill },
      }),
      members: { attendance: { get: fake.attendance } },
    },
  },
}))

const L1 = { id: 'l1', name: 'Level 1' }
const L2 = { id: 'l2', name: 'Level 2' }
const FLOOR = { id: 'c1', name: 'Lantai' }
const BEAM = { id: 'c2', name: 'Balok' }
const skill = (
  id: string,
  name: string,
  category: typeof FLOOR,
  level: typeof L1 | null,
  over = {},
) => ({
  id,
  name,
  category,
  level,
  status: 'not_started',
  note: '',
  updatedAt: null,
  ...over,
})
const SHEET = () => ({
  member: { id: 'm1', name: 'Nadia Putri', memberNo: 'GSA-0001', status: 'active' },
  level: { ...L1, archived: false },
  levels: [L1, L2],
  skills: [
    skill('s1', 'Jalan di balok', BEAM, null, { status: 'achieved' }),
    skill('s2', 'Meroda', FLOOR, L2),
    skill('s3', 'Roll belakang', FLOOR, L1, { status: 'learning', note: 'Masih dibantu' }),
    skill('s4', 'Roll depan', FLOOR, L1, { status: 'achieved' }),
  ],
})

function setup() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const branding = useBrandingStore()
  branding.settings = { ...branding.settings, timezone: 'Asia/Jakarta' }
  return { plugins: [pinia, createAppI18n('en')], stubs: { RouterLink: RouterLinkStub } }
}
async function sheet(mode: 'edit' | 'read' = 'edit') {
  const w = mount(SkillSheet, {
    props: { memberId: 'm1', mode },
    global: setup(),
    attachTo: document.body,
  })
  await flushPromises()
  return w
}
const texts = (w: VueWrapper, sel: string) => w.findAll(sel).map((e) => e.text())
const skillNames = (w: VueWrapper) =>
  w.findAll('[data-test=skill]').map((e) => e.find('.font-medium').text())

beforeEach(() => {
  fake.sheet.mockImplementation(async () => ok(SHEET()))
  fake.history.mockResolvedValue(ok({ items: [] }))
  fake.attendance.mockResolvedValue(ok({ items: [] }))
})
afterEach(() => {
  vi.resetAllMocks()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('skill sheet, for coaches and staff (PRG-1, PRG-2)', () => {
  test('opens on the Member’s Level, grouped by category, and filters by Level', async () => {
    const w = await sheet()
    expect(fake.sheet).toHaveBeenCalledWith({ query: { memberId: 'm1' } })
    expect(w.emitted('loaded')?.[0]?.[0]).toMatchObject({ member: { name: 'Nadia Putri' } })
    expect(w.get('[data-test=level]').text()).toBe('Level 1')
    expect(texts(w, '[data-test=category] h3')).toEqual(['Lantai'])
    expect(skillNames(w)).toEqual(['Roll belakang', 'Roll depan'])
    expect(texts(w, '[data-test=status]')).toEqual(['Learning', 'Achieved'])
    expect(w.get('[data-test=skill-note]').text()).toBe('Masih dibantu')
    expect(w.get('[data-test=count]').text()).toBe('1 of 2 skills achieved')
    expect(w.get('[data-test=filter-l1]').attributes('aria-pressed')).toBe('true')

    await w.get('[data-test=filter-all]').trigger('click')
    expect(texts(w, '[data-test=category] h3')).toEqual(['Balok', 'Lantai'])
    expect(w.get('[data-test=count]').text()).toBe('2 of 4 skills achieved')
    await w.get('[data-test=filter-none]').trigger('click')
    expect(skillNames(w)).toEqual(['Jalan di balok'])
    await w.get('[data-test=filter-l2]').trigger('click')
    expect(skillNames(w)).toEqual(['Meroda'])
  })

  test('without a Level it shows every skill', async () => {
    fake.sheet.mockImplementation(async () => ok({ ...SHEET(), level: null }))
    const w = await sheet()
    expect(w.get('[data-test=level]').text()).toBe('No level yet')
    expect(skillNames(w)).toHaveLength(4)
  })

  test('updates a skill’s status with a note for the family', async () => {
    fake.skill.mockImplementation(async () =>
      ok({
        skill: skill('s3', 'Roll belakang', FLOOR, L1, { status: 'achieved', note: 'Mandiri!' }),
        changed: true,
      }),
    )
    const w = await sheet()
    await w.findAll('[data-test=edit-skill]')[0]?.trigger('click')
    const form = w.get('[data-test=skill-form]')
    expect((form.get('input[value=learning]').element as HTMLInputElement).checked).toBe(true)
    await form.get('input[value=achieved]').setValue(true)
    await form.get('textarea').setValue('Mandiri!')
    await form.trigger('submit')
    await flushPromises()
    expect(fake.skill).toHaveBeenCalledWith({
      memberId: 'm1',
      skillId: 's3',
      status: 'achieved',
      note: 'Mandiri!',
    })
    expect(texts(w, '[data-test=status]')).toEqual(['Achieved', 'Achieved'])
    expect(w.get('[data-test=count]').text()).toBe('2 of 2 skills achieved')
    expect(w.find('[data-test=skill-form]').exists()).toBe(false)
    expect(w.emitted('changed')).toHaveLength(1)
  })

  test('a blank note is not sent; an unchanged save does not count as a change', async () => {
    fake.skill.mockImplementation(async () => ok({ skill: SHEET().skills[2], changed: false }))
    const w = await sheet()
    await w.findAll('[data-test=edit-skill]')[0]?.trigger('click')
    await w.get('[data-test=skill-form] textarea').setValue('   ')
    await w.get('[data-test=skill-form]').trigger('submit')
    await flushPromises()
    expect(fake.skill).toHaveBeenCalledWith({ memberId: 'm1', skillId: 's3', status: 'learning' })
    expect(w.emitted('changed')).toBeUndefined()
  })

  test('changes and clears the Level, and the filter follows', async () => {
    fake.level.mockResolvedValueOnce(ok({ level: { ...L2, archived: false }, changed: true }))
    const w = await sheet()
    await w.get('[data-test=edit-level]').trigger('click')
    expect((w.get('select[name=levelId]').element as HTMLSelectElement).value).toBe('l1')
    await w.get('select[name=levelId]').setValue('l2')
    await w.get('[data-test=level-form] textarea').setValue('Naik kelas')
    await w.get('[data-test=level-form]').trigger('submit')
    await flushPromises()
    expect(fake.level).toHaveBeenCalledWith({ memberId: 'm1', levelId: 'l2', note: 'Naik kelas' })
    expect(w.get('[data-test=level]').text()).toBe('Level 2')
    expect(skillNames(w)).toEqual(['Meroda'])
    expect(w.emitted('changed')).toHaveLength(1)

    fake.level.mockResolvedValueOnce(ok({ level: null, changed: true }))
    await w.get('[data-test=edit-level]').trigger('click')
    await w.get('select[name=levelId]').setValue('')
    await w.get('[data-test=level-form]').trigger('submit')
    await flushPromises()
    expect(fake.level).toHaveBeenLastCalledWith({ memberId: 'm1', levelId: null })
    expect(w.get('[data-test=level]').text()).toBe('No level yet')
    expect(skillNames(w)).toHaveLength(4)
  })

  test('keeps an archived Level selectable for the Member who has it', async () => {
    fake.sheet.mockImplementation(async () =>
      ok({ ...SHEET(), level: { id: 'old', name: 'Lama', archived: true } }),
    )
    const w = await sheet()
    await w.get('[data-test=edit-level]').trigger('click')
    expect(w.findAll('select[name=levelId] option').map((o) => o.text())).toEqual([
      'No level yet',
      'Lama (Archived)',
      'Level 1',
      'Level 2',
    ])
  })

  test.each([
    ['skill', fail(422, 'validation_failed', [{ path: '/skillId', message: 'x' }]), 'was archived'],
    ['skill', fail(500), 'Something went wrong'],
    ['level', fail(422, 'validation_failed', [{ path: '/levelId', message: 'x' }]), 'not archived'],
  ])('a refused %s change is explained (%#)', async (what, reply, text) => {
    fake.skill.mockResolvedValue(reply)
    fake.level.mockResolvedValue(reply)
    const w = await sheet()
    if (what === 'skill') await w.findAll('[data-test=edit-skill]')[0]?.trigger('click')
    else await w.get('[data-test=edit-level]').trigger('click')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(w.get('[role=alert]').text()).toContain(text)
    expect(w.find('form').exists()).toBe(true)
    expect(w.emitted('changed')).toBeUndefined()
  })
})

describe('skill sheet, for families (PRG-3)', () => {
  test('read-only: the current Level’s skills, no filter, no buttons', async () => {
    const w = await sheet('read')
    expect(skillNames(w)).toEqual(['Roll belakang', 'Roll depan'])
    expect(w.find('[data-test=edit-level]').exists()).toBe(false)
    expect(w.find('[data-test=edit-skill]').exists()).toBe(false)
    expect(w.find('[data-test=filter-all]').exists()).toBe(false)
  })

  test('a load failure says so', async () => {
    fake.sheet.mockResolvedValue(fail(404, 'not_found'))
    const w = await sheet('read')
    expect(w.get('[role=alert]').text()).toContain('could not be loaded')
  })
})

describe('progress timeline', () => {
  const ITEMS = [
    {
      id: 'h4',
      kind: 'skill',
      at: '2026-03-05T18:00:00Z',
      by: { id: 'a', name: 'Coach Budi' },
      level: null,
      skill: { id: 's4', name: 'Roll depan' },
      status: 'achieved',
      note: 'Mandiri!',
    },
    {
      id: 'h3',
      kind: 'level',
      at: '2026-03-04T03:00:00Z',
      by: { id: 'a', name: 'Coach Budi' },
      level: null,
      skill: null,
      status: null,
      note: '',
    },
    {
      id: 'h2',
      kind: 'skill',
      at: '2026-03-03T03:00:00Z',
      by: { id: 'b', name: 'Staf Ani' },
      level: null,
      skill: { id: 's3', name: 'Roll belakang' },
      status: 'learning',
      note: '',
    },
    {
      id: 'h1',
      kind: 'level',
      at: '2026-03-02T03:00:00Z',
      by: { id: 'b', name: 'Staf Ani' },
      level: L1,
      skill: null,
      status: null,
      note: 'Naik kelas',
    },
  ]
  const timeline = async (props: Record<string, unknown> = {}) => {
    const w = mount(ProgressTimeline, { props: { memberId: 'm1', ...props }, global: setup() })
    await flushPromises()
    return w
  }

  test('every change with who made it, in club time', async () => {
    fake.history.mockResolvedValue(ok({ items: ITEMS }))
    const w = await timeline()
    expect(fake.history).toHaveBeenCalledWith({ query: { memberId: 'm1' } })
    expect(texts(w, '[data-test=what]')).toEqual([
      'Roll depan: Achieved',
      'Level cleared',
      'Roll belakang: Learning',
      'Reached Level 1',
    ])
    // 18:00 UTC on 5 March is 6 March in Jakarta.
    expect(texts(w, '[data-test=when]')[0]).toBe('6 Mar 2026 · Coach Budi')
    expect(texts(w, '[data-test=note]')).toEqual(['Mandiri!', 'Naik kelas'])
  })

  test('dates are the club’s, not the device’s', async () => {
    fake.history.mockResolvedValue(ok({ items: [{ ...ITEMS[0], at: '2026-03-05T03:00:00Z' }] }))
    const g = setup()
    useBrandingStore().settings.timezone = 'America/Los_Angeles'
    const w = mount(ProgressTimeline, { props: { memberId: 'm1' }, global: g })
    await flushPromises()
    // 03:00 UTC on 5 March is still 4 March in Los Angeles.
    expect(texts(w, '[data-test=when]')[0]).toBe('4 Mar 2026 · Coach Budi')
  })

  test('achievements only: Levels reached and skills achieved, without names', async () => {
    fake.history.mockResolvedValue(ok({ items: ITEMS }))
    const w = await timeline({ achievements: true })
    expect(texts(w, '[data-test=what]')).toEqual(['Roll depan: Achieved', 'Reached Level 1'])
    expect(texts(w, '[data-test=when]')).toEqual(['6 Mar 2026', '2 Mar 2026'])
  })

  test('reloads when told, and says when there is nothing yet', async () => {
    const w = await timeline({ achievements: true })
    expect(w.get('[data-test=no-history]').text()).toContain('No achievements yet')
    await w.setProps({ reloadKey: 1 })
    await flushPromises()
    expect(fake.history).toHaveBeenCalledTimes(2)
  })
})

describe('coach member search', () => {
  const ROWS = [
    { id: 'm2', name: 'Dedi Junior', memberNo: 'GSA-0002', status: 'pending', level: null },
    { id: 'm1', name: 'Nadia Putri', memberNo: 'GSA-0001', status: 'active', level: L1 },
  ]
  test('lists Members with their Level and searches as you type', async () => {
    vi.useFakeTimers()
    fake.members.mockResolvedValue(ok({ items: ROWS }))
    const w = mount(MembersView, { global: setup() })
    await flushPromises()
    expect(fake.members).toHaveBeenCalledWith({ query: {} })
    expect(texts(w, '[data-test=member]').map((s) => s.replace(/\s+/g, ' '))).toEqual([
      'Dedi JuniorGSA-0002 · No level yetPending',
      'Nadia PutriGSA-0001 · Level 1Active',
    ])
    expect(w.findAllComponents(RouterLinkStub)[1]?.props('to')).toEqual({
      name: 'coach.members.detail',
      params: { id: 'm1' },
    })

    fake.members.mockResolvedValue(ok({ items: [] }))
    await w.get('input[name=q]').setValue('nad')
    await w.get('input[name=q]').setValue(' nadi ')
    expect(fake.members).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(250)
    await flushPromises()
    expect(fake.members).toHaveBeenCalledTimes(2)
    expect(fake.members).toHaveBeenLastCalledWith({ query: { q: 'nadi' } })
    expect(w.find('[data-test=empty]').exists()).toBe(true)
  })

  test('an older answer arriving late is ignored', async () => {
    vi.useFakeTimers()
    let answerFirst: (r: Reply) => void = () => {}
    fake.members.mockImplementationOnce(() => new Promise((r) => (answerFirst = r)))
    fake.members.mockResolvedValueOnce(ok({ items: [ROWS[1]] }))
    const w = mount(MembersView, { global: setup() })
    await w.get('input[name=q]').setValue('nadia')
    vi.advanceTimersByTime(250)
    await flushPromises()
    answerFirst(ok({ items: ROWS }))
    await flushPromises()
    expect(w.findAll('[data-test=member]')).toHaveLength(1)
  })
})

describe('progress pages', () => {
  const page = async (
    path: string,
    roles: ('coach' | 'staff' | 'holder')[],
    component: unknown,
    props = {},
  ) => {
    const { createMemoryHistory } = await import('vue-router')
    const { createAppRouter } = await import('@/router')
    const router = createAppRouter(createMemoryHistory(), () => roles)
    await router.push(path)
    const g = setup()
    // biome-ignore lint/suspicious/noExplicitAny: one helper mounts several views
    const w = mount(component as any, { props, global: { plugins: [...g.plugins, router] } })
    await flushPromises()
    return { w, router }
  }

  test('coach: the Member’s name heads the sheet, back goes to the search, and a change reloads the history', async () => {
    const View = (await import('@/views/progress/MemberProgressView.vue')).default
    fake.skill.mockResolvedValue(ok({ skill: SHEET().skills[2], changed: true }))
    const { w } = await page('/coach/members/m1', ['coach'], View, { area: 'coach' })
    expect(fake.sheet).toHaveBeenCalledWith({ query: { memberId: 'm1' } })
    expect(w.get('h1').text()).toBe('Nadia Putri')
    expect(w.get('[data-test=member-no]').text()).toBe('GSA-0001')
    expect(w.get('[data-test=back]').attributes('href')).toBe('/coach/members')
    expect(fake.history).toHaveBeenCalledTimes(1)
    await w.findAll('[data-test=edit-skill]')[0]?.trigger('click')
    await w.get('[data-test=skill-form] input[value=achieved]').setValue(true)
    await w.get('[data-test=skill-form]').trigger('submit')
    await flushPromises()
    expect(fake.history).toHaveBeenCalledTimes(2)
  })

  test('staff: back goes to the member page', async () => {
    const View = (await import('@/views/progress/MemberProgressView.vue')).default
    const { w } = await page('/admin/members/m1/progress', ['staff'], View, { area: 'admin' })
    expect(w.get('[data-test=back]').attributes('href')).toBe('/admin/members/m1')
  })

  test('holder: read-only sheet and achievements, back to their Member', async () => {
    const View = (await import('@/views/holder/ProgressView.vue')).default
    fake.history.mockResolvedValue(
      ok({
        items: [
          {
            id: 'h2',
            kind: 'skill',
            at: '2026-03-04T03:00:00Z',
            by: { id: 'a', name: 'Coach Budi' },
            level: null,
            skill: { id: 's3', name: 'Roll belakang' },
            status: 'learning',
            note: '',
          },
          {
            id: 'h1',
            kind: 'skill',
            at: '2026-03-03T03:00:00Z',
            by: { id: 'a', name: 'Coach Budi' },
            level: null,
            skill: { id: 's4', name: 'Roll depan' },
            status: 'achieved',
            note: 'Hebat',
          },
        ],
      }),
    )
    const { w } = await page('/members/m1/progress', ['holder'], View)
    expect(w.get('[data-test=back]').attributes('href')).toBe('/members/m1')
    expect(w.get('[data-test=back]').text()).toContain('Nadia Putri')
    expect(w.find('[data-test=edit-skill]').exists()).toBe(false)
    expect(texts(w, '[data-test=what]')).toEqual(['Roll depan: Achieved'])
    expect(w.text()).not.toContain('Coach Budi')
    expect(fake.attendance).toHaveBeenCalledWith({ query: { memberId: 'm1' } })
    expect(w.find('[data-test=attendance-empty]').exists()).toBe(true)
  })

  test('coach and staff see the attendance history too', async () => {
    const View = (await import('@/views/progress/MemberProgressView.vue')).default
    await page('/coach/members/m1', ['coach'], View, { area: 'coach' })
    expect(fake.attendance).toHaveBeenCalledWith({ query: { memberId: 'm1' } })
  })
})

describe('attendance history (PRG-3)', () => {
  const entry = (i: number, over: Record<string, unknown> = {}) => ({
    sessionId: `s${i}`,
    class: { id: 'k1', name: 'Tumbling Dasar' },
    date: '2026-03-04',
    startTime: '16:00',
    endTime: '17:30',
    status: 'present',
    remark: '',
    ...over,
  })
  const history = async () => {
    const w = mount(AttendanceHistory, { props: { memberId: 'm1' }, global: setup() })
    await flushPromises()
    return w
  }

  test('newest first as given, with status and the remark for the family', async () => {
    fake.attendance.mockResolvedValue(
      ok({
        items: [
          entry(1, { remark: 'Roll depan\nsudah rapi' }),
          entry(2, { date: '2026-03-02', status: 'absent' }),
        ],
      }),
    )
    const w = await history()
    const rows = w.findAll('[data-test=attendance]')
    expect(rows.map((r) => r.get('span').text())).toEqual([
      'Wed 4 Mar · 16:00',
      'Mon 2 Mar · 16:00',
    ])
    expect(texts(w, '[data-test=attendance-status]')).toEqual(['Present', 'Absent'])
    expect(rows.map((r) => r.get('.font-medium').text())).toEqual([
      'Tumbling Dasar',
      'Tumbling Dasar',
    ])
    expect(rows[0]?.get('[data-test=attendance-remark]').text()).toBe('Roll depan\nsudah rapi')
    expect(rows[1]?.find('[data-test=attendance-remark]').exists()).toBe(false)
    expect(w.find('[data-test=attendance-more]').exists()).toBe(false)
  })

  test('ten at a time', async () => {
    fake.attendance.mockResolvedValue(ok({ items: Array.from({ length: 21 }, (_, i) => entry(i)) }))
    const w = await history()
    expect(w.findAll('[data-test=attendance]')).toHaveLength(10)
    await w.get('[data-test=attendance-more]').trigger('click')
    expect(w.findAll('[data-test=attendance]')).toHaveLength(20)
    await w.get('[data-test=attendance-more]').trigger('click')
    expect(w.findAll('[data-test=attendance]')).toHaveLength(21)
    expect(w.find('[data-test=attendance-more]').exists()).toBe(false)
  })

  test('exactly ten: no more to show', async () => {
    fake.attendance.mockResolvedValue(ok({ items: Array.from({ length: 10 }, (_, i) => entry(i)) }))
    expect((await history()).find('[data-test=attendance-more]').exists()).toBe(false)
  })

  test('a failure says so', async () => {
    fake.attendance.mockResolvedValue({ data: null, error: { status: 500 } })
    expect((await history()).get('[role=alert]').text()).toContain('could not be loaded')
  })
})
