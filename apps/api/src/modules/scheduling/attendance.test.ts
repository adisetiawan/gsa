import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { buildApp } from '../../app'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import type { EventMap } from '../../platform/events'
import { createTestDb, TEST_ARGON2 } from '../../platform/test-utils'
import { SESSION_COOKIE } from '../identity/routes'

// biome-ignore lint/suspicious/noExplicitAny: test helper over many response shapes
type Json = any

let h: DbHandle
beforeEach(() => {
  h = createTestDb()
})
afterEach(() => h.close())

/** Wednesday 4 March 2026, 10:00 in Jakarta (UTC+7). */
const NOW = '2026-03-04T03:00:00Z'

async function setup() {
  const clock = new FakeClock(NOW)
  const built = buildApp({ db: h.db, clock, argon2: TEST_ARGON2 })
  built.settings.update({ timezone: 'Asia/Jakarta' })
  const make = (phone: string, name: string, roles: ('owner' | 'staff' | 'coach' | 'holder')[]) =>
    built.identity.createAccount({ phone, name, roles, pin: '1234' })
  const staff = await make('+6281200000002', 'Staf Ani', ['staff'])
  const budi = await make('+6281200000003', 'Coach Budi', ['coach'])
  const citra = await make('+6281200000004', 'Coach Citra', ['coach'])
  const sari = await make('+6281200000005', 'Ibu Sari', ['holder'])
  const tono = await make('+6281200000006', 'Pak Tono', ['holder'])
  const tumbling = built.catalog.createClass({
    name: 'Tumbling Dasar',
    classTypeId: 'group',
    durationMinutes: 60,
    capacity: 10,
    coachIds: [budi.id],
  })
  const monthly = built.membershipTypes.create({
    name: 'Bulanan',
    kind: 'period',
    priceMinor: 450_000,
    classTypeIds: ['group'],
  })
  const call = async (method: string, path: string, body?: unknown, who = staff.id) => {
    const headers = new Headers({ cookie: `${SESSION_COOKIE}=${built.identity.signIn(who)}` })
    if (body !== undefined) headers.set('content-type', 'application/json')
    const res = await built.app.handle(
      new Request(`http://club.test/api${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    )
    const json: Json = await res.json().catch(() => null)
    return { status: res.status, body: json }
  }
  const member = (name: string, holder = sari.id) => {
    const m = built.members.add(holder, {
      name,
      dateOfBirth: '2017-05-06',
      gender: 'female',
      isKid: true,
      emergencyName: 'Sari',
      emergencyPhone: '081200000005',
    })
    built.memberships.assign(staff.id, {
      memberId: m.id,
      membershipTypeId: monthly.id,
      startDate: '2026-03-01',
    })
    return m
  }
  /** A session that started at 09:00 today, with Ayu and Zahra in it. */
  const started = (over: Record<string, unknown> = {}) => {
    const s = built.scheduling.create({
      classId: tumbling.id,
      date: '2026-03-04',
      startTime: '09:00',
      ...over,
    })
    return s
  }
  const ayu = member('Ayu')
  const zahra = member('Zahra')
  const fill = (sessionId: string, ...ids: string[]) => {
    for (const id of ids) built.assignment.assign(staff.id, sessionId, id)
  }
  const sheet = (id: string, who?: string) =>
    call('GET', `/sessions/attendance?id=${id}`, undefined, who)
  const submit = (sessionId: string, marks: unknown[], who?: string) =>
    call('POST', '/sessions/attendance', { sessionId, marks }, who)
  const change = (sessionId: string, marks: unknown[], who?: string) =>
    call('PATCH', '/sessions/attendance', { sessionId, marks }, who)
  const seen: { event: string; payload: unknown }[] = []
  for (const event of ['session.completed', 'attendance.changed'] as const)
    built.events.on(event, (payload: EventMap[typeof event]) => void seen.push({ event, payload }))
  return {
    ...built,
    clock,
    call,
    member,
    started,
    fill,
    sheet,
    submit,
    change,
    seen,
    staff,
    budi,
    citra,
    sari,
    tono,
    tumbling,
    ayu,
    zahra,
  }
}

const both = (ayu: string, zahra: string) => [
  { memberId: zahra, status: 'absent', remark: '  Sakit  ' },
  { memberId: ayu, status: 'present', remark: 'Roll depan sudah rapi' },
]

describe('the sheet (SCH-6)', () => {
  test('the session’s Members by name, unmarked until submitted', async () => {
    const { started, fill, sheet, ayu, zahra, budi } = await setup()
    const s = started()
    fill(s.id, zahra.id, ayu.id)
    const res = await sheet(s.id, budi.id)
    expect(res.status).toBe(200)
    expect(res.body.submitted).toBe(false)
    expect(res.body.session).toMatchObject({ id: s.id, status: 'scheduled', memberCount: 2 })
    expect(res.body.members).toEqual([
      {
        id: ayu.id,
        name: 'Ayu',
        memberNo: ayu.memberNo,
        avatarUrl: null,
        covered: true,
        status: null,
        remark: '',
      },
      {
        id: zahra.id,
        name: 'Zahra',
        memberNo: zahra.memberNo,
        avatarUrl: null,
        covered: true,
        status: null,
        remark: '',
      },
    ])
  })

  test('a coach opens only the sessions they coach; staff any; holders none', async () => {
    const { started, sheet, citra, sari, staff } = await setup()
    const s = started()
    expect((await sheet(s.id, citra.id)).status).toBe(404)
    expect((await sheet(s.id, staff.id)).status).toBe(200)
    expect((await sheet(s.id, sari.id)).status).toBe(403)
    expect((await sheet('nope')).status).toBe(404)
  })
})

describe('submitting (SCH-6)', () => {
  test('the assigned coach marks everyone: completed, remarks trimmed, event emitted, audited', async () => {
    const { started, fill, submit, sheet, seen, audit, ayu, zahra, budi } = await setup()
    const s = started()
    fill(s.id, ayu.id, zahra.id)
    const res = await submit(s.id, both(ayu.id, zahra.id), budi.id)
    expect(res.status).toBe(200)
    expect(res.body.submitted).toBe(true)
    expect(res.body.session.status).toBe('completed')
    expect(res.body.members.map((m: Json) => [m.name, m.status, m.remark])).toEqual([
      ['Ayu', 'present', 'Roll depan sudah rapi'],
      ['Zahra', 'absent', 'Sakit'],
    ])
    expect((await sheet(s.id, budi.id)).body.submitted).toBe(true)
    expect(seen).toEqual([{ event: 'session.completed', payload: { sessionId: s.id } }])
    expect(audit.recent()[0]).toMatchObject({
      action: 'attendance.submit',
      entityType: 'session',
      entityId: s.id,
      summary: { after: { status: 'completed', present: 1, absent: 1 } },
    })
    const row = h.sqlite
      .query('select marked_by, marked_at from attendance where member_id = ?')
      .get(ayu.id)
    expect(row).toEqual({ marked_by: budi.id, marked_at: NOW.replace('Z', '.000Z') })
  })

  test('a session with nobody in it is completed with no marks', async () => {
    const { started, submit, seen } = await setup()
    const s = started()
    const res = await submit(s.id, [])
    expect(res.status).toBe(200)
    expect(res.body.session.status).toBe('completed')
    expect(seen).toHaveLength(1)
  })

  test('from the start time, not before', async () => {
    const { started, fill, submit, ayu, audit } = await setup()
    const at = started({ startTime: '10:00' }) // starts now
    const later = started({ startTime: '10:01', endTime: '11:00' })
    fill(at.id, ayu.id)
    expect((await submit(at.id, [{ memberId: ayu.id, status: 'present' }])).status).toBe(200)
    expect(audit.recent()[0]?.summary).toMatchObject({ after: { present: 1, absent: 0 } })
    const res = await submit(later.id, [])
    expect([res.status, res.body.code]).toEqual([409, 'not_started'])
  })

  test('another coach, a holder: no', async () => {
    const { started, fill, submit, ayu, citra, sari } = await setup()
    const s = started()
    fill(s.id, ayu.id)
    const marks = [{ memberId: ayu.id, status: 'present' }]
    expect((await submit(s.id, marks, citra.id)).status).toBe(404)
    expect((await submit(s.id, marks, sari.id)).status).toBe(403)
  })

  test.each([
    ['someone left out', (a: string, _z: string) => [{ memberId: a, status: 'present' }], '/marks'],
    [
      'someone not in it',
      (a: string, z: string) => [...both(a, z), { memberId: 'nope', status: 'present' }],
      '/marks/2/memberId',
    ],
    [
      'someone twice',
      (a: string, z: string) => [...both(a, z), { memberId: a, status: 'absent' }],
      '/marks/2/memberId',
    ],
    [
      'a remark too long',
      (a: string, z: string) => [
        { memberId: a, status: 'present', remark: 'x'.repeat(501) },
        both(a, z)[0],
      ],
      '/marks/0/remark',
    ],
  ])('%s is refused, and nothing changes', async (_, marks, path) => {
    const { started, fill, submit, seen, ayu, zahra, scheduling } = await setup()
    const s = started()
    fill(s.id, ayu.id, zahra.id)
    const res = await submit(s.id, marks(ayu.id, zahra.id))
    expect(res.status).toBe(422)
    expect(res.body.details[0].path).toBe(path)
    expect(scheduling.get(s.id).status).toBe('scheduled')
    expect(seen).toEqual([])
  })

  test('a 500-character remark, padded, is fine', async () => {
    const { started, fill, submit, ayu } = await setup()
    const s = started()
    fill(s.id, ayu.id)
    const res = await submit(s.id, [
      { memberId: ayu.id, status: 'present', remark: ` ${'x'.repeat(500)} ` },
    ])
    expect(res.status).toBe(200)
    expect(res.body.members[0].remark).toHaveLength(500)
  })

  test('once only; never for a cancelled session', async () => {
    const { started, submit } = await setup()
    const s = started()
    await submit(s.id, [])
    const again = await submit(s.id, [])
    expect([again.status, again.body.code]).toEqual([409, 'already_submitted'])
    const gone = started({ startTime: '08:00', endTime: '08:30' })
    h.sqlite.run(`update class_sessions set status = 'cancelled' where id = '${gone.id}'`)
    const cancelled = await submit(gone.id, [])
    expect([cancelled.status, cancelled.body.code]).toEqual([409, 'session_cancelled'])
  })

  test('a failing completion handler rolls the whole submission back', async () => {
    const { started, fill, submit, events, scheduling, ayu } = await setup()
    const s = started()
    fill(s.id, ayu.id)
    events.on(
      'session.completed',
      () => {
        throw new Error('billing failed')
      },
      { phase: 'inTransaction' },
    )
    expect((await submit(s.id, [{ memberId: ayu.id, status: 'present' }])).status).toBe(500)
    expect(scheduling.get(s.id).status).toBe('scheduled')
    expect(h.sqlite.query('select count(*) as n from attendance').get()).toEqual({ n: 0 })
  })
})

describe('staff edits (SCH-6)', () => {
  async function submitted() {
    const ctx = await setup()
    const s = ctx.started()
    ctx.fill(s.id, ctx.ayu.id, ctx.zahra.id)
    await ctx.submit(s.id, both(ctx.ayu.id, ctx.zahra.id))
    ctx.seen.length = 0
    return { ...ctx, s }
  }

  test('a status change: audited, attendance.changed carries it', async () => {
    const { s, change, seen, audit, zahra } = await submitted()
    const res = await change(s.id, [
      { memberId: zahra.id, status: 'present', remark: 'Datang terlambat' },
    ])
    expect(res.status).toBe(200)
    expect(res.body.members.map((m: Json) => [m.name, m.status, m.remark])).toEqual([
      ['Ayu', 'present', 'Roll depan sudah rapi'],
      ['Zahra', 'present', 'Datang terlambat'],
    ])
    expect(seen).toEqual([
      {
        event: 'attendance.changed',
        payload: {
          sessionId: s.id,
          changes: [{ memberId: zahra.id, before: 'absent', after: 'present' }],
        },
      },
    ])
    expect(audit.recent()[0]).toMatchObject({
      action: 'attendance.update',
      entityId: s.id,
      summary: {
        before: { [zahra.id]: { status: 'absent', remark: 'Sakit' } },
        after: { [zahra.id]: { status: 'present', remark: 'Datang terlambat' } },
      },
    })
  })

  test('a remark alone is recorded, audited and announced, the status unchanged', async () => {
    const { s, change, seen, audit, ayu } = await submitted()
    await change(s.id, [{ memberId: ayu.id, status: 'present', remark: 'Hebat' }])
    expect(seen).toEqual([
      {
        event: 'attendance.changed',
        payload: {
          sessionId: s.id,
          changes: [{ memberId: ayu.id, before: 'present', after: 'present' }],
        },
      },
    ])
    expect(audit.recent()[0]?.summary).toMatchObject({ after: { [ayu.id]: { remark: 'Hebat' } } })
  })

  test('a status change alone, with the same remark', async () => {
    const { s, change, seen, ayu } = await submitted()
    await change(s.id, [{ memberId: ayu.id, status: 'absent', remark: 'Roll depan sudah rapi' }])
    expect(seen[0]?.payload).toEqual({
      sessionId: s.id,
      changes: [{ memberId: ayu.id, before: 'present', after: 'absent' }],
    })
  })

  test('the same marks again change nothing', async () => {
    const { s, change, seen, audit, ayu } = await submitted()
    await change(s.id, [{ memberId: ayu.id, status: 'present', remark: ' Roll depan sudah rapi ' }])
    expect(seen).toEqual([])
    expect(audit.recent()[0]?.summary).not.toHaveProperty('after')
  })

  test('a Member added after submission can be marked', async () => {
    const { s, change, seen, member, fill, sheet } = await submitted()
    const late = member('Bima')
    fill(s.id, late.id)
    expect((await sheet(s.id)).body.members.find((m: Json) => m.id === late.id).status).toBeNull()
    await change(s.id, [{ memberId: late.id, status: 'present' }])
    expect(seen[0]?.payload).toEqual({
      sessionId: s.id,
      changes: [{ memberId: late.id, before: null, after: 'present' }],
    })
  })

  test('only staff, and only after submission', async () => {
    const { s, change, budi, started, ayu } = await submitted()
    expect((await change(s.id, [{ memberId: ayu.id, status: 'absent' }], budi.id)).status).toBe(403)
    const open = started({ startTime: '08:00', endTime: '08:30' })
    const res = await change(open.id, [])
    expect([res.status, res.body.code]).toEqual([409, 'not_submitted'])
  })

  test('a submitted session cannot be deleted (SCH-2)', async () => {
    const { s, call } = await submitted()
    const res = await call('POST', '/admin/sessions/delete', { id: s.id })
    expect([res.status, res.body.code]).toEqual([409, 'not_deletable'])
  })

  test('a marked Member cannot be taken out of the session; an unmarked one can', async () => {
    const { s, call, member, fill, ayu } = await submitted()
    const res = await call('POST', '/admin/sessions/members/remove', {
      sessionId: s.id,
      memberId: ayu.id,
    })
    expect([res.status, res.body.code]).toEqual([409, 'has_attendance'])
    const late = member('Bima')
    fill(s.id, late.id)
    expect(
      (await call('POST', '/admin/sessions/members/remove', { sessionId: s.id, memberId: late.id }))
        .status,
    ).toBe(200)
  })
})

describe('history (PRG-3)', () => {
  test('a Member’s attendance, newest first, with remarks; holders only their own', async () => {
    const { started, fill, submit, call, ayu, zahra, sari, tono, budi } = await setup()
    const early = started({ startTime: '07:00', endTime: '08:00' })
    const late = started()
    const before = started({ date: '2026-03-02', startTime: '16:00', endTime: '17:00' })
    for (const s of [early, late, before]) fill(s.id, ayu.id, zahra.id)
    await submit(late.id, both(ayu.id, zahra.id))
    await submit(before.id, [
      { memberId: ayu.id, status: 'absent' },
      { memberId: zahra.id, status: 'present' },
    ])
    await submit(early.id, both(ayu.id, zahra.id))
    const res = await call('GET', `/members/attendance?memberId=${zahra.id}`, undefined, sari.id)
    expect(res.status).toBe(200)
    expect(res.body.items).toEqual([
      {
        sessionId: late.id,
        class: { id: expect.any(String), name: 'Tumbling Dasar' },
        date: '2026-03-04',
        startTime: '09:00',
        endTime: '10:00',
        status: 'absent',
        remark: 'Sakit',
      },
      expect.objectContaining({ sessionId: early.id, startTime: '07:00' }),
      expect.objectContaining({
        sessionId: before.id,
        date: '2026-03-02',
        status: 'present',
        remark: '',
      }),
    ])
    expect(
      (await call('GET', `/members/attendance?memberId=${zahra.id}`, undefined, tono.id)).status,
    ).toBe(404)
    expect(
      (await call('GET', `/members/attendance?memberId=${zahra.id}`, undefined, budi.id)).status,
    ).toBe(200)
    expect((await call('GET', `/members/attendance?memberId=${ayu.id}`)).body.items).toHaveLength(3)
  })

  test('at most 100 entries', async () => {
    const { attendance: svc, started, fill, submit, ayu } = await setup()
    const s = started()
    fill(s.id, ayu.id)
    await submit(s.id, [{ memberId: ayu.id, status: 'present' }])
    expect(svc.history(ayu.id, 0)).toEqual([])
    expect(svc.history(ayu.id)).toHaveLength(1)
  })
})

describe('the coach’s list keeps sessions waiting for attendance', () => {
  test('ended but unsubmitted ones from the last 14 days; not submitted or older ones', async () => {
    const { started, submit, call, budi } = await setup()
    const waiting = started({ date: '2026-02-18', startTime: '10:00' }) // 14 days ago to the minute
    started({ date: '2026-02-18', startTime: '09:59', endTime: '10:30' }) // a minute too old
    const done = started({ date: '2026-03-03', startTime: '09:00' })
    await submit(done.id, [])
    const gone = started({ date: '2026-03-03', startTime: '11:00' })
    h.sqlite.run(`update class_sessions set status = 'cancelled' where id = '${gone.id}'`)
    const today = started() // started, not ended
    const res = await call('GET', '/coach/sessions', undefined, budi.id)
    expect(res.body.items.map((s: Json) => s.id)).toEqual([waiting.id, today.id])
  })
})

describe('MCP', () => {
  test('the sheet, submission and edits are tools; history too', async () => {
    const { operations } = await setup()
    const names = operations.tools().map((t) => t.name)
    for (const n of [
      'attendance_get',
      'attendance_submit',
      'attendance_update',
      'attendance_history',
    ])
      expect(names).toContain(n)
  })
})
