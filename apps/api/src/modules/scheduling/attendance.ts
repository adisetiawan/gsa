import { isAdmin, type Role } from '@gsa/shared'
import { desc, eq } from 'drizzle-orm'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { AppError } from '../../platform/errors'
import type { EventBus } from '../../platform/events'
import type { AssignmentService } from './assignment'
import { type AttendanceStatus, attendance, classSessions } from './schema'
import type { SchedulingService } from './service'

declare module '../../platform/events' {
  interface EventMap {
    /** Attendance was submitted (SCH-6): billing consumes credits, coach pay is written. */
    'session.completed': { sessionId: string }
    /**
     * Staff changed attendance after submission (SCH-6): every edit that changed
     * something, a remark included; `before` equals `after` when only the remark
     * changed. Billing reverses or consumes credits where the status changed.
     */
    'attendance.changed': {
      sessionId: string
      changes: {
        memberId: string
        before: AttendanceStatus | null
        after: AttendanceStatus
      }[]
    }
  }
}

export type Mark = { memberId: string; status: AttendanceStatus; remark?: string }
export type AttendanceActor = { accountId: string; roles: readonly Role[] }

/** Remarks are for the family (SCH-6, PRG-3). */
export const REMARK_MAX = 500

const invalid = (path: string, message: string) =>
  new AppError(422, 'validation_failed', message, [{ path, message }])
const noSession = () => new AppError(404, 'not_found', 'No such session')

/** SCH-6: the attendance sheet, its submission, staff edits, and a Member's history. */
export function createAttendanceService({
  db,
  clock,
  events,
  scheduling,
  assignment,
}: {
  db: Db
  clock: Clock
  events: EventBus
  scheduling: Pick<SchedulingService, 'get' | 'byIds'>
  assignment: Pick<AssignmentService, 'roster'>
}) {
  const now = () => clock.now().toISOString()

  /** Staff and the owner may open any session; a coach only one they coach (else 404). */
  function open(actor: AttendanceActor, sessionId: string) {
    const session = scheduling.get(sessionId)
    if (!isAdmin(actor.roles) && !session.coaches.some((c) => c.id === actor.accountId))
      throw noSession()
    return session
  }

  function marksOf(sessionId: string) {
    return new Map(
      db
        .select()
        .from(attendance)
        .where(eq(attendance.sessionId, sessionId))
        .all()
        .map((r) => [r.memberId, r]),
    )
  }

  /** Each mark once, for a Member on the roster; remarks trimmed. */
  function check(marks: Mark[], rosterIds: Set<string>) {
    const seen = new Set<string>()
    return marks.map((m, i) => {
      if (!rosterIds.has(m.memberId))
        throw invalid(`/marks/${i}/memberId`, 'This Member is not in the session')
      if (seen.has(m.memberId)) throw invalid(`/marks/${i}/memberId`, 'Each Member is marked once')
      seen.add(m.memberId)
      const remark = (m.remark ?? '').trim()
      if (remark.length > REMARK_MAX)
        throw invalid(`/marks/${i}/remark`, `A remark is at most ${REMARK_MAX} characters`)
      return { memberId: m.memberId, status: m.status, remark }
    })
  }

  function sheet(actor: AttendanceActor, sessionId: string) {
    const session = open(actor, sessionId)
    const marks = marksOf(sessionId)
    return {
      session,
      submitted: session.status === 'completed',
      members: assignment.roster(sessionId).map(({ id, name, memberNo, avatarUrl, covered }) => {
        const mark = marks.get(id)
        return {
          id,
          name,
          memberNo,
          avatarUrl,
          covered,
          status: mark?.status ?? null,
          remark: mark?.remark ?? '',
        }
      }),
    }
  }

  return {
    sheet,

    /**
     * SCH-6: an assigned coach or staff marks every Member once the session has
     * started; the session becomes `completed` and `session.completed` is emitted.
     */
    submit(actor: AttendanceActor, sessionId: string, marks: Mark[]) {
      const session = open(actor, sessionId)
      if (session.status === 'cancelled')
        throw new AppError(409, 'session_cancelled', 'A cancelled session has no attendance')
      if (session.status === 'completed')
        throw new AppError(409, 'already_submitted', 'Attendance was already submitted')
      if (session.startsAt > now())
        throw new AppError(409, 'not_started', 'Attendance is taken once the session has started')
      const roster = new Set(assignment.roster(sessionId).map((m) => m.id))
      const checked = check(marks, roster)
      if (checked.length !== roster.size)
        throw invalid('/marks', 'Mark every Member of the session')
      const at = now()
      events.transaction((tx) => {
        if (checked.length > 0)
          tx.insert(attendance)
            .values(
              checked.map((m) => ({ sessionId, ...m, markedBy: actor.accountId, markedAt: at })),
            )
            .run()
        tx.update(classSessions)
          .set({ status: 'completed', updatedAt: at })
          .where(eq(classSessions.id, sessionId))
          .run()
        events.emit('session.completed', { sessionId })
      })
      return sheet(actor, sessionId)
    },

    /**
     * SCH-6: staff change submitted attendance (some Members, or one added
     * since). Returns what changed; `attendance.changed` is emitted when anything did.
     */
    update(actor: AttendanceActor, sessionId: string, marks: Mark[]) {
      const session = open(actor, sessionId)
      if (session.status !== 'completed')
        throw new AppError(409, 'not_submitted', 'Attendance has not been submitted yet')
      const roster = new Set(assignment.roster(sessionId).map((m) => m.id))
      const checked = check(marks, roster)
      const current = marksOf(sessionId)
      const changed = checked.filter((m) => {
        const was = current.get(m.memberId)
        return !was || was.status !== m.status || was.remark !== m.remark
      })
      const at = now()
      if (changed.length > 0)
        events.transaction((tx) => {
          for (const m of changed)
            tx.insert(attendance)
              .values({ sessionId, ...m, markedBy: actor.accountId, markedAt: at })
              .onConflictDoUpdate({
                target: [attendance.sessionId, attendance.memberId],
                set: {
                  status: m.status,
                  remark: m.remark,
                  markedBy: actor.accountId,
                  markedAt: at,
                },
              })
              .run()
          events.emit('attendance.changed', {
            sessionId,
            changes: changed.map((m) => ({
              memberId: m.memberId,
              before: current.get(m.memberId)?.status ?? null,
              after: m.status,
            })),
          })
        })
      return {
        sheet: sheet(actor, sessionId),
        changes: changed.map((m) => ({
          memberId: m.memberId,
          before: current.has(m.memberId)
            ? {
                status: current.get(m.memberId)?.status as AttendanceStatus,
                remark: current.get(m.memberId)?.remark as string,
              }
            : null,
          after: { status: m.status, remark: m.remark },
        })),
      }
    },

    /** PRG-3: a Member's attendance, newest first, with the remarks. */
    history(memberId: string, limit = 100) {
      const rows = db
        .select({
          sessionId: attendance.sessionId,
          status: attendance.status,
          remark: attendance.remark,
        })
        .from(attendance)
        .innerJoin(classSessions, eq(classSessions.id, attendance.sessionId))
        .where(eq(attendance.memberId, memberId))
        .orderBy(desc(classSessions.startsAt))
        .limit(limit)
        .all()
      const sessions = new Map(scheduling.byIds(rows.map((r) => r.sessionId)).map((s) => [s.id, s]))
      return rows.map((r) => {
        // The foreign key keeps the session there.
        const s = sessions.get(r.sessionId) as NonNullable<ReturnType<typeof sessions.get>>
        return {
          sessionId: s.id,
          class: { id: s.class.id, name: s.class.name },
          date: s.date,
          startTime: s.startTime,
          endTime: s.endTime,
          status: r.status,
          remark: r.remark,
        }
      })
    },
  }
}

export type AttendanceService = ReturnType<typeof createAttendanceService>
