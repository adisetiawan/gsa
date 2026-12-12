import { GENDERS, MEMBER_STATUSES } from '@gsa/shared'
import { Elysia, t } from 'elysia'
import { defineOperation, type Operations } from '../../platform/operations'
import type { MemberAdmin } from './admin-service'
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

const HolderSchema = t.Object({ id: t.String(), name: t.String(), phone: t.String() })
export const MemberRowSchema = t.Composite([MemberSchema, t.Object({ holder: HolderSchema })])
export const MemberDetailSchema = t.Composite([
  MemberSchema,
  t.Object({ holder: HolderSchema, others: t.Array(MemberSchema) }),
])
const ADMINS = ['owner', 'staff'] as const

/** MEM-4, MEM-7. Admin operations, so also MCP tools. */
export const memberAdminOperations = (members: MembersService, admin: MemberAdmin) => ({
  list: defineOperation({
    name: 'members.list',
    description:
      'Search Members by name, member number (GSA-0001) or the holder’s phone, and filter by status (pending = new registrations waiting for a Membership, oldest first). Returns a page of Members with their holder, the total, and counts per status.',
    method: 'GET',
    path: '/admin/members',
    roles: ADMINS,
    destructive: false,
    input: t.Object({
      q: t.Optional(t.String({ maxLength: 100 })),
      status: t.Optional(MemberStatusSchema),
      limit: t.Optional(t.Numeric({ minimum: 1, maximum: 200 })),
      offset: t.Optional(t.Numeric({ minimum: 0 })),
    }),
    response: t.Object({
      items: t.Array(MemberRowSchema),
      total: t.Number(),
      counts: t.Object({ pending: t.Number(), active: t.Number(), inactive: t.Number() }),
    }),
    handler: ({ input }) => members.search(input),
  }),

  get: defineOperation({
    name: 'members.get',
    description:
      'One Member by id, with its holder Account and the other Members that Account owns.',
    method: 'GET',
    path: '/admin/members/one',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ id: t.String({ minLength: 1, maxLength: 64 }) }),
    response: MemberDetailSchema,
    handler: ({ input }) => members.detail(input.id),
  }),

  create: defineOperation({
    name: 'members.create',
    description:
      'Create a Member directly (walk-in, no OTP). The holder is the Account with holderPhone; if there is none, a holder Account is created with holderName and sent a WhatsApp invite to set its PIN. The Member starts pending until a Membership is assigned.',
    method: 'POST',
    path: '/admin/members',
    roles: ADMINS,
    destructive: false,
    input: t.Object({
      holderPhone: t.String({ minLength: 1, maxLength: 32 }),
      holderName: t.String({ minLength: 1, maxLength: 100 }),
      member: MemberInputSchema,
    }),
    response: t.Object({
      member: MemberSchema,
      holder: t.Object({ id: t.String(), created: t.Boolean() }),
      invite: t.Union([t.Object({ sent: t.Boolean() }), t.Null()]),
    }),
    handler: async ({ actor, input, audit }) => {
      const result = await admin.create(actor, input)
      audit({
        entityType: 'member',
        entityId: result.member.id,
        after: {
          memberNo: result.member.memberNo,
          name: result.member.name,
          holderId: result.holder.id,
          holderCreated: result.holder.created,
          ...(result.invite ? { inviteSent: result.invite.sent } : {}),
        },
      })
      return result
    },
  }),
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

export const memberRoutes = (members: MembersService, admin: MemberAdmin, ops: Operations) => {
  const op = memberOperations(members)
  const adm = memberAdminOperations(members, admin)
  return new Elysia()
    .get(op.listOwn.path, ...ops.route(op.listOwn))
    .post(op.addOwn.path, ...ops.route(op.addOwn))
    .get(adm.list.path, ...ops.route(adm.list))
    .get(adm.get.path, ...ops.route(adm.get))
    .post(adm.create.path, ...ops.route(adm.create))
}
