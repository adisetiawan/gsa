import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { buildApp } from '../../app'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { createTestDb, TEST_ARGON2 } from '../../platform/test-utils'
import { SESSION_COOKIE } from '../identity/routes'
import { ALERT_SESSIONS, type LeaveInput, leavePeriod, leaveSpan, sessionList } from './leave'

// biome-ignore lint/suspicious/noExplicitAny: test helper over many response shapes
type Json = any

let h: DbHandle
beforeEach(() => {
  h = createTestDb()
})
afterEach(() => h.close())

/** Wednesday 4 March 2026, 10:00 in Jakarta (UTC+7). */
const NOW = '2026-03-04T03:00:00Z'
const TZ = 'Asia/Jakarta'

describe('the span of a leave notice (SCH-8)', () => {
  test('a day, a range of days and an hour range, from club time', () => {
    expect(leaveSpan({ kind: 'day', date: '2026-03-05' }, TZ)).toEqual({
      kind: 'day',
      startDate: '2026-03-05',
      endDate: '2026-03-05',
      startTime: null,
      endTime: null,
      startsAt: '2026-03-04T17:00:00.000Z',
      endsAt: '2026-03-05T17:00:00.000Z',
    })
    expect(leaveSpan({ kind: 'days', date: '2026-03-05', endDate: '2026-03-07' }, TZ)).toEqual({
      kind: 'days',
      startDate: '2026-03-05',
      endDate: '2026-03-07',
      startTime: null,
      endTime: null,
      startsAt: '2026-03-04T17:00:00.000Z',
      endsAt: '2026-03-07T17:00:00.000Z',
    })
    expect(
      leaveSpan({ kind: 'hours', date: '2026-03-05', startTime: '13:00', endTime: '15:30' }, TZ),
    ).toEqual({
      kind: 'hours',
      startDate: '2026-03-05',
      endDate: '2026-03-05',
      startTime: '13:00',
      endTime: '15:30',
      startsAt: '2026-03-05T06:00:00.000Z',
      endsAt: '2026-03-05T08:30:00.000Z',
    })
  })

  test('what is not given for a kind is ignored', () => {
    const day = leaveSpan(
      { kind: 'day', date: '2026-03-05', endDate: '2026-03-09', startTime: '13:00' },
      TZ,
    )
    expect(day).toMatchObject({ endDate: '2026-03-05', startTime: null, endTime: null })
    const hours = leaveSpan(
      {
        kind: 'hours',
        date: '2026-03-05',
        endDate: '2026-03-09',
        startTime: '13:00',
        endTime: '14:00',
      },
      TZ,
    )
    expect(hours.endDate).toBe('2026-03-05')
  })

  test.each<[Omit<LeaveInput, 'reason'>, string]>([
    [{ kind: 'day', date: '2026-02-30' }, '/date'],
    [{ kind: 'hours', date: 'soon', startTime: '13:00', endTime: '14:00' }, '/date'],
    [{ kind: 'days', date: '2026-03-05' }, '/endDate'],
    [{ kind: 'days', date: '2026-03-05', endDate: '2026-03-32' }, '/endDate'],
    [{ kind: 'days', date: '2026-03-05', endDate: '2026-03-05' }, '/endDate'],
    [{ kind: 'days', date: '2026-03-05', endDate: '2026-03-04' }, '/endDate'],
    [{ kind: 'days', date: '2026-03-05', endDate: '2026-05-04' }, '/endDate'],
    [{ kind: 'hours', date: '2026-03-05', endTime: '14:00' }, '/startTime'],
    [{ kind: 'hours', date: '2026-03-05', startTime: '25:00', endTime: '14:00' }, '/startTime'],
    [{ kind: 'hours', date: '2026-03-05', startTime: '13:00' }, '/endTime'],
    [{ kind: 'hours', date: '2026-03-05', startTime: '13:00', endTime: '1pm' }, '/endTime'],
    [{ kind: 'hours', date: '2026-03-05', startTime: '13:00', endTime: '13:00' }, '/endTime'],
    [{ kind: 'hours', date: '2026-03-05', startTime: '13:00', endTime: '12:59' }, '/endTime'],
  ])('refused: %o', (input, path) => {
    expect(() => leaveSpan(input, TZ)).toThrow(
      expect.objectContaining({ status: 422, details: [expect.objectContaining({ path })] }),
    )
  })

  test('a range may be 60 days long, the first and last included', () => {
    expect(leaveSpan({ kind: 'days', date: '2026-03-05', endDate: '2026-05-03' }, TZ).endsAt).toBe(
      '2026-05-03T17:00:00.000Z',
    )
  })
})

describe('message text (SCH-8)', () => {
  test('the period, in Bahasa Indonesia', () => {
    const base = { startDate: '2026-03-05', endDate: '2026-03-05', startTime: null, endTime: null }
    expect(leavePeriod({ ...base, kind: 'day' })).toBe('pada Kamis, 5 Maret')
    expect(leavePeriod({ ...base, kind: 'days', endDate: '2026-03-07' })).toBe(
      'dari Kamis, 5 Maret sampai Sabtu, 7 Maret',
    )
    expect(leavePeriod({ ...base, kind: 'hours', startTime: '13:00', endTime: '15:00' })).toBe(
      'pada Kamis, 5 Maret pukul 13:00–15:00',
    )
  })

  test(`the sessions: up to ${ALERT_SESSIONS} named, the rest counted`, () => {
    const s = (name: string, date = '2026-03-05') => ({
      class: { name },
      date,
      startTime: '16:00',
    })
    expect(sessionList([])).toBe('tidak ada')
    expect(sessionList([s('Tumbling')])).toBe('Tumbling (Kamis, 5 Maret 16:00)')
    const five = ['A', 'B', 'C', 'D', 'E'].map((n) => s(n))
    expect(sessionList(five)).toBe(
      'A (Kamis, 5 Maret 16:00), B (Kamis, 5 Maret 16:00), C (Kamis, 5 Maret 16:00), D (Kamis, 5 Maret 16:00) dan E (Kamis, 5 Maret 16:00)',
    )
    expect(sessionList([...five, s('F'), s('G', '2026-03-06')])).toBe(
      'A (Kamis, 5 Maret 16:00), B (Kamis, 5 Maret 16:00), C (Kamis, 5 Maret 16:00), D (Kamis, 5 Maret 16:00), E (Kamis, 5 Maret 16:00) dan 2 sesi lainnya',
    )
  })
})

async function setup() {
  const clock = new FakeClock(NOW)
  const built = buildApp({ db: h.db, clock, argon2: TEST_ARGON2, appUrl: 'https://gsa.test/' })
  built.settings.update({ timezone: TZ, clubName: 'GSA' })
  const make = (phone: string, name: string, roles: ('owner' | 'staff' | 'coach' | 'holder')[]) =>
    built.identity.createAccount({ phone, name, roles, pin: '1234' })
  const owner = await make('+6281200000001', 'Pak Owner', ['owner'])
  const staff = await make('+6281200000002', 'Staf Ani', ['staff'])
  const budi = await make('+6281200000003', 'Coach Budi', ['coach'])
  const citra = await make('+6281200000004', 'Coach Citra', ['coach', 'staff'])
  const sari = await make('+6281200000005', 'Ibu Sari', ['holder'])
  const tumbling = built.catalog.createClass({
    name: 'Tumbling Dasar',
    classTypeId: 'group',
    durationMinutes: 60,
    capacity: 10,
    coachIds: [budi.id],
  })
  /** Thursday 5 March 16:00–17:00 with Coach Budi, unless told otherwise. */
  const session = (over: Record<string, unknown> = {}) =>
    built.scheduling.create({
      classId: tumbling.id,
      date: '2026-03-05',
      startTime: '16:00',
      ...over,
    })
  const call = async (method: string, path: string, body?: unknown, who = budi.id) => {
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
  const submit = (body: Record<string, unknown>, who?: string) =>
    call('POST', '/coach/leave', { reason: 'Sakit', ...body }, who)
  const withdraw = (id: string, who?: string) => call('POST', '/coach/leave/withdraw', { id }, who)
  const mine = async (who?: string) => (await call('GET', '/coach/leave', undefined, who)).body
  /** Each session's onLeave in the week of 4 March, by id. */
  const flags = () =>
    Object.fromEntries(built.scheduling.week('2026-03-04').items.map((s) => [s.id, s.onLeave]))
  const outbox = () =>
    h.sqlite
      .query(
        'select type, to_phone as "to", body, target, occurrence from outbound_messages order by id',
      )
      .all() as { type: string; to: string; body: string; target: string; occurrence: string }[]
  return {
    ...built,
    clock,
    call,
    submit,
    withdraw,
    mine,
    flags,
    outbox,
    session,
    owner,
    staff,
    budi,
    citra,
    sari,
    tumbling,
  }
}

describe('submitting a leave notice (SCH-8)', () => {
  test('recorded at once; its sessions returned; owner and staff alerted once each; audited', async () => {
    const { submit, session, outbox, audit, owner, staff, citra, budi } = await setup()
    const first = session()
    const second = session({ startTime: '18:00' })
    const res = await submit({ kind: 'day', date: '2026-03-05', reason: '  Sakit demam  ' })
    expect(res.status).toBe(200)
    expect(res.body.notice).toMatchObject({
      coach: { id: budi.id, name: 'Coach Budi' },
      kind: 'day',
      startDate: '2026-03-05',
      endDate: '2026-03-05',
      startTime: null,
      endTime: null,
      reason: 'Sakit demam',
    })
    expect(res.body.sessions.map((s: Json) => [s.id, s.onLeave])).toEqual([
      [first.id, [budi.id]],
      [second.id, [budi.id]],
    ])
    const body =
      'Coach Budi mengajukan izin pada Kamis, 5 Maret. Sesi yang perlu pengganti: Tumbling Dasar (Kamis, 5 Maret 16:00) dan Tumbling Dasar (Kamis, 5 Maret 18:00).\nDetail: https://gsa.test/admin/schedule?week=2026-03-05'
    const occurrence = `leave:${res.body.notice.id}`
    // Citra is a coach and staff: staff hear about every coach's leave.
    expect(outbox()).toEqual(
      [owner, staff, citra]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((a) => ({
          type: 'leave.notice',
          to: a.phone,
          body,
          target: a.id,
          occurrence,
        })),
    )
    expect(audit.recent()[0]).toMatchObject({
      actorAccountId: budi.id,
      action: 'leave.create',
      entityType: 'leave',
      entityId: res.body.notice.id,
      summary: {
        after: {
          kind: 'day',
          startsAt: '2026-03-04T17:00:00.000Z',
          endsAt: '2026-03-05T17:00:00.000Z',
          reason: 'Sakit demam',
          sessions: [first.id, second.id],
          alerted: 3,
        },
      },
    })
  })

  test('a coach who is also staff is not alerted about their own leave; two admin roles, one alert', async () => {
    const { submit, outbox, citra, identity, audit } = await setup()
    await identity.createAccount({
      phone: '+6281200000009',
      name: 'Bu Dua',
      roles: ['owner', 'staff'],
    })
    expect((await submit({ kind: 'day', date: '2026-03-05' }, citra.id)).status).toBe(200)
    expect(outbox().map((m) => m.target)).not.toContain(citra.id)
    expect(outbox()).toHaveLength(3)
    expect(audit.recent()[0]?.summary).toMatchObject({ after: { alerted: 3 } })
    await submit({ kind: 'day', date: '2026-03-06' })
    expect(audit.recent()[0]?.summary).toMatchObject({ after: { alerted: 4 } })
    expect(outbox()[0]?.body).toContain('Sesi yang perlu pengganti: tidak ada.')
  })

  test('only the coach’s own scheduled sessions that overlap need cover', async () => {
    const { submit, session, citra, notices, attendance, budi } = await setup()
    const hit = session({ startTime: '13:30' })
    session({ startTime: '12:00' }) // ends at 13:00, as the leave starts
    session({ startTime: '15:00' }) // starts as it ends
    session({ startTime: '13:30', coachIds: [citra.id] })
    notices.cancel(session({ startTime: '14:00' }).id)
    const done = session({ date: '2026-03-04', startTime: '09:00' })
    attendance.submit({ accountId: budi.id, roles: ['coach'] }, done.id, [])
    const res = await submit({
      kind: 'hours',
      date: '2026-03-05',
      startTime: '13:00',
      endTime: '15:00',
    })
    expect(res.body.sessions.map((s: Json) => s.id)).toEqual([hit.id])
  })

  test('alerts for each notice; the link has no doubled slash', async () => {
    const { submit, outbox } = await setup()
    const a = await submit({ kind: 'day', date: '2026-03-05' })
    const b = await submit({ kind: 'days', date: '2026-03-09', endDate: '2026-03-11' })
    expect(outbox()).toHaveLength(6)
    expect(new Set(outbox().map((m) => m.occurrence))).toEqual(
      new Set([`leave:${a.body.notice.id}`, `leave:${b.body.notice.id}`]),
    )
    expect(outbox()[3]?.body).toBe(
      'Coach Budi mengajukan izin dari Senin, 9 Maret sampai Rabu, 11 Maret. Sesi yang perlu pengganti: tidak ada.\nDetail: https://gsa.test/admin/schedule?week=2026-03-09',
    )
  })

  test('leave already under way may be given; leave that is over may not', async () => {
    const { submit, clock } = await setup()
    expect((await submit({ kind: 'day', date: '2026-03-04' })).status).toBe(200)
    const over = await submit({
      kind: 'hours',
      date: '2026-03-04',
      startTime: '08:00',
      endTime: '10:00',
    })
    expect(over.status).toBe(422)
    expect(over.body.details).toEqual([{ path: '/date', message: 'This time is already over' }])
    expect(
      (await submit({ kind: 'hours', date: '2026-03-04', startTime: '08:00', endTime: '10:01' }))
        .status,
    ).toBe(200)
    expect((await submit({ kind: 'day', date: '2026-03-03' })).status).toBe(422)
    clock.set('2026-03-04T16:59:59Z') // 23:59:59 in Jakarta
    expect((await submit({ kind: 'day', date: '2026-03-04' })).status).toBe(200)
  })

  test('at most a year ahead, in club dates', async () => {
    const { submit, clock } = await setup()
    expect((await submit({ kind: 'day', date: '2027-03-04' })).status).toBe(200)
    const far = await submit({ kind: 'day', date: '2027-03-05' })
    expect(far.status).toBe(422)
    expect(far.body.details).toEqual([{ path: '/date', message: 'At most a year ahead' }])
    clock.set('2026-03-04T17:00:00Z') // already 5 March in Jakarta
    expect((await submit({ kind: 'day', date: '2027-03-05' })).status).toBe(200)
  })

  test('a reason is needed, at most 200 characters once trimmed', async () => {
    const { submit } = await setup()
    const none = await submit({ kind: 'day', date: '2026-03-05', reason: '   ' })
    expect(none.status).toBe(422)
    expect(none.body.details).toEqual([{ path: '/reason', message: 'Give a reason' }])
    const long = await submit({ kind: 'day', date: '2026-03-05', reason: 'x'.repeat(201) })
    expect(long.body.details).toEqual([{ path: '/reason', message: 'At most 200 characters' }])
    expect(
      (await submit({ kind: 'day', date: '2026-03-05', reason: ` ${'x'.repeat(200)} ` })).status,
    ).toBe(200)
  })

  test('a refused notice records and sends nothing', async () => {
    const { submit, outbox, mine } = await setup()
    expect((await submit({ kind: 'days', date: '2026-03-05' })).status).toBe(422)
    expect(outbox()).toEqual([])
    expect((await mine()).items).toEqual([])
  })

  test('only coaches give leave, over REST; it is not an MCP tool', async () => {
    const { call, operations, staff, sari, owner } = await setup()
    for (const who of [staff.id, sari.id, owner.id])
      expect(
        (await call('POST', '/coach/leave', { kind: 'day', date: '2026-03-05', reason: 'x' }, who))
          .status,
      ).toBe(403)
    expect(operations.tools().filter((t) => t.name.startsWith('leave'))).toEqual([])
  })
})

describe('needs cover (SCH-8)', () => {
  test('the overlap matrix for the three kinds', async () => {
    const { submit, session, flags, budi } = await setup()
    // Thursday 5 March, club time.
    const s = {
      before: session({ date: '2026-03-04', startTime: '22:00', endTime: '23:59' }),
      morning: session({ startTime: '07:00' }),
      touchesEnd: session({ startTime: '11:00', endTime: '12:00' }),
      noon: session({ startTime: '12:30' }),
      touchesStart: session({ startTime: '13:00', endTime: '14:00' }),
      afternoon: session({ startTime: '16:00' }),
      friday: session({ date: '2026-03-06', startTime: '07:00' }),
      saturday: session({ date: '2026-03-07', startTime: '07:00' }),
    }
    const flagged = () =>
      Object.entries(s)
        .filter(([, x]) => (flags()[x.id] ?? []).includes(budi.id))
        .map(([k]) => k)
    const hours = await submit({
      kind: 'hours',
      date: '2026-03-05',
      startTime: '12:00',
      endTime: '13:00',
    })
    expect(flagged()).toEqual(['noon'])
    await submit({ kind: 'day', date: '2026-03-05' })
    expect(flagged()).toEqual(['morning', 'touchesEnd', 'noon', 'touchesStart', 'afternoon'])
    await submit({ kind: 'days', date: '2026-03-06', endDate: '2026-03-07' })
    expect(flagged()).toEqual([
      'morning',
      'touchesEnd',
      'noon',
      'touchesStart',
      'afternoon',
      'friday',
      'saturday',
    ])
    expect(hours.status).toBe(200)
  })

  test('each coach on leave is listed once, even under two overlapping notices', async () => {
    const { submit, session, flags, budi, citra } = await setup()
    const s = session({ coachIds: [budi.id, citra.id] })
    const other = session({ startTime: '18:00' })
    await submit({ kind: 'day', date: '2026-03-05' })
    await submit({ kind: 'hours', date: '2026-03-05', startTime: '15:00', endTime: '17:00' })
    expect(flags()[s.id]).toEqual([budi.id])
    await submit({ kind: 'day', date: '2026-03-05' }, citra.id)
    expect(flags()[s.id]).toEqual([budi.id, citra.id].sort())
    expect(flags()[other.id]).toEqual([budi.id])
  })

  test('a session added during the leave needs cover too', async () => {
    const { submit, session, flags, budi } = await setup()
    await submit({ kind: 'day', date: '2026-03-05' })
    const s = session()
    expect(flags()[s.id]).toEqual([budi.id])
  })

  test('clears when the coach is replaced, the session is cancelled or the notice withdrawn', async () => {
    const { submit, session, flags, withdraw, scheduling, notices, citra, budi } = await setup()
    const replaced = session()
    const cancelled = session({ startTime: '18:00' })
    const kept = session({ startTime: '19:00' })
    const notice = (await submit({ kind: 'day', date: '2026-03-05' })).body.notice
    scheduling.update(replaced.id, { coachIds: [citra.id] })
    notices.cancel(cancelled.id)
    expect(flags()).toEqual({ [replaced.id]: [], [cancelled.id]: [], [kept.id]: [budi.id] })
    expect((await withdraw(notice.id)).status).toBe(200)
    expect(flags()[kept.id]).toEqual([])
  })

  test('a completed session no longer needs cover', async () => {
    const { submit, session, flags, attendance, clock, budi } = await setup()
    const s = session({ date: '2026-03-04', startTime: '11:00' })
    await submit({ kind: 'day', date: '2026-03-04' })
    expect(flags()[s.id]).toEqual([budi.id])
    clock.set('2026-03-04T05:00:00Z')
    attendance.submit({ accountId: budi.id, roles: ['coach'] }, s.id, [])
    expect(flags()[s.id]).toEqual([])
  })

  test('the session itself carries the flag', async () => {
    const { submit, session, call, staff, budi } = await setup()
    const s = session()
    await submit({ kind: 'day', date: '2026-03-05' })
    expect(
      (await call('GET', `/admin/sessions/one?id=${s.id}`, undefined, staff.id)).body.onLeave,
    ).toEqual([budi.id])
  })
})

describe('the week shows leave (SCH-8)', () => {
  test('notices overlapping the week, by start, with coach and reason', async () => {
    const { submit, call, staff, citra, budi } = await setup()
    const sunday = await submit({
      kind: 'hours',
      date: '2026-03-08',
      startTime: '23:00',
      endTime: '23:59',
      reason: 'Keluarga',
    })
    const span = await submit({ kind: 'days', date: '2026-03-05', endDate: '2026-03-12' }, citra.id)
    await submit({ kind: 'day', date: '2026-03-09' }) // the next week
    const week = await call('GET', '/admin/sessions?week=2026-03-04', undefined, staff.id)
    expect(week.body.leave).toEqual([
      { ...span.body.notice, coach: { id: citra.id, name: 'Coach Citra' } },
      { ...sunday.body.notice, coach: { id: budi.id, name: 'Coach Budi' }, reason: 'Keluarga' },
    ])
    const next = await call('GET', '/admin/sessions?week=2026-03-09', undefined, staff.id)
    expect(next.body.leave.map((n: Json) => n.startDate)).toEqual(['2026-03-05', '2026-03-09'])
  })

  test('leave ending as the week begins is not in it', async () => {
    const { submit, scheduling } = await setup()
    await submit({ kind: 'day', date: '2026-03-08' })
    expect(scheduling.week('2026-03-09').leave).toEqual([])
    expect(scheduling.week('2026-03-08').leave).toHaveLength(1)
  })
})

describe('a coach’s own notices (SCH-8)', () => {
  test('those not ended, soonest first; another coach’s are not listed', async () => {
    const { submit, mine, clock, citra } = await setup()
    const later = await submit({ kind: 'day', date: '2026-03-10' })
    const today = await submit({
      kind: 'hours',
      date: '2026-03-04',
      startTime: '09:00',
      endTime: '11:00',
    })
    await submit({ kind: 'day', date: '2026-03-06' }, citra.id)
    expect((await mine()).items.map((n: Json) => n.id)).toEqual([
      today.body.notice.id,
      later.body.notice.id,
    ])
    clock.set('2026-03-04T04:00:00Z') // 11:00: today's has ended
    expect((await mine()).items.map((n: Json) => n.id)).toEqual([later.body.notice.id])
  })

  test('withdrawn before it starts: gone and audited; not once started, nor another’s', async () => {
    const { submit, withdraw, mine, clock, audit, citra } = await setup()
    const notice = (
      await submit({ kind: 'hours', date: '2026-03-04', startTime: '11:00', endTime: '12:00' })
    ).body.notice
    expect((await withdraw(notice.id, citra.id)).status).toBe(404)
    clock.set('2026-03-04T04:00:00Z') // 11:00
    const started = await withdraw(notice.id)
    expect(started.status).toBe(409)
    expect(started.body.code).toBe('leave_started')
    clock.set('2026-03-04T03:59:59Z')
    const res = await withdraw(notice.id)
    expect(res.status).toBe(200)
    expect(res.body.id).toBe(notice.id)
    expect((await mine()).items).toEqual([])
    expect((await withdraw(notice.id)).status).toBe(404)
    expect(audit.recent()[1]).toMatchObject({
      action: 'leave.withdraw',
      entityType: 'leave',
      entityId: notice.id,
      summary: {
        before: {
          kind: 'hours',
          startsAt: '2026-03-04T04:00:00.000Z',
          endsAt: '2026-03-04T05:00:00.000Z',
          reason: 'Sakit',
        },
      },
    })
  })
})

describe('clone sees leave (SCH-3)', () => {
  test('a copy during the coach’s leave is flagged coach_on_leave; touching or another’s leave is not', async () => {
    const { submit, session, call, staff, budi, citra } = await setup()
    const s = session() // 16:00–17:00
    await submit({ kind: 'hours', date: '2026-03-12', startTime: '16:59', endTime: '18:00' })
    await submit({ kind: 'hours', date: '2026-03-19', startTime: '15:00', endTime: '16:00' })
    await submit({ kind: 'hours', date: '2026-03-19', startTime: '17:00', endTime: '18:00' })
    await submit({ kind: 'day', date: '2026-03-19' }, citra.id)
    const preview = await call(
      'POST',
      '/admin/sessions/clone/preview',
      { sessionIds: [s.id], dates: ['2026-03-12', '2026-03-19'] },
      staff.id,
    )
    expect(preview.body.copies.map((c: Json) => c.conflicts)).toEqual([
      [{ kind: 'coach_on_leave', id: budi.id, name: 'Coach Budi' }],
      [],
    ])
  })
})
