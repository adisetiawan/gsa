import { addDays, fromUtc, isLocalDate } from '@gsa/shared'
import { and, asc, desc, eq, inArray, like, ne, or, type SQL, sql } from 'drizzle-orm'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { AppError } from '../../platform/errors'
import type { DbOrTx, EventBus } from '../../platform/events'
import { accounts } from '../identity/schema'
import { members } from '../members/schema'
import { memberships } from '../memberships/schema'
import { type InvoiceStatus, invoiceLines, invoices, type LineKind, payments } from './schema'

declare module '../../platform/events' {
  interface EventMap {
    /** An invoice was issued (BIL-1): the "invoice issued" message (BIL-10) hangs off it. */
    'invoice.issued': { invoiceId: string; accountId: string }
  }
}

/** Bounds on what staff type (BIL-8). */
export const INVOICE_LIMITS = {
  lines: 50,
  description: 200,
  method: 60,
  /** Per line and per payment, in minor units. */
  amount: 1_000_000_000_000,
} as const

/** A line as stored; the billing run and assignment set its kind and period. */
export type SavedLine = {
  description: string
  amount: number
  memberId: string | null
  membershipId: string | null
  kind?: LineKind
  periodStart?: string | null
}

export type LineInput = {
  description: string
  /** Minor units; negative for a discount or credit. */
  amount: number
  memberId?: string | null
  membershipId?: string | null
}

/** "0813…" or "+62 813…" → "62813…", as phones are stored; text without digits stays as typed. */
const phoneDigits = (q: string) => {
  const digits = q.replace(/\D/g, '')
  return digits === '' ? q : digits.replace(/^0/, '62')
}
const invalid = (path: string, message: string) =>
  new AppError(422, 'validation_failed', message, [{ path, message }])
const noInvoice = () => new AppError(404, 'not_found', 'No such invoice')

/** Sums worked out in SQL, so lists can filter and add up by them. */
const totalOf = sql<number>`coalesce((select sum(${invoiceLines.amountMinor}) from ${invoiceLines} where ${invoiceLines.invoiceId} = ${invoices.id}), 0)`
const paidOf = sql<number>`coalesce((select sum(${payments.amountMinor}) from ${payments} where ${payments.invoiceId} = ${invoices.id}), 0)`
/** BIL-2: an issued invoice is paid once its payments cover its total. */
const statusOf = sql<InvoiceStatus>`case when ${invoices.state} = 'issued' and ${paidOf} >= ${totalOf} then 'paid' else ${invoices.state} end`

export type InvoiceFilter = {
  status?: InvoiceStatus
  /** Issued, not paid, and past its due date. */
  overdue?: boolean
  accountId?: string
  /** Invoice number, or the Account's name or phone. */
  q?: string
  limit?: number
  offset?: number
}

/** BIL-1, BIL-2, BIL-8: invoices, their lines and payments. */
export function createInvoicesService({
  db,
  clock,
  events,
  timezone,
  dueDays,
}: {
  db: Db
  clock: Clock
  events: EventBus
  timezone: () => string
  /** `invoice_due_days`: the default due date is this many days after issue. */
  dueDays: () => number
}) {
  const today = () => fromUtc(clock.now(), timezone()).date

  function rows(where: SQL | undefined, tx: DbOrTx = db) {
    return tx
      .select({
        invoice: invoices,
        account: { id: accounts.id, name: accounts.name, phone: accounts.phone },
        total: totalOf,
        paid: paidOf,
        status: statusOf,
      })
      .from(invoices)
      .innerJoin(accounts, eq(accounts.id, invoices.accountId))
      .where(where)
  }
  type Row = Awaited<ReturnType<ReturnType<typeof rows>['all']>>[number]

  const view = (r: Row, on = today()) => ({
    id: r.invoice.id,
    number: r.invoice.number,
    status: r.status,
    account: r.account,
    issueDate: r.invoice.issueDate,
    dueDate: r.invoice.dueDate,
    total: r.total,
    paid: r.paid,
    balance: r.total - r.paid,
    overdue: r.status === 'issued' && r.invoice.dueDate !== null && r.invoice.dueDate < on,
    createdAt: r.invoice.createdAt,
  })

  function one(id: string, tx: DbOrTx = db) {
    const [row] = rows(eq(invoices.id, id), tx).all()
    if (!row) throw noInvoice()
    return row
  }

  function detail(id: string, tx: DbOrTx = db) {
    const row = one(id, tx)
    const lines = tx
      .select({ line: invoiceLines, memberName: members.name })
      .from(invoiceLines)
      .leftJoin(members, eq(members.id, invoiceLines.memberId))
      .where(eq(invoiceLines.invoiceId, id))
      .orderBy(asc(invoiceLines.position))
      .all()
      .map(({ line, memberName }) => ({
        id: line.id,
        kind: line.kind,
        description: line.description,
        member: line.memberId ? { id: line.memberId, name: memberName ?? '' } : null,
        membershipId: line.membershipId,
        amount: line.amountMinor,
      }))
    const paid = tx
      .select({ payment: payments, name: accounts.name })
      .from(payments)
      .innerJoin(accounts, eq(accounts.id, payments.recordedBy))
      .where(eq(payments.invoiceId, id))
      .orderBy(asc(payments.paidOn), asc(payments.recordedAt))
      .all()
      .map(({ payment: p, name }) => ({
        id: p.id,
        amount: p.amountMinor,
        paidOn: p.paidOn,
        method: p.method,
        recordedBy: { id: p.recordedBy, name },
        recordedAt: p.recordedAt,
      }))
    const family = tx
      .select({ id: members.id, name: members.name })
      .from(members)
      .where(eq(members.accountId, row.account.id))
      .orderBy(asc(members.name))
      .all()
    return { ...view(row), lines, payments: paid, members: family }
  }

  /** Lines as staff gave them, checked against the Account: trimmed, and each Member theirs. */
  function checkLines(accountId: string, lines: LineInput[], tx: DbOrTx) {
    if (lines.length === 0) throw invalid('/lines', 'Add at least one line')
    if (lines.length > INVOICE_LIMITS.lines)
      throw invalid('/lines', `At most ${INVOICE_LIMITS.lines} lines`)
    const memberIds = [...new Set(lines.flatMap((l) => (l.memberId ? [l.memberId] : [])))]
    const theirs = new Set(
      tx
        .select({ id: members.id })
        .from(members)
        .where(and(eq(members.accountId, accountId), inArray(members.id, memberIds)))
        .all()
        .map((m) => m.id),
    )
    const membershipIds = lines.flatMap((l) => (l.membershipId ? [l.membershipId] : []))
    const memberOf = new Map(
      tx
        .select({ id: memberships.id, memberId: memberships.memberId })
        .from(memberships)
        .where(inArray(memberships.id, membershipIds))
        .all()
        .map((m) => [m.id, m.memberId]),
    )
    return lines.map((l, i) => {
      const description = l.description.trim()
      if (description === '') throw invalid(`/lines/${i}/description`, 'Describe the line')
      if (description.length > INVOICE_LIMITS.description)
        throw invalid(`/lines/${i}/description`, `At most ${INVOICE_LIMITS.description} characters`)
      if (!Number.isSafeInteger(l.amount) || l.amount === 0)
        throw invalid(`/lines/${i}/amount`, 'Give a whole amount other than 0')
      if (Math.abs(l.amount) > INVOICE_LIMITS.amount)
        throw invalid(`/lines/${i}/amount`, 'The amount is too large')
      const memberId = l.memberId || null
      if (memberId && !theirs.has(memberId))
        throw invalid(`/lines/${i}/memberId`, 'Not a Member of this Account')
      const membershipId = l.membershipId || null
      if (membershipId && memberOf.get(membershipId) !== memberId)
        throw invalid(`/lines/${i}/membershipId`, 'Not a Membership of this line’s Member')
      return { description, amount: l.amount, memberId, membershipId }
    })
  }

  function saveLines(tx: DbOrTx, invoiceId: string, lines: SavedLine[]) {
    tx.delete(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId)).run()
    tx.insert(invoiceLines)
      .values(
        lines.map((l, position) => ({
          id: Bun.randomUUIDv7(),
          invoiceId,
          position,
          kind: l.kind ?? 'manual',
          description: l.description,
          memberId: l.memberId,
          membershipId: l.membershipId,
          periodStart: l.periodStart ?? null,
          amountMinor: l.amount,
        })),
      )
      .run()
  }

  /**
   * Edited lines keep what the billing run and assignment wrote on them: a
   * line for the same Membership keeps its kind and period, in order, so a
   * period stays billed (BIL-3) after staff change its amount or wording.
   */
  function keepKinds(tx: DbOrTx, invoiceId: string, lines: ReturnType<typeof checkLines>) {
    const old = tx
      .select({
        kind: invoiceLines.kind,
        membershipId: invoiceLines.membershipId,
        periodStart: invoiceLines.periodStart,
      })
      .from(invoiceLines)
      .where(eq(invoiceLines.invoiceId, invoiceId))
      .orderBy(asc(invoiceLines.position))
      .all()
      .filter((l) => l.membershipId !== null)
    return lines.map((l): SavedLine => {
      const i = old.findIndex((o) => o.membershipId === l.membershipId)
      if (i < 0) return l
      const [match] = old.splice(i, 1)
      return { ...l, kind: match?.kind, periodStart: match?.periodStart }
    })
  }

  function checkDate(path: string, date: string) {
    if (!isLocalDate(date)) throw invalid(path, 'Not a valid date')
    return date
  }

  /** Draft → issued: numbered in its issue year, dated today, due by the given date or the default. */
  function issueIn(tx: DbOrTx, id: string, dueDate?: string) {
    const row = one(id, tx)
    if (row.invoice.state !== 'draft')
      throw new AppError(409, 'not_draft', 'Only a draft can be issued')
    if (row.total < 0) throw invalid('/lines', 'The total cannot be below 0')
    const issueDate = today()
    const due = dueDate ?? row.invoice.dueDate ?? addDays(issueDate, dueDays())
    checkDate('/dueDate', due)
    if (due < issueDate) throw invalid('/dueDate', 'The due date cannot be before the issue date')
    const year = Number(issueDate.slice(0, 4))
    const [last] = tx
      .select({ seq: sql<number | null>`max(${invoices.seq})` })
      .from(invoices)
      .where(eq(invoices.year, year))
      .all()
    const seq = (last?.seq ?? 0) + 1
    tx.update(invoices)
      .set({
        state: 'issued',
        number: `INV-${year}-${String(seq).padStart(4, '0')}`,
        year,
        seq,
        issueDate,
        dueDate: due,
        updatedAt: clock.now().toISOString(),
      })
      .where(eq(invoices.id, id))
      .run()
    events.emit('invoice.issued', { invoiceId: id, accountId: row.account.id })
  }

  /** What can still change: not void, not paid. */
  function changeable(row: Row) {
    if (row.status === 'void') throw new AppError(409, 'invoice_void', 'The invoice is void')
    if (row.status === 'paid') throw new AppError(409, 'invoice_paid', 'The invoice is paid')
  }

  return {
    get: detail,

    /**
     * BIL-9: an Account's own invoices for its holder: issued, paid and void
     * (drafts are staff work), newest first, with what is left to pay.
     */
    mine(accountId: string) {
      const on = today()
      const items = rows(and(eq(invoices.accountId, accountId), ne(invoices.state, 'draft')))
        .orderBy(desc(invoices.issueDate), desc(invoices.createdAt), desc(invoices.id))
        .all()
        .map((r) => view(r, on))
      const balance = items
        .filter((i) => i.status === 'issued')
        .reduce((sum, i) => sum + i.balance, 0)
      return { items, balance }
    },

    /** BIL-9: one of them, with lines and payments; another Account's, or a draft, is not found. */
    getMine(accountId: string, id: string) {
      const row = one(id)
      if (row.account.id !== accountId || row.status === 'draft') throw noInvoice()
      const { members: _family, payments: paid, ...invoice } = detail(id)
      return {
        ...invoice,
        payments: paid.map(({ id: paymentId, amount, paidOn, method }) => ({
          id: paymentId,
          amount,
          paidOn,
          method,
        })),
      }
    },

    /** BIL-1: a page of invoices, newest first (overdue: oldest due first), and the page's sums without void ones. */
    list(filter: InvoiceFilter = {}) {
      const on = today()
      const q = filter.q?.trim()
      const where = and(
        filter.status ? sql`${statusOf} = ${filter.status}` : undefined,
        filter.overdue
          ? and(sql`${statusOf} = 'issued'`, sql`${invoices.dueDate} < ${on}`)
          : undefined,
        filter.accountId ? eq(invoices.accountId, filter.accountId) : undefined,
        q
          ? or(
              like(invoices.number, `%${q}%`),
              like(accounts.name, `%${q}%`),
              like(accounts.phone, `%${phoneDigits(q)}%`),
            )
          : undefined,
      )
      const items = rows(where)
        .orderBy(
          ...(filter.overdue
            ? [asc(invoices.dueDate), asc(invoices.createdAt)]
            : [desc(invoices.createdAt), desc(invoices.id)]),
        )
        .limit(filter.limit ?? 50)
        .offset(filter.offset ?? 0)
        .all()
        .map((r) => view(r, on))
      const [sums] = db
        .select({
          count: sql<number>`count(*)`,
          total: sql<number>`coalesce(sum(case when ${invoices.state} <> 'void' then ${totalOf} end), 0)`,
          paid: sql<number>`coalesce(sum(case when ${invoices.state} <> 'void' then ${paidOf} end), 0)`,
        })
        .from(invoices)
        .innerJoin(accounts, eq(accounts.id, invoices.accountId))
        .where(where)
        .all()
      const total = sums?.total ?? 0
      const paid = sums?.paid ?? 0
      return {
        items,
        total: sums?.count ?? 0,
        sums: { total, paid, balance: total - paid },
      }
    },

    /** BIL-8: a manual invoice, as a draft or issued at once. */
    create(
      actorId: string,
      input: { accountId: string; lines: LineInput[]; dueDate?: string; issue?: boolean },
    ) {
      if (input.dueDate !== undefined) checkDate('/dueDate', input.dueDate)
      const id = Bun.randomUUIDv7()
      const at = clock.now().toISOString()
      events.transaction((tx) => {
        const [account] = tx
          .select({ id: accounts.id })
          .from(accounts)
          .where(eq(accounts.id, input.accountId))
          .all()
        if (!account) throw invalid('/accountId', 'No such Account')
        const lines = checkLines(input.accountId, input.lines, tx)
        tx.insert(invoices)
          .values({
            id,
            accountId: input.accountId,
            state: 'draft',
            dueDate: input.dueDate ?? null,
            createdBy: actorId,
            createdAt: at,
            updatedAt: at,
          })
          .run()
        saveLines(tx, id, lines)
        if (input.issue) issueIn(tx, id)
      })
      return detail(id)
    },

    /** BIL-8: change the lines or due date of a draft, or of an issued invoice not yet paid. */
    update(id: string, patch: { lines?: LineInput[]; dueDate?: string }) {
      const before = detail(id)
      events.transaction((tx) => {
        const row = one(id, tx)
        changeable(row)
        if (patch.dueDate !== undefined) {
          checkDate('/dueDate', patch.dueDate)
          if (row.invoice.issueDate && patch.dueDate < row.invoice.issueDate)
            throw invalid('/dueDate', 'The due date cannot be before the issue date')
        }
        if (patch.lines) {
          const lines = checkLines(row.account.id, patch.lines, tx)
          const total = lines.reduce((n, l) => n + l.amount, 0)
          if (row.invoice.state === 'issued' && total < row.paid)
            throw invalid('/lines', 'The total cannot be below what has been paid')
          saveLines(tx, id, keepKinds(tx, id, lines))
        }
        tx.update(invoices)
          .set({
            ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {}),
            updatedAt: clock.now().toISOString(),
          })
          .where(eq(invoices.id, id))
          .run()
      })
      return { before, after: detail(id) }
    },

    /**
     * BIL-3, BIL-4: an invoice the system makes (the billing run, or a period
     * Membership's assignment), issued at once in the caller's transaction.
     * Lines come from stored data, so they are not checked like typed ones.
     */
    generate(
      tx: DbOrTx,
      input: {
        accountId: string
        createdBy: string | null
        /** The billing run's period; null for any other invoice. */
        periodStart: string | null
        dueDate?: string
        lines: SavedLine[]
      },
    ) {
      const id = Bun.randomUUIDv7()
      const at = clock.now().toISOString()
      tx.insert(invoices)
        .values({
          id,
          accountId: input.accountId,
          state: 'draft',
          createdBy: input.createdBy,
          periodStart: input.periodStart,
          createdAt: at,
          updatedAt: at,
        })
        .run()
      saveLines(tx, id, input.lines)
      issueIn(tx, id, input.dueDate)
      return id
    },

    /** BIL-1: issue a draft. */
    issue(id: string, dueDate?: string) {
      events.transaction((tx) => issueIn(tx, id, dueDate))
      return detail(id)
    },

    /** BIL-8: void a draft or an unpaid invoice; it leaves every total. */
    void(id: string) {
      const before = detail(id)
      if (before.status === 'void') throw new AppError(409, 'invoice_void', 'The invoice is void')
      if (before.status === 'paid')
        throw new AppError(409, 'invoice_paid', 'A paid invoice cannot be voided')
      const at = clock.now().toISOString()
      db.update(invoices)
        .set({ state: 'void', voidedAt: at, updatedAt: at })
        .where(eq(invoices.id, id))
        .run()
      return { before, after: detail(id) }
    },

    /** BIL-2: record a payment on an issued invoice, up to its balance. */
    pay(
      actorId: string,
      input: { invoiceId: string; amount: number; paidOn?: string; method: string },
    ) {
      const on = today()
      const paidOn = input.paidOn ?? on
      checkDate('/paidOn', paidOn)
      if (paidOn > on) throw invalid('/paidOn', 'The payment date cannot be in the future')
      const method = input.method.trim()
      if (method === '') throw invalid('/method', 'Say how it was paid')
      if (method.length > INVOICE_LIMITS.method)
        throw invalid('/method', `At most ${INVOICE_LIMITS.method} characters`)
      const id = Bun.randomUUIDv7()
      db.transaction((tx) => {
        const row = one(input.invoiceId, tx)
        if (row.status === 'draft')
          throw new AppError(409, 'not_issued', 'Issue the invoice before recording a payment')
        changeable(row)
        const balance = row.total - row.paid
        if (!Number.isSafeInteger(input.amount) || input.amount <= 0)
          throw invalid('/amount', 'Give a whole amount above 0')
        if (input.amount > balance) throw invalid('/amount', 'More than the balance')
        tx.insert(payments)
          .values({
            id,
            invoiceId: input.invoiceId,
            amountMinor: input.amount,
            paidOn,
            method,
            recordedBy: actorId,
            recordedAt: clock.now().toISOString(),
          })
          .run()
      })
      return { paymentId: id, invoice: detail(input.invoiceId) }
    },
  }
}

export type InvoicesService = ReturnType<typeof createInvoicesService>
