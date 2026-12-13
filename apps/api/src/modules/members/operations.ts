import { GENDERS, MEMBER_STATUSES } from '@gsa/shared'
import { Elysia, t } from 'elysia'
import { type Actor, isAdmin } from '../../platform/authz'
import { AppError } from '../../platform/errors'
import { defineOperation, type Operations } from '../../platform/operations'
import type { MemberAdmin } from './admin-service'
import type { AvatarStore } from './avatar'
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
  /** Served only to those allowed to see the Member (MEM-6). */
  avatarUrl: t.Union([t.String(), t.Null()]),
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

/** A profile edit: everything but kid-or-adult, which stays as created. */
const ProfileUpdateSchema = t.Composite([
  t.Object({ id: t.String({ minLength: 1, maxLength: 64 }) }),
  t.Omit(MemberInputSchema, ['isKid']),
])

const HolderSchema = t.Object({ id: t.String(), name: t.String(), phone: t.String() })
export const MemberRowSchema = t.Composite([MemberSchema, t.Object({ holder: HolderSchema })])
export const MemberDetailSchema = t.Composite([
  MemberSchema,
  t.Object({ holder: HolderSchema, others: t.Array(MemberSchema) }),
])
const ADMINS = ['owner', 'staff'] as const

/** MEM-4, MEM-7. Admin operations, so also MCP tools. */
/** The Members holding a Membership of a type that has not ended (memberships, wired in app.ts). */
export type HoldersOfType = (membershipTypeId: string) => string[]

export const memberAdminOperations = (
  members: MembersService,
  admin: MemberAdmin,
  holdersOf: HoldersOfType = () => [],
) => ({
  list: defineOperation({
    name: 'members.list',
    description:
      'Search Members by name, member number (GSA-0001) or the holder’s phone, and filter by status (pending = new registrations waiting for a Membership, oldest first) or by a membership type they hold (not ended). Returns a page of Members with their holder, the total, and counts per status.',
    method: 'GET',
    path: '/admin/members',
    roles: ADMINS,
    destructive: false,
    input: t.Object({
      q: t.Optional(t.String({ maxLength: 100 })),
      status: t.Optional(MemberStatusSchema),
      membershipTypeId: t.Optional(t.String({ minLength: 1, maxLength: 64 })),
      limit: t.Optional(t.Numeric({ minimum: 1, maximum: 200 })),
      offset: t.Optional(t.Numeric({ minimum: 0 })),
    }),
    response: t.Object({
      items: t.Array(MemberRowSchema),
      total: t.Number(),
      counts: t.Object({ pending: t.Number(), active: t.Number(), inactive: t.Number() }),
    }),
    handler: ({ input: { membershipTypeId, ...input } }) =>
      members.search({
        ...input,
        ...(membershipTypeId ? { memberIds: holdersOf(membershipTypeId) } : {}),
      }),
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

  update: defineOperation({
    name: 'members.update',
    description:
      'Edit a Member’s profile: name, date of birth, gender, health notes and emergency contact. Whether the Member is a kid or the adult holder cannot change.',
    method: 'PATCH',
    path: '/admin/members',
    roles: ADMINS,
    destructive: false,
    input: ProfileUpdateSchema,
    response: MemberSchema,
    handler: ({ input: { id, ...profile }, audit }) => {
      const { before, after } = members.update(id, profile)
      audit({ entityType: 'member', entityId: id, ...changes(before, after) })
      return after
    },
  }),
})

/**
 * The changed profile fields, before and after, for the audit log. The
 * audit redacts health notes, so only the fact that they changed is kept.
 */
function changes(before: Record<string, unknown>, after: Record<string, unknown>) {
  const keys = Object.keys(after).filter((k) => k !== 'updatedAt' && before[k] !== after[k])
  return {
    before: Object.fromEntries(keys.map((k) => [k, before[k]])),
    after: Object.fromEntries(keys.map((k) => [k, after[k]])),
  }
}

/** Admins may manage any Member; a holder only their own. Others get 404, as if it did not exist. */
const mayManage = (actor: Actor, accountId: string) =>
  isAdmin(actor.roles) || actor.accountId === accountId
const noSuchMember = () => new AppError(404, 'not_found', 'No such Member')

/** The holder's own Members (MEM-1 step 4, MEM-5). Not MCP tools: holders are not admins. */
export const memberOperations = (members: MembersService) => ({
  getOwn: defineOperation({
    name: 'members.getOwn',
    description: 'One of the signed-in Account’s own Members.',
    method: 'GET',
    path: '/members/one',
    roles: ['holder'],
    destructive: false,
    input: t.Object({ id: t.String({ minLength: 1, maxLength: 64 }) }),
    response: MemberSchema,
    handler: ({ actor, input }) => members.getOwn(actor.accountId, input.id),
  }),

  updateOwn: defineOperation({
    name: 'members.updateOwn',
    description: 'Edit the profile of one of the signed-in Account’s own Members (MEM-5).',
    method: 'PATCH',
    path: '/members',
    roles: ['holder'],
    destructive: false,
    input: ProfileUpdateSchema,
    response: MemberSchema,
    handler: ({ actor, input: { id, ...profile }, audit }) => {
      members.getOwn(actor.accountId, id) // 404 for another Account's Member
      const { before, after } = members.update(id, profile)
      audit({ entityType: 'member', entityId: id, ...changes(before, after) })
      return after
    },
  }),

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

/**
 * MEM-6: avatars, for holders (their own Members) and admins (any); coaches see the
 * photos of Members in sessions they coach (T23). Off MCP:
 * a file upload and an image response mean nothing to an AI assistant.
 */
/** Whether a coach has this Member in a session they coach (scheduling, wired in app.ts). */
export type CoachesMember = (coachId: string, memberId: string) => boolean

export const avatarOperations = (
  members: MembersService,
  avatars: AvatarStore,
  coachesMember: CoachesMember = () => false,
) => ({
  set: defineOperation({
    name: 'members.setAvatar',
    description: 'Upload a Member’s photo: JPEG, PNG or WebP up to 5 MB, stored as 256 px WebP.',
    method: 'POST',
    path: '/members/avatar',
    roles: ['holder', ...ADMINS],
    destructive: false,
    mcp: false,
    input: t.Object({ id: t.String({ minLength: 1, maxLength: 64 }), file: t.File() }),
    response: t.Object({ avatarUrl: t.String() }),
    handler: async ({ actor, input, audit }) => {
      const owner = members.ownerOf(input.id)
      if (!owner || !mayManage(actor, owner)) throw noSuchMember()
      const file = await avatars.save(input.file)
      const { member, replaced } = members.setAvatar(input.id, file)
      if (replaced) await avatars.remove(replaced)
      audit({
        entityType: 'member',
        entityId: input.id,
        after: { avatar: replaced ? 'replaced' : 'added' },
      })
      return { avatarUrl: member.avatarUrl as string }
    },
  }),

  get: defineOperation({
    name: 'members.avatar',
    description: 'A Member’s photo (image/webp).',
    method: 'GET',
    path: '/members/avatar',
    roles: ['holder', 'coach', ...ADMINS],
    destructive: false,
    mcp: false,
    input: t.Object({ file: t.String({ maxLength: 64 }) }),
    response: t.Any(),
    handler: async ({ actor, input }) => {
      const owner = members.avatarOwner(input.file)
      const file = avatars.file(input.file)
      const allowed =
        owner &&
        (mayManage(actor, owner.accountId) ||
          (actor.roles.includes('coach') && coachesMember(actor.accountId, owner.id)))
      if (!allowed || !file || !(await file.exists())) throw noSuchMember()
      return new Response(file, {
        headers: {
          'content-type': 'image/webp',
          // Never kept by the browser: on a shared family tablet, a photo must not
          // outlive sign-out. Every view goes through the access check (~10 KB).
          'cache-control': 'private, no-store',
          'x-content-type-options': 'nosniff',
        },
      })
    },
  }),
})

export const memberRoutes = (
  members: MembersService,
  admin: MemberAdmin,
  avatars: AvatarStore,
  ops: Operations,
  holdersOf?: HoldersOfType,
  coachesMember?: CoachesMember,
) => {
  const op = memberOperations(members)
  const adm = memberAdminOperations(members, admin, holdersOf)
  const av = avatarOperations(members, avatars, coachesMember)
  return new Elysia()
    .get(op.listOwn.path, ...ops.route(op.listOwn))
    .post(op.addOwn.path, ...ops.route(op.addOwn))
    .get(op.getOwn.path, ...ops.route(op.getOwn))
    .patch(op.updateOwn.path, ...ops.route(op.updateOwn))
    .post(av.set.path, ...ops.route(av.set))
    .get(av.get.path, ...ops.route(av.get))
    .get(adm.list.path, ...ops.route(adm.list))
    .get(adm.get.path, ...ops.route(adm.get))
    .post(adm.create.path, ...ops.route(adm.create))
    .patch(adm.update.path, ...ops.route(adm.update))
}
