import { GENDERS, MEMBER_STATUSES } from '@gsa/shared'
import { Elysia, t } from 'elysia'
import { defineOperation, type Operations } from '../../platform/operations'
import type { MembersService } from './service'

export const GenderSchema = t.Union([t.Literal(GENDERS[0]), t.Literal(GENDERS[1])])
export const MemberStatusSchema = t.Union([
  t.Literal(MEMBER_STATUSES[0]),
  t.Literal(MEMBER_STATUSES[1]),
  t.Literal(MEMBER_STATUSES[2]),
])

export const MemberSchema = t.Object({
  id: t.String(),
  memberNo: t.String(),
  name: t.String(),
  dateOfBirth: t.String(),
  gender: GenderSchema,
  isKid: t.Boolean(),
  medicalNotes: t.String(),
  emergencyName: t.String(),
  emergencyPhone: t.String(),
  status: MemberStatusSchema,
  createdAt: t.String(),
})

export const MemberInputSchema = t.Object({
  name: t.String({ minLength: 1, maxLength: 100 }),
  dateOfBirth: t.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' }),
  gender: GenderSchema,
  isKid: t.Boolean(),
  medicalNotes: t.Optional(t.String({ maxLength: 1000 })),
  emergencyName: t.String({ minLength: 1, maxLength: 100 }),
  emergencyPhone: t.String({ minLength: 1, maxLength: 32 }),
})

/** The holder's own Members (MEM-1 step 4, MEM-5). Not MCP tools: holders are not admins. */
export const memberOperations = (members: MembersService) => ({
  listOwn: defineOperation({
    name: 'members.listOwn',
    description: 'The Members owned by the signed-in Account.',
    method: 'GET',
    path: '/members',
    roles: ['holder'],
    destructive: false,
    input: t.Object({}),
    response: t.Object({ items: t.Array(MemberSchema) }),
    handler: ({ actor }) => ({ items: members.listForAccount(actor.accountId) }),
  }),

  addOwn: defineOperation({
    name: 'members.addOwn',
    description:
      'Add a Member to the signed-in Account: a kid, or the holder themself (one per Account). New Members wait as pending until staff assign a Membership.',
    method: 'POST',
    path: '/members',
    roles: ['holder'],
    destructive: false,
    input: MemberInputSchema,
    response: MemberSchema,
    handler: ({ actor, input, audit }) => {
      const member = members.add(actor.accountId, input)
      audit({
        entityType: 'member',
        entityId: member.id,
        after: { memberNo: member.memberNo, name: member.name, isKid: member.isKid },
      })
      return member
    },
  }),
})

export const memberRoutes = (members: MembersService, ops: Operations) => {
  const op = memberOperations(members)
  return new Elysia()
    .get(op.listOwn.path, ...ops.route(op.listOwn))
    .post(op.addOwn.path, ...ops.route(op.addOwn))
}
