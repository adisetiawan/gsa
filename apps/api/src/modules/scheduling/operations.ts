import { Elysia, t } from 'elysia'
import { defineOperation, type Operations } from '../../platform/operations'
import { changes } from '../catalog/operations'
import { SESSION_STATUSES } from './schema'
import type { SchedulingService } from './service'

const ADMINS = ['owner', 'staff'] as const

const Id = t.String({ minLength: 1, maxLength: 64 })
const LocalDate = t.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })
const LocalTime = t.String({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' })
const Ref = t.Object({ id: t.String(), name: t.String() })

const SessionSchema = t.Object({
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
})
const Fields = {
  classId: Id,
  date: LocalDate,
  startTime: LocalTime,
  endTime: t.Optional(LocalTime),
  capacity: t.Optional(t.Integer({ minimum: 1, maximum: 100 })),
  coachIds: t.Optional(t.Array(Id, { maxItems: 20 })),
}

/** SCH-1, SCH-2. Admin operations, so also MCP tools; delete needs confirm there. */
export const schedulingOperations = (service: SchedulingService) => ({
  week: defineOperation({
    name: 'sessions.week',
    description:
      'The Monday–Sunday week (club timezone) containing a date (default today), with its sessions in start order. Times are club-local; startsAt and endsAt are UTC.',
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
    }),
    handler: ({ input }) => service.week(input.week),
  }),

  get: defineOperation({
    name: 'sessions.get',
    description: 'One session.',
    method: 'GET',
    path: '/admin/sessions/one',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ id: Id }),
    response: SessionSchema,
    handler: ({ input }) => service.get(input.id),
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
})

export const schedulingRoutes = (service: SchedulingService, ops: Operations) => {
  const op = schedulingOperations(service)
  return new Elysia()
    .get(op.week.path, ...ops.route(op.week))
    .get(op.get.path, ...ops.route(op.get))
    .post(op.create.path, ...ops.route(op.create))
    .patch(op.update.path, ...ops.route(op.update))
    .post(op.remove.path, ...ops.route(op.remove))
}
