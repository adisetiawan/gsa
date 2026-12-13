import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { buildApp } from '../../app'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { createTestDb, TEST_ARGON2 } from '../../platform/test-utils'
import { SESSION_COOKIE } from '../identity/routes'
import { periodDescription, periodToRun } from './billing-run'
import { chargeFor } from './proration'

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
  built.settings.update({
    timezone: 'Asia/Jakarta',
    billingDay: 1,
    invoiceDueDays: 7,
    siblingDiscountPct: 10,
  })
  const make = (phone: string, name: string, roles: ('staff' | 'holder')[]) =>
    built.identity.createAccount({ phone, name, roles, pin: '1234' })
  const staff = await make('+6281200000002', 'Staf Ani', ['staff'])
  const sari = await make('+6281200000005', 'Ibu Sari', ['holder'])
  const tono = await make('+6281300000006', 'Pak Tono', ['holder'])
  const member = (name: string, holder: string, isKid = true) =>
    built.members.add(holder, {
      name,
      dateOfBirth: isKid ? '2017-05-06' : '1988-01-02',
      gender: 'female',
      isKid,
      emergencyName: 'Wali',
      emergencyPhone: '081200000009',
    })
  const ayu = member('Ayu', sari.id)
  const zahra = member('Zahra', sari.id)
  const ibu = member('Ibu Sari', sari.id, false)
  const bima = member('Bima', tono.id)
  const type = (name: string, priceMinor: number) =>
    built.membershipTypes.create({ name, kind: 'period', priceMinor, classTypeIds: ['group'] })
  const monthly = type('Bulanan', 450_000)
  const basic = type('Dasar', 300_000)
  const pack = built.membershipTypes.create({
    name: 'Paket 10',
    kind: 'pack',
    priceMinor: 2_500_000,
    classTypeIds: ['private'],
    credits: 10,
    validDays: 90,
  })
  const assign = (memberId: string, typeId: string, startDate: string, endDate?: string | null) =>
    built.memberships.assign(staff.id, {
      memberId,
      membershipTypeId: typeId,
      startDate,
      ...(endDate !== undefined ? { endDate } : {}),
    }).membership
  const call = async (method: string, path: string, body?: unknown) => {
    const headers = new Headers({ cookie: `${SESSION_COOKIE}=${built.identity.signIn(staff.id)}` })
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
  /** Every invoice, oldest first, with its lines as [kind, description, member name, amount]. */
  const all = async () => {
    const list = (await call('GET', '/admin/invoices?limit=200')).body.items.reverse()
    return Promise.all(
      list.map(async (i: Json) => {
        const d = (await call('GET', `/admin/invoices/one?id=${i.id}`)).body
        return {
          ...d,
          rows: d.lines.map((l: Json) => [l.kind, l.description, l.member?.name ?? null, l.amount]),
        }
      }),
    )
  }
  return {
    ...built,
    clock,
    call,
    all,
    assign,
    staff,
    sari,
    tono,
    ayu,
    zahra,
    ibu,
    bima,
    monthly,
    basic,
    pack,
  }
}

describe('assigning a period Membership (BIL-4)', () => {
  test('mid-period: its own invoice, prorated by days, issued at once', async () => {
    const { assign, all, ayu, monthly, sari, staff, events } = await setup()
    const seen: unknown[] = []
    events.on('invoice.issued', (e) => void seen.push(e), { phase: 'afterCommit' })
    const m = assign(ayu.id, monthly.id, '2026-03-10')
    const [inv] = await all()
    expect(inv).toMatchObject({
      number: 'INV-2026-0001',
      status: 'issued',
      account: { id: sari.id },
      issueDate: '2026-03-04',
      dueDate: '2026-03-11',
      total: 319_355,
    })
    expect(inv.rows).toEqual([
      ['period', 'Bulanan · 10 Mar 2026 – 31 Mar 2026 (prorata 22/31 hari)', 'Ayu', 319_355],
    ])
    expect(inv.lines[0].membershipId).toBe(m.id)
    const by = h.sqlite.query('select created_by as by from invoices').get()
    expect(by).toEqual({ by: staff.id })
    expect(seen).toEqual([{ invoiceId: inv.id, accountId: sari.id }])
  })

  test('from the next billing day: nothing now, the run bills it', async () => {
    const { assign, all, ayu, monthly } = await setup()
    assign(ayu.id, monthly.id, '2026-04-01')
    expect(await all()).toEqual([])
  })

  test('back-dated: one invoice catching up to this period; a single kid has no discount', async () => {
    const { assign, all, ayu, monthly } = await setup()
    assign(ayu.id, monthly.id, '2026-01-20')
    const [inv] = await all()
    expect(inv.rows).toEqual([
      ['period', 'Bulanan · 20 Jan 2026 – 31 Jan 2026 (prorata 12/31 hari)', 'Ayu', 174_194],
      ['period', 'Bulanan · 1 Feb 2026 – 28 Feb 2026', 'Ayu', 450_000],
      ['period', 'Bulanan · 1 Mar 2026 – 31 Mar 2026', 'Ayu', 450_000],
    ])
  })

  test('a pack gets no period line (its own invoice is T30’s), nor does a free period type', async () => {
    const { assign, all, ayu, pack, membershipTypes } = await setup()
    assign(ayu.id, pack.id, '2026-03-10')
    const free = membershipTypes.create({
      name: 'Gratis',
      kind: 'period',
      priceMinor: 0,
      classTypeIds: ['group'],
    })
    assign(ayu.id, free.id, '2026-03-10')
    expect((await all()).flatMap((i) => i.rows.map((r: Json) => r[0]))).toEqual(['pack'])
  })

  test('if the invoice cannot be made, the Membership is not assigned either', async () => {
    const { assign, ayu, monthly } = await setup()
    h.sqlite.exec(
      `create trigger refuse before insert on invoices begin select raise(abort, 'refused'); end`,
    )
    expect(() => assign(ayu.id, monthly.id, '2026-03-10')).toThrow('refused')
    expect(h.sqlite.query('select count(*) as n from memberships').get()).toEqual({ n: 0 })
  })
})

describe('the billing-day run (BIL-3, BIL-5)', () => {
  async function family() {
    const s = await setup()
    s.assign(s.ayu.id, s.basic.id, '2026-04-01')
    s.assign(s.zahra.id, s.monthly.id, '2026-04-01')
    s.assign(s.ibu.id, s.monthly.id, '2026-04-01')
    s.assign(s.bima.id, s.basic.id, '2026-04-01')
    s.clock.set('2026-03-31T17:30:00Z') // 00:30 on 1 April in Jakarta
    return s
  }

  test('one invoice per Account for the coming period; siblings discounted; adults not', async () => {
    const { billingRun, all, sari, tono } = await family()
    expect(billingRun.run('2026-04-01')).toBe(2)
    const [first, second] = await all()
    const bySari = first.account.id === sari.id ? first : second
    const byTono = first.account.id === sari.id ? second : first
    expect(bySari).toMatchObject({
      status: 'issued',
      issueDate: '2026-04-01',
      dueDate: '2026-04-08',
    })
    expect(bySari.rows).toEqual([
      ['period', 'Dasar · 1 Apr 2026 – 30 Apr 2026', 'Ayu', 300_000],
      ['period', 'Bulanan · 1 Apr 2026 – 30 Apr 2026', 'Ibu Sari', 450_000],
      ['period', 'Bulanan · 1 Apr 2026 – 30 Apr 2026', 'Zahra', 450_000],
      ['discount', 'Diskon saudara 10% · Ayu', 'Ayu', -30_000],
    ])
    expect(bySari.total).toBe(1_170_000)
    expect(byTono.account.id).toBe(tono.id)
    expect(byTono.rows).toEqual([['period', 'Dasar · 1 Apr 2026 – 30 Apr 2026', 'Bima', 300_000]])
  })

  test('running again issues nothing; nor after the invoice was voided', async () => {
    const { billingRun, all, call } = await family()
    billingRun.run('2026-04-01')
    expect(billingRun.run('2026-04-01')).toBe(0)
    const [inv] = await all()
    await call('POST', '/admin/invoices/void', { id: inv.id })
    expect(billingRun.run('2026-04-01')).toBe(0)
    expect(await all()).toHaveLength(2)
  })

  test('which Memberships: started by the billing day, not ended before it, period kind only', async () => {
    const { assign, billingRun, all, clock, ayu, zahra, bima, monthly, basic, pack } = await setup()
    assign(ayu.id, monthly.id, '2026-03-01', '2026-03-31') // ended the day before: billed in March only
    assign(zahra.id, monthly.id, '2026-03-01', '2026-04-01') // ends on the billing day: billed in full
    assign(zahra.id, basic.id, '2026-04-02') // starts after it: its own prorated invoice instead
    assign(bima.id, pack.id, '2026-03-01') // a pack: never in the run
    const before = (await all()).length
    clock.set('2026-03-31T17:30:00Z')
    billingRun.run('2026-04-01')
    const invoices = await all()
    expect(invoices).toHaveLength(before + 1)
    expect(invoices.at(-1).rows).toEqual([
      ['period', 'Bulanan · 1 Apr 2026 – 30 Apr 2026', 'Zahra', 450_000],
    ])
  })

  test('a period already billed on assignment is left out; with nothing left, no invoice', async () => {
    const { assign, billingRun, all, clock, ayu, zahra, monthly, basic } = await setup()
    clock.set('2026-03-31T17:05:00Z') // 00:05 on the billing day, before the run
    assign(ayu.id, monthly.id, '2026-04-01')
    expect((await all())[0].rows).toEqual([
      ['period', 'Bulanan · 1 Apr 2026 – 30 Apr 2026', 'Ayu', 450_000],
    ])
    expect(billingRun.run('2026-04-01')).toBe(0)
    assign(zahra.id, basic.id, '2026-03-01') // back-dated on the billing day: March and April at once
    expect((await all())[1].rows).toEqual([
      ['period', 'Dasar · 1 Mar 2026 – 31 Mar 2026', 'Zahra', 300_000],
      ['period', 'Dasar · 1 Apr 2026 – 30 Apr 2026', 'Zahra', 300_000],
    ])
    expect(billingRun.run('2026-04-01')).toBe(0)
  })

  test('a Membership starting after the billing day is not the run’s, even when its own invoice was voided', async () => {
    const { assign, billingRun, all, call, clock, ayu, monthly } = await setup()
    assign(ayu.id, monthly.id, '2026-04-02')
    const [own] = await all()
    await call('POST', '/admin/invoices/void', { id: own.id })
    clock.set('2026-03-31T17:30:00Z')
    expect(billingRun.run('2026-04-01')).toBe(0)
  })

  test('but a voided assignment invoice does not count: the run bills that period', async () => {
    const { assign, billingRun, all, call, clock, ayu, monthly } = await setup()
    clock.set('2026-03-31T17:05:00Z')
    assign(ayu.id, monthly.id, '2026-04-01')
    const [own] = await all()
    await call('POST', '/admin/invoices/void', { id: own.id })
    expect(billingRun.run('2026-04-01')).toBe(1)
    expect((await all()).at(-1).rows).toEqual([
      ['period', 'Bulanan · 1 Apr 2026 – 30 Apr 2026', 'Ayu', 450_000],
    ])
  })

  test('staff editing an assignment invoice keeps its period: still not billed twice', async () => {
    const { assign, billingRun, all, call, ayu, monthly } = await setup()
    const m = assign(ayu.id, monthly.id, '2026-03-01')
    const [own] = await all()
    const res = await call('PATCH', '/admin/invoices', {
      id: own.id,
      lines: [
        {
          description: 'Bulanan Maret (disesuaikan)',
          amount: 400_000,
          memberId: ayu.id,
          membershipId: m.id,
        },
        { description: 'Seragam', amount: 150_000, memberId: ayu.id },
      ],
    })
    expect(res.body.lines.map((l: Json) => l.kind)).toEqual(['period', 'manual'])
    expect(billingRun.run('2026-03-01')).toBe(0)
  })

  test('editing keeps each period of a catch-up invoice, in order', async () => {
    const { assign, billingRun, all, call, clock, ayu, monthly } = await setup()
    const m = assign(ayu.id, monthly.id, '2026-01-20') // January (part), February, March
    const [own] = await all()
    await call('PATCH', '/admin/invoices', {
      id: own.id,
      lines: own.lines.map((l: Json) => ({
        description: l.description,
        amount: 100_000,
        memberId: ayu.id,
        membershipId: m.id,
      })),
    })
    clock.set('2026-03-31T17:30:00Z')
    for (const period of ['2026-02-01', '2026-03-01']) expect(billingRun.run(period)).toBe(0)
  })

  test('an edited discount line without a Membership becomes a manual one', async () => {
    const { billingRun, all, call } = await family()
    billingRun.run('2026-04-01')
    const inv = (await all()).find((i) => i.rows.some((r: Json) => r[0] === 'discount'))
    const res = await call('PATCH', '/admin/invoices', {
      id: inv.id,
      lines: inv.lines.map((l: Json) => ({
        description: l.description,
        amount: l.amount,
        memberId: l.member?.id ?? null,
        membershipId: l.membershipId,
      })),
    })
    expect(res.body.lines.map((l: Json) => l.kind)).toEqual([
      'period',
      'period',
      'period',
      'manual',
    ])
  })

  test('sibling ranking by subtotal; a kid with two period Memberships adds both up', async () => {
    const { assign, billingRun, all, clock, ayu, zahra, monthly, basic } = await setup()
    assign(ayu.id, basic.id, '2026-04-01')
    assign(ayu.id, basic.id, '2026-04-01')
    assign(zahra.id, monthly.id, '2026-04-01')
    clock.set('2026-03-31T17:30:00Z')
    billingRun.run('2026-04-01')
    expect((await all())[0].rows.at(-1)).toEqual([
      'discount',
      'Diskon saudara 10% · Zahra',
      'Zahra',
      -45_000,
    ])
  })

  test('the discount follows the setting; 0% adds no line', async () => {
    const { billingRun, all, settings } = await family()
    settings.update({ siblingDiscountPct: 0 })
    billingRun.run('2026-04-01')
    expect((await all()).flatMap((i) => i.rows).filter((r: Json) => r[0] === 'discount')).toEqual(
      [],
    )
  })

  test('a late run is due from the billing day', async () => {
    const { billingRun, all, clock } = await family()
    clock.set('2026-04-03T03:00:00Z')
    billingRun.run('2026-04-01')
    expect((await all())[0]).toMatchObject({ issueDate: '2026-04-03', dueDate: '2026-04-08' })
  })

  test('but never before today', async () => {
    const { billingRun, all, clock, settings } = await family()
    settings.update({ invoiceDueDays: 0 })
    clock.set('2026-04-03T03:00:00Z')
    billingRun.run('2026-04-01')
    expect((await all())[0]).toMatchObject({ issueDate: '2026-04-03', dueDate: '2026-04-03' })
  })
})

describe('the daily job (BIL-3)', () => {
  test.each<[string, string | null, number, string | null]>([
    ['2026-04-01', '2026-03-31', 1, '2026-04-01'],
    ['2026-04-01', null, 1, '2026-04-01'],
    ['2026-04-02', '2026-04-01', 1, null],
    ['2026-04-03', '2026-03-31', 1, '2026-04-01'], // down over the billing day: catch up
    ['2026-04-03', null, 1, null], // the first run ever: only on the billing day
    ['2026-03-20', '2026-03-19', 15, null],
    ['2026-03-15', '2026-03-14', 15, '2026-03-15'],
  ])('on %s, last run %s, billing day %i → %s', (slot, last, day, expected) => {
    expect(periodToRun(slot, last, day)).toBe(expected)
  })

  test('runs just after midnight on the billing day, once', async () => {
    const s = await setup()
    s.assign(s.ayu.id, s.monthly.id, '2026-04-01')
    s.clock.set('2026-03-31T17:29:00Z') // 00:29 in Jakarta: not yet
    await s.jobs.tick()
    expect(await s.all()).toEqual([])
    s.clock.set('2026-03-31T17:30:00Z')
    await s.jobs.tick()
    await s.jobs.tick()
    expect((await s.all()).map((i) => i.number)).toEqual(['INV-2026-0001'])
    s.clock.set('2026-04-01T17:30:00Z') // the next day: nothing
    await s.jobs.tick()
    expect(await s.all()).toHaveLength(1)
  })
})

describe('line wording', () => {
  test('a period across the new year, and a whole period without "prorata"', () => {
    const period = { startDate: '2026-12-28', endDate: '2027-01-28', days: 31 }
    expect(periodDescription('Bulanan', chargeFor(450_000, period, '2026-12-28'))).toBe(
      'Bulanan · 28 Des 2026 – 27 Jan 2027',
    )
    expect(periodDescription('Bulanan', chargeFor(450_000, period, '2027-01-27'))).toBe(
      'Bulanan · 27 Jan 2027 – 27 Jan 2027 (prorata 1/31 hari)',
    )
  })
})
