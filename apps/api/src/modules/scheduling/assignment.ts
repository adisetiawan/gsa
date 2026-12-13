import { and, asc, count, eq, gt, gte, lt, or } from 'drizzle-orm'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { AppError } from '../../platform/errors'
import { members } from '../members/schema'
import { avatarUrlOf, type MembersService } from '../members/service'
import type { MembershipsService } from '../memberships/service'
import { attendance, classSessions, sessionCoaches, sessionMembers } from './schema'
import type { SchedulingService } from './service'

/** The seeded Private 1-on-1 class type: its sessions hold one Member (SCH-4, ADR 0005). */
export const PRIVATE_CLASS_TYPE = 'private'
/** How far ahead the coach and holder schedules look (SCH-5). */
export const UPCOMING_DAYS = 28
/** How long a session waiting for attendance stays on its coach's list (SCH-6). */
export const ATTENDANCE_DAYS = 14

export type AssignmentWarning = 'over_capacity' | 'no_membership'

const DAY = 86_400_000

/** SCH-4, SCH-5: who is in a session, and the schedules coaches and holders see. */
export function createAssignmentService({
  db,
  clock,
  scheduling,
  members: memberSvc,
  memberships,
}: {
  db: Db
  clock: Clock
  scheduling: SchedulingService
  members: Pick<MembersService, 'statusOf'>
  memberships: Pick<MembershipsService, 'covered'>
}) {
  const now = () => clock.now().toISOString()
  const countIn = (sessionId: string) =>
    db
      .select({ n: count() })
      .from(sessionMembers)
      .where(eq(sessionMembers.sessionId, sessionId))
      .get()?.n ?? 0

  /** A session's Members by name, each with whether a Membership covers this session. */
  function roster(sessionId: string) {
    const session = scheduling.get(sessionId)
    const rows = db
      .select({
        id: members.id,
        name: members.name,
        memberNo: members.memberNo,
        status: members.status,
        avatarFile: members.avatarFile,
      })
      .from(sessionMembers)
      .innerJoin(members, eq(members.id, sessionMembers.memberId))
      .where(eq(sessionMembers.sessionId, sessionId))
      .orderBy(asc(members.name))
      .all()
    const covered = memberships.covered(
      rows.map((r) => r.id),
      session.class.classType.id,
      session.date,
    )
    return rows.map(({ avatarFile, ...r }) => ({
      ...r,
      avatarUrl: avatarUrlOf(avatarFile),
      covered: covered.has(r.id),
    }))
  }

  function openSession(sessionId: string) {
    const session = scheduling.get(sessionId)
    if (session.status === 'cancelled')
      throw new AppError(409, 'session_cancelled', 'A cancelled session cannot be changed')
    return session
  }

  /** Upcoming (not yet ended, within UPCOMING_DAYS) sessions among these ids' query. */
  const window = () => {
    const from = clock.now()
    return and(
      gt(classSessions.endsAt, from.toISOString()),
      lt(classSessions.startsAt, new Date(from.getTime() + UPCOMING_DAYS * DAY).toISOString()),
    )
  }

  /** A coach's list also keeps sessions still waiting for attendance (SCH-6). */
  const coachWindow = () =>
    or(
      window(),
      and(
        eq(classSessions.status, 'scheduled'),
        gte(
          classSessions.startsAt,
          new Date(clock.now().getTime() - ATTENDANCE_DAYS * DAY).toISOString(),
        ),
        lt(classSessions.startsAt, clock.now().toISOString()),
      ),
    )

  return {
    roster,

    /**
     * SCH-4: add a Member. Pending Members are refused, and a Private session
     * takes one Member; going over capacity or lacking a covering Membership
     * only warns.
     */
    assign(actorId: string, sessionId: string, memberId: string) {
      const session = openSession(sessionId)
      const member = memberSvc.statusOf(memberId)
      if (!member) throw new AppError(404, 'not_found', 'No such Member')
      if (member.status === 'pending')
        throw new AppError(
          409,
          'member_pending',
          'A pending Member cannot join sessions until they have a Membership',
        )
      const already = db
        .select({ id: sessionMembers.memberId })
        .from(sessionMembers)
        .where(and(eq(sessionMembers.sessionId, sessionId), eq(sessionMembers.memberId, memberId)))
        .get()
      if (!already) {
        if (session.class.classType.id === PRIVATE_CLASS_TYPE && countIn(sessionId) >= 1)
          throw new AppError(409, 'private_full', 'A private session holds one Member')
        db.insert(sessionMembers)
          .values({ sessionId, memberId, assignedBy: actorId, assignedAt: now() })
          .run()
      }
      const warnings: AssignmentWarning[] = []
      if (countIn(sessionId) > session.capacity) warnings.push('over_capacity')
      if (!memberships.covered([memberId], session.class.classType.id, session.date).has(memberId))
        warnings.push('no_membership')
      return { added: !already, warnings }
    },

    /** SCH-4: remove a Member. */
    unassign(sessionId: string, memberId: string) {
      openSession(sessionId)
      const marked = db
        .select({ id: attendance.memberId })
        .from(attendance)
        .where(and(eq(attendance.sessionId, sessionId), eq(attendance.memberId, memberId)))
        .get()
      if (marked)
        throw new AppError(
          409,
          'has_attendance',
          'This Member has attendance in the session; change their attendance instead',
        )
      const removed = db
        .delete(sessionMembers)
        .where(and(eq(sessionMembers.sessionId, sessionId), eq(sessionMembers.memberId, memberId)))
        .returning({ id: sessionMembers.memberId })
        .all()
      return { removed: removed.length > 0 }
    },

    /** Whether the Member is in any session this coach coaches (they may see the photo). */
    coaches(coachId: string, memberId: string) {
      return (
        db
          .select({ id: sessionMembers.memberId })
          .from(sessionMembers)
          .innerJoin(sessionCoaches, eq(sessionCoaches.sessionId, sessionMembers.sessionId))
          .where(and(eq(sessionCoaches.accountId, coachId), eq(sessionMembers.memberId, memberId)))
          .get() !== undefined
      )
    },

    /** SCH-5: a coach's own upcoming sessions, and recent ones still waiting for attendance. */
    forCoach(accountId: string) {
      const ids = db
        .select({ id: classSessions.id })
        .from(classSessions)
        .innerJoin(sessionCoaches, eq(sessionCoaches.sessionId, classSessions.id))
        .where(and(eq(sessionCoaches.accountId, accountId), coachWindow()))
        .all()
        .map((r) => r.id)
      return scheduling.byIds(ids).map((s) => ({
        ...s,
        members: roster(s.id).map(({ id, name, memberNo, avatarUrl }) => ({
          id,
          name,
          memberNo,
          avatarUrl,
        })),
      }))
    },

    /** SCH-5: upcoming sessions of a holder's Members, naming only their own Members. */
    forHolder(accountId: string) {
      const rows = db
        .select({ sessionId: sessionMembers.sessionId, id: members.id, name: members.name })
        .from(sessionMembers)
        .innerJoin(members, eq(members.id, sessionMembers.memberId))
        .innerJoin(classSessions, eq(classSessions.id, sessionMembers.sessionId))
        .where(and(eq(members.accountId, accountId), window()))
        .orderBy(asc(members.name))
        .all()
      const mine = new Map<string, { id: string; name: string }[]>()
      for (const r of rows)
        mine.set(r.sessionId, [...(mine.get(r.sessionId) ?? []), { id: r.id, name: r.name }])
      return scheduling.byIds([...mine.keys()]).map((s) => ({
        id: s.id,
        class: { id: s.class.id, name: s.class.name, classType: s.class.classType },
        date: s.date,
        startTime: s.startTime,
        endTime: s.endTime,
        status: s.status,
        coaches: s.coaches.map((c) => ({ id: c.id, name: c.name })),
        members: mine.get(s.id) ?? [],
      }))
    },
  }
}

export type AssignmentService = ReturnType<typeof createAssignmentService>
