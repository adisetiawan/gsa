import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { buildApp } from '../../app'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { createTestDb, TEST_ARGON2 } from '../../platform/test-utils'
import { SESSION_COOKIE } from '../identity/routes'
import { FakeGateway, type WhatsAppGateway } from '../messaging/gateway'
import { gatewayState } from '../messaging/operations'

// biome-ignore lint/suspicious/noExplicitAny: test helper over many response shapes
type Json = any

let h: DbHandle
beforeEach(() => {
  h = createTestDb()
})
afterEach(() => h.close())

/** Wednesday 4 March 2026, 10:00 in Jakarta: this week is 2–8 March, next 9–15 March. */
const NOW = '2026-03-04T03:00:00Z'

async function setup(gateway: WhatsAppGateway | null = new FakeGateway()) {
  const clock = new FakeClock(NOW)
  const built = buildApp({ db: h.db, clock, argon2: TEST_ARGON2, gateway: gateway ?? undefined })
  built.settings.update({ timezone: 'Asia/Jakarta' })
  const make = (phone: string, name: string, roles: ('owner' | 'staff' | 'coach' | 'holder')[]) =>
    built.identity.createAccount({ phone, name, roles, pin: '1234' })
  const owner = await make('+6281200000001', 'Pemilik', ['owner'])
  const staff = await make('+6281200000002', 'Staf Ani', ['staff'])
  const budi = await make('+6281200000003', 'Coach Budi', ['coach'])
  const sari = await make('+6281200000005', 'Ibu Sari', ['holder'])
  const tono = await make('+6281200000006', 'Pak Tono', ['holder'])
  const call = async (path: string, who: string) => {
    const res = await built.app.handle(
      new Request(`http://club.test/api${path}`, {
        headers: { cookie: `${SESSION_COOKIE}=${built.identity.signIn(who)}` },
      }),
    )
    return { status: res.status, body: (await res.json().catch(() => null)) as Json }
  }
  return { ...built, clock, owner, staff, budi, sari, tono, call }
}

/** A club with something on every card. */
async function busyClub() {
  const s = await setup()
  const {
    members,
    membershipTypes,
    memberships,
    catalog,
    scheduling,
    leave,
    attendance,
    assignment,
  } = s
  const { owner, staff, budi, sari, tono, clock } = s
  const kid = (accountId: string, name: string) =>
    members.add(accountId, {
      name,
      dateOfBirth: '2017-05-06',
      gender: 'female',
      isKid: true,
      emergencyName: 'Sari',
      emergencyPhone: '081200000005',
    })
  // Two pending registrations; three active Members across two types (one holds both).
  kid(sari.id, 'Baru Satu')
  kid(tono.id, 'Baru Dua')
  const [ayu, bima, citra] = [kid(sari.id, 'Ayu'), kid(sari.id, 'Bima'), kid(tono.id, 'Citra')]
  const free = membershipTypes.create({
    name: 'Gratis',
    kind: 'period',
    priceMinor: 0,
    classTypeIds: ['free'],
  })
  const monthly = membershipTypes.create({
    name: 'Bulanan',
    kind: 'period',
    priceMinor: 300_000,
    classTypeIds: ['group'],
  })
  const old = membershipTypes.create({
    name: 'Lama',
    kind: 'period',
    priceMinor: 0,
    classTypeIds: ['free'],
  })
  // Listed with nobody: an active type. Not listed: an archived type nobody holds.
  membershipTypes.create({ name: 'Kosong', kind: 'period', priceMinor: 0, classTypeIds: ['free'] })
  const gone = membershipTypes.create({
    name: 'Usang',
    kind: 'period',
    priceMinor: 0,
    classTypeIds: ['free'],
  })
  membershipTypes.setArchived(gone.id, true)
  for (const m of [ayu, bima, citra])
    memberships.assign(staff.id, {
      memberId: m.id,
      membershipTypeId: free.id,
      startDate: '2026-03-01',
    })
  memberships.assign(staff.id, {
    memberId: citra.id,
    membershipTypeId: monthly.id,
    startDate: '2026-03-01',
  })
  // Archived after Bima got it: still listed, as someone holds it.
  memberships.assign(staff.id, {
    memberId: bima.id,
    membershipTypeId: old.id,
    startDate: '2026-03-01',
  })
  membershipTypes.setArchived(old.id, true)

  // Sessions: Budi on leave on Friday (this week) and next Tuesday.
  const k = catalog.createClass({
    name: 'Tumbling',
    classTypeId: 'group',
    durationMinutes: 60,
    capacity: 10,
    coachIds: [budi.id],
  })
  const at = (date: string, startTime = '16:00') =>
    scheduling.create({ classId: k.id, date, startTime }).id
  at('2026-03-06')
  at('2026-03-06', '18:00')
  at('2026-03-10')
  at('2026-03-16') // the week after next: not counted
  at('2026-03-05') // Thursday: Budi is not on leave, so it needs no cover
  leave.create(budi.id, { kind: 'day', date: '2026-03-06', reason: 'Sakit' })
  leave.create(budi.id, { kind: 'day', date: '2026-03-10', reason: 'Urusan' })
  leave.create(budi.id, { kind: 'day', date: '2026-03-16', reason: 'Cuti' })

  // A session this morning: Ayu and Bima attended a group class with no Membership covering it.
  s.rates.setDefault(owner.id, 'group', 100_000)
  const morning = at('2026-03-04', '08:00')
  assignment.assign(staff.id, morning, ayu.id)
  assignment.assign(staff.id, morning, bima.id)
  attendance.submit({ accountId: staff.id, roles: ['staff'] }, morning, [
    { memberId: ayu.id, status: 'present' },
    { memberId: bima.id, status: 'present' },
  ])

  // Invoices: Citra's monthly one (from assigning), plus two more; the shirt, part paid, goes overdue.
  const shirt = s.invoices.create(staff.id, {
    accountId: sari.id,
    lines: [{ description: 'Kaos', amount: 150_000 }],
    issue: true,
    dueDate: '2026-03-05',
  })
  s.invoices.pay(staff.id, { invoiceId: shirt.id, amount: 50_000, method: 'Tunai' })
  s.invoices.create(staff.id, {
    accountId: tono.id,
    lines: [{ description: 'Tas', amount: 80_000 }],
    issue: true,
  })
  s.invoices.create(staff.id, {
    accountId: tono.id,
    lines: [{ description: 'Draf', amount: 1 }],
    issue: false,
  })

  // Failed messages: two this week, one 8 days ago (outside the window).
  const ids = h.db.$client
    .query('select id from outbound_messages order by id')
    .values()
    .map((r) => r[0])
  h.db.$client.run(
    `update outbound_messages set status = 'failed', last_error = 'not on WhatsApp' where id in (?, ?)`,
    [ids[0] as number, ids[1] as number],
  )
  h.db.$client.run(
    `update outbound_messages set status = 'failed', created_at = '2026-02-26T03:00:00.000Z' where id = ?`,
    [ids[2] as number],
  )
  // The older row failed later: newest first goes by time, not by id.
  h.db.$client.run(
    `update outbound_messages set created_at = '2026-03-04T04:00:00.000Z' where id = ?`,
    [ids[0] as number],
  )

  clock.set('2026-03-06T03:00:00Z') // Friday: the shirt invoice is overdue
  return { ...s, free, monthly, old }
}

describe('dashboard overview (DSH-1)', () => {
  test('every card counts what the list it links to shows', async () => {
    const { call, staff, free, monthly } = await busyClub()
    const { status, body: o } = await call('/admin/dashboard', staff.id)
    expect(status).toBe(200)

    expect(o.pendingRegistrations).toBe(
      (await call('/admin/members?status=pending', staff.id)).body.total,
    )
    for (const t of o.membersByType) {
      const list = await call(
        `/admin/members?status=active&membershipTypeId=${t.membershipType.id}`,
        staff.id,
      )
      expect(t.count).toBe(list.body.total)
    }
    for (const week of [o.needsCover.thisWeek, o.needsCover.nextWeek]) {
      const grid = (await call(`/admin/sessions?week=${week.startDate}`, staff.id)).body
      expect(week.count).toBe(
        grid.items.filter((x: Json) => x.status === 'scheduled' && x.onLeave.length > 0).length,
      )
    }
    const unpaid = (await call('/admin/invoices?status=issued', staff.id)).body
    expect(o.invoices.unpaid).toEqual({ count: unpaid.total, balance: unpaid.sums.balance })
    const overdue = (await call('/admin/invoices?overdue=true', staff.id)).body
    expect(o.invoices.overdue).toEqual({ count: overdue.total, balance: overdue.sums.balance })
    expect(o.uncoveredAttendance).toBe(
      (await call('/admin/credits/uncovered', staff.id)).body.total,
    )
    expect(o.failedMessages.count).toBe((await call('/admin/messages/failed', staff.id)).body.total)
    const report = (await call('/admin/pay/report', staff.id)).body
    expect(o.coachHours).toEqual({ startDate: report.startDate, ...report.totals })

    // And what those are, here.
    expect(o).toMatchObject({
      pendingRegistrations: 2,
      needsCover: {
        thisWeek: { startDate: '2026-03-02', count: 2 },
        nextWeek: { startDate: '2026-03-09', count: 1 },
      },
      invoices: { unpaid: { count: 3, balance: 480_000 }, overdue: { count: 1, balance: 100_000 } },
      uncoveredAttendance: 2,
      failedMessages: { count: 2 },
      gateway: 'stopped',
      coachHours: {
        startDate: '2026-03-02',
        sessions: 1,
        minutes: 60,
        amount: 100_000,
        unrated: 0,
      },
    })
    // Archived types only when someone still holds them; a Member with two types counts in both.
    expect(o.membersByType.map((t: Json) => [t.membershipType.name, t.count])).toEqual([
      ['Bulanan', 1],
      ['Gratis', 3],
      ['Kosong', 0],
      ['Lama', 1],
    ])
    expect([free.id, monthly.id]).toContain(o.membersByType[0].membershipType.id)
  })

  test('an empty club: all zero', async () => {
    const { call, owner } = await setup(null)
    expect((await call('/admin/dashboard', owner.id)).body).toEqual({
      pendingRegistrations: 0,
      needsCover: {
        thisWeek: { startDate: '2026-03-02', count: 0 },
        nextWeek: { startDate: '2026-03-09', count: 0 },
      },
      invoices: { unpaid: { count: 0, balance: 0 }, overdue: { count: 0, balance: 0 } },
      uncoveredAttendance: 0,
      failedMessages: { count: 0 },
      gateway: 'not_configured',
      coachHours: { startDate: '2026-03-02', sessions: 0, minutes: 0, amount: 0, unrated: 0 },
      membersByType: [],
    })
  })

  test('a session that needs cover stops counting once cancelled or completed', async () => {
    const { call, staff, scheduling, notices } = await busyClub()
    const friday = scheduling.week('2026-03-06').items.filter((x) => x.onLeave.length > 0)
    notices.cancel(friday[0]?.id as string)
    expect((await call('/admin/dashboard', staff.id)).body.needsCover.thisWeek.count).toBe(1)
  })

  test('admins only', async () => {
    const { call, budi, sari } = await setup()
    for (const who of [budi.id, sari.id]) {
      expect((await call('/admin/dashboard', who)).status).toBe(403)
      expect((await call('/admin/messages/failed', who)).status).toBe(403)
    }
  })
})

describe('failed messages (DSH-1, ADR 0008)', () => {
  test('the last 7 days, newest first, with the error', async () => {
    const { call, staff } = await busyClub()
    const { body } = await call('/admin/messages/failed', staff.id)
    expect(body).toMatchObject({ days: 7, since: '2026-02-27T03:00:00.000Z', total: 2 })
    // The first two queued in busyClub: Citra's monthly invoice, then a leave alert. Same time: newest id first.
    expect(body.items.map((m: Json) => [m.type, m.to, m.lastError, m.attempts])).toEqual([
      ['invoice.issued', '+6281200000006', 'not on WhatsApp', 0],
      ['leave.notice', '+6281200000001', 'not on WhatsApp', 0],
    ])
    expect(body.items[1].body).toContain('Coach Budi mengajukan izin')
  })

  test('exactly 7 days back is still in', async () => {
    const { call, staff, messaging, clock } = await setup()
    messaging.enqueue({
      type: 'coach.weeklySummary',
      to: '+6281200000003',
      vars: { club: 'K', week: 'w', sessions: '1', hours: '1', earnings: 'Rp 1' },
      target: 'x',
      occurrence: 'y',
    })
    h.db.$client.run(`update outbound_messages set status = 'failed'`)
    clock.set('2026-03-11T03:00:00Z')
    expect((await call('/admin/messages/failed', staff.id)).body.total).toBe(1)
    clock.set('2026-03-11T03:00:00.001Z')
    expect((await call('/admin/messages/failed', staff.id)).body.total).toBe(0)
  })
})

describe('the club week, not the UTC one', () => {
  test('Monday 06:00 in Jakarta is still Sunday in UTC: the dashboard is on the new week', async () => {
    const { call, owner, clock } = await setup(null)
    clock.set('2026-03-08T23:00:00Z')
    const o = (await call('/admin/dashboard', owner.id)).body
    expect([
      o.needsCover.thisWeek.startDate,
      o.needsCover.nextWeek.startDate,
      o.coachHours.startDate,
    ]).toEqual(['2026-03-09', '2026-03-16', '2026-03-09'])
  })
})

describe('the lists behind the cards, paged (MCP-5 pages them too)', () => {
  test('failed messages: a page of the newest, the next page after it, and the count of all', async () => {
    const { messaging } = await busyClub()
    const first = messaging.recentFailures(1)
    const second = messaging.recentFailures(1, 1)
    expect([first.items.length, first.total, second.total]).toEqual([1, 2, 2])
    expect([first.items[0]?.type, second.items[0]?.type]).toEqual([
      'invoice.issued',
      'leave.notice',
    ])
  })

  test('attendance without a membership: the next page starts after the first', async () => {
    const { credits } = await busyClub()
    const names = (offset: number) => credits.uncovered(1, offset).items.map((i) => i.member.name)
    expect([names(0), names(1), names(2)]).toEqual([['Ayu'], ['Bima'], []])
  })
})

describe('gateway state on the dashboard', () => {
  test('working, down, or too slow to wait for', async () => {
    const gw = new FakeGateway()
    gw.info = { state: 'working', account: { phone: '+62812', name: 'Klub' } }
    expect(await gatewayState(gw)()).toBe('working')
    gw.down = true
    expect(await gatewayState(gw)()).toBe('unreachable')
    class SlowGateway extends FakeGateway {
      override async status() {
        await new Promise((resolve) => setTimeout(resolve, 200))
        return this.info
      }
    }
    const slow = new SlowGateway()
    const started = Date.now()
    expect(await gatewayState(slow, 20)()).toBe('unreachable')
    expect(Date.now() - started).toBeLessThan(150)
    expect(await gatewayState(undefined)()).toBe('not_configured')
  })
})
