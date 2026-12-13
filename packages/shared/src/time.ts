/**
 * Club-timezone helpers (PLT-6). Instants are stored as UTC; calendar logic
 * (weeks, billing periods, reminders) is done on local dates in the club
 * timezone. Uses Intl only, no date library.
 */

/** Calendar date in the club timezone, `YYYY-MM-DD`. */
export type LocalDate = string
/** Wall-clock time in the club timezone, `HH:mm` (24h). */
export type LocalTime = string

export type LocalDateTime = {
  date: LocalDate
  time: LocalTime
  /** ISO weekday: 1 = Monday … 7 = Sunday. */
  weekday: number
}

export type DateRange = {
  /** First local date in the range (inclusive). */
  startDate: LocalDate
  /** First local date after the range (exclusive). */
  endDate: LocalDate
  /** `startDate` 00:00 in the timezone, as a UTC instant. */
  start: Date
  /** `endDate` 00:00 in the timezone, as a UTC instant. */
  end: Date
  /** Number of calendar days in the range. */
  days: number
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/
const DAY_MS = 86_400_000

export function isValidTimeZone(tz: string): boolean {
  if (!tz) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

function parseDate(date: LocalDate): [number, number, number] {
  const m = DATE_RE.exec(date)
  if (!m) throw new RangeError(`Invalid local date: ${date}`)
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const check = new Date(Date.UTC(y, mo - 1, d))
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
    throw new RangeError(`Invalid local date: ${date}`)
  }
  return [y, mo, d]
}

function parseTime(time: LocalTime): [number, number] {
  const m = TIME_RE.exec(time)
  if (!m) throw new RangeError(`Invalid local time: ${time}`)
  return [Number(m[1]), Number(m[2])]
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0')

function formatDate(y: number, m: number, d: number): LocalDate {
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}`
}

const formatters = new Map<string, Intl.DateTimeFormat>()

function wallClockMs(instant: number, tz: string): number {
  let f = formatters.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    formatters.set(tz, f)
  }
  const p: Record<string, string> = {}
  for (const { type, value } of f.formatToParts(new Date(instant))) p[type] = value
  return Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour),
    Number(p.minute),
    Number(p.second),
  )
}

/** Offset of `tz` from UTC at `instant`, in ms (e.g. +7h for Asia/Jakarta). */
export function tzOffsetMs(instant: Date, tz: string): number {
  const t = Math.floor(instant.getTime() / 1000) * 1000
  return wallClockMs(t, tz) - t
}

/**
 * Converts a local wall-clock time in `tz` to a UTC instant.
 * - Ambiguous times (DST fall-back) resolve to the earlier instant.
 * - Non-existent times (DST spring-forward gap) shift forward by the gap.
 */
export function toUtc(date: LocalDate, time: LocalTime, tz: string): Date {
  const [y, mo, d] = parseDate(date)
  const [hh, mm] = parseTime(time)
  const wall = Date.UTC(y, mo - 1, d, hh, mm)

  // Offsets in force a day either side bracket any DST transition near `wall`.
  const before = tzOffsetMs(new Date(wall - DAY_MS), tz)
  const after = tzOffsetMs(new Date(wall + DAY_MS), tz)
  const candidates = [wall - before, wall - after].filter((t) => wallClockMs(t, tz) === wall)
  if (candidates.length > 0) return new Date(Math.min(...candidates))
  // In a spring-forward gap: interpret with the pre-transition offset, which
  // lands the same distance past the gap.
  return new Date(wall - before)
}

/** A `YYYY-MM-DD` date that exists on the calendar (no 31 April, no 29 February 2015). */
export function isLocalDate(value: string): value is LocalDate {
  const match = DATE_RE.exec(value)
  if (!match) return false
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}

/** Converts a UTC instant to local date, time and ISO weekday in `tz`. */
export function fromUtc(instant: Date, tz: string): LocalDateTime {
  const wall = new Date(wallClockMs(Math.floor(instant.getTime() / 1000) * 1000, tz))
  const isoWeekday = wall.getUTCDay() === 0 ? 7 : wall.getUTCDay()
  return {
    date: formatDate(wall.getUTCFullYear(), wall.getUTCMonth() + 1, wall.getUTCDate()),
    time: `${pad(wall.getUTCHours())}:${pad(wall.getUTCMinutes())}`,
    weekday: isoWeekday,
  }
}

export function addDays(date: LocalDate, days: number): LocalDate {
  const [y, m, d] = parseDate(date)
  const t = new Date(Date.UTC(y, m - 1, d) + days * DAY_MS)
  return formatDate(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate())
}

/** Whole calendar days from `from` to `to` (negative if `to` is earlier). */
export function daysBetween(from: LocalDate, to: LocalDate): number {
  const [y1, m1, d1] = parseDate(from)
  const [y2, m2, d2] = parseDate(to)
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / DAY_MS)
}

function range(startDate: LocalDate, endDate: LocalDate, tz: string): DateRange {
  return {
    startDate,
    endDate,
    start: toUtc(startDate, '00:00', tz),
    end: toUtc(endDate, '00:00', tz),
    days: daysBetween(startDate, endDate),
  }
}

/** The Monday–Sunday week containing `instant`, in `tz`. */
export function weekRange(instant: Date, tz: string): DateRange {
  const { date, weekday } = fromUtc(instant, tz)
  const startDate = addDays(date, -(weekday - 1))
  return range(startDate, addDays(startDate, 7), tz)
}

/**
 * The billing period containing `instant`: from the most recent billing day
 * (inclusive) to the next one (exclusive), in `tz`. `billingDay` is 1–28 so
 * every month has it.
 */
export function billingPeriod(instant: Date, billingDay: number, tz: string): DateRange {
  const { startDate, endDate } = billingPeriodOf(fromUtc(instant, tz).date, billingDay)
  return range(startDate, endDate, tz)
}

/**
 * The billing period containing the club-local `date`: `startDate` is the
 * most recent billing day (inclusive), `endDate` the next one (exclusive).
 */
export function billingPeriodOf(
  date: LocalDate,
  billingDay: number,
): { startDate: LocalDate; endDate: LocalDate; days: number } {
  if (!Number.isInteger(billingDay) || billingDay < 1 || billingDay > 28) {
    throw new RangeError(`billingDay must be an integer 1–28, got ${billingDay}`)
  }
  const [y, m, d] = parseDate(date)
  const startMonthIndex = d >= billingDay ? m - 1 : m - 2
  const start = new Date(Date.UTC(y, startMonthIndex, billingDay))
  const end = new Date(Date.UTC(y, startMonthIndex + 1, billingDay))
  const startDate = formatDate(start.getUTCFullYear(), start.getUTCMonth() + 1, start.getUTCDate())
  const endDate = formatDate(end.getUTCFullYear(), end.getUTCMonth() + 1, end.getUTCDate())
  return { startDate, endDate, days: daysBetween(startDate, endDate) }
}
