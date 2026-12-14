import { addDays, fromUtc, isLocalDate, toUtc } from '@gsa/shared'
import { and, asc, count, eq, gte, inArray, lt } from 'drizzle-orm'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { AppError } from '../../platform/errors'
import type { EventBus } from '../../platform/events'
import { classes, classTypes } from '../catalog/schema'
import { type CatalogService, DURATION } from '../catalog/service'
import { accounts } from '../identity/schema'
import { coachesOnLeave, leaveDuring } from './leave'
import { classSessions, type SessionStatus, sessionCoaches, sessionMembers } from './schema'

/** The Monday–Sunday club week containing `day`: its first date and its UTC bounds [from, to). */
export function weekOf(day: string, tz: string) {
  const { weekday } = fromUtc(toUtc(day, '12:00', tz), tz)
  const startDate = addDays(day, 1 - weekday)
  return {
    startDate,
    endDate: addDays(startDate, 6),
    from: toUtc(startDate, '00:00', tz).toISOString(),
    to: toUtc(addDays(startDate, 7), '00:00', tz).toISOString(),
  }
}

declare module '../../platform/events' {
  interface EventMap {
    /** A session was edited (SCH-2): coach pay recalculates a completed one (PAY-2). */
    'session.updated': { sessionId: string }
  }
}

export type SessionInput = {
  classId: string
  /** Club-local `YYYY-MM-DD`. */
  date: string
  /** Club-local `HH:mm`. */
  startTime: string
  /** Club-local `HH:mm` the same day. Omitted: start plus the class's duration. */
  endTime?: string
  /** Omitted: the class's capacity. */
  capacity?: number
  /** Omitted: the class's default coaches. */
  coachIds?: string[]
}

const invalid = (path: string, message: string) =>
  new AppError(422, 'validation_failed', message, [{ path, message }])
const noSession = () => new AppError(404, 'not_found', 'No such session')
const MINUTE = 60_000

/** SCH-1, SCH-2 (ADR 0005): dated sessions, and the week grid in club time. */
export function createSchedulingService({
  db,
  clock,
  events,
  catalog,
  timezone,
}: {
  db: Db
  clock: Clock
  events: EventBus
  catalog: CatalogService
  timezone: () => string
}) {
  const now = () => clock.now().toISOString()

  function coachesOf(ids: string[]) {
    const bySession = new Map<string, { id: string; name: string }[]>()
    if (ids.length === 0) return bySession
    for (const row of db
      .select({ sessionId: sessionCoaches.sessionId, id: accounts.id, name: accounts.name })
      .from(sessionCoaches)
      .innerJoin(accounts, eq(accounts.id, sessionCoaches.accountId))
      .where(inArray(sessionCoaches.sessionId, ids))
      .orderBy(asc(accounts.name))
      .all()) {
      const list = bySession.get(row.sessionId) ?? []
      list.push({ id: row.id, name: row.name })
      bySession.set(row.sessionId, list)
    }
    return bySession
  }

  function memberCounts(ids: string[]) {
    return new Map(
      db
        .select({ sessionId: sessionMembers.sessionId, n: count() })
        .from(sessionMembers)
        .where(inArray(sessionMembers.sessionId, ids))
        .groupBy(sessionMembers.sessionId)
        .all()
        .map((r) => [r.sessionId, r.n]),
    )
  }

  function views(where: ReturnType<typeof and>) {
    const tz = timezone()
    const rows = db
      .select()
      .from(classSessions)
      .innerJoin(classes, eq(classes.id, classSessions.classId))
      .innerJoin(classTypes, eq(classTypes.id, classes.classTypeId))
      .where(where)
      .orderBy(asc(classSessions.startsAt), asc(classes.name))
      .all()
    const ids = rows.map((r) => r.class_sessions.id)
    const coaches = coachesOf(ids)
    const counts = memberCounts(ids)
    const onLeave = coachesOnLeave(db, ids)
    return rows.map(({ class_sessions: s, classes: c, class_types: ct }) => {
      const start = fromUtc(new Date(s.startsAt), tz)
      return {
        id: s.id,
        class: {
          id: c.id,
          name: c.name,
          archived: c.archivedAt !== null,
          classType: { id: ct.id, name: ct.name },
        },
        date: start.date,
        startTime: start.time,
        endTime: fromUtc(new Date(s.endsAt), tz).time,
        startsAt: s.startsAt,
        endsAt: s.endsAt,
        durationMinutes: Math.round((Date.parse(s.endsAt) - Date.parse(s.startsAt)) / MINUTE),
        capacity: s.capacity,
        status: s.status as SessionStatus,
        coaches: coaches.get(s.id) ?? [],
        memberCount: counts.get(s.id) ?? 0,
        /** SCH-8: coaches with leave during it; any means it needs cover. Scheduled sessions only. */
        onLeave: onLeave.get(s.id) ?? [],
      }
    })
  }
  const mustSession = (id: string) => {
    const [view] = views(eq(classSessions.id, id))
    if (!view) throw noSession()
    return view
  }

  /** A class sessions can be made from: an existing one, archived only if the session has it. */
  function checkClass(id: string, current?: string) {
    const klass = (() => {
      try {
        return catalog.getClass(id)
      } catch (error) {
        if (error instanceof AppError && error.status === 404) return null
        throw error
      }
    })()
    if (!klass || (klass.archived && id !== current))
      throw invalid('/classId', 'Choose a class that is not archived')
    return klass
  }

  /** The UTC span of a club-local date and times; the end must follow the start within 8 hours. */
  function span(date: string, startTime: string, end: { time: string } | { minutes: number }) {
    if (!isLocalDate(date)) throw invalid('/date', 'Not a valid date')
    const tz = timezone()
    const startsAt = toUtc(date, startTime, tz)
    const endsAt =
      'time' in end
        ? toUtc(date, end.time, tz)
        : new Date(startsAt.getTime() + end.minutes * MINUTE)
    const minutes = (endsAt.getTime() - startsAt.getTime()) / MINUTE
    if ('time' in end && end.time < startTime)
      throw invalid('/endTime', 'The session must end after it starts, on the same day')
    if (minutes < DURATION.min || minutes > DURATION.max)
      throw invalid('/endTime', 'A session lasts 15 minutes to 8 hours')
    return { startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() }
  }

  function saveCoaches(tx: Pick<Db, 'insert' | 'delete'>, sessionId: string, coachIds: string[]) {
    tx.delete(sessionCoaches).where(eq(sessionCoaches.sessionId, sessionId)).run()
    tx.insert(sessionCoaches)
      .values(coachIds.map((accountId) => ({ sessionId, accountId })))
      .run()
  }
  const checkCoaches = (ids: string[]) => {
    if (ids.length === 0) throw invalid('/coachIds', 'A session needs at least one coach')
    return catalog.checkCoaches(ids)
  }

  return {
    /**
     * SCH-2: the Monday–Sunday week (club time) containing `date` (default:
     * today), with its sessions by start time.
     */
    week(date?: string) {
      const tz = timezone()
      if (date !== undefined && !isLocalDate(date)) throw invalid('/week', 'Not a valid date')
      const { startDate, from, to } = weekOf(date ?? fromUtc(clock.now(), tz).date, tz)
      const items = views(and(gte(classSessions.startsAt, from), lt(classSessions.startsAt, to)))
      // SCH-8: the coaches' leave notices during the week, with their reasons.
      const leave = leaveDuring(db, from, to)
      return { startDate, endDate: addDays(startDate, 6), timezone: tz, items, leave }
    },

    get: mustSession,

    /** The UTC span of club-local times (SCH-1 rules), for clone. */
    span,

    /** Sessions by id, in start order. */
    byIds(ids: string[]) {
      return views(inArray(classSessions.id, ids))
    },

    /** SCH-1: from a class, its defaults filling in what is not given. */
    create(input: SessionInput) {
      const klass = checkClass(input.classId)
      const times = span(
        input.date,
        input.startTime,
        input.endTime ? { time: input.endTime } : { minutes: klass.durationMinutes },
      )
      const coachIds = checkCoaches(input.coachIds ?? klass.coaches.map((c) => c.id))
      const id = Bun.randomUUIDv7()
      const at = now()
      db.transaction((tx) => {
        tx.insert(classSessions)
          .values({
            id,
            classId: klass.id,
            ...times,
            capacity: input.capacity ?? klass.capacity,
            status: 'scheduled',
            createdAt: at,
            updatedAt: at,
          })
          .run()
        saveCoaches(tx, id, coachIds)
      })
      return mustSession(id)
    },

    /** Changes what is given; a cancelled session is final. */
    update(id: string, patch: Partial<SessionInput>) {
      const before = mustSession(id)
      if (before.status === 'cancelled')
        throw new AppError(409, 'session_cancelled', 'A cancelled session cannot be changed')
      const classId = patch.classId ?? before.class.id
      if (patch.classId !== undefined) checkClass(patch.classId, before.class.id)
      const times =
        patch.date !== undefined || patch.startTime !== undefined || patch.endTime !== undefined
          ? span(
              patch.date ?? before.date,
              patch.startTime ?? before.startTime,
              patch.endTime !== undefined
                ? { time: patch.endTime }
                : { minutes: before.durationMinutes },
            )
          : null
      const coachIds = patch.coachIds === undefined ? undefined : checkCoaches(patch.coachIds)
      events.transaction((tx) => {
        tx.update(classSessions)
          .set({
            classId,
            ...(times ?? {}),
            ...(patch.capacity !== undefined ? { capacity: patch.capacity } : {}),
            updatedAt: now(),
          })
          .where(eq(classSessions.id, id))
          .run()
        if (coachIds) saveCoaches(tx, id, coachIds)
        events.emit('session.updated', { sessionId: id })
      })
      return { before, after: mustSession(id) }
    },

    /** SCH-2: only a `scheduled` session can be deleted. */
    remove(id: string) {
      const before = mustSession(id)
      if (before.status !== 'scheduled')
        throw new AppError(
          409,
          'not_deletable',
          'Only a scheduled session can be deleted; cancel it instead',
        )
      db.delete(classSessions).where(eq(classSessions.id, id)).run()
      return before
    },
  }
}

export type SchedulingService = ReturnType<typeof createSchedulingService>
