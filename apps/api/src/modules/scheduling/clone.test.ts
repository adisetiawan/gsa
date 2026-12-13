import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { buildApp } from '../../app'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { createTestDb, TEST_ARGON2 } from '../../platform/test-utils'
import { SESSION_COOKIE } from '../identity/routes'
import { createCloneService } from './clone'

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
  const tumbling = built.catalog.createClass({
    name: 'Tumbling Dasar',
    classTypeId: 'group',
    durationMinutes: 90,
    capacity: 10,
    coachIds: [budi.id],
  })
  const balok = built.catalog.createClass({
    name: 'Balok',
    classTypeId: 'group',
    durationMinutes: 60,
    capacity: 10,
    coachIds: [citra.id],
  })
  const monthly = built.membershipTypes.create({
    name: 'Bulanan',
    kind: 'period',
    priceMinor: 450_000,
    classTypeIds: ['group'],
  })
  const call = async (
    method: string,
    path: string,
    body?: unknown,
    token = built.identity.signIn(staff.id),
  ) => {
    const headers = new Headers({ cookie: `${SESSION_COOKIE}=${token}` })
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
  const member = (name: string) => {
    const m = built.members.add(sari.id, {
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
  const session = (over: Record<string, unknown> = {}) =>
    built.scheduling.create({
      classId: tumbling.id,
      date: '2026-03-04',
      startTime: '16:00',
      ...over,
    })
  const join = (sessionId: string, memberId: string) =>
    built.assignment.assign(staff.id, sessionId, memberId)
  const preview = (body: Record<string, unknown>) =>
    call('POST', '/admin/sessions/clone/preview', body)
  const clone = (body: Record<string, unknown>) => call('POST', '/admin/sessions/clone', body)
  const count = () =>
    (h.sqlite.query('select count(*) as n from class_sessions').get() as { n: number }).n
  return {
    ...built,
    clock,
    call,
    member,
    session,
    join,
    preview,
    clone,
    count,
    staff,
    budi,
    citra,
    tumbling,
    balok,
  }
}

describe('preview (SCH-3)', () => {
  test('each session to each date, in start order, with its coaches and Members; nothing created', async () => {
    const { session, member, join, preview, count, balok, budi, citra } = await setup()
    const mon = session({ date: '2026-03-02' })
    const tue = session({ classId: balok.id, date: '2026-03-03', startTime: '09:00' })
    const zahra = member('Zahra')
    const ayu = member('Ayu')
    join(mon.id, zahra.id)
    join(mon.id, ayu.id)
    const before = count()
    const res = await preview({
      sessionIds: [mon.id, tue.id],
      dates: ['2026-03-12', '2026-03-10', '2026-03-10'],
    })
    expect(res.status).toBe(200)
    expect(
      res.body.copies.map((c: Json) => [c.sourceId, c.date, c.startTime, c.endTime, c.startsAt]),
    ).toEqual([
      [tue.id, '2026-03-10', '09:00', '10:00', '2026-03-10T02:00:00.000Z'],
      [mon.id, '2026-03-10', '16:00', '17:30', '2026-03-10T09:00:00.000Z'],
      [tue.id, '2026-03-12', '09:00', '10:00', '2026-03-12T02:00:00.000Z'],
      [mon.id, '2026-03-12', '16:00', '17:30', '2026-03-12T09:00:00.000Z'],
    ])
    expect(res.body.copies[1]).toMatchObject({
      class: { name: 'Tumbling Dasar' },
      capacity: 10,
      endsAt: '2026-03-10T10:30:00.000Z',
      coaches: [{ id: budi.id, name: 'Coach Budi' }],
      members: [
        { id: ayu.id, name: 'Ayu' },
        { id: zahra.id, name: 'Zahra' },
      ],
      conflicts: [],
    })
    expect(res.body.copies[0].coaches).toEqual([{ id: citra.id, name: 'Coach Citra' }])
    expect(count()).toBe(before)
  })

  test('same-time copies of different classes are ordered by class name', async () => {
    const { session, preview, balok } = await setup()
    const t = session({ date: '2026-03-02' })
    const b = session({ classId: balok.id, date: '2026-03-03' })
    const res = await preview({ sessionIds: [t.id, b.id], dates: ['2026-03-10'] })
    expect(res.body.copies.map((c: Json) => c.class.name)).toEqual(['Balok', 'Tumbling Dasar'])
  })

  test('weekly: the same weekday every week after the session, up to the end date', async () => {
    const { session, preview } = await setup()
    const wed = session()
    const dates = async (until: string) =>
      (await preview({ sessionIds: [wed.id], until })).body.copies.map((c: Json) => c.date)
    expect(await dates('2026-03-25')).toEqual(['2026-03-11', '2026-03-18', '2026-03-25'])
    expect(await dates('2026-03-24')).toEqual(['2026-03-11', '2026-03-18'])
    expect(await dates('2026-03-10')).toEqual([])
  })

  test('times stay the club’s across a clock change', async () => {
    const { settings, session, preview } = await setup()
    settings.update({ timezone: 'Europe/London' })
    const s = session({ date: '2026-03-25', startTime: '10:00' }) // GMT
    const res = await preview({ sessionIds: [s.id], dates: ['2026-04-01'] }) // BST
    expect(res.body.copies[0]).toMatchObject({
      startTime: '10:00',
      startsAt: '2026-04-01T09:00:00.000Z',
      endsAt: '2026-04-01T10:30:00.000Z',
    })
  })
})

describe('conflicts (SCH-3)', () => {
  test('a coach in an overlapping session; touching or cancelled ones do not count', async () => {
    const { session, preview, balok, budi, call } = await setup()
    const src = session()
    session({ date: '2026-03-10', startTime: '17:00', coachIds: [budi.id], classId: balok.id })
    session({ date: '2026-03-11', startTime: '14:30', endTime: '16:00' }) // ends as the copy starts
    session({ date: '2026-03-11', startTime: '17:30', endTime: '18:00' }) // starts as it ends
    session({ date: '2026-03-11', startTime: '19:00', endTime: '20:00' }) // later
    const gone = session({ date: '2026-03-12', startTime: '16:00' })
    h.sqlite.run(`update class_sessions set status = 'cancelled' where id = '${gone.id}'`)
    void call
    const res = await preview({
      sessionIds: [src.id],
      dates: ['2026-03-10', '2026-03-11', '2026-03-12'],
    })
    expect(res.body.copies.map((c: Json) => c.conflicts)).toEqual([
      [{ kind: 'coach_busy', id: budi.id, name: 'Coach Budi' }],
      [],
      [],
    ])
  })

  test('a Member in an overlapping session', async () => {
    const { session, member, join, preview, balok, citra } = await setup()
    const src = session()
    const ayu = member('Ayu')
    const zahra = member('Zahra')
    join(src.id, ayu.id)
    join(src.id, zahra.id)
    const other = session({
      classId: balok.id,
      date: '2026-03-10',
      startTime: '15:30',
      coachIds: [citra.id],
    })
    join(other.id, zahra.id)
    const res = await preview({ sessionIds: [src.id], dates: ['2026-03-10'] })
    expect(res.body.copies[0].conflicts).toEqual([
      { kind: 'member_busy', id: zahra.id, name: 'Zahra' },
    ])
  })

  test('copies in the same clone clash with each other, both ways', async () => {
    const { session, member, join, preview, balok, budi, citra } = await setup()
    const a = session({ date: '2026-03-02' })
    const b = session({
      classId: balok.id,
      date: '2026-03-03',
      startTime: '17:00',
      coachIds: [budi.id, citra.id],
    })
    const ayu = member('Ayu')
    join(a.id, ayu.id)
    join(b.id, ayu.id)
    const res = await preview({ sessionIds: [a.id, b.id], dates: ['2026-03-10'] })
    const kinds = (c: Json) => c.conflicts.map((x: Json) => `${x.kind}:${x.name}`)
    expect(res.body.copies.map(kinds)).toEqual([
      ['coach_busy:Coach Budi', 'member_busy:Ayu'],
      ['coach_busy:Coach Budi', 'member_busy:Ayu'],
    ])
  })

  test('copies that only touch do not clash', async () => {
    const { session, preview } = await setup()
    const a = session({ date: '2026-03-02' })
    const b = session({ date: '2026-03-03', startTime: '17:30', endTime: '18:30' })
    const res = await preview({ sessionIds: [a.id, b.id], dates: ['2026-03-10'] })
    expect(res.body.copies.map((c: Json) => c.conflicts)).toEqual([[], []])
  })

  test('cloning onto the source’s own day clashes with the source', async () => {
    const { session, preview, budi } = await setup()
    const src = session()
    const res = await preview({ sessionIds: [src.id], dates: ['2026-03-04'] })
    expect(res.body.copies[0].conflicts).toEqual([
      { kind: 'coach_busy', id: budi.id, name: 'Coach Budi' },
    ])
  })

  test('more Members than places', async () => {
    const { session, member, join, preview } = await setup()
    const src = session({ capacity: 2 })
    for (const n of ['A', 'B']) join(src.id, member(n).id)
    expect(
      (await preview({ sessionIds: [src.id], dates: ['2026-03-10'] })).body.copies[0].conflicts,
    ).toEqual([])
    join(src.id, member('C').id)
    expect(
      (await preview({ sessionIds: [src.id], dates: ['2026-03-10'] })).body.copies[0].conflicts,
    ).toEqual([{ kind: 'over_capacity', members: 3, capacity: 2 }])
  })

  test('a coach on leave, as the leave check (T27) reports it', async () => {
    const built = await setup()
    const src = built.session({ coachIds: [built.budi.id, built.citra.id] })
    const asked: string[][] = []
    const cloner = createCloneService({
      db: h.db,
      clock: built.clock,
      scheduling: built.scheduling,
      catalog: built.catalog,
      timezone: () => 'Asia/Jakarta',
      onLeave: (id, startsAt, endsAt) => {
        asked.push([id, startsAt, endsAt])
        return id === built.citra.id && startsAt.startsWith('2026-03-11')
      },
    })
    const copies = cloner.preview({ sessionIds: [src.id], dates: ['2026-03-10', '2026-03-11'] })
    expect(copies.map((c) => c.conflicts)).toEqual([
      [],
      [{ kind: 'coach_on_leave', id: built.citra.id, name: 'Coach Citra' }],
    ])
    expect(asked[0]).toEqual([
      built.budi.id,
      '2026-03-10T09:00:00.000Z',
      '2026-03-10T10:30:00.000Z',
    ])
  })
})

describe('refusals', () => {
  test.each([
    ['neither dates nor an end date', {}, '/dates'],
    ['both', { dates: ['2026-03-10'], until: '2026-03-31' }, '/dates'],
    ['a bad date', { dates: ['2026-03-10', '2026-02-30'] }, '/dates/1'],
    ['a date over a year ahead', { dates: ['2027-03-05'] }, '/dates/0'],
    ['a bad end date', { until: '2026-13-01' }, '/until'],
    ['an end date over a year ahead', { until: '2027-03-05' }, '/until'],
  ])('%s', async (_, body, path) => {
    const { session, preview, clone } = await setup()
    const src = session()
    for (const res of [
      await preview({ sessionIds: [src.id], ...body }),
      await clone({ sessionIds: [src.id], ...body }),
    ]) {
      expect(res.status).toBe(422)
      expect(res.body.details[0].path).toBe(path)
    }
  })

  test('exactly a year ahead is allowed', async () => {
    const { session, preview } = await setup()
    const src = session()
    expect((await preview({ sessionIds: [src.id], dates: ['2027-03-04'] })).status).toBe(200)
    expect((await preview({ sessionIds: [src.id], until: '2027-03-04' })).status).toBe(200)
  })

  test('unknown, cancelled, archived-class and former-coach sources', async () => {
    const { session, preview, catalog, tumbling, balok, citra } = await setup()
    const ok = session()
    expect((await preview({ sessionIds: [ok.id, 'nope'], dates: ['2026-03-10'] })).status).toBe(404)
    const gone = session({ startTime: '08:00' })
    h.sqlite.run(`update class_sessions set status = 'cancelled' where id = '${gone.id}'`)
    const cancelled = await preview({ sessionIds: [gone.id], dates: ['2026-03-10'] })
    expect([cancelled.status, cancelled.body.code]).toEqual([409, 'session_cancelled'])
    const old = session({ classId: balok.id, startTime: '12:00' })
    h.sqlite.run(`update account_roles set role = 'holder' where account_id = '${citra.id}'`)
    const former = await preview({ sessionIds: [old.id], dates: ['2026-03-10'] })
    expect([former.status, former.body.message]).toEqual([
      422,
      'A coach of Balok no longer has the coach role',
    ])
    catalog.setClassArchived(tumbling.id, true)
    const archived = await preview({ sessionIds: [ok.id], dates: ['2026-03-10'] })
    expect([archived.status, archived.body.message]).toEqual([
      422,
      'The class of Tumbling Dasar is archived',
    ])
  })

  test('at most 500 copies at once', async () => {
    const { session, preview } = await setup()
    const ids = Array.from(
      { length: 9 },
      (_, i) =>
        session({
          startTime: `${String(8 + i).padStart(2, '0')}:00`,
          endTime: `${String(8 + i).padStart(2, '0')}:30`,
        }).id,
    )
    const dates = Array.from({ length: 56 }, (_, i) => {
      const d = new Date(Date.UTC(2026, 3, 1 + i))
      return d.toISOString().slice(0, 10)
    })
    expect((await preview({ sessionIds: ids, dates: dates.slice(0, 55) })).status).toBe(200) // 495
    const res = await preview({ sessionIds: ids, dates }) // 504
    expect(res.status).toBe(422)
    expect(res.body.message).toBe('At most 500 copies at once')
  })

  test('cloning nothing is refused', async () => {
    const { session, clone, count } = await setup()
    const src = session()
    const before = count()
    const res = await clone({ sessionIds: [src.id], until: '2026-03-10' })
    expect(res.status).toBe(422)
    expect(res.body.message).toBe('There is nothing to create')
    expect(count()).toBe(before)
  })
})

describe('clone (SCH-3)', () => {
  test('creates the copies as previewed, scheduled, with coaches and Members, and audits it', async () => {
    const { session, member, join, preview, clone, call, audit, budi } = await setup()
    const src = session({ capacity: 6 })
    const ayu = member('Ayu')
    join(src.id, ayu.id)
    h.sqlite.run(`update class_sessions set status = 'completed' where id = '${src.id}'`)
    const body = { sessionIds: [src.id], until: '2026-03-18' }
    const planned = (await preview(body)).body.copies
    const res = await clone(body)
    expect(res.status).toBe(200)
    const { id: _, ...first } = res.body.copies[0]
    expect(first).toEqual(planned[0])
    const ids = res.body.copies.map((c: Json) => c.id)
    expect(ids).toHaveLength(2)
    for (const id of ids) {
      const one = (await call('GET', `/admin/sessions/one?id=${id}`)).body
      expect(one).toMatchObject({
        status: 'scheduled',
        capacity: 6,
        coaches: [{ id: budi.id }],
        memberCount: 1,
        members: [{ id: ayu.id }],
      })
    }
    expect(audit.recent()[0]).toMatchObject({
      action: 'sessions.clone',
      entityType: 'session',
      entityId: src.id,
      summary: { after: { created: ids } },
    })
  })

  test('copies are independent of their source', async () => {
    const { session, member, join, clone, call, assignment, scheduling, citra } = await setup()
    const src = session()
    const ayu = member('Ayu')
    join(src.id, ayu.id)
    const [copy] = (await clone({ sessionIds: [src.id], dates: ['2026-03-10'] })).body.copies
    assignment.unassign(src.id, ayu.id)
    scheduling.update(src.id, { startTime: '08:00', coachIds: [citra.id], capacity: 3 })
    const after = (await call('GET', `/admin/sessions/one?id=${copy.id}`)).body
    expect(after).toMatchObject({ startTime: '16:00', capacity: 10, memberCount: 1 })
    expect(after.coaches.map((c: Json) => c.name)).toEqual(['Coach Budi'])
    expect((await call('POST', '/admin/sessions/delete', { id: copy.id })).status).toBe(200)
    expect((await call('GET', `/admin/sessions/one?id=${src.id}`)).body.memberCount).toBe(0)
    expect((await call('GET', `/admin/sessions/one?id=${src.id}`)).status).toBe(200)
  })

  test('conflicts do not stop the clone: staff have seen them', async () => {
    const { session, clone } = await setup()
    const src = session()
    const res = await clone({ sessionIds: [src.id], dates: ['2026-03-04'] })
    expect(res.status).toBe(200)
    expect(res.body.copies[0].conflicts[0].kind).toBe('coach_busy')
  })

  test('admins only; both are MCP tools, neither destructive', async () => {
    const { session, call, identity, budi, operations, staff } = await setup()
    const src = session()
    const body = { sessionIds: [src.id], dates: ['2026-03-10'] }
    for (const path of ['/admin/sessions/clone/preview', '/admin/sessions/clone'])
      expect((await call('POST', path, body, identity.signIn(budi.id))).status).toBe(403)
    const tools = operations.tools()
    for (const n of ['sessions_clonePreview', 'sessions_clone'])
      expect(tools.find((t) => t.name === n)?.destructive).toBe(false)
    const actor = { accountId: staff.id, roles: ['staff' as const] }
    expect(await operations.callTool('sessions_clone', actor, body)).toMatchObject({ ok: true })
  })
})
