import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { buildApp } from '../../app'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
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
  const holder = await make('+6281200000005', 'Ibu Sari', ['holder'])
  const tumbling = built.catalog.createClass({
    name: 'Tumbling Dasar',
    classTypeId: 'group',
    durationMinutes: 90,
    capacity: 10,
    coachIds: [budi.id],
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
  const create = (over: Record<string, unknown> = {}) =>
    call('POST', '/admin/sessions', {
      classId: tumbling.id,
      date: '2026-03-04',
      startTime: '16:00',
      ...over,
    })
  const week = (date?: string) => call('GET', `/admin/sessions${date ? `?week=${date}` : ''}`)
  return { ...built, clock, call, create, week, staff, budi, citra, holder, tumbling }
}

describe('creating sessions (SCH-1)', () => {
  test('from a class, its duration, capacity and coaches filling in; times stored in UTC', async () => {
    const { create, tumbling, budi, audit } = await setup()
    const res = await create()
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      class: {
        id: tumbling.id,
        name: 'Tumbling Dasar',
        archived: false,
        classType: { id: 'group' },
      },
      date: '2026-03-04',
      startTime: '16:00',
      endTime: '17:30',
      // 16:00 in Jakarta is 09:00 UTC.
      startsAt: '2026-03-04T09:00:00.000Z',
      endsAt: '2026-03-04T10:30:00.000Z',
      durationMinutes: 90,
      capacity: 10,
      status: 'scheduled',
      coaches: [{ id: budi.id, name: 'Coach Budi' }],
    })
    const row = h.sqlite
      .query('select starts_at, ends_at from class_sessions where id = ?')
      .get(res.body.id)
    expect(row).toEqual({
      starts_at: '2026-03-04T09:00:00.000Z',
      ends_at: '2026-03-04T10:30:00.000Z',
    })
    expect(audit.recent()[0]).toMatchObject({
      action: 'sessions.create',
      entityType: 'session',
      entityId: res.body.id,
      summary: {
        after: { startsAt: '2026-03-04T09:00:00.000Z', capacity: 10, coachIds: [budi.id] },
      },
    })
  })

  test('what is given replaces the defaults', async () => {
    const { create, budi, citra } = await setup()
    const res = await create({
      endTime: '16:45',
      capacity: 4,
      coachIds: [citra.id, budi.id, citra.id],
    })
    expect(res.body).toMatchObject({ endTime: '16:45', durationMinutes: 45, capacity: 4 })
    expect(res.body.coaches.map((c: Json) => c.name)).toEqual(['Coach Budi', 'Coach Citra'])
  })

  test('the club timezone decides the instant', async () => {
    const { create, settings } = await setup()
    settings.update({ timezone: 'Europe/London' })
    // Summer time: 16:00 in London on 1 July is 15:00 UTC.
    expect((await create({ date: '2026-07-01' })).body.startsAt).toBe('2026-07-01T15:00:00.000Z')
  })

  test.each([
    [{ classId: 'nope' }, '/classId'],
    [{ date: '2026-02-30' }, '/date'],
    [{ startTime: '24:00' }, '/startTime'],
    [{ endTime: '15:59' }, '/endTime'],
    [{ endTime: '16:00' }, '/endTime'],
    [{ endTime: '16:10' }, '/endTime'],
    [{ startTime: '06:00', endTime: '14:05' }, '/endTime'],
    [{ capacity: 0 }, '/capacity'],
    [{ capacity: 101 }, '/capacity'],
    [{ coachIds: [] }, '/coachIds'],
  ])('%o is refused at its field', async (over, path) => {
    const { create, week } = await setup()
    const res = await create(over)
    expect(res.status).toBe(422)
    expect(res.body.details[0].path).toBe(path)
    expect((await week()).body.items).toEqual([])
  })

  test('an end before the start says so', async () => {
    const { create } = await setup()
    expect((await create({ endTime: '15:59' })).body.details[0].message).toContain(
      'end after it starts',
    )
    expect((await create({ endTime: '16:00' })).body.details[0].message).toContain(
      '15 minutes to 8 hours',
    )
  })

  test('only coaches coach, and an archived class takes no new sessions', async () => {
    const { create, holder, catalog, tumbling } = await setup()
    const notCoach = await create({ coachIds: [holder.id] })
    expect(notCoach.status).toBe(422)
    expect(notCoach.body.details[0].path).toBe('/coachIds')
    catalog.setClassArchived(tumbling.id, true)
    const archived = await create()
    expect(archived.status).toBe(422)
    expect(archived.body.details[0].path).toBe('/classId')
  })

  test('a default coach who lost the role must be replaced', async () => {
    const { create, budi, citra } = await setup()
    h.sqlite.run("delete from account_roles where account_id = ? and role = 'coach'", [budi.id])
    expect((await create()).body.details[0].path).toBe('/coachIds')
    expect((await create({ coachIds: [citra.id] })).status).toBe(200)
  })
})

describe('the week grid (SCH-2)', () => {
  test('Monday to Sunday in club time, by start; the edges follow the club’s midnight', async () => {
    const { create, week, catalog, budi } = await setup()
    // Monday 00:15 Jakarta is Sunday 17:15 UTC: in this week.
    await create({ date: '2026-03-02', startTime: '00:15' })
    // Sunday 23:00 Jakarta is Sunday 16:00 UTC: still in this week.
    await create({ date: '2026-03-08', startTime: '23:00', endTime: '23:30' })
    // Sunday 23:50 Jakarta the week before, and Monday 00:00 the week after: not in it.
    await create({ date: '2026-03-01', startTime: '23:50', endTime: '23:59' })
    await create({ date: '2026-03-09', startTime: '00:00' })
    await create({ date: '2026-03-04', startTime: '09:00' })
    await create({ date: '2026-03-04', startTime: '08:00' })
    // Another class, earlier in the alphabet, later in the day.
    const akrobat = catalog.createClass({
      name: 'Akrobat',
      classTypeId: 'group',
      durationMinutes: 60,
      coachIds: [budi.id],
    })
    await create({ classId: akrobat.id, date: '2026-03-04', startTime: '19:00' })

    const res = await week()
    expect(res.body).toMatchObject({
      startDate: '2026-03-02',
      endDate: '2026-03-08',
      timezone: 'Asia/Jakarta',
    })
    expect(res.body.items.map((s: Json) => `${s.date} ${s.startTime}`)).toEqual([
      '2026-03-02 00:15',
      '2026-03-04 08:00',
      '2026-03-04 09:00',
      '2026-03-04 19:00',
      '2026-03-08 23:00',
    ])
    expect(res.body.items[0].startsAt).toBe('2026-03-01T17:15:00.000Z')
  })

  test('any day picks its week; Sunday belongs to the week before Monday', async () => {
    const { create, week } = await setup()
    await create({ date: '2026-03-09', startTime: '00:00' })
    for (const day of ['2026-03-09', '2026-03-12', '2026-03-15']) {
      const res = await week(day)
      expect(res.body).toMatchObject({ startDate: '2026-03-09', endDate: '2026-03-15' })
      expect(res.body.items).toHaveLength(1)
    }
    expect((await week('2026-03-08')).body).toMatchObject({ startDate: '2026-03-02', items: [] })
    // A week across a month and year end.
    expect((await week('2027-01-01')).body).toMatchObject({
      startDate: '2026-12-28',
      endDate: '2027-01-03',
    })
    expect((await week('2026-13-01')).status).toBe(422)
  })

  test('today is the club’s: late Sunday UTC is already Monday in Jakarta', async () => {
    const { week, clock } = await setup()
    clock.set('2026-03-08T17:30:00Z')
    expect((await week()).body.startDate).toBe('2026-03-09')
  })
})

describe('editing and deleting (SCH-2)', () => {
  test('moving a session keeps its length; each change is audited', async () => {
    const { create, call, citra, audit } = await setup()
    const id = (await create()).body.id
    const moved = await call('PATCH', '/admin/sessions', {
      id,
      date: '2026-03-05',
      startTime: '15:30',
    })
    expect(moved.body).toMatchObject({
      date: '2026-03-05',
      startTime: '15:30',
      endTime: '17:00',
      durationMinutes: 90,
    })
    expect(audit.recent()[0]).toMatchObject({
      action: 'sessions.update',
      summary: {
        before: { startsAt: '2026-03-04T09:00:00.000Z' },
        after: { startsAt: '2026-03-05T08:30:00.000Z' },
      },
    })
    const shorter = await call('PATCH', '/admin/sessions', {
      id,
      endTime: '16:00',
      capacity: 6,
      coachIds: [citra.id],
    })
    expect(shorter.body).toMatchObject({
      startTime: '15:30',
      endTime: '16:00',
      capacity: 6,
      coaches: [{ name: 'Coach Citra' }],
    })
    const bad = await call('PATCH', '/admin/sessions', { id, endTime: '15:00' })
    expect(bad.status).toBe(422)
    expect(bad.body.details[0].path).toBe('/endTime')
    expect((await call('PATCH', '/admin/sessions', { id: 'nope', capacity: 3 })).status).toBe(404)
  })

  test('changing the class keeps the times and coaches; an archived class stays only for its sessions', async () => {
    const { create, call, catalog, tumbling, budi } = await setup()
    const other = catalog.createClass({
      name: 'Balok',
      classTypeId: 'group',
      durationMinutes: 60,
      coachIds: [budi.id],
    })
    const id = (await create()).body.id
    const changed = await call('PATCH', '/admin/sessions', { id, classId: other.id })
    expect(changed.body).toMatchObject({ class: { name: 'Balok' }, endTime: '17:30', capacity: 10 })
    catalog.setClassArchived(tumbling.id, true)
    const back = await call('PATCH', '/admin/sessions', { id, classId: tumbling.id })
    expect(back.status).toBe(422)
    const keep = (await create({ classId: other.id })).body.id
    catalog.setClassArchived(other.id, true)
    const same = await call('PATCH', '/admin/sessions', {
      id: keep,
      classId: other.id,
      capacity: 8,
    })
    expect(same.body).toMatchObject({ class: { archived: true }, capacity: 8 })
  })

  test('a scheduled session can be deleted; a cancelled or completed one cannot, and a cancelled one is final', async () => {
    const { create, call, week, audit } = await setup()
    const id = (await create()).body.id
    const res = await call('POST', '/admin/sessions/delete', { id })
    expect(res.body).toEqual({ ok: true })
    expect(audit.recent()[0]).toMatchObject({
      action: 'sessions.delete',
      entityId: id,
      summary: { before: { startsAt: '2026-03-04T09:00:00.000Z' } },
    })
    expect((await week()).body.items).toEqual([])
    expect(h.sqlite.query('select count(*) as n from session_coaches').get()).toEqual({ n: 0 })
    expect((await call('POST', '/admin/sessions/delete', { id })).status).toBe(404)

    for (const status of ['cancelled', 'completed']) {
      const other = (await create()).body.id
      h.sqlite.run('update class_sessions set status = ? where id = ?', [status, other])
      const refused = await call('POST', '/admin/sessions/delete', { id: other })
      expect(refused.status).toBe(409)
      expect(refused.body.code).toBe('not_deletable')
      const edit = await call('PATCH', '/admin/sessions', { id: other, capacity: 3 })
      expect(edit.status).toBe(status === 'cancelled' ? 409 : 200)
    }
  })
})

describe('access', () => {
  test('owner and staff only; five MCP tools, delete needs confirm', async () => {
    const { call, create, identity, budi, holder, operations, staff } = await setup()
    const id = (await create()).body.id
    for (const who of [budi.id, holder.id]) {
      const token = identity.signIn(who)
      expect((await call('GET', '/admin/sessions', undefined, token)).status).toBe(403)
      expect((await call('POST', '/admin/sessions/delete', { id }, token)).status).toBe(403)
    }
    const tools = operations.tools()
    for (const n of ['week', 'get', 'create', 'update', 'delete'])
      expect(tools.map((t) => t.name)).toContain(`sessions_${n}`)
    expect(tools.find((t) => t.name === 'sessions_delete')?.destructive).toBe(true)
    const actor = { accountId: staff.id, roles: ['staff' as const] }
    expect(await operations.callTool('sessions_delete', actor, { id })).toMatchObject({
      ok: false,
      status: 400,
    })
    expect(
      await operations.callTool('sessions_delete', actor, { id, confirm: true }),
    ).toMatchObject({ ok: true })
    expect((await call('GET', `/admin/sessions/one?id=${id}`)).status).toBe(404)
  })
})
