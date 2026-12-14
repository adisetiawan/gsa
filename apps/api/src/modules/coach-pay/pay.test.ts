import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { buildApp } from '../../app'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { createTestDb, TEST_ARGON2 } from '../../platform/test-utils'
import { SESSION_COOKIE } from '../identity/routes'
import { payFor } from './pay'

// biome-ignore lint/suspicious/noExplicitAny: test helper over many response shapes
type Json = any

describe('payFor', () => {
  test.each([
    [150_000, 60, 150_000],
    [150_000, 90, 225_000],
    [150_000, 480, 1_200_000],
    [100_000, 45, 75_000],
    [100_001, 30, 50_001], // 50 000.5 rounds up
    [100_001, 15, 25_000], // 25 000.25 rounds down
    [0, 60, 0],
  ])('%i an hour for %i minutes: %i', (rate, minutes, amount) => {
    expect(payFor(rate, minutes)).toBe(amount)
  })
})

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
  const owner = await make('+6281200000001', 'Pemilik', ['owner'])
  const staff = await make('+6281200000002', 'Staf Ani', ['staff'])
  const budi = await make('+6281200000003', 'Coach Budi', ['coach'])
  const citra = await make('+6281200000004', 'Coach Citra', ['coach'])
  const dewi = await make('+6281200000007', 'Coach Dewi', ['coach'])
  const sari = await make('+6281200000005', 'Ibu Sari', ['holder'])
  const group = built.catalog.createClass({
    name: 'Tumbling Dasar',
    classTypeId: 'group',
    durationMinutes: 60,
    capacity: 10,
    coachIds: [budi.id, citra.id],
  })
  const privat = built.catalog.createClass({
    name: 'Privat',
    classTypeId: 'private',
    durationMinutes: 60,
    capacity: 1,
    coachIds: [budi.id],
  })
  const actor = { accountId: staff.id, roles: ['staff'] as const }
  /** A session at 09:00 today (started), with nobody in it. */
  const session = (over: Record<string, unknown> = {}) =>
    built.scheduling.create({ classId: group.id, date: '2026-03-04', startTime: '09:00', ...over })
      .id
  const complete = (id: string) => built.attendance.submit(actor, id, [])
  const rows = (sessionId: string) =>
    built.pay
      .forSession(sessionId)
      .map((r) => [r.coach.name, r.minutes, r.rate, r.rateSource, r.amount])
  const call = async (method: string, path: string, body: unknown, who: string) => {
    const headers = new Headers({ cookie: `${SESSION_COOKIE}=${built.identity.signIn(who)}` })
    if (body !== undefined) headers.set('content-type', 'application/json')
    const res = await built.app.handle(
      new Request(`http://club.test/api${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    )
    return { status: res.status, body: (await res.json().catch(() => null)) as Json }
  }
  return {
    ...built,
    clock,
    owner,
    staff,
    budi,
    citra,
    dewi,
    sari,
    group,
    privat,
    session,
    complete,
    rows,
    call,
  }
}

describe('rates (PAY-1)', () => {
  test('the owner sets defaults and coach overrides; the list shows them', async () => {
    const { call, owner, budi, citra } = await setup()
    expect(
      (await call('PUT', '/admin/rates/default', { classTypeId: 'group', rate: 100_000 }, owner.id))
        .body,
    ).toEqual({ classTypeId: 'group', rate: 100_000 })
    await call(
      'PUT',
      '/admin/rates/coach',
      { coachId: budi.id, classTypeId: 'group', rate: 150_000 },
      owner.id,
    )
    const list = (await call('GET', '/admin/rates', undefined, owner.id)).body
    expect(list.defaults.map((d: Json) => [d.classType.id, d.rate])).toEqual([
      ['free', null],
      ['group', 100_000],
      ['private', null],
      ['trial', null],
    ])
    expect(list.coaches.map((c: Json) => [c.coach.name, c.rates])).toEqual([
      ['Coach Budi', [{ classTypeId: 'group', rate: 150_000 }]],
      ['Coach Citra', []],
      ['Coach Dewi', []],
    ])
    void citra
  })

  test('archived class types are listed last, marked archived', async () => {
    const { rates, catalog } = await setup()
    catalog.setTypeArchived('free', true)
    expect(rates.list().defaults.map((d) => [d.classType.id, d.archived])).toEqual([
      ['group', false],
      ['private', false],
      ['trial', false],
      ['free', true],
    ])
  })

  test('null removes a rate; changes are audited', async () => {
    const { call, owner, budi, audit } = await setup()
    await call('PUT', '/admin/rates/default', { classTypeId: 'group', rate: 100_000 }, owner.id)
    await call('PUT', '/admin/rates/default', { classTypeId: 'group', rate: null }, owner.id)
    await call(
      'PUT',
      '/admin/rates/coach',
      { coachId: budi.id, classTypeId: 'private', rate: 0 },
      owner.id,
    )
    await call(
      'PUT',
      '/admin/rates/coach',
      { coachId: budi.id, classTypeId: 'private', rate: null },
      owner.id,
    )
    const list = (await call('GET', '/admin/rates', undefined, owner.id)).body
    expect(list.defaults.find((d: Json) => d.classType.id === 'group').rate).toBeNull()
    expect(list.coaches[0].rates).toEqual([])
    expect(
      audit
        .recent()
        .slice(0, 4)
        .map((a) => [
          a.action,
          a.entityId,
          { before: (a.summary as Json).before, after: (a.summary as Json).after },
        ]),
    ).toEqual([
      ['rates.setCoach', `${budi.id}:private`, { before: { rate: 0 }, after: { rate: null } }],
      ['rates.setCoach', `${budi.id}:private`, { before: { rate: null }, after: { rate: 0 } }],
      ['rates.setDefault', 'group', { before: { rate: 100_000 }, after: { rate: null } }],
      ['rates.setDefault', 'group', { before: { rate: null }, after: { rate: 100_000 } }],
    ])
  })

  test('staff can read rates but not set them; coaches and holders cannot read them', async () => {
    const { call, staff, budi, sari } = await setup()
    expect((await call('GET', '/admin/rates', undefined, staff.id)).status).toBe(200)
    expect(
      (await call('PUT', '/admin/rates/default', { classTypeId: 'group', rate: 1 }, staff.id))
        .status,
    ).toBe(403)
    expect(
      (
        await call(
          'PUT',
          '/admin/rates/coach',
          { coachId: budi.id, classTypeId: 'group', rate: 1 },
          staff.id,
        )
      ).status,
    ).toBe(403)
    for (const who of [budi.id, sari.id])
      expect((await call('GET', '/admin/rates', undefined, who)).status).toBe(403)
  })

  test('a rate needs a real class type, a coach, and a whole amount from 0', async () => {
    const { call, owner, staff } = await setup()
    const bad = async (path: string, body: unknown) => {
      const res = await call('PUT', path, body, owner.id)
      return [res.status, res.body?.details?.[0]?.path]
    }
    expect(await bad('/admin/rates/default', { classTypeId: 'nope', rate: 1 })).toEqual([
      422,
      '/classTypeId',
    ])
    expect(await bad('/admin/rates/default', { classTypeId: 'group', rate: -1 })).toEqual([
      422,
      '/rate',
    ])
    expect(await bad('/admin/rates/default', { classTypeId: 'group', rate: 1.5 })).toEqual([
      422,
      '/rate',
    ])
    expect(
      await bad('/admin/rates/coach', { coachId: staff.id, classTypeId: 'group', rate: 1 }),
    ).toEqual([422, '/coachId'])
  })
})

describe('pay rows (PAY-2)', () => {
  test('completing a session writes a row per coach, with the rate used', async () => {
    const { rates, owner, budi, session, complete, rows } = await setup()
    rates.setDefault(owner.id, 'group', 100_000)
    rates.setCoach(owner.id, budi.id, 'group', 150_000)
    const id = session({ endTime: '10:30' })
    expect(rows(id)).toEqual([])
    complete(id)
    expect(rows(id)).toEqual([
      ['Coach Budi', 90, 150_000, 'coach', 225_000],
      ['Coach Citra', 90, 100_000, 'default', 150_000],
    ])
  })

  test('no rate set: a row of 0, marked so', async () => {
    const { session, complete, rows } = await setup()
    const id = session()
    complete(id)
    expect(rows(id)).toEqual([
      ['Coach Budi', 60, 0, 'none', 0],
      ['Coach Citra', 60, 0, 'none', 0],
    ])
  })

  test('a coach’s override is for their own class type only', async () => {
    const { rates, owner, budi, session, complete, rows } = await setup()
    rates.setDefault(owner.id, 'group', 100_000)
    rates.setCoach(owner.id, budi.id, 'private', 200_000)
    const id = session()
    complete(id)
    expect(rows(id)[0]).toEqual(['Coach Budi', 60, 100_000, 'default', 100_000])
  })

  test('a later rate change leaves rows already written alone', async () => {
    const { rates, owner, session, complete, rows } = await setup()
    rates.setDefault(owner.id, 'group', 100_000)
    const id = session()
    complete(id)
    rates.setDefault(owner.id, 'group', 999_000)
    expect(rows(id).map((r) => r[4])).toEqual([100_000, 100_000])
  })

  test('a coach on leave during the session gets no row; leave that only touches it does not count', async () => {
    const { leave, budi, citra, session, complete, rows, clock } = await setup()
    clock.set('2026-03-04T00:00:00Z') // 07:00, before both
    leave.create(budi.id, {
      kind: 'hours',
      date: '2026-03-04',
      startTime: '09:30',
      endTime: '11:00',
      reason: 'Sakit',
    })
    leave.create(citra.id, {
      kind: 'hours',
      date: '2026-03-04',
      startTime: '08:00',
      endTime: '09:00',
      reason: 'Urusan',
    })
    clock.set(NOW)
    const id = session()
    complete(id)
    expect(rows(id).map((r) => r[0])).toEqual(['Coach Citra'])
  })

  test('the pay rows commit with the attendance, or neither does', async () => {
    const { session, complete, rows, scheduling } = await setup()
    h.db.$client.exec(
      `create trigger no_pay before insert on coach_session_pay begin select raise(abort, 'nope'); end`,
    )
    const id = session()
    expect(() => complete(id)).toThrow()
    expect(scheduling.get(id).status).toBe('scheduled')
    expect(rows(id)).toEqual([])
  })

  test('changing attendance afterwards does not change pay', async () => {
    const {
      rates,
      owner,
      session,
      rows,
      attendance,
      assignment,
      members,
      memberships,
      membershipTypes,
      staff,
      sari,
    } = await setup()
    rates.setDefault(owner.id, 'group', 100_000)
    const ayu = members.add(sari.id, {
      name: 'Ayu',
      dateOfBirth: '2017-05-06',
      gender: 'female',
      isKid: true,
      emergencyName: 'Sari',
      emergencyPhone: '081200000005',
    })
    const free = membershipTypes.create({
      name: 'Gratis',
      kind: 'period',
      priceMinor: 0,
      classTypeIds: ['group'],
    })
    memberships.assign(staff.id, {
      memberId: ayu.id,
      membershipTypeId: free.id,
      startDate: '2026-03-01',
    })
    const id = session()
    assignment.assign(staff.id, id, ayu.id)
    const actor = { accountId: staff.id, roles: ['staff'] as const }
    attendance.submit(actor, id, [{ memberId: ayu.id, status: 'present' }])
    rates.setDefault(owner.id, 'group', 500_000)
    attendance.update(actor, id, [{ memberId: ayu.id, status: 'absent' }])
    expect(rows(id).map((r) => r[4])).toEqual([100_000, 100_000])
  })
})

describe('recalculating (PAY-2)', () => {
  test('editing a completed session rewrites its rows: length, coaches, class type', async () => {
    const { rates, owner, budi, citra, dewi, session, complete, rows, scheduling, privat } =
      await setup()
    rates.setDefault(owner.id, 'group', 100_000)
    rates.setDefault(owner.id, 'private', 300_000)
    const id = session()
    complete(id)
    rates.setDefault(owner.id, 'group', 120_000)
    // Longer: kept coaches keep their rate snapshot.
    scheduling.update(id, { endTime: '11:00' })
    expect(rows(id)).toEqual([
      ['Coach Budi', 120, 100_000, 'default', 200_000],
      ['Coach Citra', 120, 100_000, 'default', 200_000],
    ])
    // Citra out, Dewi in: Dewi gets today's rate.
    scheduling.update(id, { coachIds: [budi.id, dewi.id] })
    expect(rows(id)).toEqual([
      ['Coach Budi', 120, 100_000, 'default', 200_000],
      ['Coach Dewi', 120, 120_000, 'default', 240_000],
    ])
    // Another class type: that type's rate.
    scheduling.update(id, { classId: privat.id })
    expect(rows(id).map((r) => r[2])).toEqual([300_000, 300_000])
    void citra
  })

  test('each session keeps its own snapshot: another session’s rows are not borrowed', async () => {
    const { rates, owner, session, complete, rows, scheduling } = await setup()
    rates.setDefault(owner.id, 'group', 100_000)
    const first = session({ startTime: '07:00' })
    complete(first)
    rates.setDefault(owner.id, 'group', 200_000)
    const second = session()
    complete(second)
    scheduling.update(second, { capacity: 12 })
    expect(rows(second).map((r) => r[2])).toEqual([200_000, 200_000])
    expect(rows(first).map((r) => r[2])).toEqual([100_000, 100_000])
  })

  test('a row carries the session’s start, for the weekly report', async () => {
    const { session, complete, scheduling } = await setup()
    const id = session()
    complete(id)
    scheduling.update(id, { startTime: '08:00' })
    expect(h.db.$client.query('select distinct starts_at from coach_session_pay').values()).toEqual(
      [['2026-03-04T01:00:00.000Z']],
    )
  })

  test('a row with no rate takes the rate set since, on the next edit', async () => {
    const { rates, owner, session, complete, rows, scheduling } = await setup()
    const id = session()
    complete(id)
    rates.setDefault(owner.id, 'group', 100_000)
    expect(rows(id)[0]?.[3]).toBe('none')
    scheduling.update(id, { capacity: 12 })
    expect(rows(id).map((r) => [r[2], r[3]])).toEqual([
      [100_000, 'default'],
      [100_000, 'default'],
    ])
  })

  test('leave given after the session drops that coach on the next edit', async () => {
    const { leave, budi, session, complete, rows, scheduling } = await setup()
    const id = session()
    complete(id)
    leave.create(budi.id, { kind: 'day', date: '2026-03-04', reason: 'Lupa lapor' })
    expect(rows(id).map((r) => r[0])).toEqual(['Coach Budi', 'Coach Citra'])
    scheduling.update(id, { capacity: 12 })
    expect(rows(id).map((r) => r[0])).toEqual(['Coach Citra'])
  })

  test('editing a session that is not completed writes nothing', async () => {
    const { rates, owner, session, rows, scheduling } = await setup()
    rates.setDefault(owner.id, 'group', 100_000)
    const id = session()
    scheduling.update(id, { capacity: 12 })
    expect(rows(id)).toEqual([])
  })

  test('a row keeps when it was first written', async () => {
    const { session, complete, scheduling, clock } = await setup()
    const id = session()
    complete(id)
    clock.set('2026-03-05T03:00:00Z')
    scheduling.update(id, { capacity: 12 })
    const created = h.db.$client.query('select distinct created_at from coach_session_pay').values()
    expect(created).toEqual([['2026-03-04T03:00:00.000Z']])
  })
})

describe('pay.session operation', () => {
  test('admins read a session’s rows; an unknown session is 404; coaches cannot', async () => {
    const { session, complete, call, staff, budi, rates, owner } = await setup()
    rates.setDefault(owner.id, 'group', 100_000)
    const id = session()
    complete(id)
    const res = await call('GET', `/admin/pay/session?sessionId=${id}`, undefined, staff.id)
    expect(res.status).toBe(200)
    expect(res.body.items[0]).toEqual({
      coach: { id: budi.id, name: 'Coach Budi' },
      minutes: 60,
      rate: 100_000,
      rateSource: 'default',
      amount: 100_000,
    })
    expect(
      (await call('GET', '/admin/pay/session?sessionId=nope', undefined, staff.id)).status,
    ).toBe(404)
    expect(
      (await call('GET', `/admin/pay/session?sessionId=${id}`, undefined, budi.id)).status,
    ).toBe(403)
  })
})
