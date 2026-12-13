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
  const sari = await make('+6281200000005', 'Ibu Sari', ['holder'])
  const tono = await make('+6281200000006', 'Pak Tono', ['holder'])
  const tumbling = built.catalog.createClass({
    name: 'Tumbling Dasar',
    classTypeId: 'group',
    durationMinutes: 90,
    capacity: 2,
    coachIds: [budi.id],
  })
  const privat = built.catalog.createClass({
    name: 'Privat Balok',
    classTypeId: 'private',
    durationMinutes: 60,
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
  const kid = (name: string, holder = sari.id) =>
    built.members.add(holder, {
      name,
      dateOfBirth: '2017-05-06',
      gender: 'female',
      isKid: true,
      emergencyName: 'Sari',
      emergencyPhone: '081200000005',
    })
  /** An active Member: a monthly Membership from 1 March. */
  const member = async (name: string, holder = sari.id, over: Record<string, unknown> = {}) => {
    const m = kid(name, holder)
    const res = await call('POST', '/admin/memberships', {
      memberId: m.id,
      membershipTypeId: monthly.id,
      startDate: '2026-03-01',
      ...over,
    })
    expect(res.status).toBe(200)
    return m
  }
  const session = async (over: Record<string, unknown> = {}) => {
    const res = await call('POST', '/admin/sessions', {
      classId: tumbling.id,
      date: '2026-03-04',
      startTime: '16:00',
      ...over,
    })
    expect(res.status).toBe(200)
    return res.body.id as string
  }
  const add = (sessionId: string, memberId: string, token?: string) =>
    call('POST', '/admin/sessions/members', { sessionId, memberId }, token)
  const remove = (sessionId: string, memberId: string, token?: string) =>
    call('POST', '/admin/sessions/members/remove', { sessionId, memberId }, token)
  const one = async (id: string) => (await call('GET', `/admin/sessions/one?id=${id}`)).body
  const as = (id: string) => built.identity.signIn(id)
  return {
    ...built,
    clock,
    call,
    kid,
    member,
    session,
    add,
    remove,
    one,
    as,
    staff,
    budi,
    citra,
    sari,
    tono,
    tumbling,
    privat,
    monthly,
  }
}

describe('assigning Members (SCH-4)', () => {
  test('adds a covered Member, counts them and audits it', async () => {
    const { session, member, add, one, call, audit } = await setup()
    const id = await session()
    const nadia = await member('Nadia')
    const res = await add(id, nadia.id)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ added: true, warnings: [] })
    expect(res.body.session.memberCount).toBe(1)
    expect((await one(id)).members).toEqual([
      {
        id: nadia.id,
        name: 'Nadia',
        memberNo: nadia.memberNo,
        status: 'active',
        avatarUrl: null,
        covered: true,
      },
    ])
    expect((await call('GET', '/admin/sessions')).body.items[0].memberCount).toBe(1)
    expect(audit.recent()[0]).toMatchObject({
      action: 'sessions.assignMember',
      entityType: 'session',
      entityId: id,
      summary: { after: { memberId: nadia.id, warnings: [] } },
    })
  })

  test('the roster and the coach’s schedule carry each Member’s photo', async () => {
    const { session, member, add, one, call, as, budi } = await setup()
    const id = await session()
    const nadia = await member('Nadia')
    h.sqlite.run(`update members set avatar_file = 'abc.webp' where id = '${nadia.id}'`)
    await add(id, nadia.id)
    const url = '/api/members/avatar?file=abc.webp'
    expect((await one(id)).members[0].avatarUrl).toBe(url)
    const mine = await call('GET', '/coach/sessions', undefined, as(budi.id))
    expect(mine.body.items[0].members[0].avatarUrl).toBe(url)
  })

  test('the roster is by name, and adding someone twice changes nothing', async () => {
    const { session, member, add, one, audit } = await setup()
    const id = await session({ capacity: 5 })
    const zahra = await member('Zahra')
    const ayu = await member('Ayu')
    await add(id, zahra.id)
    await add(id, ayu.id)
    const again = await add(id, zahra.id)
    expect(again.body).toMatchObject({ added: false, warnings: [] })
    expect(again.body.session.memberCount).toBe(2)
    expect(audit.recent()[0]?.summary).not.toHaveProperty('after')
    expect((await one(id)).members.map((m: Json) => m.name)).toEqual(['Ayu', 'Zahra'])
  })

  test('each Member’s coverage is their own', async () => {
    const { session, member, add, one, membershipTypes } = await setup()
    const id = await session({ capacity: 5 })
    const privateOnly = membershipTypes.create({
      name: 'Privat',
      kind: 'period',
      priceMinor: 1,
      classTypeIds: ['private'],
    })
    await add(id, (await member('Covered')).id)
    const res = await add(
      id,
      (await member('Other', undefined, { membershipTypeId: privateOnly.id })).id,
    )
    expect(res.body.warnings).toEqual(['no_membership'])
    expect((await one(id)).members.map((m: Json) => [m.name, m.covered])).toEqual([
      ['Covered', true],
      ['Other', false],
    ])
  })

  test('the coverage lookup answers only for the Members asked about', async () => {
    const { member, memberships } = await setup()
    const a = await member('A')
    await member('B')
    expect([...memberships.covered([a.id], 'group', '2026-03-04')]).toEqual([a.id])
    expect(memberships.covered([], 'group', '2026-03-04').size).toBe(0)
  })

  test('a pending Member is refused', async () => {
    const { session, kid, add, one } = await setup()
    const id = await session()
    const res = await add(id, kid('Baru').id)
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('member_pending')
    expect((await one(id)).members).toEqual([])
  })

  test('an inactive Member may join, warned of having no Membership', async () => {
    const { session, member, add, members } = await setup()
    const id = await session()
    const lapsed = await member('Lapsed', undefined, {
      startDate: '2026-01-01',
      endDate: '2026-02-28',
    })
    members.setStatus(lapsed.id, 'inactive')
    const res = await add(id, lapsed.id)
    expect(res.status).toBe(200)
    expect(res.body.warnings).toEqual(['no_membership'])
    expect(res.body.session.members[0]).toMatchObject({ status: 'inactive', covered: false })
  })

  test('unknown Members and sessions are 404', async () => {
    const { session, member, add } = await setup()
    const id = await session()
    const nadia = await member('Nadia')
    expect((await add(id, 'nope')).status).toBe(404)
    expect((await add('nope', nadia.id)).status).toBe(404)
  })

  test('a Private session holds one Member', async () => {
    const { session, member, add, privat, one } = await setup()
    const id = await session({ classId: privat.id })
    const nadia = await member('Nadia')
    const ayu = await member('Ayu')
    expect((await add(id, nadia.id)).status).toBe(200)
    expect((await add(id, nadia.id)).body.added).toBe(false)
    const res = await add(id, ayu.id)
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('private_full')
    expect((await one(id)).members.map((m: Json) => m.name)).toEqual(['Nadia'])
  })

  test('going over capacity is allowed, with a warning', async () => {
    const { session, member, add } = await setup()
    const id = await session({ capacity: 2 })
    const [a, b, c] = [await member('A'), await member('B'), await member('C')]
    expect((await add(id, a.id)).body.warnings).toEqual([])
    expect((await add(id, b.id)).body.warnings).toEqual([])
    const res = await add(id, c.id)
    expect(res.status).toBe(200)
    expect(res.body.warnings).toEqual(['over_capacity'])
    expect(res.body.session).toMatchObject({ capacity: 2, memberCount: 3 })
    // Adding again someone already in an over-full session still says so.
    expect((await add(id, a.id)).body.warnings).toEqual(['over_capacity'])
  })

  test.each([
    ['a Membership of another class type', {}, 'private', false],
    ['one starting after the session', { startDate: '2026-03-05' }, 'group', false],
    ['one starting that day', { startDate: '2026-03-04' }, 'group', true],
    [
      'one that ended the day before',
      { startDate: '2026-02-01', endDate: '2026-03-03' },
      'group',
      false,
    ],
    ['one ending that day', { startDate: '2026-02-01', endDate: '2026-03-04' }, 'group', true],
  ])('%s: covered %s→%s', async (_, membership, classType, covered) => {
    const { session, member, add, privat, tumbling, members } = await setup()
    const id = await session({ classId: classType === 'private' ? privat.id : tumbling.id })
    const nadia = await member('Nadia', undefined, membership)
    members.setStatus(nadia.id, 'active')
    const res = await add(id, nadia.id)
    expect(res.status).toBe(200)
    expect(res.body.warnings).toEqual(covered ? [] : ['no_membership'])
    expect(res.body.session.members[0].covered).toBe(covered)
  })

  test('coverage is judged on the session’s club-local date', async () => {
    // 00:30 on 5 March in Jakarta is still 4 March in UTC.
    const { session, member, add } = await setup()
    const id = await session({ date: '2026-03-05', startTime: '00:30' })
    const nadia = await member('Nadia', undefined, { startDate: '2026-03-05' })
    expect((await add(id, nadia.id)).body.warnings).toEqual([])
  })

  test('removing a Member, audited; removing again changes nothing', async () => {
    const { session, member, add, remove, audit } = await setup()
    const id = await session()
    const nadia = await member('Nadia')
    await add(id, nadia.id)
    const res = await remove(id, nadia.id)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ removed: true, session: { memberCount: 0, members: [] } })
    expect(audit.recent()[0]).toMatchObject({
      action: 'sessions.unassignMember',
      entityId: id,
      summary: { before: { memberId: nadia.id } },
    })
    expect((await remove(id, nadia.id)).body.removed).toBe(false)
    expect(audit.recent()[0]?.summary).not.toHaveProperty('before')
  })

  test('a cancelled session’s Members cannot change', async () => {
    const { session, member, add, remove } = await setup()
    const id = await session()
    const nadia = await member('Nadia')
    await add(id, nadia.id)
    h.sqlite.run(`update class_sessions set status = 'cancelled' where id = '${id}'`)
    for (const res of [await add(id, (await member('Ayu')).id), await remove(id, nadia.id)]) {
      expect(res.status).toBe(409)
      expect(res.body.code).toBe('session_cancelled')
    }
  })

  test('deleting a session takes its Members with it', async () => {
    const { session, member, add, call } = await setup()
    const id = await session()
    await add(id, (await member('Nadia')).id)
    expect((await call('POST', '/admin/sessions/delete', { id })).status).toBe(200)
    expect(h.sqlite.query('select count(*) as n from session_members').get()).toEqual({ n: 0 })
  })

  test('admins only; removing is destructive over MCP', async () => {
    const { session, member, add, remove, as, budi, sari, operations, staff } = await setup()
    const id = await session()
    const nadia = await member('Nadia')
    for (const who of [budi.id, sari.id]) {
      expect((await add(id, nadia.id, as(who))).status).toBe(403)
      expect((await remove(id, nadia.id, as(who))).status).toBe(403)
    }
    const tools = operations.tools()
    expect(tools.find((t) => t.name === 'sessions_assignMember')?.destructive).toBe(false)
    expect(tools.find((t) => t.name === 'sessions_unassignMember')?.destructive).toBe(true)
    expect(tools.map((t) => t.name)).not.toContain('sessions_mine')
    expect(tools.map((t) => t.name)).not.toContain('sessions_upcoming')
    const actor = { accountId: staff.id, roles: ['staff' as const] }
    await operations.callTool('sessions_assignMember', actor, { sessionId: id, memberId: nadia.id })
    const input = { sessionId: id, memberId: nadia.id }
    expect(await operations.callTool('sessions_unassignMember', actor, input)).toMatchObject({
      ok: false,
      status: 400,
    })
    expect(
      await operations.callTool('sessions_unassignMember', actor, { ...input, confirm: true }),
    ).toMatchObject({ ok: true })
  })
})

describe('coach schedule (SCH-5)', () => {
  test('only their own sessions that have not ended, within four weeks, with who is in them', async () => {
    const { session, member, add, call, as, budi, citra, privat } = await setup()
    const ended = await session({ startTime: '09:00', endTime: '10:00' }) // ends at 10:00, now
    const running = await session({ startTime: '09:00', endTime: '10:30' })
    const later = await session({ date: '2026-03-10', startTime: '16:00' })
    const last = await session({ date: '2026-04-01', startTime: '09:00' }) // starts 4 weeks less 1h on
    await session({ date: '2026-04-01', startTime: '10:00' }) // exactly 4 weeks on
    await session({ classId: privat.id, date: '2026-03-05' }) // Citra's
    const nadia = await member('Nadia')
    await add(later, nadia.id)
    // Ended and submitted (SCH-6): off the list; unsubmitted ones stay, see attendance.test.ts.
    h.sqlite.run(`update class_sessions set status = 'completed' where id = '${ended}'`)
    const res = await call('GET', '/coach/sessions', undefined, as(budi.id))
    expect(res.status).toBe(200)
    expect(res.body.items.map((s: Json) => s.id)).toEqual([running, later, last])
    expect(res.body.items[1]).toMatchObject({
      date: '2026-03-10',
      memberCount: 1,
      members: [{ id: nadia.id, name: 'Nadia', memberNo: nadia.memberNo, avatarUrl: null }],
    })
    expect(res.body.items[1].members[0]).not.toHaveProperty('covered')
    const theirs = await call('GET', '/coach/sessions', undefined, as(citra.id))
    expect(theirs.body.items.map((s: Json) => s.date)).toEqual(['2026-03-05'])
  })

  test('coaches only', async () => {
    const { call, as, sari } = await setup()
    expect((await call('GET', '/coach/sessions')).status).toBe(403)
    expect((await call('GET', '/coach/sessions', undefined, as(sari.id))).status).toBe(403)
  })
})

describe('holder schedule (SCH-5)', () => {
  test('their Members’ upcoming sessions, naming only their own Members', async () => {
    const { session, member, add, call, as, sari, tono, budi } = await setup()
    const first = await session({ date: '2026-03-05', capacity: 5 })
    const second = await session({ date: '2026-03-06' })
    await session({ date: '2026-03-07' }) // none of theirs
    const old = await session({ startTime: '08:00', endTime: '09:00' })
    const zahra = await member('Zahra')
    const ayu = await member('Ayu')
    const other = await member('Other', tono.id)
    for (const m of [zahra, ayu, other]) await add(first, m.id)
    await add(second, ayu.id)
    await add(old, zahra.id)
    const res = await call('GET', '/sessions/upcoming', undefined, as(sari.id))
    expect(res.status).toBe(200)
    expect(res.body.items).toEqual([
      {
        id: first,
        class: {
          id: expect.any(String),
          name: 'Tumbling Dasar',
          classType: { id: 'group', name: 'Group' },
        },
        date: '2026-03-05',
        startTime: '16:00',
        endTime: '17:30',
        status: 'scheduled',
        coaches: [{ id: budi.id, name: 'Coach Budi' }],
        members: [
          { id: ayu.id, name: 'Ayu' },
          { id: zahra.id, name: 'Zahra' },
        ],
      },
      expect.objectContaining({ id: second, members: [{ id: ayu.id, name: 'Ayu' }] }),
    ])
    const tonos = await call('GET', '/sessions/upcoming', undefined, as(tono.id))
    expect(tonos.body.items.map((s: Json) => s.members)).toEqual([
      [{ id: other.id, name: 'Other' }],
    ])
  })

  test('holders only', async () => {
    const { call, as, budi } = await setup()
    expect((await call('GET', '/sessions/upcoming')).status).toBe(403)
    expect((await call('GET', '/sessions/upcoming', undefined, as(budi.id))).status).toBe(403)
  })
})

describe('member list by Membership type (T14, T20 carry-over)', () => {
  test('only Members holding that type, not ended', async () => {
    const { member, kid, call, monthly, membershipTypes } = await setup()
    const nadia = await member('Nadia')
    const soon = await member('Soon', undefined, { startDate: '2026-04-01' })
    await member('Gone', undefined, { startDate: '2026-01-01', endDate: '2026-03-03' })
    kid('Pending')
    const other = membershipTypes.create({
      name: 'Lain',
      kind: 'period',
      priceMinor: 1,
      classTypeIds: ['group'],
    })
    const list = async (q: string) =>
      (await call('GET', `/admin/members?${q}`)).body.items.map((m: Json) => m.id).sort()
    expect(await list(`membershipTypeId=${monthly.id}`)).toEqual([nadia.id, soon.id].sort())
    expect(await list(`membershipTypeId=${monthly.id}&q=nad`)).toEqual([nadia.id])
    expect(await list(`membershipTypeId=${other.id}`)).toEqual([])
    expect(await list('membershipTypeId=nope')).toEqual([])
    expect((await list('')).length).toBe(4)
  })
})
