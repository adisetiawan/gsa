import { addDays, fromUtc, isLocalDate, toUtc } from '@gsa/shared'
import { and, asc, eq, gt, inArray, lt, ne } from 'drizzle-orm'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { AppError } from '../../platform/errors'
import { accountRoles, accounts } from '../identity/schema'
import type { MessagingService } from '../messaging/service'
import { messageDate, nameList } from './notices'
import { classSessions, type LeaveKind, leaveNotices, sessionCoaches } from './schema'
import type { SchedulingService } from './service'

/** Bounds on a leave notice (SCH-8). */
export const LEAVE_LIMITS = { reason: 200, days: 60, daysAhead: 365 } as const
/** Sessions named in the staff alert; the rest are counted. */
export const ALERT_SESSIONS = 5

export type LeaveInput = {
  kind: LeaveKind
  /** Club-local `YYYY-MM-DD`: the day, or the first day of a range. */
  date: string
  /** The last day of a `days` range (inclusive). */
  endDate?: string
  /** Club-local `HH:mm`, for `hours`. */
  startTime?: string
  endTime?: string
  reason: string
}

export type LeaveSpan = {
  kind: LeaveKind
  startDate: string
  endDate: string
  startTime: string | null
  endTime: string | null
  startsAt: string
  endsAt: string
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const invalid = (path: string, message: string) =>
  new AppError(422, 'validation_failed', message, [{ path, message }])

/**
 * SCH-8: the UTC span of a leave notice. A day runs from its midnight to the
 * next, club time; a range of days from the first day's midnight to the
 * midnight after the last; an hour range between two times on one day.
 */
export function leaveSpan(input: Omit<LeaveInput, 'reason'>, timezone: string): LeaveSpan {
  if (!isLocalDate(input.date)) throw invalid('/date', 'Not a valid date')
  const midnight = (date: string) => toUtc(date, '00:00', timezone).toISOString()
  if (input.kind === 'hours') {
    const { startTime, endTime } = input
    if (!startTime || !TIME.test(startTime)) throw invalid('/startTime', 'Not a valid time')
    if (!endTime || !TIME.test(endTime)) throw invalid('/endTime', 'Not a valid time')
    if (endTime <= startTime) throw invalid('/endTime', 'The leave must end after it starts')
    return {
      kind: 'hours',
      startDate: input.date,
      endDate: input.date,
      startTime,
      endTime,
      startsAt: toUtc(input.date, startTime, timezone).toISOString(),
      endsAt: toUtc(input.date, endTime, timezone).toISOString(),
    }
  }
  let endDate = input.date
  if (input.kind === 'days') {
    if (input.endDate === undefined || !isLocalDate(input.endDate))
      throw invalid('/endDate', 'Not a valid date')
    if (input.endDate <= input.date) throw invalid('/endDate', 'The last day must follow the first')
    if (input.endDate > addDays(input.date, LEAVE_LIMITS.days - 1))
      throw invalid('/endDate', `At most ${LEAVE_LIMITS.days} days`)
    endDate = input.endDate
  }
  return {
    kind: input.kind,
    startDate: input.date,
    endDate,
    startTime: null,
    endTime: null,
    startsAt: midnight(input.date),
    endsAt: midnight(addDays(endDate, 1)),
  }
}

type Row = typeof leaveNotices.$inferSelect
const view = (r: Row, coach: { id: string; name: string }) => ({
  id: r.id,
  coach,
  kind: r.kind,
  startDate: r.startDate,
  endDate: r.endDate,
  startTime: r.startTime,
  endTime: r.endTime,
  startsAt: r.startsAt,
  endsAt: r.endsAt,
  reason: r.reason,
})
export type LeaveNotice = ReturnType<typeof view>

/**
 * Needs cover (SCH-8): for each scheduled session among `ids`, its coaches
 * with a leave notice overlapping it. Worked out when read, so it clears by
 * itself when the coach is unassigned, the session is cancelled or completed,
 * or the notice is withdrawn.
 */
export function coachesOnLeave(db: Db, ids: string[]) {
  const bySession = new Map<string, string[]>()
  for (const r of db
    .selectDistinct({ sessionId: sessionCoaches.sessionId, accountId: sessionCoaches.accountId })
    .from(sessionCoaches)
    .innerJoin(classSessions, eq(classSessions.id, sessionCoaches.sessionId))
    .innerJoin(leaveNotices, eq(leaveNotices.accountId, sessionCoaches.accountId))
    .where(
      and(
        inArray(sessionCoaches.sessionId, ids),
        eq(classSessions.status, 'scheduled'),
        lt(leaveNotices.startsAt, classSessions.endsAt),
        gt(leaveNotices.endsAt, classSessions.startsAt),
      ),
    )
    .orderBy(asc(sessionCoaches.accountId))
    .all())
    bySession.set(r.sessionId, [...(bySession.get(r.sessionId) ?? []), r.accountId])
  return bySession
}

/** Leave notices of any coach overlapping a UTC span, by start. */
export function leaveDuring(db: Db, startsAt: string, endsAt: string) {
  return db
    .select({ notice: leaveNotices, id: accounts.id, name: accounts.name })
    .from(leaveNotices)
    .innerJoin(accounts, eq(accounts.id, leaveNotices.accountId))
    .where(and(lt(leaveNotices.startsAt, endsAt), gt(leaveNotices.endsAt, startsAt)))
    .orderBy(asc(leaveNotices.startsAt), asc(accounts.name))
    .all()
    .map((r) => view(r.notice, { id: r.id, name: r.name }))
}

/** "pada Senin, 14 Desember", "dari … sampai …", "pada … pukul 13:00–15:00". */
export function leavePeriod(
  n: Pick<LeaveSpan, 'kind' | 'startDate' | 'endDate' | 'startTime' | 'endTime'>,
) {
  if (n.kind === 'days') return `dari ${messageDate(n.startDate)} sampai ${messageDate(n.endDate)}`
  if (n.kind === 'hours')
    return `pada ${messageDate(n.startDate)} pukul ${n.startTime}–${n.endTime}`
  return `pada ${messageDate(n.startDate)}`
}

/** "Tumbling (Senin, 14 Desember 16:00) dan 3 sesi lainnya", or "tidak ada". */
export function sessionList(
  sessions: { class: { name: string }; date: string; startTime: string }[],
) {
  if (sessions.length === 0) return 'tidak ada'
  const named = sessions
    .slice(0, ALERT_SESSIONS)
    .map((s) => `${s.class.name} (${messageDate(s.date)} ${s.startTime})`)
  const rest = sessions.length - named.length
  return nameList(rest > 0 ? [...named, `${rest} sesi lainnya`] : named)
}

/** SCH-8 (ADR 0006): coaches' leave notices, the staff alert, and the leave check for clone. */
export function createLeaveService({
  db,
  clock,
  messaging,
  scheduling,
  timezone,
  appUrl,
}: {
  db: Db
  clock: Clock
  messaging: Pick<MessagingService, 'enqueue'>
  scheduling: Pick<SchedulingService, 'byIds'>
  timezone: () => string
  appUrl: string
}) {
  const coach = (id: string) => {
    const [row] = db
      .select({ id: accounts.id, name: accounts.name })
      .from(accounts)
      .where(eq(accounts.id, id))
      .all()
    if (!row) throw new AppError(404, 'not_found', 'No such account')
    return row
  }

  /** The scheduled sessions a coach is on during a span. */
  function sessionsDuring(accountId: string, span: { startsAt: string; endsAt: string }) {
    const ids = db
      .select({ id: classSessions.id })
      .from(sessionCoaches)
      .innerJoin(classSessions, eq(classSessions.id, sessionCoaches.sessionId))
      .where(
        and(
          eq(sessionCoaches.accountId, accountId),
          eq(classSessions.status, 'scheduled'),
          lt(classSessions.startsAt, span.endsAt),
          gt(classSessions.endsAt, span.startsAt),
        ),
      )
      .all()
      .map((r) => r.id)
    return scheduling.byIds(ids)
  }

  /** Owner and staff, each once, other than the coach on leave. */
  const staff = (except: string) =>
    db
      .selectDistinct({ id: accounts.id, phone: accounts.phone })
      .from(accountRoles)
      .innerJoin(accounts, eq(accounts.id, accountRoles.accountId))
      .where(and(inArray(accountRoles.role, ['owner', 'staff']), ne(accounts.id, except)))
      .orderBy(asc(accounts.id))
      .all()

  return {
    /**
     * SCH-8: record a leave notice. It takes effect at once: the coach's
     * overlapping scheduled sessions need cover, and staff are alerted.
     */
    create(accountId: string, input: LeaveInput) {
      const tz = timezone()
      const span = leaveSpan(input, tz)
      const now = clock.now()
      if (span.endsAt <= now.toISOString()) throw invalid('/date', 'This time is already over')
      if (span.startDate > addDays(fromUtc(now, tz).date, LEAVE_LIMITS.daysAhead))
        throw invalid('/date', 'At most a year ahead')
      const reason = input.reason.trim()
      if (reason === '') throw invalid('/reason', 'Give a reason')
      if (reason.length > LEAVE_LIMITS.reason)
        throw invalid('/reason', `At most ${LEAVE_LIMITS.reason} characters`)

      const who = coach(accountId)
      const row: Row = {
        id: Bun.randomUUIDv7(),
        accountId,
        ...span,
        reason,
        createdAt: now.toISOString(),
      }
      // Read after the insert, so each session already shows the coach on leave.
      const { sessions, alerted } = db.transaction((tx) => {
        tx.insert(leaveNotices).values(row).run()
        const sessions = sessionsDuring(accountId, span)
        const vars = {
          coach: who.name,
          period: leavePeriod(span),
          sessions: sessionList(sessions),
          url: `${appUrl.replace(/\/+$/, '')}/admin/schedule?week=${span.startDate}`,
        }
        // A new notice is a new occurrence, so nothing here is deduped.
        const to = staff(accountId)
        for (const s of to)
          messaging.enqueue(
            {
              type: 'leave.notice',
              to: s.phone,
              vars,
              target: s.id,
              occurrence: `leave:${row.id}`,
            },
            tx,
          )
        return { sessions, alerted: to.length }
      })
      return { notice: view(row, who), sessions, alerted }
    },

    /** SCH-8: the coach withdraws a notice of their own that has not started; its flags clear. */
    withdraw(accountId: string, id: string) {
      const [row] = db
        .select()
        .from(leaveNotices)
        .where(and(eq(leaveNotices.id, id), eq(leaveNotices.accountId, accountId)))
        .all()
      if (!row) throw new AppError(404, 'not_found', 'No such leave notice')
      if (row.startsAt <= clock.now().toISOString())
        throw new AppError(409, 'leave_started', 'Leave that has started cannot be withdrawn')
      db.delete(leaveNotices).where(eq(leaveNotices.id, id)).run()
      return view(row, coach(accountId))
    },

    /** The coach's notices that have not ended, soonest first. */
    mine(accountId: string) {
      const who = coach(accountId)
      return db
        .select()
        .from(leaveNotices)
        .where(
          and(
            eq(leaveNotices.accountId, accountId),
            gt(leaveNotices.endsAt, clock.now().toISOString()),
          ),
        )
        .orderBy(asc(leaveNotices.startsAt))
        .all()
        .map((r) => view(r, who))
    },

    /** Whether a coach has leave overlapping a UTC span (clone's `coach_on_leave`, SCH-3). */
    onLeave(accountId: string, startsAt: string, endsAt: string) {
      return (
        db
          .select({ id: leaveNotices.id })
          .from(leaveNotices)
          .where(
            and(
              eq(leaveNotices.accountId, accountId),
              lt(leaveNotices.startsAt, endsAt),
              gt(leaveNotices.endsAt, startsAt),
            ),
          )
          .limit(1)
          .all().length > 0
      )
    },
  }
}

export type LeaveService = ReturnType<typeof createLeaveService>
