import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { buildApp } from '../../app'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { createTestDb, TEST_ARGON2 } from '../../platform/test-utils'
import { SESSION_COOKIE } from '../identity/routes'
import { messageDate, nameList } from './notices'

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
  built.settings.update({ timezone: 'Asia/Jakarta', clubName: 'GSA' })
  const make = (phone: string, name: string, roles: ('staff' | 'coach' | 'holder')[]) =>
    built.identity.createAccount({ phone, name, roles, pin: '1234' })
  const staff = await make('+6281200000002', 'Staf Ani', ['staff'])
  const budi = await make('+6281200000003', 'Coach Budi', ['coach'])
  const citra = await make('+6281200000004', 'Coach Citra', ['coach', 'holder'])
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
  const member = (name: string, holder: string) => {
    const m = built.members.add(holder, {
      name,
      dateOfBirth: '2017-05-06',
      gender: 'female',
      isKid: true,
      emergencyName: 'Wali',
      emergencyPhone: '081200000009',
    })
    built.memberships.assign(staff.id, {
      memberId: m.id,
      membershipTypeId: monthly.id,
      startDate: '2026-03-01',
    })
    return m
  }
  const zahra = member('Zahra', sari.id)
  const ayu = member('Ayu', sari.id)
  const bima = member('Bima', tono.id)
  /** Tomorrow (Thursday) 16:00, with Ayu, Zahra and Bima. */
  const session = (over: Record<string, unknown> = {}, who = [ayu.id, zahra.id, bima.id]) => {
    const s = built.scheduling.create({
      classId: tumbling.id,
      date: '2026-03-05',
      startTime: '16:00',
      ...over,
    })
    for (const id of who) built.assignment.assign(staff.id, s.id, id)
    return s
  }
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
  let others = 0
  /** A coach of some other session, who must hear nothing. */
  const otherCoach = async () =>
    (await make(`+62812000001${others++}`, `Coach Lain ${others}`, ['coach'])).id
  const cancel = (id: string, reason?: string, who?: string) =>
    call('POST', '/admin/sessions/cancel', reason === undefined ? { id } : { id, reason }, who)
  const outbox = () =>
    h.sqlite
      .query(
        `select type, to_phone as "to", body, target, occurrence from outbound_messages where type like 'session.%' order by id`,
      )
      .all() as { type: string; to: string; body: string; target: string; occurrence: string }[]
  return {
    ...built,
    clock,
    call,
    cancel,
    otherCoach,
    outbox,
    session,
    member,
    staff,
    budi,
    citra,
    sari,
    tono,
    tumbling,
    ayu,
    zahra,
    bima,
  }
}

describe('cancelling (SCH-7)', () => {
  test('cancelled, roster kept; each coach and each holder told once, with the reason; audited', async () => {
    const { session, cancel, outbox, audit, budi, sari, tono } = await setup()
    const s = session()
    const res = await cancel(s.id, '  Hujan deras  ')
    expect(res.status).toBe(200)
    expect(res.body.notified).toBe(3)
    expect(res.body.session).toMatchObject({ id: s.id, status: 'cancelled', memberCount: 3 })
    expect(res.body.session.members).toHaveLength(3)
    const body =
      'Info dari GSA: sesi Tumbling Dasar pada Kamis, 5 Maret pukul 16:00 dibatalkan. Alasan: Hujan deras'
    expect(outbox()).toEqual([
      {
        type: 'session.cancelled',
        to: '+6281200000003',
        body,
        target: budi.id,
        occurrence: `session:${s.id}`,
      },
      {
        type: 'session.cancelled',
        to: '+6281200000005',
        body,
        target: sari.id,
        occurrence: `session:${s.id}`,
      },
      {
        type: 'session.cancelled',
        to: '+6281200000006',
        body,
        target: tono.id,
        occurrence: `session:${s.id}`,
      },
    ])
    expect(audit.recent()[0]).toMatchObject({
      action: 'sessions.cancel',
      entityId: s.id,
      summary: {
        before: { status: 'scheduled' },
        after: { status: 'cancelled', reason: 'Hujan deras', notified: 3 },
      },
    })
  })

  test('without a reason, to every coach of a session nobody is in, and no one else', async () => {
    const { session, cancel, outbox, citra, budi, scheduling, otherCoach } = await setup()
    const s = session({ coachIds: [budi.id, citra.id] }, [])
    session({ startTime: '18:00', endTime: '19:00', coachIds: [await otherCoach()] }, [])
    const res = await cancel(s.id)
    expect(res.status).toBe(200)
    expect(outbox().map((m) => m.body)).toEqual([
      'Info dari GSA: sesi Tumbling Dasar pada Kamis, 5 Maret pukul 16:00 dibatalkan. ',
      'Info dari GSA: sesi Tumbling Dasar pada Kamis, 5 Maret pukul 16:00 dibatalkan. ',
    ])
    expect(scheduling.get(s.id).coaches).toHaveLength(2)
  })

  test('a coach who is also a holder of a Member in it gets one notice', async () => {
    const { session, cancel, outbox, member, citra, budi, staff, assignment } = await setup()
    const s = session({ coachIds: [budi.id, citra.id] }, [])
    const kirana = member('Kirana', citra.id)
    assignment.assign(staff.id, s.id, kirana.id)
    expect((await cancel(s.id)).body.notified).toBe(2)
    expect(outbox().map((m) => m.target)).toEqual([budi.id, citra.id])
  })

  test('nobody is told about a session that has already ended; one under way, yes', async () => {
    const { session, cancel, outbox } = await setup()
    const ended = session({ date: '2026-03-04', startTime: '09:00', endTime: '10:00' }) // ends now
    expect((await cancel(ended.id)).body).toMatchObject({
      notified: 0,
      session: { status: 'cancelled' },
    })
    expect(outbox()).toEqual([])
    const under = session({ date: '2026-03-04', startTime: '09:00', endTime: '10:01' })
    expect((await cancel(under.id)).body.notified).toBe(3)
  })

  test('a reason of 200 characters is fine; 201 is refused and nothing happens', async () => {
    const { session, cancel, outbox, scheduling } = await setup()
    const s = session()
    const long = await cancel(s.id, ` ${'x'.repeat(201)} `)
    expect([long.status, long.body.details[0].path]).toEqual([422, '/reason'])
    expect(scheduling.get(s.id).status).toBe('scheduled')
    expect(outbox()).toEqual([])
    expect((await cancel(s.id, ` ${'x'.repeat(200)} `)).status).toBe(200)
  })

  test('not twice, not once attendance is taken, not an unknown session', async () => {
    const { session, cancel, call, budi } = await setup()
    const s = session()
    await cancel(s.id)
    const again = await cancel(s.id)
    expect([again.status, again.body.code]).toEqual([409, 'session_cancelled'])
    const held = session({ date: '2026-03-04', startTime: '08:00', endTime: '09:00' }, [])
    await call('POST', '/sessions/attendance', { sessionId: held.id, marks: [] }, budi.id)
    const done = await cancel(held.id)
    expect([done.status, done.body.code]).toEqual([409, 'not_cancellable'])
    expect((await cancel('nope')).status).toBe(404)
  })

  test('staff only; over MCP it asks for confirmation', async () => {
    const { session, cancel, operations, budi, sari, staff } = await setup()
    const s = session()
    expect((await cancel(s.id, undefined, budi.id)).status).toBe(403)
    expect((await cancel(s.id, undefined, sari.id)).status).toBe(403)
    const actor = { accountId: staff.id, roles: ['staff' as const] }
    const unconfirmed = await operations.callTool('sessions_cancel', actor, { id: s.id })
    expect(unconfirmed).toMatchObject({
      ok: false,
      status: 400,
      body: { code: 'confirm_required' },
    })
    const done = (await operations.callTool('sessions_cancel', actor, {
      id: s.id,
      confirm: true,
    })) as Json
    expect(done.value.session.status).toBe('cancelled')
  })
})

describe('reminders (SCH-9)', () => {
  test('within the reminder hours: one per holder naming their Members, one per coach', async () => {
    const { session, jobs, outbox, sari, tono, budi } = await setup()
    const s = session({ date: '2026-03-05', startTime: '10:00' }) // 24 hours ahead exactly
    session({ date: '2026-03-05', startTime: '10:01', endTime: '11:00' }) // a minute too far
    session({ date: '2026-03-04', startTime: '10:00', endTime: '10:30' }) // starting now
    await jobs.tick()
    const occ = `session:${s.id}:${s.startsAt}`
    expect(outbox()).toEqual([
      {
        type: 'session.reminder',
        to: '+6281200000005',
        body: 'Pengingat dari GSA: Ayu dan Zahra ada sesi Tumbling Dasar pada Kamis, 5 Maret pukul 10:00 bersama Coach Budi.',
        target: sari.id,
        occurrence: occ,
      },
      {
        type: 'session.reminder',
        to: '+6281200000006',
        body: 'Pengingat dari GSA: Bima ada sesi Tumbling Dasar pada Kamis, 5 Maret pukul 10:00 bersama Coach Budi.',
        target: tono.id,
        occurrence: occ,
      },
      {
        type: 'session.reminderCoach',
        to: '+6281200000003',
        body: 'Pengingat dari GSA: Anda melatih Tumbling Dasar pada Kamis, 5 Maret pukul 10:00 (3 peserta).',
        target: budi.id,
        occurrence: occ,
      },
    ])
  })

  test('running again sends nothing new; a later tick picks up sessions that came into range', async () => {
    const { session, jobs, outbox, clock, notices } = await setup()
    session({ date: '2026-03-05', startTime: '09:00' })
    await jobs.tick()
    expect(outbox()).toHaveLength(3)
    expect(notices.remind(clock.now())).toBe(0)
    await jobs.tick()
    clock.advance(15 * 60_000)
    await jobs.tick()
    expect(outbox()).toHaveLength(3)
    session({ date: '2026-03-05', startTime: '10:15' }, [])
    clock.advance(15 * 60_000)
    await jobs.tick()
    expect(outbox().map((m) => m.type)).toEqual([
      'session.reminder',
      'session.reminder',
      'session.reminderCoach',
      'session.reminderCoach',
    ])
  })

  test('from the tick’s own time: a session that started minutes ago is not reminded about', async () => {
    const { session, jobs, outbox, clock } = await setup()
    clock.advance(7 * 60_000) // 10:07, in the 10:00 slot
    session({ date: '2026-03-04', startTime: '10:05', endTime: '11:00' })
    await jobs.tick()
    expect(outbox()).toEqual([])
  })

  test('cancelled and completed sessions are not reminded about', async () => {
    const { session, cancel, notices, outbox } = await setup()
    await cancel(session({ startTime: '09:00' }).id)
    const before = outbox().length
    const done = session({ startTime: '08:00', endTime: '08:30' })
    h.sqlite.run(`update class_sessions set status = 'completed' where id = '${done.id}'`)
    expect(notices.remind(new Date(NOW))).toBe(0)
    expect(outbox()).toHaveLength(before)
  })

  test('a session moved to another time is reminded about again', async () => {
    const { session, notices, outbox, scheduling } = await setup()
    const s = session({ startTime: '09:00' }, [])
    expect(notices.remind(new Date(NOW))).toBe(1)
    scheduling.update(s.id, { startTime: '09:30' })
    expect(notices.remind(new Date(NOW))).toBe(1)
    expect(outbox().map((m) => m.body)).toEqual([
      'Pengingat dari GSA: Anda melatih Tumbling Dasar pada Kamis, 5 Maret pukul 09:00 (0 peserta).',
      'Pengingat dari GSA: Anda melatih Tumbling Dasar pada Kamis, 5 Maret pukul 09:30 (0 peserta).',
    ])
  })

  test('the owner’s reminder hours apply', async () => {
    const { session, notices, settings } = await setup()
    session({ date: '2026-03-06', startTime: '09:00' }, [])
    expect(notices.remind(new Date(NOW))).toBe(0)
    settings.update({ sessionReminderHours: 48 })
    expect(notices.remind(new Date(NOW))).toBe(1)
  })
})

describe('message text', () => {
  test('names joined the Indonesian way', () => {
    expect([
      nameList([]),
      nameList(['Ayu']),
      nameList(['Ayu', 'Bima']),
      nameList(['Ayu', 'Bima', 'Citra']),
    ]).toEqual(['', 'Ayu', 'Ayu dan Bima', 'Ayu, Bima dan Citra'])
  })

  test('dates in Bahasa Indonesia, whatever the server’s timezone', () => {
    const tz = process.env.TZ
    process.env.TZ = 'America/New_York'
    try {
      expect(messageDate('2026-03-01')).toBe('Minggu, 1 Maret')
      expect(messageDate('2026-12-31')).toBe('Kamis, 31 Desember')
    } finally {
      process.env.TZ = tz
    }
  })
})
