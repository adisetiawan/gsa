import { addDays, fromUtc, isLocalDate } from '@gsa/shared'
import { and, asc, eq, gt, inArray, lt, ne } from 'drizzle-orm'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { AppError } from '../../platform/errors'
import type { CatalogService } from '../catalog/service'
import { members } from '../members/schema'
import { classSessions, sessionCoaches, sessionMembers } from './schema'
import type { SchedulingService } from './service'

/** Bounds on one clone (SCH-3): what staff can still check in a preview. */
export const CLONE_LIMITS = { sessions: 50, dates: 60, copies: 500, daysAhead: 365 } as const

export type CloneInput = {
  sessionIds: string[]
  /** Copy each session to each of these club-local dates… */
  dates?: string[]
  /** …or to the same weekday every week after it, up to this club-local date. */
  until?: string
}

export type Conflict =
  | { kind: 'coach_busy'; id: string; name: string }
  | { kind: 'member_busy'; id: string; name: string }
  | { kind: 'coach_on_leave'; id: string; name: string }
  | { kind: 'over_capacity'; members: number; capacity: number }

/** Whether a coach is on leave during a span; leave notices arrive with SCH-8 (T27). */
export type LeaveCheck = (accountId: string, startsAt: string, endsAt: string) => boolean

const invalid = (path: string, message: string) =>
  new AppError(422, 'validation_failed', message, [{ path, message }])
const overlaps = (
  a: { startsAt: string; endsAt: string },
  b: { startsAt: string; endsAt: string },
) => a.startsAt < b.endsAt && b.startsAt < a.endsAt

/**
 * SCH-3: copy sessions (time, class, coaches, Members) to other dates. The
 * preview and the clone share one plan, worked out afresh each time, so what
 * is created is what a preview at that moment would show.
 */
export function createCloneService({
  db,
  clock,
  scheduling,
  catalog,
  timezone,
  onLeave = () => false,
}: {
  db: Db
  clock: Clock
  scheduling: Pick<SchedulingService, 'byIds' | 'span'>
  catalog: Pick<CatalogService, 'checkCoaches'>
  timezone: () => string
  onLeave?: LeaveCheck
}) {
  function rosters(ids: string[]) {
    const bySession = new Map<string, { id: string; name: string }[]>()
    for (const r of db
      .select({ sessionId: sessionMembers.sessionId, id: members.id, name: members.name })
      .from(sessionMembers)
      .innerJoin(members, eq(members.id, sessionMembers.memberId))
      .where(inArray(sessionMembers.sessionId, ids))
      .orderBy(asc(members.name))
      .all())
      bySession.set(r.sessionId, [
        ...(bySession.get(r.sessionId) ?? []),
        { id: r.id, name: r.name },
      ])
    return bySession
  }

  /** Sessions already booked (not cancelled) that overlap the span, by coach or by Member. */
  function busy(
    span: { startsAt: string; endsAt: string },
    coachIds: string[],
    memberIds: string[],
  ) {
    const live = and(
      ne(classSessions.status, 'cancelled'),
      lt(classSessions.startsAt, span.endsAt),
      gt(classSessions.endsAt, span.startsAt),
    )
    const coaches = new Set(
      db
        .select({ id: sessionCoaches.accountId })
        .from(sessionCoaches)
        .innerJoin(classSessions, eq(classSessions.id, sessionCoaches.sessionId))
        .where(and(live, inArray(sessionCoaches.accountId, coachIds)))
        .all()
        .map((r) => r.id),
    )
    const booked = new Set(
      db
        .select({ id: sessionMembers.memberId })
        .from(sessionMembers)
        .innerJoin(classSessions, eq(classSessions.id, sessionMembers.sessionId))
        .where(and(live, inArray(sessionMembers.memberId, memberIds)))
        .all()
        .map((r) => r.id),
    )
    return { coaches, members: booked }
  }

  function targets(input: CloneInput, sourceDate: string) {
    if (input.dates) return input.dates
    const until = input.until as string
    const dates: string[] = []
    for (let d = addDays(sourceDate, 7); d <= until; d = addDays(d, 7)) dates.push(d)
    return dates
  }

  function plan(input: CloneInput) {
    if ((input.dates === undefined) === (input.until === undefined))
      throw invalid('/dates', 'Choose either dates or a weekly end date')
    const today = fromUtc(clock.now(), timezone()).date
    const limit = addDays(today, CLONE_LIMITS.daysAhead)
    input.dates?.forEach((d, i) => {
      if (!isLocalDate(d)) throw invalid(`/dates/${i}`, 'Not a valid date')
      if (d > limit) throw invalid(`/dates/${i}`, 'At most a year ahead')
    })
    const dates = input.dates && [...new Set(input.dates)].sort()
    if (input.until !== undefined) {
      if (!isLocalDate(input.until)) throw invalid('/until', 'Not a valid date')
      if (input.until > limit) throw invalid('/until', 'At most a year ahead')
    }

    const ids = [...new Set(input.sessionIds)]
    const sources = scheduling.byIds(ids)
    if (sources.length !== ids.length) throw new AppError(404, 'not_found', 'No such session')
    for (const s of sources) {
      if (s.status === 'cancelled')
        throw new AppError(409, 'session_cancelled', 'A cancelled session cannot be cloned')
      if (s.class.archived) throw invalid('/sessionIds', `The class of ${s.class.name} is archived`)
      try {
        catalog.checkCoaches(s.coaches.map((c) => c.id))
      } catch (error) {
        if (error instanceof AppError && error.status === 422)
          throw invalid('/sessionIds', `A coach of ${s.class.name} no longer has the coach role`)
        throw error
      }
    }
    const roster = rosters(ids)

    const copies = sources.flatMap((s) =>
      targets({ ...input, dates }, s.date).map((date) => ({
        source: s,
        date,
        ...scheduling.span(date, s.startTime, { time: s.endTime }),
        members: roster.get(s.id) ?? [],
      })),
    )
    if (copies.length > CLONE_LIMITS.copies)
      throw invalid('/dates', `At most ${CLONE_LIMITS.copies} copies at once`)
    copies.sort(
      (a, b) =>
        a.startsAt.localeCompare(b.startsAt) ||
        a.source.class.name.localeCompare(b.source.class.name),
    )

    return copies.map((copy, i) => {
      const { source, members: who } = copy
      const booked = busy(
        copy,
        source.coaches.map((c) => c.id),
        who.map((m) => m.id),
      )
      // The other copies in this same clone book people too.
      for (const [j, other] of copies.entries())
        if (j !== i && overlaps(copy, other)) {
          for (const c of other.source.coaches) booked.coaches.add(c.id)
          for (const m of other.members) booked.members.add(m.id)
        }
      const conflicts: Conflict[] = [
        ...source.coaches
          .filter((c) => booked.coaches.has(c.id))
          .map((c) => ({ kind: 'coach_busy' as const, id: c.id, name: c.name })),
        ...source.coaches
          .filter((c) => onLeave(c.id, copy.startsAt, copy.endsAt))
          .map((c) => ({ kind: 'coach_on_leave' as const, id: c.id, name: c.name })),
        ...who
          .filter((m) => booked.members.has(m.id))
          .map((m) => ({ kind: 'member_busy' as const, id: m.id, name: m.name })),
        ...(who.length > source.capacity
          ? [{ kind: 'over_capacity' as const, members: who.length, capacity: source.capacity }]
          : []),
      ]
      return {
        sourceId: source.id,
        class: { id: source.class.id, name: source.class.name },
        date: copy.date,
        startTime: source.startTime,
        endTime: source.endTime,
        startsAt: copy.startsAt,
        endsAt: copy.endsAt,
        capacity: source.capacity,
        coaches: source.coaches,
        members: who,
        conflicts,
      }
    })
  }

  return {
    /** SCH-3: what a clone would create, with its conflicts. Creates nothing. */
    preview: plan,

    /** SCH-3: create the copies, independent of their sources, all or none. */
    clone(actorId: string, input: CloneInput) {
      const copies = plan(input)
      if (copies.length === 0) throw invalid('/until', 'There is nothing to create')
      const at = clock.now().toISOString()
      const created = copies.map((c) => ({ ...c, id: Bun.randomUUIDv7() }))
      db.transaction((tx) => {
        for (const c of created) {
          tx.insert(classSessions)
            .values({
              id: c.id,
              classId: c.class.id,
              startsAt: c.startsAt,
              endsAt: c.endsAt,
              capacity: c.capacity,
              status: 'scheduled',
              createdAt: at,
              updatedAt: at,
            })
            .run()
          tx.insert(sessionCoaches)
            .values(c.coaches.map((x) => ({ sessionId: c.id, accountId: x.id })))
            .run()
          if (c.members.length > 0)
            tx.insert(sessionMembers)
              .values(
                c.members.map((m) => ({
                  sessionId: c.id,
                  memberId: m.id,
                  assignedBy: actorId,
                  assignedAt: at,
                })),
              )
              .run()
        }
      })
      return created
    },
  }
}

export type CloneService = ReturnType<typeof createCloneService>
