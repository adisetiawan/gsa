import { Elysia, t } from 'elysia'
import { defineOperation, type Operations } from '../../platform/operations'
import { MemberStatusSchema } from '../members/operations'
import type { MembershipsService, MembershipView } from './service'

const ADMINS = ['owner', 'staff'] as const
const Id = t.String({ minLength: 1, maxLength: 64 })
const LocalDate = t.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })

export const MembershipSchema = t.Object({
  id: t.String(),
  memberId: t.String(),
  type: t.Object({
    id: t.String(),
    name: t.String(),
    kind: t.Union([t.Literal('period'), t.Literal('pack')]),
    archived: t.Boolean(),
  }),
  startDate: t.String(),
  /** Inclusive; null: no end yet. */
  endDate: t.Union([t.String(), t.Null()]),
  /** On today's date in the club timezone. */
  state: t.Union([t.Literal('upcoming'), t.Literal('current'), t.Literal('ended')]),
})
const auditable = ({ type, state: _, ...rest }: MembershipView) => ({
  ...rest,
  membershipTypeId: type.id,
})
const dates = ({ startDate, endDate }: MembershipView) => ({ startDate, endDate })

/** MSH-1…3. Admin operations, so also MCP tools. */
export const membershipOperations = (service: MembershipsService) => ({
  list: defineOperation({
    name: 'memberships.list',
    description:
      'A Member’s Memberships, oldest start first: type, start and end dates (inclusive), and whether each is upcoming, current or ended today.',
    method: 'GET',
    path: '/admin/memberships',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ memberId: Id }),
    response: t.Object({ items: t.Array(MembershipSchema) }),
    handler: ({ input }) => ({ items: service.listForMember(input.memberId) }),
  }),

  assign: defineOperation({
    name: 'memberships.assign',
    description:
      'Assign a Membership to a Member: a membership type that is not archived and a start date (YYYY-MM-DD, club timezone). endDate is optional for period types; a pack ends when its validity runs out, so it takes none. A pending or inactive Member becomes active. Assigning a pack also invoices it.',
    method: 'POST',
    path: '/admin/memberships',
    roles: ADMINS,
    destructive: false,
    input: t.Object({
      memberId: Id,
      membershipTypeId: Id,
      startDate: LocalDate,
      endDate: t.Optional(t.Union([LocalDate, t.Null()])),
    }),
    response: t.Object({
      membership: MembershipSchema,
      /** The Member's status after the assignment. */
      memberStatus: MemberStatusSchema,
      activated: t.Boolean(),
    }),
    handler: ({ actor, input, audit }) => {
      const { membership, activated } = service.assign(actor.accountId, input)
      audit({
        entityType: 'membership',
        entityId: membership.id,
        after: { ...auditable(membership), ...(activated ? { memberActivated: true } : {}) },
      })
      return {
        membership,
        memberStatus: service.memberStatus(input.memberId),
        activated,
      }
    },
  }),

  update: defineOperation({
    name: 'memberships.update',
    description:
      'Change a Membership’s dates; its type stays. End it by setting endDate (the last day it counts); future period invoices then stop. endDate: null removes the end of a period Membership. A pack always keeps an end date.',
    method: 'PATCH',
    path: '/admin/memberships',
    roles: ADMINS,
    // MCP-4: ending a Membership needs confirm: true over MCP.
    destructive: true,
    input: t.Object({
      id: Id,
      startDate: t.Optional(LocalDate),
      endDate: t.Optional(t.Union([LocalDate, t.Null()])),
    }),
    response: t.Object({
      membership: MembershipSchema,
      memberStatus: MemberStatusSchema,
      activated: t.Boolean(),
    }),
    handler: ({ input: { id, ...patch }, audit }) => {
      const { before, after, activated } = service.update(id, patch)
      audit({
        entityType: 'membership',
        entityId: id,
        before: dates(before),
        after: { ...dates(after), ...(activated ? { memberActivated: true } : {}) },
      })
      return { membership: after, memberStatus: service.memberStatus(after.memberId), activated }
    },
  }),
})

export const membershipRoutes = (service: MembershipsService, ops: Operations) => {
  const op = membershipOperations(service)
  return new Elysia()
    .get(op.list.path, ...ops.route(op.list))
    .post(op.assign.path, ...ops.route(op.assign))
    .patch(op.update.path, ...ops.route(op.update))
}
