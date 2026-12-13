import { Elysia, t } from 'elysia'
import { defineOperation, type Operations } from '../../platform/operations'
import { changes } from '../catalog/operations'
import { MemberStatusSchema } from '../members/operations'
import type { AssignmentService } from './assignment'
import { CLONE_LIMITS, type CloneService } from './clone'
import type { SessionNotices } from './notices'
import { LEAVE_KINDS, SESSION_STATUSES } from './schema'
import type { SchedulingService } from './service'

const ADMINS = ['owner', 'staff'] as const

const Id = t.String({ minLength: 1, maxLength: 64 })
const LocalDate = t.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })
const LocalTime = t.String({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' })
const Ref = t.Object({ id: t.String(), name: t.String() })

export const SessionSchema = t.Object({
  id: t.String(),
  class: t.Object({ id: t.String(), name: t.String(), archived: t.Boolean(), classType: Ref }),
  date: t.String(),
  startTime: t.String(),
  endTime: t.String(),
  startsAt: t.String(),
  endsAt: t.String(),
  durationMinutes: t.Number(),
  capacity: t.Number(),
  status: t.Union([
    t.Literal(SESSION_STATUSES[0]),
    t.Literal(SESSION_STATUSES[1]),
    t.Literal(SESSION_STATUSES[2]),
  ]),
  coaches: t.Array(Ref),
  memberCount: t.Number(),
  /** SCH-8: ids of its coaches with leave during it; any means it needs cover. */
  onLeave: t.Array(t.String()),
})
export const LeaveSchema = t.Object({
  id: t.String(),
  coach: Ref,
  kind: t.Union([t.Literal(LEAVE_KINDS[0]), t.Literal(LEAVE_KINDS[1]), t.Literal(LEAVE_KINDS[2])]),
  startDate: t.String(),
  endDate: t.String(),
  startTime: t.Union([t.String(), t.Null()]),
  endTime: t.Union([t.String(), t.Null()]),
  startsAt: t.String(),
  endsAt: t.String(),
  reason: t.String(),
})
const RosterSchema = t.Array(
  t.Object({
    id: t.String(),
    name: t.String(),
    memberNo: t.String(),
    status: MemberStatusSchema,
    avatarUrl: t.Union([t.String(), t.Null()]),
    /** A Membership covers this session's class type on its date (SCH-4). */
    covered: t.Boolean(),
  }),
)
const SessionDetailSchema = t.Composite([SessionSchema, t.Object({ members: RosterSchema })])
const Warning = t.Union([t.Literal('over_capacity'), t.Literal('no_membership')])
const Fields = {
  classId: Id,
  date: LocalDate,
  startTime: LocalTime,
  endTime: t.Optional(LocalTime),
  capacity: t.Optional(t.Integer({ minimum: 1, maximum: 100 })),
  coachIds: t.Optional(t.Array(Id, { maxItems: 20 })),
}

/** SCH-1, SCH-2. Admin operations, so also MCP tools; delete needs confirm there. */
const CloneInputSchema = t.Object({
  sessionIds: t.Array(Id, { minItems: 1, maxItems: CLONE_LIMITS.sessions }),
  dates: t.Optional(
    t.Array(t.String({ maxLength: 10 }), { minItems: 1, maxItems: CLONE_LIMITS.dates }),
  ),
  until: t.Optional(t.String({ maxLength: 10 })),
})
const Person = t.Object({ id: t.String(), name: t.String() })
const CopySchema = t.Object({
  sourceId: t.String(),
  class: Person,
  date: t.String(),
  startTime: t.String(),
  endTime: t.String(),
  startsAt: t.String(),
  endsAt: t.String(),
  capacity: t.Number(),
  coaches: t.Array(Person),
  members: t.Array(Person),
  conflicts: t.Array(
    t.Union([
      t.Object({ kind: t.Literal('coach_busy'), id: t.String(), name: t.String() }),
      t.Object({ kind: t.Literal('member_busy'), id: t.String(), name: t.String() }),
      t.Object({ kind: t.Literal('coach_on_leave'), id: t.String(), name: t.String() }),
      t.Object({ kind: t.Literal('over_capacity'), members: t.Number(), capacity: t.Number() }),
    ]),
  ),
})
const CLONE_HELP =
  'Give sessionIds and either dates (each session copied to each date) or until (each session copied to its weekday every week after it, up to that date). Copies keep the time, class, capacity, coaches and Members. Conflicts: coach_busy and member_busy (an overlapping session, existing or another copy), coach_on_leave, over_capacity.'

export const schedulingOperations = (
  service: SchedulingService,
  assignment: AssignmentService,
  cloner: CloneService,
  notices: SessionNotices,
) => {
  const detail = (id: string) => ({ ...service.get(id), members: assignment.roster(id) })
  return {
    week: defineOperation({
      name: 'sessions.week',
      description:
        'The Monday–Sunday week (club timezone) containing a date (default today), with its sessions in start order and the coaches’ leave notices during it. Times are club-local; startsAt and endsAt are UTC. A scheduled session whose onLeave lists coach ids needs cover (SCH-8).',
      method: 'GET',
      path: '/admin/sessions',
      roles: ADMINS,
      destructive: false,
      input: t.Object({ week: t.Optional(LocalDate) }),
      response: t.Object({
        startDate: t.String(),
        endDate: t.String(),
        timezone: t.String(),
        items: t.Array(SessionSchema),
        leave: t.Array(LeaveSchema),
      }),
      handler: ({ input }) => service.week(input.week),
    }),

    get: defineOperation({
      name: 'sessions.get',
      description:
        'One session, with its Members; each says whether a Membership covers this session’s class type on its date.',
      method: 'GET',
      path: '/admin/sessions/one',
      roles: ADMINS,
      destructive: false,
      input: t.Object({ id: Id }),
      response: SessionDetailSchema,
      handler: ({ input }) => detail(input.id),
    }),

    assignMember: defineOperation({
      name: 'sessions.assignMember',
      description:
        'Add a Member to a session (SCH-4). Pending Members are refused (409 member_pending), and a Private session holds one Member (409 private_full). Going over capacity, or the Member having no Membership covering the class type that day, is allowed but returned as warnings.',
      method: 'POST',
      path: '/admin/sessions/members',
      roles: ADMINS,
      destructive: false,
      input: t.Object({ sessionId: Id, memberId: Id }),
      response: t.Object({
        session: SessionDetailSchema,
        added: t.Boolean(),
        warnings: t.Array(Warning),
      }),
      handler: ({ actor, input, audit }) => {
        const { added, warnings } = assignment.assign(
          actor.accountId,
          input.sessionId,
          input.memberId,
        )
        audit({
          entityType: 'session',
          entityId: input.sessionId,
          ...(added ? { after: { memberId: input.memberId, warnings } } : {}),
        })
        return { session: detail(input.sessionId), added, warnings }
      },
    }),

    unassignMember: defineOperation({
      name: 'sessions.unassignMember',
      description: 'Remove a Member from a session (SCH-4).',
      method: 'POST',
      path: '/admin/sessions/members/remove',
      roles: ADMINS,
      destructive: true,
      input: t.Object({ sessionId: Id, memberId: Id }),
      response: t.Object({ session: SessionDetailSchema, removed: t.Boolean() }),
      handler: ({ input, audit }) => {
        const { removed } = assignment.unassign(input.sessionId, input.memberId)
        audit({
          entityType: 'session',
          entityId: input.sessionId,
          ...(removed ? { before: { memberId: input.memberId } } : {}),
        })
        return { session: detail(input.sessionId), removed }
      },
    }),

    create: defineOperation({
      name: 'sessions.create',
      description:
        'Schedule a session of a class on a club-local date and start time. The end time, capacity and coaches default to the class’s (duration, capacity, default coaches). Ends the same day, 15 minutes to 8 hours after it starts.',
      method: 'POST',
      path: '/admin/sessions',
      roles: ADMINS,
      destructive: false,
      input: t.Object(Fields),
      response: SessionSchema,
      handler: ({ input, audit }) => {
        const session = service.create(input)
        audit({
          entityType: 'session',
          entityId: session.id,
          after: {
            classId: session.class.id,
            startsAt: session.startsAt,
            endsAt: session.endsAt,
            capacity: session.capacity,
            coachIds: session.coaches.map((c) => c.id),
          },
        })
        return session
      },
    }),

    update: defineOperation({
      name: 'sessions.update',
      description:
        'Change a session: class, date, times, capacity or coaches (only what is given). Changing the date or start keeps its length unless endTime is given. A cancelled session cannot be changed.',
      method: 'PATCH',
      path: '/admin/sessions',
      roles: ADMINS,
      destructive: false,
      input: t.Object({
        id: Id,
        classId: t.Optional(Id),
        date: t.Optional(LocalDate),
        startTime: t.Optional(LocalTime),
        endTime: t.Optional(LocalTime),
        capacity: Fields.capacity,
        coachIds: Fields.coachIds,
      }),
      response: SessionSchema,
      handler: ({ input: { id, ...patch }, audit }) => {
        const { before, after } = service.update(id, patch)
        const summary = (s: typeof before) => ({
          classId: s.class.id,
          startsAt: s.startsAt,
          endsAt: s.endsAt,
          capacity: s.capacity,
          coachIds: s.coaches.map((c) => c.id).join(','),
        })
        audit({ entityType: 'session', entityId: id, ...changes(summary(before), summary(after)) })
        return after
      },
    }),

    remove: defineOperation({
      name: 'sessions.delete',
      description:
        'Delete a session that is still scheduled (SCH-2). Cancel a session instead once it has happened or people were told about it.',
      method: 'POST',
      path: '/admin/sessions/delete',
      roles: ADMINS,
      destructive: true,
      input: t.Object({ id: Id }),
      response: t.Object({ ok: t.Literal(true) }),
      handler: ({ input, audit }) => {
        const before = service.remove(input.id)
        audit({
          entityType: 'session',
          entityId: input.id,
          before: { classId: before.class.id, startsAt: before.startsAt, endsAt: before.endsAt },
        })
        return { ok: true as const }
      },
    }),

    cancel: defineOperation({
      name: 'sessions.cancel',
      description:
        'Cancel a scheduled session (SCH-7). Unless it has already ended, its coaches and each holder of its Members get a WhatsApp notice, with the reason if given (up to 200 characters). Final: a cancelled session cannot be changed. A session with attendance cannot be cancelled.',
      method: 'POST',
      path: '/admin/sessions/cancel',
      roles: ADMINS,
      destructive: true,
      input: t.Object({ id: Id, reason: t.Optional(t.String({ maxLength: 1000 })) }),
      response: t.Object({ session: SessionDetailSchema, notified: t.Number() }),
      handler: ({ input, audit }) => {
        const { before, notified } = notices.cancel(input.id, input.reason)
        audit({
          entityType: 'session',
          entityId: input.id,
          before: { status: before.status },
          after: { status: 'cancelled', reason: input.reason?.trim() ?? '', notified },
        })
        return { session: detail(input.id), notified }
      },
    }),

    clonePreview: defineOperation({
      name: 'sessions.clonePreview',
      description: `What cloning sessions would create, with conflicts; creates nothing (SCH-3). ${CLONE_HELP}`,
      method: 'POST',
      path: '/admin/sessions/clone/preview',
      roles: ADMINS,
      destructive: false,
      input: CloneInputSchema,
      response: t.Object({ copies: t.Array(CopySchema) }),
      handler: ({ input }) => ({ copies: cloner.preview(input) }),
    }),

    clone: defineOperation({
      name: 'sessions.clone',
      description: `Clone sessions, all copies or none, as the preview shows them (SCH-3). Preview first and confirm with staff. ${CLONE_HELP}`,
      method: 'POST',
      path: '/admin/sessions/clone',
      roles: ADMINS,
      destructive: false,
      input: CloneInputSchema,
      response: t.Object({
        copies: t.Array(t.Composite([t.Object({ id: t.String() }), CopySchema])),
      }),
      handler: ({ actor, input, audit }) => {
        const copies = cloner.clone(actor.accountId, input)
        audit({
          entityType: 'session',
          entityId: input.sessionIds.join(','),
          after: { created: copies.map((c) => c.id) },
        })
        return { copies }
      },
    }),

    forCoach: defineOperation({
      name: 'sessions.mine',
      description: 'The signed-in coach’s upcoming sessions (SCH-5), with who is in each.',
      method: 'GET',
      path: '/coach/sessions',
      roles: ['coach'],
      destructive: false,
      input: t.Object({}),
      response: t.Object({
        items: t.Array(
          t.Composite([
            SessionSchema,
            t.Object({
              members: t.Array(
                t.Object({
                  id: t.String(),
                  name: t.String(),
                  memberNo: t.String(),
                  avatarUrl: t.Union([t.String(), t.Null()]),
                }),
              ),
            }),
          ]),
        ),
      }),
      handler: ({ actor }) => ({ items: assignment.forCoach(actor.accountId) }),
    }),

    forHolder: defineOperation({
      name: 'sessions.upcoming',
      description:
        'Upcoming sessions of the signed-in holder’s Members (SCH-5), naming only their own.',
      method: 'GET',
      path: '/sessions/upcoming',
      roles: ['holder'],
      destructive: false,
      input: t.Object({}),
      response: t.Object({
        items: t.Array(
          t.Object({
            id: t.String(),
            class: t.Object({ id: t.String(), name: t.String(), classType: Ref }),
            date: t.String(),
            startTime: t.String(),
            endTime: t.String(),
            status: SessionSchema.properties.status,
            coaches: t.Array(Ref),
            members: t.Array(Ref),
          }),
        ),
      }),
      handler: ({ actor }) => ({ items: assignment.forHolder(actor.accountId) }),
    }),
  }
}

export const schedulingRoutes = (
  service: SchedulingService,
  assignment: AssignmentService,
  cloner: CloneService,
  notices: SessionNotices,
  ops: Operations,
) => {
  const op = schedulingOperations(service, assignment, cloner, notices)
  return new Elysia()
    .get(op.week.path, ...ops.route(op.week))
    .get(op.get.path, ...ops.route(op.get))
    .post(op.create.path, ...ops.route(op.create))
    .patch(op.update.path, ...ops.route(op.update))
    .post(op.remove.path, ...ops.route(op.remove))
    .post(op.cancel.path, ...ops.route(op.cancel))
    .post(op.clonePreview.path, ...ops.route(op.clonePreview))
    .post(op.clone.path, ...ops.route(op.clone))
    .post(op.assignMember.path, ...ops.route(op.assignMember))
    .post(op.unassignMember.path, ...ops.route(op.unassignMember))
    .get(op.forCoach.path, ...ops.route(op.forCoach))
    .get(op.forHolder.path, ...ops.route(op.forHolder))
}
