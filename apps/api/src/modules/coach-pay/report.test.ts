import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { buildApp } from '../../app'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { createTestDb, TEST_ARGON2 } from '../../platform/test-utils'
import { SESSION_COOKIE } from '../identity/routes'
import { type PayReport, reportCsv } from './report'

const BOM = String.fromCharCode(0xfeff)

let h: DbHandle
beforeEach(() => {
  h = createTestDb()
})
afterEach(() => h.close())

/** Tuesday 10 March 2026, 10:00 in Jakarta: the week of 2–8 March is over. */
const NOW = '2026-03-10T03:00:00Z'

async function setup() {
  const clock = new FakeClock(NOW)
  const built = buildApp({ db: h.db, clock, argon2: TEST_ARGON2 })
  built.settings.update({ timezone: 'Asia/Jakarta', clubName: 'Klub Lentur' })
  const make = (phone: string, name: string, roles: ('owner' | 'staff' | 'coach' | 'holder')[]) =>
    built.identity.createAccount({ phone, name, roles, pin: '1234' })
  const owner = await make('+6281200000001', 'Pemilik', ['owner'])
  const staff = await make('+6281200000002', 'Staf Ani', ['staff'])
  const budi = await make('+6281200000003', 'Coach Budi', ['coach'])
  const citra = await make('+6281200000004', 'Coach Citra', ['coach'])
  const dewi = await make('+6281200000007', 'Coach Dewi', ['coach'])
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
    durationMinutes: 45,
    capacity: 1,
    coachIds: [budi.id],
  })
  built.rates.setDefault(owner.id, 'group', 100_000)
  built.rates.setCoach(owner.id, budi.id, 'private', 200_000)
  const actor = { accountId: staff.id, roles: ['staff'] as const }
  /** A completed session (club-local date and time). */
  const done = (
    classId: string,
    date: string,
    startTime: string,
    over: Record<string, unknown> = {},
  ) => {
    const id = built.scheduling.create({ classId, date, startTime, ...over }).id
    built.attendance.submit(actor, id, [])
    return id
  }
  const call = async (path: string, who: string) => {
    const res = await built.app.handle(
      new Request(`http://club.test/api${path}`, {
        headers: { cookie: `${SESSION_COOKIE}=${built.identity.signIn(who)}` },
      }),
    )
    return res
  }
  const outbox = () =>
    h.db.$client
      .query(
        `select to_phone, body, occurrence from outbound_messages where type = 'coach.weeklySummary' order by id`,
      )
      .values()
  return { ...built, clock, owner, staff, budi, citra, dewi, group, privat, done, call, outbox }
}

/** What the report says per coach: [name, sessions, minutes, amount, unrated, per class type]. */
const shape = (r: PayReport) =>
  r.coaches.map((c) => [
    c.coach.name,
    c.sessions,
    c.minutes,
    c.amount,
    c.unrated,
    c.classTypes.map((t) => [t.classType.id, t.sessions, t.minutes, t.amount, t.unrated]),
  ])

describe('weekly report (PAY-3)', () => {
  test('per coach and class type, the sum of that week’s pay rows', async () => {
    const { payReport, group, privat, done } = await setup()
    done(group.id, '2026-03-02', '09:00') // Monday
    done(group.id, '2026-03-04', '16:00', { endTime: '17:30' })
    done(privat.id, '2026-03-05', '10:00')
    done(privat.id, '2026-03-08', '23:00') // Sunday night: still this week
    done(group.id, '2026-03-01', '09:00') // the Sunday before
    done(group.id, '2026-03-09', '00:30') // the next Monday
    const report = payReport.week('2026-03-04')
    expect([report.startDate, report.endDate, report.timezone]).toEqual([
      '2026-03-02',
      '2026-03-08',
      'Asia/Jakarta',
    ])
    expect(shape(report)).toEqual([
      [
        'Coach Budi',
        4,
        240,
        550_000,
        0,
        [
          ['group', 2, 150, 250_000, 0],
          ['private', 2, 90, 300_000, 0],
        ],
      ],
      ['Coach Citra', 2, 150, 250_000, 0, [['group', 2, 150, 250_000, 0]]],
    ])
    expect(report.totals).toEqual({ sessions: 6, minutes: 390, amount: 800_000, unrated: 0 })
    // It matches the rows themselves.
    const [sum] = h.db.$client
      .query(
        `select count(*), sum(minutes), sum(amount_minor) from coach_session_pay where starts_at >= '2026-03-01T17:00:00.000Z' and starts_at < '2026-03-08T17:00:00.000Z'`,
      )
      .values()
    expect(sum).toEqual([6, 390, 800_000])
  })

  test('coaches by name, and their class types by name', async () => {
    const { payReport, catalog, identity, owner, rates, budi, done } = await setup()
    // Created last, named first; a class type whose id sorts before "group".
    const andi = await identity.createAccount({
      phone: '+6281200000009',
      name: 'Coach Andi',
      roles: ['coach'],
      pin: '1234',
    })
    const zumba = catalog.createType({ name: 'Zumba', defaultCapacity: 10, isBillable: true })
    rates.setDefault(owner.id, zumba.id, 60_000)
    const k = catalog.createClass({
      name: 'Zumba Pagi',
      classTypeId: zumba.id,
      durationMinutes: 60,
      capacity: 10,
      coachIds: [budi.id, andi.id],
    })
    const g = catalog.createClass({
      name: 'Grup',
      classTypeId: 'group',
      durationMinutes: 60,
      capacity: 10,
      coachIds: [budi.id],
    })
    done(k.id, '2026-03-03', '07:00')
    done(g.id, '2026-03-03', '09:00')
    const report = payReport.week('2026-03-03')
    expect(
      report.coaches.map((c) => [c.coach.name, c.classTypes.map((t) => t.classType.name)]),
    ).toEqual([
      ['Coach Andi', ['Zumba']],
      ['Coach Budi', ['Group', 'Zumba']],
    ])
  })

  test('sessions with no rate count, at 0, and are flagged', async () => {
    const { payReport, catalog, dewi, done } = await setup()
    const trial = catalog.createClass({
      name: 'Coba',
      classTypeId: 'trial',
      durationMinutes: 30,
      capacity: 4,
      coachIds: [dewi.id],
    })
    done(trial.id, '2026-03-03', '15:00')
    done(trial.id, '2026-03-04', '15:00')
    expect(shape(payReport.week('2026-03-03'))).toEqual([
      ['Coach Dewi', 2, 60, 0, 2, [['trial', 2, 60, 0, 2]]],
    ])
  })

  test('a week with nothing completed is empty; scheduled and cancelled sessions count nothing', async () => {
    const { payReport, scheduling, notices, group } = await setup()
    scheduling.create({ classId: group.id, date: '2026-03-11', startTime: '09:00' })
    const gone = scheduling.create({ classId: group.id, date: '2026-03-12', startTime: '09:00' })
    notices.cancel(gone.id)
    const report = payReport.week()
    expect(report.startDate).toBe('2026-03-09')
    expect(report.coaches).toEqual([])
    expect(report.totals).toEqual({ sessions: 0, minutes: 0, amount: 0, unrated: 0 })
  })

  test('admins read it over the API; coaches cannot; a bad date is refused', async () => {
    const { group, done, call, staff, budi } = await setup()
    done(group.id, '2026-03-02', '09:00')
    const res = await call('/admin/pay/report?week=2026-03-08', staff.id)
    expect(res.status).toBe(200)
    expect(((await res.json()) as PayReport).totals).toEqual({
      sessions: 2,
      minutes: 120,
      amount: 200_000,
      unrated: 0,
    })
    expect((await call('/admin/pay/report?week=2026-03-08', budi.id)).status).toBe(403)
    expect((await call('/admin/pay/report?week=8-3-2026', staff.id)).status).toBe(422)
    expect((await call('/admin/pay/report?week=2026-02-30', staff.id)).status).toBe(422)
  })
})

describe('CSV export (PAY-3)', () => {
  const report: PayReport = {
    startDate: '2026-03-02',
    endDate: '2026-03-08',
    timezone: 'Asia/Jakarta',
    coaches: [
      {
        coach: { id: 'c1', name: 'Budi, S.Pd.' },
        sessions: 3,
        minutes: 150,
        amount: 350_050,
        unrated: 1,
        classTypes: [
          {
            classType: { id: 'group', name: 'Group' },
            sessions: 2,
            minutes: 100,
            amount: 350_050,
            unrated: 0,
          },
          {
            classType: { id: 'x', name: 'Kelas "Spesial"' },
            sessions: 1,
            minutes: 50,
            amount: 0,
            unrated: 1,
          },
        ],
      },
      {
        coach: { id: 'c2', name: '=HYPERLINK("x")' },
        sessions: 1,
        minutes: 60,
        amount: 100_000,
        unrated: 0,
        classTypes: [
          {
            classType: { id: 'group', name: '-Group' },
            sessions: 1,
            minutes: 60,
            amount: 100_000,
            unrated: 0,
          },
        ],
      },
    ],
    totals: { sessions: 4, minutes: 210, amount: 450_050, unrated: 1 },
  }

  test('a row per coach and class type, then the total; quoted and formula-safe', () => {
    expect(reportCsv(report, 'IDR')).toBe(
      `${BOM}Pelatih,Jenis kelas,Sesi,Jam,Sesi tanpa tarif,Jumlah (IDR)\r\n` +
        '"Budi, S.Pd.",Group,2,1.67,0,350050\r\n' +
        '"Budi, S.Pd.","Kelas ""Spesial""",1,0.83,1,0\r\n' +
        `"'=HYPERLINK(""x"")",'-Group,1,1,0,100000\r\n` +
        'Total,,4,3.5,1,450050\r\n',
    )
  })

  test('English headings, and two decimals for a currency with cents', () => {
    const lines = reportCsv(report, 'USD', 'en').split('\r\n')
    expect(lines[0]).toBe(
      `${BOM}Coach,Class type,Sessions,Hours,Sessions without a rate,Amount (USD)`,
    )
    expect(lines[1]).toBe('"Budi, S.Pd.",Group,2,1.67,0,3500.50')
    expect(lines[4]).toBe('Total,,4,3.5,1,4500.50')
  })

  test('downloaded as a file by admins, for the week asked', async () => {
    const { group, done, call, owner, budi } = await setup()
    done(group.id, '2026-03-02', '09:00')
    const res = await call('/admin/pay/report.csv?week=2026-03-04&lang=en', owner.id)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8')
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="coach-hours-2026-03-02.csv"',
    )
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    const text = await res.text()
    expect(text.split('\r\n').slice(1)).toEqual([
      'Coach Budi,Group,1,1,0,100000',
      'Coach Citra,Group,1,1,0,100000',
      'Total,,2,2,0,200000',
      '',
    ])
    expect((await call('/admin/pay/report.csv', budi.id)).status).toBe(403)
  })
})

describe('weekly coach summary (PAY-4)', () => {
  test('sends last week’s, for each coach with sessions, and never twice', async () => {
    const { group, privat, done, jobs, clock, outbox, coachSummaries } = await setup()
    done(group.id, '2026-03-02', '09:00')
    done(privat.id, '2026-03-05', '10:00', { endTime: '11:30' })
    done(privat.id, '2026-03-06', '10:00')
    expect(coachSummaries.send('2026-03-09')).toBe(2)
    expect(outbox()).toEqual([
      [
        '+6281200000003',
        'Ringkasan minggu 2 Mar 2026 – 8 Mar 2026 dari Klub Lentur: 3 sesi, 3,25 jam mengajar, pendapatan Rp 550.000.',
        expect.stringMatching(/^coach-week:.+:2026-03-02$/),
      ],
      [
        '+6281200000004',
        'Ringkasan minggu 2 Mar 2026 – 8 Mar 2026 dari Klub Lentur: 1 sesi, 1 jam mengajar, pendapatan Rp 100.000.',
        expect.stringMatching(/^coach-week:.+:2026-03-02$/),
      ],
    ])
    expect(coachSummaries.send('2026-03-09')).toBe(0)
    clock.set('2026-03-09T01:00:00Z')
    await jobs.tick()
    expect(outbox()).toHaveLength(2)
  })

  test('the job runs on Monday 08:00 club time, for the week before', async () => {
    const { group, done, jobs, clock, outbox } = await setup()
    done(group.id, '2026-03-02', '09:00')
    clock.set('2026-03-09T00:59:00Z') // Monday 07:59: the slot before is last Monday's
    await jobs.tick()
    expect(outbox()).toEqual([])
    clock.set('2026-03-09T01:00:00Z')
    await jobs.tick()
    expect(outbox().map((m) => m[2])).toEqual([
      expect.stringMatching(/:2026-03-02$/),
      expect.stringMatching(/:2026-03-02$/),
    ])
  })
})
