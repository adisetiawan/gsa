import { addDays, type CurrencyCode, daysBetween, formatMoney, type LocalDate } from '@gsa/shared'
import { and, eq, gt, isNotNull, lte, sql } from 'drizzle-orm'
import type { Db } from '../../platform/db'
import type { DbOrTx } from '../../platform/events'
import { accounts } from '../identity/schema'
import type { MessagingService } from '../messaging/service'
import { day } from './billing-run'
import { invoiceLines, invoices, payments } from './schema'

const totalOf = sql<number>`coalesce((select sum(${invoiceLines.amountMinor}) from ${invoiceLines} where ${invoiceLines.invoiceId} = ${invoices.id}), 0)`
const paidOf = sql<number>`coalesce((select sum(${payments.amountMinor}) from ${payments} where ${payments.invoiceId} = ${invoices.id}), 0)`

/** Which reminder an unpaid issued invoice gets on `today`, if any (BIL-10). */
export type Reminder =
  | { type: 'payment.dueReminder'; occurrence: string }
  | { type: 'payment.overdue'; occurrence: string }

/**
 * BIL-10, the reminder rule. Every occurrence names the due date, so a due
 * date moved by staff starts its reminders afresh; the outbox drops one
 * already sent, so running twice (or catching up) sends nothing twice.
 *
 * - before: from `daysBefore` days ahead until the day before it is due,
 *   once; only for an invoice issued before that window opened (one issued
 *   later has just had its "invoice issued" message). None when 0.
 * - due day: on the due date.
 * - overdue: the day after the due date, then every `everyDays` days; a day
 *   missed (downtime) is caught up once within its window.
 */
export function reminderFor(
  invoice: { id: string; issueDate: LocalDate; dueDate: LocalDate },
  today: LocalDate,
  daysBefore: number,
  everyDays: number,
): Reminder | null {
  const key = `invoice:${invoice.id}:${invoice.dueDate}`
  if (today === invoice.dueDate) return { type: 'payment.dueReminder', occurrence: `${key}:due` }
  if (today < invoice.dueDate) {
    const opens = addDays(invoice.dueDate, -daysBefore)
    // With 0 days before, the window opens on the due day: none.
    return today >= opens && invoice.issueDate < opens
      ? { type: 'payment.dueReminder', occurrence: `${key}:before` }
      : null
  }
  const late = daysBetween(invoice.dueDate, today)
  return {
    type: 'payment.overdue',
    occurrence: `${key}:overdue:${Math.floor((late - 1) / everyDays)}`,
  }
}

/** BIL-10: the "invoice issued" message and the daily payment reminders. */
export function createInvoiceMessages({
  db,
  messaging,
  clubName,
  appUrl,
  money,
  daysBefore,
  everyDays,
}: {
  db: Db
  messaging: Pick<MessagingService, 'enqueue'>
  clubName: () => string
  appUrl: string
  money: () => { currency: CurrencyCode; locale: string }
  daysBefore: () => number
  everyDays: () => number
}) {
  const url = (id: string) => `${appUrl.replace(/\/+$/, '')}/invoices/${id}`
  const format = (amount: number) => {
    const { currency, locale } = money()
    return formatMoney(amount, currency, locale)
  }

  /** Issued invoices of these, with what is left to pay and where to send. */
  const unpaid = (tx: DbOrTx) =>
    tx
      .select({
        id: invoices.id,
        number: invoices.number,
        issueDate: invoices.issueDate,
        dueDate: invoices.dueDate,
        accountId: invoices.accountId,
        phone: accounts.phone,
        balance: sql<number>`${totalOf} - ${paidOf}`,
      })
      .from(invoices)
      .innerJoin(accounts, eq(accounts.id, invoices.accountId))

  return {
    /** On `invoice.issued` (in its transaction): the holder hears of it, once. */
    onIssued(tx: DbOrTx, invoiceId: string) {
      const [inv] = unpaid(tx).where(eq(invoices.id, invoiceId)).all()
      // Issuing always sets the number and dates; a total of 0 is paid on issue and needs no message.
      if (!inv?.number || !inv.dueDate || inv.balance <= 0) return
      messaging.enqueue(
        {
          type: 'invoice.issued',
          to: inv.phone,
          vars: {
            club: clubName(),
            number: inv.number,
            amount: format(inv.balance),
            dueDate: day(inv.dueDate),
            url: url(inv.id),
          },
          target: inv.accountId,
          occurrence: `invoice:${inv.id}:issued`,
        },
        tx,
      )
    },

    /** The daily job: every unpaid issued invoice's reminder for `today`. Returns how many were queued. */
    remind(today: LocalDate) {
      const before = daysBefore()
      const every = everyDays()
      let queued = 0
      const due = unpaid(db)
        .where(
          and(
            eq(invoices.state, 'issued'),
            isNotNull(invoices.dueDate),
            lte(invoices.dueDate, addDays(today, before)),
            gt(sql`${totalOf} - ${paidOf}`, 0),
          ),
        )
        .all()
      for (const inv of due) {
        if (!inv.number || !inv.issueDate || !inv.dueDate) continue
        const reminder = reminderFor(
          { id: inv.id, issueDate: inv.issueDate, dueDate: inv.dueDate },
          today,
          before,
          every,
        )
        if (!reminder) continue
        const { deduped } = messaging.enqueue({
          type: reminder.type,
          to: inv.phone,
          vars: {
            club: clubName(),
            number: inv.number,
            amount: format(inv.balance),
            dueDate: day(inv.dueDate),
            url: url(inv.id),
          },
          target: inv.accountId,
          occurrence: reminder.occurrence,
        })
        if (!deduped) queued++
      }
      return queued
    },
  }
}

export type InvoiceMessages = ReturnType<typeof createInvoiceMessages>
