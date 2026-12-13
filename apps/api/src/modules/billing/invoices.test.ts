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
  const owner = await make('+6281200000001', 'Pak Owner', ['owner'])
  const staff = await make('+6281200000002', 'Staf Ani', ['staff'])
  const coach = await make('+6281200000003', 'Coach Budi', ['coach'])
  const sari = await make('+6281200000005', 'Ibu Sari', ['holder'])
  const tono = await make('+6281300000006', 'Pak Tono', ['holder'])
  const member = (name: string, holder: string) =>
    built.members.add(holder, {
      name,
      dateOfBirth: '2017-05-06',
      gender: 'female',
      isKid: true,
      emergencyName: 'Wali',
      emergencyPhone: '081200000009',
    })
  const zahra = member('Zahra', sari.id)
  const ayu = member('Ayu', sari.id)
  const bima = member('Bima', tono.id)
  const monthly = built.membershipTypes.create({
    name: 'Bulanan',
    kind: 'period',
    priceMinor: 450_000,
    classTypeIds: ['group'],
  })
  const { membership: ayuMonthly } = built.memberships.assign(staff.id, {
    memberId: ayu.id,
    membershipTypeId: monthly.id,
    startDate: '2026-04-01', // a coming period: the billing run's, so assigning bills nothing
  })
  const { membership: bimaMonthly } = built.memberships.assign(staff.id, {
    memberId: bima.id,
    membershipTypeId: monthly.id,
    startDate: '2026-04-01', // a coming period: the billing run's, so assigning bills nothing
  })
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
  const line = (over: Record<string, unknown> = {}) => ({
    description: 'Seragam',
    amount: 150_000,
    ...over,
  })
  const create = (body: Record<string, unknown> = {}, who?: string) =>
    call('POST', '/admin/invoices', { accountId: sari.id, lines: [line()], ...body }, who)
  const issued = async (body: Record<string, unknown> = {}) =>
    (await create({ issue: true, ...body })).body
  const pay = (invoiceId: string, body: Record<string, unknown> = {}, who?: string) =>
    call(
      'POST',
      '/admin/invoices/payments',
      { invoiceId, amount: 50_000, method: 'Tunai', ...body },
      who,
    )
  const list = async (query = '') => (await call('GET', `/admin/invoices${query}`)).body
  return {
    ...built,
    clock,
    call,
    create,
    issued,
    pay,
    list,
    line,
    owner,
    staff,
    coach,
    sari,
    tono,
    ayu,
    zahra,
    bima,
    ayuMonthly,
    bimaMonthly,
  }
}

describe('creating an invoice (BIL-1, BIL-8)', () => {
  test('a draft: no number or issue date, lines trimmed and in order, the total, the family’s Members; audited', async () => {
    const { create, line, ayu, zahra, ayuMonthly, sari, audit } = await setup()
    const res = await create({
      lines: [
        line({
          description: '  Bulanan Maret  ',
          amount: 450_000,
          memberId: ayu.id,
          membershipId: ayuMonthly.id,
        }),
        line({ description: 'Diskon', amount: -45_000, memberId: null }),
        line({ memberId: zahra.id }),
      ],
      dueDate: '2026-03-20',
    })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      number: null,
      status: 'draft',
      account: { id: sari.id, name: 'Ibu Sari', phone: '+6281200000005' },
      issueDate: null,
      dueDate: '2026-03-20',
      total: 555_000,
      paid: 0,
      balance: 555_000,
      overdue: false,
      payments: [],
      members: [
        { id: ayu.id, name: 'Ayu' },
        { id: zahra.id, name: 'Zahra' },
      ],
    })
    expect(
      res.body.lines.map((l: Json) => [l.kind, l.description, l.member, l.membershipId, l.amount]),
    ).toEqual([
      ['manual', 'Bulanan Maret', { id: ayu.id, name: 'Ayu' }, ayuMonthly.id, 450_000],
      ['manual', 'Diskon', null, null, -45_000],
      ['manual', 'Seragam', { id: zahra.id, name: 'Zahra' }, null, 150_000],
    ])
    expect(audit.recent()[0]).toMatchObject({
      action: 'invoices.create',
      entityType: 'invoice',
      entityId: res.body.id,
      summary: { after: { status: 'draft', number: null, total: 555_000 } },
    })
  })

  test('issued at once: numbered, dated today in club time, due after invoice_due_days; the event fires', async () => {
    const { create, events, settings, sari } = await setup()
    const seen: unknown[] = []
    events.on('invoice.issued', (e) => void seen.push(e), { phase: 'afterCommit' })
    const res = await create({ issue: true })
    expect(res.body).toMatchObject({
      number: 'INV-2026-0001',
      status: 'issued',
      issueDate: '2026-03-04',
      dueDate: '2026-03-11',
    })
    expect(seen).toEqual([{ invoiceId: res.body.id, accountId: sari.id }])
    settings.update({ invoiceDueDays: 0 })
    expect((await create({ issue: true })).body.dueDate).toBe('2026-03-04')
    expect((await create({ issue: true, dueDate: '2026-04-01' })).body.dueDate).toBe('2026-04-01')
  })

  test.each<[string, Record<string, unknown>, string]>([
    ['no lines', { lines: [] }, '/lines'],
    [
      '51 lines',
      { lines: Array.from({ length: 51 }, () => ({ description: 'x', amount: 1 })) },
      '/lines',
    ],
    ['a blank description', { lines: [{ description: '   ', amount: 1 }] }, '/lines/0/description'],
    [
      'a long description',
      { lines: [{ description: 'x'.repeat(201), amount: 1 }] },
      '/lines/0/description',
    ],
    [
      'an amount of 0',
      {
        lines: [
          { description: 'x', amount: 1 },
          { description: 'y', amount: 0 },
        ],
      },
      '/lines/1/amount',
    ],
    ['an unknown Account', { accountId: 'nope' }, '/accountId'],
    ['a bad due date', { dueDate: '2026-02-30' }, '/dueDate'],
  ])('refused: %s', async (_, body, path) => {
    const { create, list } = await setup()
    const res = await create(body)
    expect(res.status).toBe(422)
    expect(res.body.details[0].path).toBe(path)
    expect((await list()).total).toBe(0)
  })

  test('the service itself refuses fractions and huge amounts, whoever calls it', async () => {
    const { invoices, staff, sari } = await setup()
    for (const [amount, message] of [
      [1.5, 'Give a whole amount other than 0'],
      [1_000_000_000_001, 'The amount is too large'],
      [-1_000_000_000_001, 'The amount is too large'],
    ] as const) {
      expect(() =>
        invoices.create(staff.id, { accountId: sari.id, lines: [{ description: 'x', amount }] }),
      ).toThrow(message)
    }
    const huge = invoices.create(staff.id, {
      accountId: sari.id,
      lines: [{ description: 'x', amount: -1_000_000_000_000 }],
    })
    expect(huge.total).toBe(-1_000_000_000_000)
  })

  test('the limits themselves are fine', async () => {
    const { create } = await setup()
    const lines = Array.from({ length: 50 }, (_, i) => ({
      description: 'x'.repeat(200),
      amount: i + 1,
    }))
    expect((await create({ lines })).status).toBe(200)
  })

  test('a line’s Member must be the Account’s, and its Membership that Member’s', async () => {
    const { create, line, bima, ayu, zahra, ayuMonthly, bimaMonthly } = await setup()
    const other = await create({ lines: [line(), line({ memberId: bima.id })] })
    expect(other.status).toBe(422)
    expect(other.body.details).toEqual([
      { path: '/lines/1/memberId', message: 'Not a Member of this Account' },
    ])
    for (const l of [
      line({ memberId: ayu.id, membershipId: bimaMonthly.id }),
      line({ memberId: zahra.id, membershipId: ayuMonthly.id }),
      line({ membershipId: ayuMonthly.id }),
      line({ memberId: ayu.id, membershipId: 'nope' }),
    ]) {
      const res = await create({ lines: [l] })
      expect(res.body.details).toEqual([
        { path: '/lines/0/membershipId', message: 'Not a Membership of this line’s Member' },
      ])
    }
  })

  test('a negative total cannot be issued, but may wait as a draft', async () => {
    const { create, line } = await setup()
    const lines = [line({ amount: 10 }), line({ amount: -11 })]
    const refused = await create({ issue: true, lines })
    expect(refused.status).toBe(422)
    expect(refused.body.details).toEqual([
      { path: '/lines', message: 'The total cannot be below 0' },
    ])
    expect((await create({ lines })).body).toMatchObject({
      total: -1,
      status: 'draft',
      balance: -1,
    })
  })
})

describe('numbers (BIL-1)', () => {
  test('in sequence within the year of issue, club time; drafts take one only when issued', async () => {
    const { create, issued, call, clock } = await setup()
    const draft = (await create()).body
    expect((await issued()).number).toBe('INV-2026-0001')
    expect((await issued()).number).toBe('INV-2026-0002')
    clock.set('2026-12-31T16:59:59Z') // 23:59:59 on 31 December in Jakarta
    expect((await call('POST', '/admin/invoices/issue', { id: draft.id })).body).toMatchObject({
      number: 'INV-2026-0003',
      issueDate: '2026-12-31',
    })
    clock.set('2026-12-31T17:00:00Z') // already 2027 in Jakarta
    expect(await issued()).toMatchObject({ number: 'INV-2027-0001', issueDate: '2027-01-01' })
    expect((await issued()).number).toBe('INV-2027-0002')
  })

  test('a voided draft takes no number; a voided issued one keeps its own', async () => {
    const { create, issued, call } = await setup()
    const draft = (await create()).body
    const first = await issued()
    const confirm = (id: string) => call('POST', '/admin/invoices/void', { id })
    expect((await confirm(draft.id)).body.number).toBeNull()
    expect((await confirm(first.id)).body.number).toBe('INV-2026-0001')
    expect((await issued()).number).toBe('INV-2026-0002')
  })
})

describe('issuing a draft (BIL-1)', () => {
  test('with the given due date, else the draft’s, else the default', async () => {
    const { create, call } = await setup()
    const issue = (id: string, dueDate?: string) =>
      call('POST', '/admin/invoices/issue', dueDate ? { id, dueDate } : { id })
    expect((await issue((await create()).body.id, '2026-03-04')).body.dueDate).toBe('2026-03-04')
    expect((await issue((await create({ dueDate: '2026-03-25' })).body.id)).body.dueDate).toBe(
      '2026-03-25',
    )
    expect((await issue((await create()).body.id)).body.dueDate).toBe('2026-03-11')
  })

  test('not before today, and only a draft', async () => {
    const { create, call, issued, audit } = await setup()
    const draft = (await create({ dueDate: '2026-03-03' })).body
    const early = await call('POST', '/admin/invoices/issue', { id: draft.id })
    expect(early.status).toBe(422)
    expect(early.body.details).toEqual([
      { path: '/dueDate', message: 'The due date cannot be before the issue date' },
    ])
    const ok = await call('POST', '/admin/invoices/issue', { id: draft.id, dueDate: '2026-03-05' })
    expect(ok.body.number).toBe('INV-2026-0001')
    expect(audit.recent()[0]).toMatchObject({
      action: 'invoices.issue',
      summary: {
        before: { status: 'draft' },
        after: { status: 'issued', number: 'INV-2026-0001', dueDate: '2026-03-05' },
      },
    })
    const again = await call('POST', '/admin/invoices/issue', { id: draft.id })
    expect(again.status).toBe(409)
    expect(again.body.code).toBe('not_draft')
    expect(
      (await call('POST', '/admin/invoices/issue', { id: (await issued()).id })).body.code,
    ).toBe('not_draft')
    expect((await call('POST', '/admin/invoices/issue', { id: 'nope' })).status).toBe(404)
  })

  test('nothing to pay is paid at once', async () => {
    const { issued, line } = await setup()
    const zero = await issued({ lines: [line({ amount: 100 }), line({ amount: -100 })] })
    expect(zero).toMatchObject({ status: 'paid', total: 0, balance: 0 })
  })
})

describe('payments (BIL-2)', () => {
  test('partial, then paid when the balance reaches 0; who recorded each; audited', async () => {
    const { issued, pay, staff, owner, audit } = await setup()
    const inv = await issued()
    const first = await pay(inv.id, {
      amount: 100_000,
      method: '  Transfer BCA  ',
      paidOn: '2026-03-02',
    })
    expect(first.body).toMatchObject({ status: 'issued', paid: 100_000, balance: 50_000 })
    // recorded later but paid earlier: listed by the date it was paid
    const second = await pay(inv.id, { amount: 50_000, paidOn: '2026-03-01' }, owner.id)
    expect(second.body).toMatchObject({ status: 'paid', paid: 150_000, balance: 0, overdue: false })
    expect(
      second.body.payments.map((p: Json) => [p.amount, p.paidOn, p.method, p.recordedBy]),
    ).toEqual([
      [50_000, '2026-03-01', 'Tunai', { id: owner.id, name: 'Pak Owner' }],
      [100_000, '2026-03-02', 'Transfer BCA', { id: staff.id, name: 'Staf Ani' }],
    ])
    expect(audit.recent()[0]).toMatchObject({
      action: 'invoices.pay',
      summary: {
        before: { status: 'issued', balance: 50_000 },
        after: { status: 'paid', balance: 0, payment: { amount: 50_000, method: 'Tunai' } },
      },
    })
  })

  test('not more than the balance, above 0, not in the future; a method is needed', async () => {
    const { issued, pay } = await setup()
    const inv = await issued()
    const refusals: [Record<string, unknown>, string, string][] = [
      [{ amount: 150_001 }, '/amount', 'More than the balance'],
      [{ amount: 0 }, '/amount', 'Give a whole amount above 0'],
      [{ amount: -5 }, '/amount', 'Give a whole amount above 0'],
      [{ paidOn: '2026-03-05' }, '/paidOn', 'The payment date cannot be in the future'],
      [{ paidOn: '2026-02-30' }, '/paidOn', 'Not a valid date'],
      [{ method: '  ' }, '/method', 'Say how it was paid'],
      [{ method: 'x'.repeat(61) }, '/method', 'At most 60 characters'],
    ]
    for (const [body, path, message] of refusals) {
      const res = await pay(inv.id, body)
      expect(res.status).toBe(422)
      expect(res.body.details).toEqual([{ path, message }])
    }
    expect((await pay(inv.id, { amount: 150_000, method: 'x'.repeat(60) })).body.status).toBe(
      'paid',
    )
  })

  test('only on an issued invoice that is not yet paid', async () => {
    const { create, issued, pay, call } = await setup()
    const draft = (await create()).body
    expect((await pay(draft.id)).body.code).toBe('not_issued')
    const done = await issued()
    await pay(done.id, { amount: 150_000 })
    expect((await pay(done.id)).body.code).toBe('invoice_paid')
    const voided = await issued()
    await call('POST', '/admin/invoices/void', { id: voided.id })
    const res = await pay(voided.id)
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('invoice_void')
    expect((await pay('nope')).status).toBe(404)
  })

  test('the payment date follows club time', async () => {
    const { issued, pay, clock } = await setup()
    clock.set('2026-03-04T17:30:00Z') // 00:30 on 5 March in Jakarta
    const inv = await issued()
    expect((await pay(inv.id, { paidOn: '2026-03-05' })).status).toBe(200)
    expect((await pay(inv.id)).body.payments[1].paidOn).toBe('2026-03-05')
  })
})

describe('editing (BIL-8)', () => {
  test('a draft’s lines and due date; audited', async () => {
    const { create, call, line, audit } = await setup()
    const draft = (await create()).body
    const res = await call('PATCH', '/admin/invoices', {
      id: draft.id,
      lines: [
        line({ description: 'Kaos', amount: 80_000 }),
        line({ description: 'Celana', amount: 70_000 }),
      ],
      dueDate: '2026-02-01',
    })
    expect(res.body).toMatchObject({ status: 'draft', total: 150_000, dueDate: '2026-02-01' })
    expect(res.body.lines.map((l: Json) => l.description)).toEqual(['Kaos', 'Celana'])
    expect(audit.recent()[0]).toMatchObject({
      action: 'invoices.update',
      summary: {
        before: { total: 150_000, dueDate: null, lines: 1 },
        after: { total: 150_000, dueDate: '2026-02-01', lines: 2 },
      },
    })
    const due = await call('PATCH', '/admin/invoices', { id: draft.id, dueDate: '2026-03-30' })
    expect(due.body).toMatchObject({ dueDate: '2026-03-30', total: 150_000 })
    expect(due.body.lines).toHaveLength(2)
  })

  test('an issued invoice: not below what was paid, nor due before it was issued', async () => {
    const { issued, call, pay, line } = await setup()
    const inv = await issued()
    await pay(inv.id, { amount: 100_000 })
    const below = await call('PATCH', '/admin/invoices', {
      id: inv.id,
      lines: [line({ amount: 99_999 })],
    })
    expect(below.body.details).toEqual([
      { path: '/lines', message: 'The total cannot be below what has been paid' },
    ])
    const exact = await call('PATCH', '/admin/invoices', {
      id: inv.id,
      lines: [line({ amount: 100_000 })],
    })
    // lines alone keep the due date
    expect(exact.body).toMatchObject({
      status: 'paid',
      number: 'INV-2026-0001',
      dueDate: '2026-03-11',
    })
    const other = await issued()
    const early = await call('PATCH', '/admin/invoices', { id: other.id, dueDate: '2026-03-03' })
    expect(early.body.details).toEqual([
      { path: '/dueDate', message: 'The due date cannot be before the issue date' },
    ])
    expect(
      (await call('PATCH', '/admin/invoices', { id: other.id, dueDate: '2026-03-04' })).status,
    ).toBe(200)
  })

  test('a paid or void invoice cannot change; a refused change leaves the lines', async () => {
    const { issued, call, pay, line, bima } = await setup()
    const paid = await issued()
    await pay(paid.id, { amount: 150_000 })
    const res = await call('PATCH', '/admin/invoices', { id: paid.id, dueDate: '2026-04-01' })
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('invoice_paid')
    const voided = await issued()
    await call('POST', '/admin/invoices/void', { id: voided.id })
    expect(
      (await call('PATCH', '/admin/invoices', { id: voided.id, dueDate: '2026-04-01' })).body.code,
    ).toBe('invoice_void')
    const open = await issued()
    const bad = await call('PATCH', '/admin/invoices', {
      id: open.id,
      lines: [line({ description: 'Baru' }), line({ memberId: bima.id })],
    })
    expect(bad.status).toBe(422)
    expect(
      (await call('GET', `/admin/invoices/one?id=${open.id}`)).body.lines.map(
        (l: Json) => l.description,
      ),
    ).toEqual(['Seragam'])
    expect(
      (await call('PATCH', '/admin/invoices', { id: 'nope', dueDate: '2026-04-01' })).status,
    ).toBe(404)
  })
})

describe('voiding (BIL-8)', () => {
  test('a draft or an unpaid invoice, partly paid included; not a paid one, nor twice; audited', async () => {
    const { create, issued, call, pay, audit } = await setup()
    const v = (id: string) => call('POST', '/admin/invoices/void', { id })
    expect((await v((await create()).body.id)).body.status).toBe('void')
    const part = await issued()
    await pay(part.id, { amount: 1_000 })
    const res = await v(part.id)
    expect(res.body).toMatchObject({ status: 'void', paid: 1_000 })
    expect(audit.recent()[0]).toMatchObject({
      action: 'invoices.void',
      summary: {
        before: { status: 'issued', total: 150_000, paid: 1_000 },
        after: { status: 'void' },
      },
    })
    const twice = await v(part.id)
    expect(twice.status).toBe(409)
    expect(twice.body.code).toBe('invoice_void')
    const paid = await issued()
    await pay(paid.id, { amount: 150_000 })
    const refused = await v(paid.id)
    expect(refused.status).toBe(409)
    expect(refused.body.code).toBe('invoice_paid')
    expect((await v('nope')).status).toBe(404)
  })

  test('over MCP it asks for confirmation', async () => {
    const { issued, operations, staff } = await setup()
    const inv = await issued()
    const actor = { accountId: staff.id, roles: ['staff' as const] }
    expect(await operations.callTool('invoices_void', actor, { id: inv.id })).toMatchObject({
      ok: false,
      status: 400,
      body: { code: 'confirm_required' },
    })
    const done = (await operations.callTool('invoices_void', actor, {
      id: inv.id,
      confirm: true,
    })) as Json
    expect(done.value.status).toBe('void')
  })
})

describe('the invoice list (BIL-1, BIL-2)', () => {
  async function fill() {
    const s = await setup()
    const draft = (await s.create({ lines: [s.line({ amount: 1_000 })] })).body
    const open = await s.issued({ lines: [s.line({ amount: 2_000 })] })
    const part = await s.issued({ lines: [s.line({ amount: 4_000 })], dueDate: '2026-03-04' })
    await s.pay(part.id, { amount: 1_500 })
    const paid = await s.issued({ lines: [s.line({ amount: 8_000 })] })
    await s.pay(paid.id, { amount: 8_000 })
    const voided = await s.issued({ lines: [s.line({ amount: 16_000 })] })
    await s.pay(voided.id, { amount: 500 })
    await s.call('POST', '/admin/invoices/void', { id: voided.id })
    const tono = await s.issued({
      accountId: s.tono.id,
      lines: [s.line({ amount: 32_000 })],
      dueDate: '2026-03-05',
    })
    return { ...s, draft, open, part, paid, voided, tonoInv: tono }
  }
  const ids = (r: Json) => r.items.map((i: Json) => i.id)

  test('newest first; sums leave void invoices out', async () => {
    const { list, draft, open, part, paid, voided, tonoInv } = await fill()
    const all = await list()
    expect(ids(all)).toEqual([tonoInv.id, voided.id, paid.id, part.id, open.id, draft.id])
    expect(all.total).toBe(6)
    expect(all.sums).toEqual({ total: 47_000, paid: 9_500, balance: 37_500 })
    expect(all.items.map((i: Json) => i.status)).toEqual([
      'issued',
      'void',
      'paid',
      'issued',
      'issued',
      'draft',
    ])
  })

  test('by status: draft, issued (unpaid), paid, void', async () => {
    const { list, draft, open, part, paid, voided, tonoInv } = await fill()
    expect(ids(await list('?status=draft'))).toEqual([draft.id])
    const unpaid = await list('?status=issued')
    expect(ids(unpaid)).toEqual([tonoInv.id, part.id, open.id])
    expect(unpaid.sums).toEqual({ total: 38_000, paid: 1_500, balance: 36_500 })
    expect(ids(await list('?status=paid'))).toEqual([paid.id])
    const v = await list('?status=void')
    expect(ids(v)).toEqual([voided.id])
    expect(v.sums).toEqual({ total: 0, paid: 0, balance: 0 })
  })

  test('overdue: unpaid and past due in club time, oldest due first', async () => {
    const { list, clock, part, open, tonoInv } = await fill()
    expect(ids(await list('?overdue=true'))).toEqual([])
    const dueToday = (await list()).items.find((i: Json) => i.id === part.id)
    expect(dueToday.overdue).toBe(false)
    clock.set('2026-03-04T17:00:00Z') // 5 March in Jakarta
    const one = await list('?overdue=true')
    expect(ids(one)).toEqual([part.id])
    expect(one.items[0].overdue).toBe(true)
    clock.set('2026-03-11T17:00:00Z') // 12 March: the default due date has passed
    expect(ids(await list('?overdue=true'))).toEqual([part.id, tonoInv.id, open.id])
    const late = (await list()).items.filter((i: Json) => i.overdue).map((i: Json) => i.id)
    expect(late).toEqual([tonoInv.id, part.id, open.id]) // not the paid, void or draft ones
    expect(ids(await list('?overdue=false')).length).toBe(6)
  })

  test('by Account, and by number, name or phone', async () => {
    const { list, tono, tonoInv, part } = await fill()
    expect(ids(await list(`?accountId=${tono.id}`))).toEqual([tonoInv.id])
    expect(ids(await list('?q=tono'))).toEqual([tonoInv.id])
    expect(ids(await list('?q=0813'))).toEqual([tonoInv.id])
    expect(ids(await list('?q=%2B62813'))).toEqual([tonoInv.id])
    expect(ids(await list('?q=INV-2026-0002'))).toEqual([part.id])
    expect((await list('?q=%20%20')).total).toBe(6)
  })

  test('a page at a time; the count and sums cover every match', async () => {
    const { list, paid, part } = await fill()
    const page = await list('?limit=2&offset=2')
    expect(ids(page)).toEqual([paid.id, part.id])
    expect(page.total).toBe(6)
    expect(page.sums.total).toBe(47_000)
  })
})

describe('access', () => {
  test('owner and staff only; every operation is an MCP tool', async () => {
    const { call, issued, coach, sari, operations, owner } = await setup()
    const inv = await issued()
    for (const who of [coach.id, sari.id]) {
      expect((await call('GET', '/admin/invoices', undefined, who)).status).toBe(403)
      expect((await call('GET', `/admin/invoices/one?id=${inv.id}`, undefined, who)).status).toBe(
        403,
      )
    }
    expect((await call('GET', '/admin/invoices', undefined, owner.id)).status).toBe(200)
    expect(
      operations
        .tools()
        .map((t) => t.name)
        .filter((n) => n.startsWith('invoices_'))
        .sort(),
    ).toEqual([
      'invoices_create',
      'invoices_get',
      'invoices_issue',
      'invoices_list',
      'invoices_pay',
      'invoices_update',
      'invoices_void',
    ])
  })
})
