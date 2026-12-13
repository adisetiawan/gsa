import { Elysia, t } from 'elysia'
import type { Actor } from '../../platform/authz'
import { AppError } from '../../platform/errors'
import { defineOperation, type Operations } from '../../platform/operations'
import type { MembersService } from '../members/service'
import { type AttendanceService, REMARK_MAX } from './attendance'
import { SessionSchema } from './operations'

const MARKERS = ['owner', 'staff', 'coach'] as const
const ADMINS = ['owner', 'staff'] as const
const Id = t.String({ minLength: 1, maxLength: 64 })
const Status = t.Union([t.Literal('present'), t.Literal('absent')])
const Marks = t.Array(
  t.Object({
    memberId: Id,
    status: Status,
    remark: t.Optional(t.String({ maxLength: REMARK_MAX + 100 })),
  }),
  { maxItems: 200 },
)
const SheetSchema = t.Object({
  session: SessionSchema,
  submitted: t.Boolean(),
  members: t.Array(
    t.Object({
      id: t.String(),
      name: t.String(),
      memberNo: t.String(),
      avatarUrl: t.Union([t.String(), t.Null()]),
      covered: t.Boolean(),
      status: t.Union([Status, t.Null()]),
      remark: t.String(),
    }),
  ),
})
const noSuchMember = () => new AppError(404, 'not_found', 'No such Member')

/** SCH-6, PRG-3. */
export const attendanceOperations = (service: AttendanceService, members: MembersService) => ({
  get: defineOperation({
    name: 'attendance.get',
    description:
      'The attendance sheet of a session: its Members with their marks and remarks, and whether it was submitted. Coaches only for sessions they coach.',
    method: 'GET',
    path: '/sessions/attendance',
    roles: MARKERS,
    destructive: false,
    input: t.Object({ id: Id }),
    response: SheetSchema,
    handler: ({ actor, input }) => service.sheet(actor, input.id),
  }),

  submit: defineOperation({
    name: 'attendance.submit',
    description:
      'Submit attendance once a session has started (SCH-6): every Member of the session marked present or absent, with an optional remark for the family (up to 500 characters). The session becomes completed. An assigned coach or staff; afterwards only staff change it (attendance.update).',
    method: 'POST',
    path: '/sessions/attendance',
    roles: MARKERS,
    destructive: false,
    input: t.Object({ sessionId: Id, marks: Marks }),
    response: SheetSchema,
    handler: ({ actor, input, audit }) => {
      const sheet = service.submit(actor, input.sessionId, input.marks)
      const count = (s: string) => input.marks.filter((m) => m.status === s).length
      audit({
        entityType: 'session',
        entityId: input.sessionId,
        after: { status: 'completed', present: count('present'), absent: count('absent') },
      })
      return sheet
    },
  }),

  update: defineOperation({
    name: 'attendance.update',
    description:
      'Change submitted attendance (SCH-6, staff): give only the Members to change, including one added to the session since. Every change is audited.',
    method: 'PATCH',
    path: '/sessions/attendance',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ sessionId: Id, marks: Marks }),
    response: SheetSchema,
    handler: ({ actor, input, audit }) => {
      const { sheet, changes } = service.update(actor, input.sessionId, input.marks)
      audit({
        entityType: 'session',
        entityId: input.sessionId,
        ...(changes.length > 0
          ? {
              before: Object.fromEntries(changes.map((c) => [c.memberId, c.before])),
              after: Object.fromEntries(changes.map((c) => [c.memberId, c.after])),
            }
          : {}),
      })
      return sheet
    },
  }),

  history: defineOperation({
    name: 'attendance.history',
    description:
      'A Member’s attendance, newest first, with the remarks (PRG-3). Holders only for their own Members.',
    method: 'GET',
    path: '/members/attendance',
    roles: [...MARKERS, 'holder'],
    destructive: false,
    input: t.Object({ memberId: Id }),
    response: t.Object({
      items: t.Array(
        t.Object({
          sessionId: t.String(),
          class: t.Object({ id: t.String(), name: t.String() }),
          date: t.String(),
          startTime: t.String(),
          endTime: t.String(),
          status: Status,
          remark: t.String(),
        }),
      ),
    }),
    handler: ({ actor, input }) => {
      mayRead(actor, input.memberId, members)
      return { items: service.history(input.memberId) }
    },
  }),
})

/** Staff and coaches read any Member's attendance; a holder only their own Members'. */
function mayRead(actor: Actor, memberId: string, members: MembersService) {
  if (actor.roles.some((r) => (MARKERS as readonly string[]).includes(r))) return
  if (members.ownerOf(memberId) !== actor.accountId) throw noSuchMember()
}

export const attendanceRoutes = (
  service: AttendanceService,
  members: MembersService,
  ops: Operations,
) => {
  const op = attendanceOperations(service, members)
  return new Elysia()
    .get(op.get.path, ...ops.route(op.get))
    .post(op.submit.path, ...ops.route(op.submit))
    .patch(op.update.path, ...ops.route(op.update))
    .get(op.history.path, ...ops.route(op.history))
}
