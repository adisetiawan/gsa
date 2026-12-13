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
  const sari = await make('+6281200000005', 'Ibu Sari', ['holder'])
  const actor = { accountId: staff.id, roles: ['staff'] as const }
  const klass = (name: string, classTypeId: string) =>
    built.catalog.createClass({
      name,
      classTypeId,
      durationMinutes: 60,
      capacity: 10,
      coachIds: [budi.id],
    })
  const group = klass('Tumbling Dasar', 'group')
  const privat = klass('Privat Ayu', 'private')
  const trial = klass('Coba Gratis', 'trial')
  const packType = (
    name: string,
    over: {
      credits?: number
      validDays?: number
      absent?: boolean
      price?: number
      types?: string[]
    } = {},
  ) =>
    built.membershipTypes.create({
      name,
      kind: 'pack',
      priceMinor: over.price ?? 400_000,
      credits: over.credits ?? 8,
      validDays: over.validDays ?? 60,
      absentConsumesCredit: over.absent ?? false,
      classTypeIds: over.types ?? ['group'],
    })
  const monthly = built.membershipTypes.create({
    name: 'Bulanan',
    kind: 'period',
    priceMinor: 450_000,
    classTypeIds: ['group'],
  })
  const ayu = built.members.add(sari.id, {
    name: 'Ayu',
    dateOfBirth: '2017-05-06',
    gender: 'female',
    isKid: true,
    emergencyName: 'Sari',
    emergencyPhone: '081200000005',
  })
  // Active (a Membership for Free classes only), so she can join sessions, yet not covered for Group.
  built.memberships.assign(staff.id, {
    memberId: ayu.id,
    membershipTypeId: built.membershipTypes.create({
      name: 'Kelas Gratis',
      kind: 'period',
      priceMinor: 0,
      classTypeIds: ['free'],
    }).id,
    startDate: '2026-01-01',
  })
  const assign = (
    membershipTypeId: string,
    startDate: string,
    memberId = ayu.id,
    endDate?: string,
  ) => built.memberships.assign(staff.id, { memberId, membershipTypeId, startDate, endDate })
  /** A session of that class at 09:00 on `date` (by default today, started already), with Ayu in it. */
  const session = (classId = group.id, date = '2026-03-04') => {
    const s = built.scheduling.create({ classId, date, startTime: '09:00' })
    built.assignment.assign(staff.id, s.id, ayu.id)
    return s.id
  }
  const mark = (sessionId: string, status: 'present' | 'absent') =>
    built.attendance.submit(actor, sessionId, [{ memberId: ayu.id, status }])
  const change = (sessionId: string, status: 'present' | 'absent', remark = '') =>
    built.attendance.update(actor, sessionId, [{ memberId: ayu.id, status, remark }])
  /** Credits left per pack Membership id. */
  const left = () =>
    Object.fromEntries(built.credits.forMember(ayu.id).map((p) => [p.membershipId, p.left]))
  const ledger = () =>
    h.db.$client
      .query('select kind, amount, membership_id, session_id from credit_entries order by rowid')
      .values()
  const flagged = () => built.credits.uncovered().items.map((f) => [f.sessionId, f.member.name])
  const call = async (path: string, who = staff.id) => {
    const res = await built.app.handle(
      new Request(`http://club.test/api${path}`, {
        headers: { cookie: `${SESSION_COOKIE}=${built.identity.signIn(who)}` },
      }),
    )
    return { status: res.status, body: (await res.json().catch(() => null)) as Json }
  }
  return {
    ...built,
    clock,
    staff,
    budi,
    sari,
    group,
    privat,
    trial,
    monthly,
    ayu,
    packType,
    assign,
    session,
    mark,
    change,
    left,
    ledger,
    flagged,
    call,
  }
}

const invoicesOf = (accountId: string) =>
  h.db.$client
    .query(
      `select i.state, i.created_by, i.period_start, l.kind, l.description, l.amount_minor, l.membership_id
       from invoices i join invoice_lines l on l.invoice_id = i.id where i.account_id = ? order by i.rowid, l.position`,
    )
    .values(accountId)

describe('assigning a pack (BIL-6)', () => {
  test('grants its credits and issues its invoice, in the assignment', async () => {
    const { assign, packType, sari, staff, ledger, left } = await setup()
    const pack = packType('Paket 8x', { credits: 8, validDays: 30 })
    const m = assign(pack.id, '2026-03-10').membership
    expect(ledger()).toEqual([['grant', 8, m.id, null]])
    expect(left()).toEqual({ [m.id]: 8 })
    expect(invoicesOf(sari.id)).toEqual([
      [
        'issued',
        staff.id,
        null,
        'pack',
        'Paket 8x · 8 sesi, berlaku 10 Mar 2026 – 8 Apr 2026',
        400_000,
        m.id,
      ],
    ])
  })

  test('a free pack gets its credits and no invoice', async () => {
    const { assign, packType, sari, left } = await setup()
    const m = assign(packType('Paket Gratis', { price: 0, credits: 2 }).id, '2026-03-04').membership
    expect(left()).toEqual({ [m.id]: 2 })
    expect(invoicesOf(sari.id)).toEqual([])
  })

  test('if the invoice fails, neither the pack nor its credits are kept', async () => {
    const { assign, packType, ayu, memberships, ledger } = await setup()
    const pack = packType('Paket 8x')
    h.db.$client.exec(
      `create trigger no_invoices before insert on invoices begin select raise(abort, 'nope'); end`,
    )
    expect(() => assign(pack.id, '2026-03-04')).toThrow()
    expect(memberships.listForMember(ayu.id).map((m) => m.type.name)).toEqual(['Kelas Gratis'])
    expect(ledger()).toEqual([])
  })

  test('a period Membership gets no credits', async () => {
    const { assign, monthly, ledger } = await setup()
    assign(monthly.id, '2026-03-01')
    expect(ledger()).toEqual([])
  })
})

describe('using credits (BIL-7)', () => {
  test('present uses a credit from the pack; the ledger records the session', async () => {
    const { assign, packType, session, mark, left, ledger, flagged } = await setup()
    const m = assign(packType('Paket 8x').id, '2026-03-01').membership
    const s = session()
    mark(s, 'present')
    expect(left()).toEqual({ [m.id]: 7 })
    expect(ledger().at(-1)).toEqual(['consume', -1, m.id, s])
    expect(flagged()).toEqual([])
  })

  test('the pack ending soonest is used, then the earliest start; an empty one is passed over', async () => {
    const { assign, packType, session, mark, left } = await setup()
    const late = assign(packType('Paket A', { validDays: 60 }).id, '2026-03-01').membership
    const soon = assign(packType('Paket B', { validDays: 30 }).id, '2026-03-01').membership
    const sameEndLaterStart = assign(
      packType('Paket C', { validDays: 29 }).id,
      '2026-03-02',
    ).membership
    // B ends 30 Mar; C starts a day later and also ends 30 Mar: B, the earlier start, goes first.
    mark(session(), 'present')
    expect(left()).toEqual({ [late.id]: 8, [soon.id]: 7, [sameEndLaterStart.id]: 8 })
    const one = assign(
      packType('Paket D', { validDays: 10, credits: 1 }).id,
      '2026-03-01',
    ).membership
    mark(session(undefined, '2026-03-04'), 'present')
    mark(session(undefined, '2026-03-04'), 'present')
    // D (ends 10 Mar) had one credit; the next falls back to B.
    expect(left()).toEqual({ [late.id]: 8, [soon.id]: 6, [sameEndLaterStart.id]: 8, [one.id]: 0 })
  })

  test('only a pack allowing the class type, within its dates, is eligible', async () => {
    const { assign, packType, session, mark, privat, left, flagged, clock } = await setup()
    const groupOnly = assign(packType('Paket Grup').id, '2026-03-01').membership
    const ended = assign(
      packType('Paket Privat Lama', { types: ['private'], validDays: 3 }).id,
      '2026-03-01',
    ).membership
    const coming = assign(
      packType('Paket Privat Baru', { types: ['private'] }).id,
      '2026-03-05',
    ).membership
    const s = session(privat.id)
    mark(s, 'present')
    expect(left()).toEqual({ [groupOnly.id]: 8, [ended.id]: 8, [coming.id]: 8 })
    expect(flagged()).toEqual([[s, 'Ayu']])
    // On its last day (3 March) the old one still counts.
    clock.set('2026-03-03T03:00:00Z')
    const last = session(privat.id, '2026-03-03')
    mark(last, 'present')
    expect(left()[ended.id]).toBe(7)
  })

  test('a period Membership covering the class type comes first: no credit is used', async () => {
    const { assign, packType, monthly, session, mark, privat, left, flagged } = await setup()
    assign(monthly.id, '2026-03-01')
    const m = assign(packType('Paket', { types: ['group', 'private'] }).id, '2026-03-01').membership
    mark(session(), 'present')
    expect(left()).toEqual({ [m.id]: 8 })
    // Not covering this class type: the pack pays.
    mark(session(privat.id), 'present')
    expect(left()).toEqual({ [m.id]: 7 })
    expect(flagged()).toEqual([])
  })

  test('absent uses a credit only when the pack says so', async () => {
    const { assign, packType, session, mark, left, flagged } = await setup()
    const keeps = assign(packType('Paket Longgar', { validDays: 20 }).id, '2026-03-01').membership
    mark(session(), 'absent')
    expect(left()).toEqual({ [keeps.id]: 8 })
    const strict = assign(
      packType('Paket Ketat', { absent: true, validDays: 40 }).id,
      '2026-03-01',
    ).membership
    // The strict pack is used for an absence, though the other ends sooner.
    mark(session(), 'absent')
    expect(left()).toEqual({ [keeps.id]: 8, [strict.id]: 7 })
    expect(flagged()).toEqual([])
  })

  test('a free or trial session uses no credit and is never flagged', async () => {
    const { assign, packType, session, mark, trial, left, flagged } = await setup()
    const m = assign(packType('Paket', { types: ['group', 'trial'] }).id, '2026-03-01').membership
    mark(session(trial.id), 'present')
    expect(left()).toEqual({ [m.id]: 8 })
    expect(flagged()).toEqual([])
  })

  test('submitting over HTTP runs it in the same transaction', async () => {
    const { assign, packType, session, left, staff, ayu, app, identity } = await setup()
    const m = assign(packType('Paket').id, '2026-03-01').membership
    const s = session()
    const res = await app.handle(
      new Request('http://club.test/api/sessions/attendance', {
        method: 'POST',
        headers: {
          cookie: `${SESSION_COOKIE}=${identity.signIn(staff.id)}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ sessionId: s, marks: [{ memberId: ayu.id, status: 'present' }] }),
      }),
    )
    expect(res.status).toBe(200)
    expect(left()).toEqual({ [m.id]: 7 })
  })
})

describe('correcting attendance (BIL-7)', () => {
  test('present to absent reverses the credit; back to present uses one again', async () => {
    const { assign, packType, session, mark, change, left, ledger, credits, ayu } = await setup()
    const m = assign(packType('Paket').id, '2026-03-01').membership
    const s = session()
    mark(s, 'present')
    change(s, 'absent')
    expect(left()).toEqual({ [m.id]: 8 })
    expect(ledger().slice(1)).toEqual([
      ['consume', -1, m.id, s],
      ['reverse', 1, m.id, s],
    ])
    change(s, 'present')
    expect(left()).toEqual({ [m.id]: 7 })
    expect(credits.forMember(ayu.id)[0]).toMatchObject({ granted: 8, used: 1, left: 7 })
  })

  test('a reverse names the consume it undoes', async () => {
    const { assign, packType, session, mark, change } = await setup()
    assign(packType('Paket').id, '2026-03-01')
    const s = session()
    mark(s, 'present')
    change(s, 'absent')
    const [row] = h.db.$client
      .query(
        `select r.reverses_id = c.id from credit_entries r join credit_entries c on c.kind = 'consume' where r.kind = 'reverse'`,
      )
      .values()
    expect(row).toEqual([1])
  })

  test('when the pack counts absences, present to absent keeps the credit', async () => {
    const { assign, packType, session, mark, change, left, ledger } = await setup()
    const m = assign(packType('Paket Ketat', { absent: true }).id, '2026-03-01').membership
    const s = session()
    mark(s, 'present')
    change(s, 'absent')
    expect(left()).toEqual({ [m.id]: 7 })
    expect(ledger()).toHaveLength(2)
  })

  test('absent to present uses a credit', async () => {
    const { assign, packType, session, mark, change, left } = await setup()
    const m = assign(packType('Paket').id, '2026-03-01').membership
    const s = session()
    mark(s, 'absent')
    change(s, 'present')
    expect(left()).toEqual({ [m.id]: 7 })
  })

  test('a remark alone changes nothing', async () => {
    const { assign, packType, session, mark, change, ledger } = await setup()
    assign(packType('Paket').id, '2026-03-01')
    const s = session()
    mark(s, 'present')
    change(s, 'present', 'Hebat!')
    expect(ledger()).toHaveLength(2)
  })

  test('a Member added after submission and marked present uses a credit', async () => {
    const {
      assign,
      packType,
      change,
      left,
      attendance,
      staff,
      scheduling,
      group,
      assignment,
      ayu,
    } = await setup()
    const m = assign(packType('Paket').id, '2026-03-01').membership
    const s = scheduling.create({ classId: group.id, date: '2026-03-04', startTime: '09:00' }).id
    attendance.submit({ accountId: staff.id, roles: ['staff'] }, s, [])
    assignment.assign(staff.id, s, ayu.id)
    change(s, 'present')
    expect(left()).toEqual({ [m.id]: 7 })
  })

  test('a credit kept on correction stays with its pack, even if another now ends sooner', async () => {
    const { assign, packType, session, mark, change, left } = await setup()
    const first = assign(
      packType('Paket Ketat', { absent: true, validDays: 40 }).id,
      '2026-03-01',
    ).membership
    const s = session()
    mark(s, 'present')
    const sooner = assign(
      packType('Paket Pendek', { absent: true, validDays: 10 }).id,
      '2026-03-01',
    ).membership
    change(s, 'absent')
    expect(left()).toEqual({ [first.id]: 7, [sooner.id]: 8 })
  })
})

describe('two Members in a session', () => {
  test('each Member’s credit and flag are their own; a session settles only its own marks', async () => {
    const t = await setup()
    const zahra = t.members.add(t.sari.id, {
      name: 'Zahra',
      dateOfBirth: '2018-02-02',
      gender: 'female',
      isKid: true,
      emergencyName: 'Sari',
      emergencyPhone: '081200000005',
    })
    const pack = t.packType('Paket')
    const ayuPack = t.assign(pack.id, '2026-03-01').membership
    const zahraPack = t.assign(pack.id, '2026-03-01', zahra.id).membership
    const actor = { accountId: t.staff.id, roles: ['staff'] as const }
    const s = t.scheduling.create({
      classId: t.group.id,
      date: '2026-03-04',
      startTime: '09:00',
    }).id
    t.assignment.assign(t.staff.id, s, t.ayu.id)
    t.assignment.assign(t.staff.id, s, zahra.id)
    t.attendance.submit(actor, s, [
      { memberId: t.ayu.id, status: 'present' },
      { memberId: zahra.id, status: 'present' },
    ])
    t.attendance.update(actor, s, [{ memberId: zahra.id, status: 'absent' }])
    const leftOf = (memberId: string) =>
      Object.fromEntries(t.credits.forMember(memberId).map((p) => [p.membershipId, p.left]))
    expect(leftOf(t.ayu.id)).toEqual({ [ayuPack.id]: 7 })
    expect(leftOf(zahra.id)).toEqual({ [zahraPack.id]: 8 })
    // Another session, Zahra alone: Ayu's mark in the first is not settled again.
    const other = t.scheduling.create({
      classId: t.group.id,
      date: '2026-03-04',
      startTime: '09:30',
    }).id
    t.assignment.assign(t.staff.id, other, zahra.id)
    t.attendance.submit(actor, other, [{ memberId: zahra.id, status: 'present' }])
    expect(leftOf(t.ayu.id)).toEqual({ [ayuPack.id]: 7 })
    expect(leftOf(zahra.id)).toEqual({ [zahraPack.id]: 7 })
  })

  test('assigning one Member a pack leaves another’s flag and uses none of it', async () => {
    const t = await setup()
    const zahra = t.members.add(t.sari.id, {
      name: 'Zahra',
      dateOfBirth: '2018-02-02',
      gender: 'female',
      isKid: true,
      emergencyName: 'Sari',
      emergencyPhone: '081200000005',
    })
    const freeOnly = t.membershipTypes.create({
      name: 'Gratis Zahra',
      kind: 'period',
      priceMinor: 0,
      classTypeIds: ['free'],
    })
    t.assign(freeOnly.id, '2026-01-01', zahra.id)
    const s = t.scheduling.create({
      classId: t.group.id,
      date: '2026-03-04',
      startTime: '09:00',
    }).id
    t.assignment.assign(t.staff.id, s, zahra.id)
    t.attendance.submit({ accountId: t.staff.id, roles: ['staff'] }, s, [
      { memberId: zahra.id, status: 'present' },
    ])
    const m = t.assign(t.packType('Paket').id, '2026-03-01').membership
    expect(t.flagged()).toEqual([[s, 'Zahra']])
    expect(t.left()).toEqual({ [m.id]: 8 })
  })

  test('clearing one Member’s flag keeps the other’s', async () => {
    const t = await setup()
    const zahra = t.members.add(t.sari.id, {
      name: 'Zahra',
      dateOfBirth: '2018-02-02',
      gender: 'female',
      isKid: true,
      emergencyName: 'Sari',
      emergencyPhone: '081200000005',
    })
    t.assign(t.monthly.id, '2026-03-01', zahra.id)
    t.memberships.update(t.memberships.listForMember(zahra.id)[0]?.id as string, {
      endDate: '2026-03-01',
    })
    const actor = { accountId: t.staff.id, roles: ['staff'] as const }
    const s = t.scheduling.create({
      classId: t.group.id,
      date: '2026-03-04',
      startTime: '09:00',
    }).id
    t.assignment.assign(t.staff.id, s, t.ayu.id)
    t.assignment.assign(t.staff.id, s, zahra.id)
    t.attendance.submit(actor, s, [
      { memberId: t.ayu.id, status: 'present' },
      { memberId: zahra.id, status: 'present' },
    ])
    expect(t.flagged()).toEqual([
      [s, 'Ayu'],
      [s, 'Zahra'],
    ])
    t.attendance.update(actor, s, [{ memberId: zahra.id, status: 'absent' }])
    expect(t.flagged()).toEqual([[s, 'Ayu']])
  })
})

describe('attended without a Membership (BIL-7)', () => {
  test('present with no cover is flagged; the flag follows corrections', async () => {
    const { session, mark, change, flagged, assign, packType, left } = await setup()
    const s = session()
    mark(s, 'present')
    expect(flagged()).toEqual([[s, 'Ayu']])
    change(s, 'absent')
    expect(flagged()).toEqual([])
    change(s, 'present')
    expect(flagged()).toEqual([[s, 'Ayu']])
    // A pack assigned afterwards (back-dated) pays at once, and corrections keep it that way.
    const m = assign(packType('Paket').id, '2026-03-01').membership
    change(s, 'absent')
    change(s, 'present')
    expect(flagged()).toEqual([])
    expect(left()).toEqual({ [m.id]: 7 })
  })

  test('a back-dated monthly Membership clears the flag at once, using no credit', async () => {
    const { session, mark, flagged, assign, monthly, packType, left, ledger } = await setup()
    const m = assign(packType('Paket Privat', { types: ['private'] }).id, '2026-03-01').membership
    const s = session()
    mark(s, 'present')
    expect(flagged()).toEqual([[s, 'Ayu']])
    assign(monthly.id, '2026-03-01')
    expect(flagged()).toEqual([])
    expect(left()).toEqual({ [m.id]: 8 })
    expect(ledger()).toHaveLength(1)
  })

  test('a back-dated pack pays for flagged attendance at once', async () => {
    const { session, mark, flagged, assign, packType, left, clock } = await setup()
    clock.set('2026-03-05T03:00:00Z')
    const a = session(undefined, '2026-03-04')
    const b = session(undefined, '2026-03-05')
    mark(a, 'present')
    mark(b, 'present')
    expect(flagged()).toHaveLength(2)
    // One credit, two flagged sessions: one is paid for, the other stays flagged.
    const m = assign(packType('Paket', { credits: 1 }).id, '2026-03-01').membership
    expect(left()).toEqual({ [m.id]: 0 })
    expect(flagged()).toHaveLength(1)
  })

  test('a Membership that does not cover the flagged session leaves the flag', async () => {
    const { session, mark, flagged, assign, packType } = await setup()
    const s = session()
    mark(s, 'present')
    assign(packType('Paket Nanti').id, '2026-03-05')
    expect(flagged()).toEqual([[s, 'Ayu']])
  })

  test('absent with no cover is not flagged', async () => {
    const { session, mark, flagged } = await setup()
    mark(session(), 'absent')
    expect(flagged()).toEqual([])
  })

  test('an expired pack does not cover: flagged', async () => {
    const { assign, packType, session, mark, flagged, left } = await setup()
    const m = assign(packType('Paket', { validDays: 2 }).id, '2026-03-01').membership
    const s = session()
    mark(s, 'present')
    expect(flagged()).toEqual([[s, 'Ayu']])
    expect(left()).toEqual({ [m.id]: 8 })
  })

  test('moving a pack’s end date moves when its credits expire', async () => {
    const { assign, packType, session, mark, flagged, left, memberships } = await setup()
    const m = assign(packType('Paket', { validDays: 2 }).id, '2026-03-01').membership
    memberships.update(m.id, { endDate: '2026-03-04' })
    const s = session()
    mark(s, 'present')
    expect(flagged()).toEqual([])
    expect(left()).toEqual({ [m.id]: 7 })
  })

  test('a used-up pack does not cover: flagged', async () => {
    const { assign, packType, session, mark, flagged } = await setup()
    assign(packType('Paket', { credits: 1 }).id, '2026-03-01')
    mark(session(), 'present')
    const second = session()
    mark(second, 'present')
    expect(flagged()).toEqual([[second, 'Ayu']])
  })

  test('the list is newest session first, with the class and the count', async () => {
    const { session, mark, flagged, credits, clock } = await setup()
    clock.set('2026-03-05T03:00:00Z')
    const older = session(undefined, '2026-03-04')
    const newer = session(undefined, '2026-03-05')
    mark(newer, 'present')
    mark(older, 'present')
    expect(flagged()).toEqual([
      [newer, 'Ayu'],
      [older, 'Ayu'],
    ])
    const list = credits.uncovered(1)
    expect(list.total).toBe(2)
    expect(list.items).toHaveLength(1)
    expect(list.items[0]).toMatchObject({
      className: 'Tumbling Dasar',
      startsAt: '2026-03-05T02:00:00.000Z',
    })
  })
})

describe('credit operations', () => {
  test('staff read a Member’s packs and the flagged attendance; coaches and holders cannot', async () => {
    const { assign, packType, session, mark, call, ayu, budi, sari } = await setup()
    const m = assign(packType('Paket 8x', { validDays: 30 }).id, '2026-03-01').membership
    mark(session(), 'present')
    const packs = await call(`/admin/credits?memberId=${ayu.id}`)
    expect(packs.status).toBe(200)
    expect(packs.body.items).toEqual([
      {
        membershipId: m.id,
        name: 'Paket 8x',
        startDate: '2026-03-01',
        endDate: '2026-03-30',
        granted: 8,
        used: 1,
        left: 7,
      },
    ])
    const none = await call('/admin/credits/uncovered')
    expect(none.body).toEqual({ items: [], total: 0 })
    for (const who of [budi.id, sari.id]) {
      expect((await call(`/admin/credits?memberId=${ayu.id}`, who)).status).toBe(403)
      expect((await call('/admin/credits/uncovered', who)).status).toBe(403)
    }
  })

  test('newest pack first', async () => {
    const { assign, packType, credits, ayu } = await setup()
    const a = assign(packType('Paket A').id, '2026-03-01').membership
    const b = assign(packType('Paket B').id, '2026-03-04').membership
    expect(credits.forMember(ayu.id).map((p) => p.membershipId)).toEqual([b.id, a.id])
  })
})
