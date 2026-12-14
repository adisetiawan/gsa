import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { buildApp } from '../../app'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { createTestDb, TEST_ARGON2 } from '../../platform/test-utils'
import { SESSION_COOKIE } from '../identity/routes'
import { reminderFor } from './jobs'

// biome-ignore lint/suspicious/noExplicitAny: test helper over many response shapes
type Json = any

describe('reminderFor (BIL-10)', () => {
  const inv = { id: 'i1', issueDate: '2026-03-04', dueDate: '2026-03-20' }
  const at = (today: string, over: Partial<typeof inv> = {}, before = 3, every = 7) =>
    reminderFor({ ...inv, ...over }, today, before, every)
  test.each([
    ['2026-03-16', null],
    ['2026-03-17', 'payment.dueReminder invoice:i1:2026-03-20:before'],
    ['2026-03-19', 'payment.dueReminder invoice:i1:2026-03-20:before'],
    ['2026-03-20', 'payment.dueReminder invoice:i1:2026-03-20:due'],
    ['2026-03-21', 'payment.overdue invoice:i1:2026-03-20:overdue:0'],
    ['2026-03-27', 'payment.overdue invoice:i1:2026-03-20:overdue:0'],
    ['2026-03-28', 'payment.overdue invoice:i1:2026-03-20:overdue:1'],
    ['2026-04-04', 'payment.overdue invoice:i1:2026-03-20:overdue:2'],
  ])('on %s: %s', (today, expected) => {
    const r = at(today)
    expect(r ? `${r.type} ${r.occurrence}` : null).toBe(expected)
  })

  test('an invoice issued once the window has opened gets no "before" reminder, but the due-day one', () => {
    expect(at('2026-03-18', { issueDate: '2026-03-18' })).toBeNull()
    expect(at('2026-03-17', { issueDate: '2026-03-17' })).toBeNull()
    expect(at('2026-03-17', { issueDate: '2026-03-16' })?.occurrence).toBe(
      'invoice:i1:2026-03-20:before',
    )
    expect(at('2026-03-20', { issueDate: '2026-03-18' })?.type).toBe('payment.dueReminder')
  })

  test('0 days before: only the due day', () => {
    expect(at('2026-03-19', {}, 0)).toBeNull()
    expect(at('2026-03-20', {}, 0)?.occurrence).toBe('invoice:i1:2026-03-20:due')
  })

  test('overdue every day', () => {
    expect(at('2026-03-21', {}, 3, 1)?.occurrence).toBe('invoice:i1:2026-03-20:overdue:0')
    expect(at('2026-03-22', {}, 3, 1)?.occurrence).toBe('invoice:i1:2026-03-20:overdue:1')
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
  const built = buildApp({ db: h.db, clock, argon2: TEST_ARGON2, appUrl: 'https://klub.test/' })
  built.settings.update({ timezone: 'Asia/Jakarta' })
  const make = (phone: string, name: string, roles: ('owner' | 'staff' | 'coach' | 'holder')[]) =>
    built.identity.createAccount({ phone, name, roles, pin: '1234' })
  const staff = await make('+6281200000002', 'Staf Ani', ['staff'])
  const sari = await make('+6281200000005', 'Ibu Sari', ['holder'])
  const tono = await make('+6281200000006', 'Pak Tono', ['holder'])
  const kid = (holder: string, name: string) =>
    built.members.add(holder, {
      name,
      dateOfBirth: '2017-05-06',
      gender: 'female',
      isKid: true,
      emergencyName: 'Sari',
      emergencyPhone: '081200000005',
    })
  const ayu = kid(sari.id, 'Ayu')
  const budi = kid(tono.id, 'Budi')
  const invoice = (accountId: string, amount = 300_000, issue = true, dueDate?: string) =>
    built.invoices.create(staff.id, {
      accountId,
      lines: [{ description: 'Kaos klub', amount }],
      issue,
      dueDate,
    })
  const outbox = () =>
    h.db.$client
      .query(
        `select type, to_phone, body, occurrence from outbound_messages where type like 'invoice.%' or type like 'payment.%' order by id`,
      )
      .values()
  /** Runs the jobs at 09:00 club time on `date`. */
  const nineAm = async (date: string) => {
    clock.set(`${date}T02:00:00Z`)
    await built.jobs.tick()
  }
  const call = async (path: string, who: string) => {
    const res = await built.app.handle(
      new Request(`http://club.test/api${path}`, {
        headers: { cookie: `${SESSION_COOKIE}=${built.identity.signIn(who)}` },
      }),
    )
    return { status: res.status, body: (await res.json().catch(() => null)) as Json }
  }
  return { ...built, clock, staff, sari, tono, ayu, budi, invoice, outbox, nineAm, call }
}

describe('"invoice issued" message (BIL-10)', () => {
  test('issuing tells the holder once, with the number, amount, due date and link', async () => {
    const { invoice, sari, outbox } = await setup()
    const inv = invoice(sari.id)
    expect(outbox()).toEqual([
      [
        'invoice.issued',
        '+6281200000005',
        `Tagihan INV-2026-0001 dari Gymnastics Club sebesar Rp 300.000 telah terbit, jatuh tempo 11 Mar 2026.\nRincian: https://klub.test/invoices/${inv.id}`.replace(
          'Rp 300.000',
          'Rp 300.000',
        ),
        `invoice:${inv.id}:issued`,
      ],
    ])
  })

  test('a draft is not announced until it is issued; a total of 0 never is', async () => {
    const { invoice, sari, outbox, invoices, staff } = await setup()
    const draft = invoice(sari.id, 300_000, false)
    expect(outbox()).toEqual([])
    invoices.issue(draft.id)
    expect(outbox()).toHaveLength(1)
    invoices.create(staff.id, {
      accountId: sari.id,
      lines: [
        { description: 'Kaos klub', amount: 100_000 },
        { description: 'Diskon', amount: -100_000 },
      ],
      issue: true,
    })
    expect(outbox()).toHaveLength(1)
  })

  test('if issuing fails, no message is left behind', async () => {
    const { invoice, sari, outbox } = await setup()
    h.db.$client.exec(
      `create trigger no_issue before update of state on invoices begin select raise(abort, 'nope'); end`,
    )
    const draft = invoice(sari.id, 300_000, false)
    expect(() => invoice(sari.id)).toThrow()
    expect(draft.status).toBe('draft')
    expect(outbox()).toEqual([])
  })

  test('if something later in the issuing transaction fails, the message goes with it', async () => {
    const { invoice, sari, outbox, events } = await setup()
    events.on(
      'invoice.issued',
      () => {
        throw new Error('later step failed')
      },
      { phase: 'inTransaction' },
    )
    expect(() => invoice(sari.id)).toThrow('later step failed')
    expect(outbox()).toEqual([])
  })

  test('the billing run and an assignment invoice are announced too', async () => {
    const { ayu, membershipTypes, memberships, staff, outbox, settings, clock, jobs } =
      await setup()
    settings.update({ billingDay: 1 })
    const monthly = membershipTypes.create({
      name: 'Bulanan',
      kind: 'period',
      priceMinor: 450_000,
      classTypeIds: ['group'],
    })
    memberships.assign(staff.id, {
      memberId: ayu.id,
      membershipTypeId: monthly.id,
      startDate: '2026-03-10',
    })
    expect(outbox().map((m) => m[0])).toEqual(['invoice.issued'])
    clock.set('2026-03-31T17:30:00Z') // 00:30 on 1 April
    await jobs.tick()
    expect(
      outbox()
        .filter((m) => m[0] === 'invoice.issued')
        .map((m) => [m[0], m[1]]),
    ).toEqual([
      ['invoice.issued', '+6281200000005'],
      ['invoice.issued', '+6281200000005'],
    ])
  })
})

describe('payment reminders (BIL-10)', () => {
  test('3 days before, on the due day, then every 7 days overdue; running twice sends nothing twice', async () => {
    const { invoice, sari, outbox, nineAm } = await setup()
    invoice(sari.id) // due 11 March
    const sent = () =>
      outbox()
        .slice(1)
        .map((m) => m[3])
    await nineAm('2026-03-07')
    expect(sent()).toEqual([])
    await nineAm('2026-03-08')
    await nineAm('2026-03-08')
    await nineAm('2026-03-09')
    expect(sent()).toHaveLength(1)
    await nineAm('2026-03-11')
    await nineAm('2026-03-12')
    await nineAm('2026-03-18')
    await nineAm('2026-03-19')
    expect(
      outbox()
        .slice(1)
        .map((m) => m[0]),
    ).toEqual(['payment.dueReminder', 'payment.dueReminder', 'payment.overdue', 'payment.overdue'])
    expect(sent().at(-1)).toMatch(/:overdue:1$/)
    expect(outbox().at(-1)?.[2]).toContain('sudah lewat jatuh tempo (11 Mar 2026)')
  })

  test('the job counts only what it queued', async () => {
    const { invoice, sari, invoiceMessages } = await setup()
    invoice(sari.id)
    invoice(sari.id, 120_000)
    expect(invoiceMessages.remind('2026-03-11')).toBe(2)
    expect(invoiceMessages.remind('2026-03-11')).toBe(0)
  })

  test('after downtime, the reminder missed is sent once on the next run', async () => {
    const { invoice, sari, outbox, nineAm } = await setup()
    invoice(sari.id)
    await nineAm('2026-03-15')
    await nineAm('2026-03-16')
    expect(
      outbox()
        .slice(1)
        .map((m) => m[3]),
    ).toEqual([expect.stringMatching(/:overdue:0$/)])
  })

  test('paid and void invoices get none; a partly paid one is reminded of what is left', async () => {
    const { invoice, sari, tono, outbox, nineAm, invoices, staff } = await setup()
    const paid = invoice(sari.id)
    invoices.pay(staff.id, { invoiceId: paid.id, amount: 300_000, method: 'Tunai' })
    const voided = invoice(sari.id)
    invoices.void(voided.id)
    const part = invoice(tono.id)
    invoices.pay(staff.id, { invoiceId: part.id, amount: 100_000, method: 'Transfer' })
    invoice(sari.id, 300_000, false) // a draft
    await nineAm('2026-03-11')
    const reminders = outbox().filter((m) => m[0] === 'payment.dueReminder')
    expect(reminders).toHaveLength(1)
    expect(reminders[0]?.[1]).toBe('+6281200000006')
    expect(reminders[0]?.[2]).toContain('Rp 200.000')
  })

  test('a due date moved by staff is reminded about afresh', async () => {
    const { invoice, sari, outbox, nineAm, invoices } = await setup()
    const inv = invoice(sari.id)
    await nineAm('2026-03-11')
    invoices.update(inv.id, { dueDate: '2026-03-25' })
    await nineAm('2026-03-22')
    await nineAm('2026-03-25')
    expect(
      outbox()
        .slice(1)
        .map((m) => m[3]),
    ).toEqual([
      `invoice:${inv.id}:2026-03-11:due`,
      `invoice:${inv.id}:2026-03-25:before`,
      `invoice:${inv.id}:2026-03-25:due`,
    ])
  })

  test('the job runs at 09:00 club time', async () => {
    const { invoice, sari, outbox, clock, jobs, nineAm } = await setup()
    invoice(sari.id)
    await nineAm('2026-03-10') // the "3 days before" one
    clock.set('2026-03-11T01:59:00Z') // 08:59 in Jakarta on the due day
    await jobs.tick()
    expect(outbox()).toHaveLength(2)
    clock.set('2026-03-11T02:00:00Z')
    await jobs.tick()
    expect(outbox()).toHaveLength(3)
  })

  test('the reminder settings are the owner’s', async () => {
    const { invoice, sari, outbox, nineAm, settings } = await setup()
    settings.update({ paymentReminderDaysBefore: 0, overdueReminderEveryDays: 1 })
    invoice(sari.id)
    await nineAm('2026-03-10')
    await nineAm('2026-03-12')
    await nineAm('2026-03-13')
    expect(
      outbox()
        .slice(1)
        .map((m) => String(m[3]).split(':').slice(-2).join(':')),
    ).toEqual(['overdue:0', 'overdue:1'])
  })
})

describe('holder billing (BIL-9)', () => {
  test('a holder sees their own invoices, not drafts nor another family’s, with the balance', async () => {
    const { invoice, sari, tono, call, invoices, staff } = await setup()
    invoice(sari.id, 300_000)
    const second = invoice(sari.id, 150_000)
    invoices.pay(staff.id, { invoiceId: second.id, amount: 50_000, method: 'Tunai' })
    const voided = invoice(sari.id, 99_000)
    invoices.void(voided.id)
    invoice(sari.id, 70_000, false)
    invoice(tono.id, 500_000)
    const res = await call('/invoices', sari.id)
    expect(res.status).toBe(200)
    expect(res.body.items.map((i: Json) => [i.number, i.status, i.balance])).toEqual([
      ['INV-2026-0003', 'void', 99_000],
      ['INV-2026-0002', 'issued', 100_000],
      ['INV-2026-0001', 'issued', 300_000],
    ])
    expect(res.body.balance).toBe(400_000)
  })

  test('newest issue date first, whenever the draft was made', async () => {
    const { invoice, sari, call, invoices, clock } = await setup()
    const older = invoice(sari.id, 100_000, false)
    const newer = invoice(sari.id, 200_000, false)
    clock.set('2026-03-05T03:00:00Z')
    invoices.issue(newer.id)
    clock.set('2026-03-06T03:00:00Z')
    invoices.issue(older.id)
    const res = await call('/invoices', sari.id)
    expect(res.body.items.map((i: Json) => i.id)).toEqual([older.id, newer.id])
  })

  test('one invoice with lines and payments; another family’s or a draft is not found', async () => {
    const { invoice, sari, tono, call, invoices, staff } = await setup()
    const mine = invoice(sari.id, 300_000)
    invoices.pay(staff.id, { invoiceId: mine.id, amount: 100_000, method: 'Transfer BCA' })
    const draft = invoice(sari.id, 70_000, false)
    const theirs = invoice(tono.id)
    const res = await call(`/invoices/one?id=${mine.id}`, sari.id)
    expect(res.status).toBe(200)
    expect(res.body.lines.map((l: Json) => [l.description, l.amount])).toEqual([
      ['Kaos klub', 300_000],
    ])
    expect(res.body.payments).toEqual([
      { id: expect.any(String), amount: 100_000, paidOn: '2026-03-04', method: 'Transfer BCA' },
    ])
    expect(res.body.members).toBeUndefined()
    for (const id of [draft.id, theirs.id, 'nope'])
      expect((await call(`/invoices/one?id=${id}`, sari.id)).status).toBe(404)
  })

  test('pack credits: their own packs still to use, soonest end first', async () => {
    const { sari, ayu, budi, call, membershipTypes, memberships, staff, clock } = await setup()
    const pack = (name: string, validDays: number) =>
      membershipTypes.create({
        name,
        kind: 'pack',
        priceMinor: 0,
        credits: 8,
        validDays,
        absentConsumesCredit: false,
        classTypeIds: ['group'],
      })
    const long = memberships.assign(staff.id, {
      memberId: ayu.id,
      membershipTypeId: pack('Paket 60', 60).id,
      startDate: '2026-03-01',
    }).membership
    const short = memberships.assign(staff.id, {
      memberId: ayu.id,
      membershipTypeId: pack('Paket 10', 10).id,
      startDate: '2026-03-01',
    }).membership
    memberships.assign(staff.id, {
      memberId: ayu.id,
      membershipTypeId: pack('Paket Lama', 2).id,
      startDate: '2026-03-01',
    })
    memberships.assign(staff.id, {
      memberId: budi.id,
      membershipTypeId: pack('Paket Budi', 30).id,
      startDate: '2026-03-01',
    })
    const res = await call('/invoices/credits', sari.id)
    expect(res.status).toBe(200)
    expect(
      res.body.items.map((p: Json) => [p.membershipId, p.member.name, p.endDate, p.left]),
    ).toEqual([
      [short.id, 'Ayu', '2026-03-10', 8],
      [long.id, 'Ayu', '2026-04-29', 8],
    ])
    // On its last day a pack is still listed; the day after, not.
    clock.set('2026-03-10T03:00:00Z')
    expect((await call('/invoices/credits', sari.id)).body.items).toHaveLength(2)
    clock.set('2026-03-11T03:00:00Z')
    expect((await call('/invoices/credits', sari.id)).body.items).toHaveLength(1)
  })

  test('these are holder pages: staff without the holder role are refused', async () => {
    const { call, staff } = await setup()
    for (const path of ['/invoices', '/invoices/one?id=x', '/invoices/credits'])
      expect((await call(path, staff.id)).status).toBe(403)
  })
})
