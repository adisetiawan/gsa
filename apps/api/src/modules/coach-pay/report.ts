import {
  addDays,
  CURRENCIES,
  type CurrencyCode,
  formatMoney,
  fromUtc,
  isLocalDate,
} from '@gsa/shared'
import { and, asc, eq, gte, lt, sql } from 'drizzle-orm'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { AppError } from '../../platform/errors'
import { day } from '../billing/billing-run'
import { classTypes } from '../catalog/schema'
import { accounts } from '../identity/schema'
import type { MessagingService } from '../messaging/service'
import { weekOf } from '../scheduling/service'
import { coachSessionPay } from './schema'

/** Sessions, minutes and amount (minor units); `unrated` counts sessions paid 0 for want of a rate. */
type Totals = { sessions: number; minutes: number; amount: number; unrated: number }

export type PayReport = {
  startDate: string
  endDate: string
  timezone: string
  coaches: (Totals & {
    coach: { id: string; name: string }
    classTypes: (Totals & { classType: { id: string; name: string } })[]
  })[]
  totals: Totals
}

const zero = (): Totals => ({ sessions: 0, minutes: 0, amount: 0, unrated: 0 })
const add = (to: Totals, row: Totals) => {
  to.sessions += row.sessions
  to.minutes += row.minutes
  to.amount += row.amount
  to.unrated += row.unrated
}

/** PAY-3: a club week's pay rows, summed per coach and class type. */
export function createPayReport({
  db,
  clock,
  timezone,
}: {
  db: Db
  clock: Clock
  timezone: () => string
}) {
  return {
    /** The Monday–Sunday week containing `date` (default today, club time). */
    week(date?: string): PayReport {
      const tz = timezone()
      if (date !== undefined && !isLocalDate(date))
        throw new AppError(422, 'validation_failed', 'Not a valid date', [
          { path: '/week', message: 'Not a valid date' },
        ])
      const { startDate, endDate, from, to } = weekOf(date ?? fromUtc(clock.now(), tz).date, tz)
      const rows = db
        .select({
          coachId: coachSessionPay.coachId,
          coachName: accounts.name,
          classTypeId: coachSessionPay.classTypeId,
          classTypeName: classTypes.name,
          sessions: sql<number>`count(*)`,
          minutes: sql<number>`sum(${coachSessionPay.minutes})`,
          amount: sql<number>`sum(${coachSessionPay.amountMinor})`,
          unrated: sql<number>`sum(${coachSessionPay.rateSource} = 'none')`,
        })
        .from(coachSessionPay)
        .innerJoin(accounts, eq(accounts.id, coachSessionPay.coachId))
        .innerJoin(classTypes, eq(classTypes.id, coachSessionPay.classTypeId))
        .where(and(gte(coachSessionPay.startsAt, from), lt(coachSessionPay.startsAt, to)))
        .groupBy(coachSessionPay.coachId, coachSessionPay.classTypeId)
        .orderBy(asc(accounts.name), asc(coachSessionPay.coachId), asc(classTypes.name))
        .all()

      const totals = zero()
      const coaches: PayReport['coaches'] = []
      for (const r of rows) {
        let coach = coaches.at(-1)
        if (coach?.coach.id !== r.coachId) {
          coach = { coach: { id: r.coachId, name: r.coachName }, ...zero(), classTypes: [] }
          coaches.push(coach)
        }
        const line = {
          sessions: r.sessions,
          minutes: r.minutes,
          amount: r.amount,
          unrated: r.unrated,
        }
        coach.classTypes.push({ classType: { id: r.classTypeId, name: r.classTypeName }, ...line })
        add(coach, line)
        add(totals, line)
      }
      return { startDate, endDate, timezone: tz, coaches, totals }
    },
  }
}

export type PayReportService = ReturnType<typeof createPayReport>

const CSV_HEAD = {
  id: ['Pelatih', 'Jenis kelas', 'Sesi', 'Jam', 'Sesi tanpa tarif', 'Jumlah'],
  en: ['Coach', 'Class type', 'Sessions', 'Hours', 'Sessions without a rate', 'Amount'],
} as const

/** Byte order mark: tells Excel the file is UTF-8 (names with accents). */
const BOM = String.fromCharCode(0xfeff)

/** One CSV cell: quoted when needed, and never read as a formula by a spreadsheet. */
function cell(value: string) {
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

/** Hours to two decimals at most, with a dot: 90 → "1.5". */
const hours = (minutes: number) => String(Math.round((minutes / 60) * 100) / 100)

/**
 * PAY-3 export: a row per coach and class type, then a total row. Amounts in
 * major units of the club currency (header names it), numbers with a dot, so
 * a spreadsheet reads them as numbers. UTF-8 with a BOM and CRLF for Excel.
 */
export function reportCsv(report: PayReport, currency: CurrencyCode, lang: 'id' | 'en' = 'id') {
  const { exponent } = CURRENCIES[currency]
  const money = (minor: number) => (minor / 10 ** exponent).toFixed(exponent)
  const head = CSV_HEAD[lang]
  const lines = [[...head.slice(0, 5), `${head[5]} (${currency})`]]
  for (const c of report.coaches)
    for (const t of c.classTypes)
      lines.push([
        c.coach.name,
        t.classType.name,
        String(t.sessions),
        hours(t.minutes),
        String(t.unrated),
        money(t.amount),
      ])
  const { totals } = report
  lines.push([
    'Total',
    '',
    String(totals.sessions),
    hours(totals.minutes),
    String(totals.unrated),
    money(totals.amount),
  ])
  const body = lines.map((l) => l.map(cell).join(',')).join('\r\n')
  return `${BOM}${body}\r\n`
}

/** PAY-4: each coach's totals for the week before `today`, by WhatsApp, once per coach and week. */
export function createCoachSummaries({
  db,
  report,
  messaging,
  clubName,
  money,
}: {
  db: Db
  report: PayReportService
  messaging: Pick<MessagingService, 'enqueue'>
  clubName: () => string
  money: () => { currency: CurrencyCode; locale: string }
}) {
  return {
    /** Sends last week's summaries (the week before `today`'s). Returns how many were queued. */
    send(today: string) {
      const week = report.week(addDays(today, -7))
      const { currency, locale } = money()
      const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 })
      let queued = 0
      for (const c of week.coaches) {
        const [account] = db
          .select({ phone: accounts.phone })
          .from(accounts)
          .where(eq(accounts.id, c.coach.id))
          .all()
        if (!account) continue
        const { deduped } = messaging.enqueue({
          type: 'coach.weeklySummary',
          to: account.phone,
          vars: {
            club: clubName(),
            week: `${day(week.startDate)} – ${day(week.endDate)}`,
            sessions: String(c.sessions),
            hours: number.format(c.minutes / 60),
            earnings: formatMoney(c.amount, currency, locale),
          },
          target: c.coach.id,
          occurrence: `coach-week:${c.coach.id}:${week.startDate}`,
        })
        if (!deduped) queued++
      }
      return queued
    },
  }
}
