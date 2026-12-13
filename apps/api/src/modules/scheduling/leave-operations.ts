import { Elysia, t } from 'elysia'
import { defineOperation, type Operations } from '../../platform/operations'
import { LEAVE_LIMITS, type LeaveService } from './leave'
import { LeaveSchema, SessionSchema } from './operations'
import { LEAVE_KINDS } from './schema'

const COACH = ['coach'] as const
const LocalDate = t.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })
const LocalTime = t.String({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' })

/** SCH-8. A coach's own notices: coach operations, so not MCP tools (staff see leave in sessions.week). */
export const leaveOperations = (service: LeaveService) => ({
  mine: defineOperation({
    name: 'leave.mine',
    description: 'The signed-in coach’s leave notices that have not ended, soonest first.',
    method: 'GET',
    path: '/coach/leave',
    roles: COACH,
    destructive: false,
    input: t.Object({}),
    response: t.Object({ items: t.Array(LeaveSchema) }),
    handler: ({ actor }) => ({ items: service.mine(actor.accountId) }),
  }),

  create: defineOperation({
    name: 'leave.create',
    description:
      'Submit a leave notice (SCH-8): one day, a range of days (date to endDate), or an hour range on one day (startTime to endTime), with a reason. It takes effect at once: the coach’s overlapping sessions need cover and staff are alerted on WhatsApp.',
    method: 'POST',
    path: '/coach/leave',
    roles: COACH,
    destructive: false,
    input: t.Object({
      kind: t.Union([
        t.Literal(LEAVE_KINDS[0]),
        t.Literal(LEAVE_KINDS[1]),
        t.Literal(LEAVE_KINDS[2]),
      ]),
      date: LocalDate,
      endDate: t.Optional(LocalDate),
      startTime: t.Optional(LocalTime),
      endTime: t.Optional(LocalTime),
      reason: t.String({ maxLength: LEAVE_LIMITS.reason + 100 }),
    }),
    response: t.Object({ notice: LeaveSchema, sessions: t.Array(SessionSchema) }),
    handler: ({ actor, input, audit }) => {
      const { notice, sessions, alerted } = service.create(actor.accountId, input)
      audit({
        entityType: 'leave',
        entityId: notice.id,
        after: {
          kind: notice.kind,
          startsAt: notice.startsAt,
          endsAt: notice.endsAt,
          reason: notice.reason,
          sessions: sessions.map((s) => s.id),
          alerted,
        },
      })
      return { notice, sessions }
    },
  }),

  withdraw: defineOperation({
    name: 'leave.withdraw',
    description:
      'Withdraw one of your leave notices that has not started; its sessions no longer need cover.',
    method: 'POST',
    path: '/coach/leave/withdraw',
    roles: COACH,
    destructive: false,
    input: t.Object({ id: t.String({ minLength: 1, maxLength: 64 }) }),
    response: LeaveSchema,
    handler: ({ actor, input, audit }) => {
      const before = service.withdraw(actor.accountId, input.id)
      audit({
        entityType: 'leave',
        entityId: before.id,
        before: {
          kind: before.kind,
          startsAt: before.startsAt,
          endsAt: before.endsAt,
          reason: before.reason,
        },
      })
      return before
    },
  }),
})

export const leaveRoutes = (service: LeaveService, ops: Operations) => {
  const op = leaveOperations(service)
  return new Elysia()
    .get(op.mine.path, ...ops.route(op.mine))
    .post(op.create.path, ...ops.route(op.create))
    .post(op.withdraw.path, ...ops.route(op.withdraw))
}
