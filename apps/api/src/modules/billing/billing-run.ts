import { addDays, billingPeriodOf, type LocalDate } from '@gsa/shared'
import { and, asc, eq, gte, isNull, lte, ne, or } from 'drizzle-orm'
import type { Db } from '../../platform/db'
import type { DbOrTx, EventBus } from '../../platform/events'
import { membershipTypes } from '../catalog/schema'
import { members } from '../members/schema'
import { memberships } from '../memberships/schema'
import type { InvoicesService, SavedLine } from './invoices'
import { chargeFor, chargesOnAssign, lastDay, type Period, type PeriodCharge } from './proration'
import { invoiceLines, invoices } from './schema'
import { siblingDiscounts } from './sibling-discount'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des']
/** "1 Mar 2026" (club language: Indonesian, as in the messages). */
export const day = (date: LocalDate) =>
  `${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`

/** "Bulanan · 1 Mar 2026 – 31 Mar 2026", and "(prorata 22/31 hari)" for part of a period. */
export function periodDescription(typeName: string, charge: PeriodCharge) {
  const span = `${day(charge.from)} – ${day(lastDay(charge.period))}`
  const part =
    charge.days < charge.period.days ? ` (prorata ${charge.days}/${charge.period.days} hari)` : ''
  return `${typeName} · ${span}${part}`
}

/**
 * BIL-3: the period the daily job bills on `slotDate`, or null. It acts on
 * the billing day; after downtime that spanned the billing day (the last
 * successful run was before it), it catches up on the next run. A first run
 * ever acts only on the billing day itself.
 */
export function periodToRun(
  slotDate: LocalDate,
  lastSuccessDate: LocalDate | null,
  billingDay: number,
): LocalDate | null {
  const { startDate } = billingPeriodOf(slotDate, billingDay)
  if (slotDate === startDate) return startDate
  return lastSuccessDate !== null && lastSuccessDate < startDate ? startDate : null
}

/** What a period line needs to know about its Membership. */
type Held = {
  membershipId: string
  memberId: string
  memberName: string
  isKid: boolean
  accountId: string
  typeName: string
  price: number
  startDate: string
  endDate: string | null
  assignedBy: string
}

/**
 * BIL-3…5: the billing-day run, and the invoice a period Membership gets
 * when it is assigned. A Membership is never billed twice for a period: its
 * period lines on invoices that are not void say which periods it has.
 */
export function createBillingRun({
  db,
  events,
  invoices: invoiceSvc,
  today,
  billingDay,
  dueDays,
  siblingPct,
}: {
  db: Db
  events: EventBus
  invoices: Pick<InvoicesService, 'generate'>
  today: () => LocalDate
  billingDay: () => number
  dueDays: () => number
  siblingPct: () => number
}) {
  const held = (tx: DbOrTx) =>
    tx
      .select({
        membershipId: memberships.id,
        memberId: members.id,
        memberName: members.name,
        isKid: members.isKid,
        accountId: members.accountId,
        typeName: membershipTypes.name,
        price: membershipTypes.priceMinor,
        startDate: memberships.startDate,
        endDate: memberships.endDate,
        assignedBy: memberships.assignedBy,
      })
      .from(memberships)
      .innerJoin(membershipTypes, eq(membershipTypes.id, memberships.membershipTypeId))
      .innerJoin(members, eq(members.id, memberships.memberId))

  function billed(tx: DbOrTx, membershipId: string, periodStart: string) {
    const [row] = tx
      .select({ id: invoiceLines.id })
      .from(invoiceLines)
      .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
      .where(
        and(
          eq(invoiceLines.membershipId, membershipId),
          eq(invoiceLines.periodStart, periodStart),
          ne(invoices.state, 'void'),
        ),
      )
      .limit(1)
      .all()
    return row !== undefined
  }

  /** Period lines, in the order given, then a sibling discount line per further kid (BIL-5). */
  function linesFor(charges: { held: Held; charge: PeriodCharge }[]): SavedLine[] {
    const period = charges.map(({ held: h, charge }) => ({
      kind: 'period' as const,
      description: periodDescription(h.typeName, charge),
      memberId: h.memberId,
      membershipId: h.membershipId,
      periodStart: charge.period.startDate,
      amount: charge.amount,
      memberName: h.memberName,
      isKid: h.isKid,
    }))
    const pct = siblingPct()
    const discounts = siblingDiscounts(period, pct).map((d) => ({
      kind: 'discount' as const,
      description: `Diskon saudara ${pct}% · ${d.memberName}`,
      memberId: d.memberId,
      membershipId: null,
      amount: d.amount,
    }))
    return [...period.map(({ memberName: _n, isKid: _k, ...line }) => line), ...discounts].filter(
      (l) => l.amount !== 0,
    )
  }

  return {
    /**
     * BIL-3: one issued invoice per Account for the period starting on
     * `periodStart`, with a line per period Membership that has started by
     * then and has not ended before it. Runs at most once per Account and
     * period (the unique `(account, period)`), so running it again does
     * nothing. Due `invoice_due_days` after the billing day, or today if
     * that has passed (a late run). Returns how many invoices it issued.
     */
    run(periodStart: LocalDate) {
      const period: Period = billingPeriodOf(periodStart, billingDay())
      // A late run (after downtime) is not due before it is issued.
      let due = addDays(period.startDate, dueDays())
      const on = today()
      if (due < on) due = on
      const rows = held(db)
        .where(
          and(
            eq(membershipTypes.kind, 'period'),
            lte(memberships.startDate, period.startDate),
            or(isNull(memberships.endDate), gte(memberships.endDate, period.startDate)),
          ),
        )
        .orderBy(
          asc(members.accountId),
          asc(members.name),
          asc(memberships.startDate),
          asc(memberships.id),
        )
        .all()
      const byAccount = new Map<string, typeof rows>()
      for (const r of rows) byAccount.set(r.accountId, [...(byAccount.get(r.accountId) ?? []), r])
      let issued = 0
      for (const [accountId, list] of byAccount) {
        events.transaction((tx) => {
          const [done] = tx
            .select({ id: invoices.id })
            .from(invoices)
            .where(
              and(eq(invoices.accountId, accountId), eq(invoices.periodStart, period.startDate)),
            )
            .all()
          if (done) return
          const charges = list
            .filter((h) => !billed(tx, h.membershipId, period.startDate))
            .map((h) => ({ held: h, charge: chargeFor(h.price, period, period.startDate) }))
          const lines = linesFor(charges)
          if (lines.length === 0) return
          invoiceSvc.generate(tx, {
            accountId,
            createdBy: null,
            periodStart: period.startDate,
            dueDate: due,
            lines,
          })
          issued++
        })
      }
      return issued
    },

    /**
     * BIL-4, on `membership.assigned` (in its transaction): a period
     * Membership's own invoice for what the run will not bill (see
     * `chargesOnAssign`), issued at once. Nothing to bill, no invoice.
     */
    onAssigned(tx: DbOrTx, membershipId: string) {
      const [h] = held(tx)
        .where(and(eq(memberships.id, membershipId), eq(membershipTypes.kind, 'period')))
        .all()
      if (!h) return null
      const charges = chargesOnAssign({
        price: h.price,
        startDate: h.startDate,
        endDate: h.endDate,
        today: today(),
        billingDay: billingDay(),
      }).map((charge) => ({ held: h, charge }))
      const lines = linesFor(charges)
      if (lines.length === 0) return null
      return invoiceSvc.generate(tx, {
        accountId: h.accountId,
        createdBy: h.assignedBy,
        periodStart: null,
        lines,
      })
    },
  }
}

export type BillingRun = ReturnType<typeof createBillingRun>
