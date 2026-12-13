import { addDays, billingPeriodOf, daysBetween, type LocalDate, prorate } from '@gsa/shared'

/** A billing period: `startDate` inclusive, `endDate` exclusive (the next billing day). */
export type Period = { startDate: LocalDate; endDate: LocalDate; days: number }

/** One period of a period Membership to bill, from `from` (its start, or the period's). */
export type PeriodCharge = {
  period: Period
  from: LocalDate
  /** Days billed: from `from` to the period's end. */
  days: number
  amount: number
}

const next = (p: Period, billingDay: number): Period => billingPeriodOf(p.endDate, billingDay)

/** BIL-4: the price for `from` to the end of `period`, by days, rounded to a minor unit. */
export function chargeFor(price: number, period: Period, from: LocalDate): PeriodCharge {
  const days = daysBetween(from, period.endDate)
  return { period, from, days, amount: prorate(price, days, period.days) }
}

/**
 * BIL-4: what assigning a period Membership bills at once, on its own invoice.
 *
 * - Its first period, prorated from the start date, whenever it starts after
 *   that period's billing day: even a period still to come.
 * - Every period that has already begun (today included), in full after the
 *   first: a back-dated Membership catches up to the current period.
 * - Nothing the billing run will bill: a period that starts after today and
 *   that the Membership covers from its billing day.
 * - Nothing from a period that starts after the Membership has ended.
 */
export function chargesOnAssign(input: {
  price: number
  startDate: LocalDate
  endDate: LocalDate | null
  today: LocalDate
  billingDay: number
}): PeriodCharge[] {
  const { price, startDate, endDate, today, billingDay } = input
  const charges: PeriodCharge[] = []
  let period: Period = billingPeriodOf(startDate, billingDay)
  for (;;) {
    if (endDate !== null && endDate < period.startDate) break
    const midPeriod = startDate > period.startDate
    const from = midPeriod ? startDate : period.startDate
    if (period.startDate > today) {
      if (midPeriod) charges.push(chargeFor(price, period, from))
      break
    }
    charges.push(chargeFor(price, period, from))
    if (period.endDate > today) break
    period = next(period, billingDay)
  }
  return charges
}

/** The last day a period covers, for descriptions. */
export const lastDay = (p: Period) => addDays(p.endDate, -1)
