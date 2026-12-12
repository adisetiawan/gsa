import { Elysia, t } from 'elysia'
import { defineOperation, type Operations } from '../../platform/operations'
import type { AccountAdmin } from './admin-service'
import { RoleSchema } from './routes'

export const AccountSummarySchema = t.Object({
  id: t.String(),
  name: t.String(),
  phone: t.String(),
  roles: t.Array(RoleSchema),
  hasPin: t.Boolean(),
  locked: t.Boolean(),
  createdAt: t.String(),
})

const Id = t.String({ minLength: 1, maxLength: 64 })
const Phone = t.String({ minLength: 1, maxLength: 32 })
const Name = t.String({ minLength: 1, maxLength: 100 })
const Roles = t.Array(RoleSchema, { minItems: 1, uniqueItems: true })
const ADMINS = ['owner', 'staff'] as const

/** Account fields worth auditing; never a PIN or code. */
const auditView = (a: { name: string; phone: string; roles: readonly string[] }) => ({
  name: a.name,
  phone: a.phone,
  roles: a.roles,
})

/** IDN-6…8. Staff may manage coach and holder Accounts; the service enforces it. */
export const accountOperations = (admin: AccountAdmin) => ({
  list: defineOperation({
    name: 'accounts.list',
    description:
      'List login Accounts (name, phone, roles, whether a PIN is set, whether locked). Filter by text or role.',
    method: 'GET',
    path: '/admin/accounts',
    roles: ADMINS,
    destructive: false,
    input: t.Object({
      q: t.Optional(t.String({ maxLength: 100 })),
      role: t.Optional(RoleSchema),
    }),
    response: t.Object({ items: t.Array(AccountSummarySchema) }),
    handler: ({ input }) => ({ items: admin.list(input) }),
  }),

  get: defineOperation({
    name: 'accounts.get',
    description: 'One login Account by id.',
    method: 'GET',
    path: '/admin/accounts/one',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ id: Id }),
    response: AccountSummarySchema,
    handler: ({ input }) => admin.get(input.id),
  }),

  create: defineOperation({
    name: 'accounts.create',
    description:
      'Create a login Account and send it a WhatsApp invite to set its own PIN (valid 72 hours). Staff may only create coach and holder Accounts.',
    method: 'POST',
    path: '/admin/accounts',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ phone: Phone, name: Name, roles: Roles }),
    response: t.Object({
      account: AccountSummarySchema,
      invite: t.Object({ sent: t.Boolean() }),
    }),
    handler: async ({ actor, input, audit }) => {
      const result = await admin.create(actor, input)
      audit({
        entityType: 'account',
        entityId: result.account.id,
        after: { ...auditView(result.account), inviteSent: result.invite.sent },
      })
      return result
    },
  }),

  update: defineOperation({
    name: 'accounts.update',
    description:
      'Rename an Account or replace its roles. Only the owner grants or removes owner and staff; the last owner keeps the role.',
    method: 'PATCH',
    path: '/admin/accounts',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ id: Id, name: t.Optional(Name), roles: t.Optional(Roles) }),
    response: AccountSummarySchema,
    handler: ({ actor, input, audit }) => {
      const { before, after } = admin.update(actor, input)
      audit({
        entityType: 'account',
        entityId: after.id,
        before: auditView(before),
        after: auditView(after),
      })
      return after
    },
  }),

  resendInvite: defineOperation({
    name: 'accounts.resendInvite',
    description: 'Send the set-PIN invite again to an Account that has no PIN yet.',
    method: 'POST',
    path: '/admin/accounts/invite',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ id: Id }),
    response: t.Object({ sent: t.Boolean() }),
    handler: async ({ actor, input, audit }) => {
      const result = await admin.resendInvite(actor, input.id)
      audit({ entityType: 'account', entityId: input.id, after: { inviteSent: result.sent } })
      return result
    },
  }),

  resetPin: defineOperation({
    name: 'accounts.resetPin',
    description:
      'Owner only. Clear an Account’s PIN, sign it out everywhere and send a new set-PIN invite. If WhatsApp fails, the invite code is returned to hand over in person.',
    method: 'POST',
    path: '/admin/accounts/reset-pin',
    roles: ['owner'],
    destructive: true,
    input: t.Object({ id: Id }),
    response: t.Object({
      sent: t.Boolean(),
      /** Only when the invite could not be sent. */
      code: t.Union([t.String(), t.Null()]),
      expiresInSeconds: t.Optional(t.Number()),
    }),
    handler: async ({ actor, input, audit }) => {
      const result = await admin.resetPin(actor, input.id)
      // The code itself is never audited.
      audit({
        entityType: 'account',
        entityId: input.id,
        after: { cleared: 'PIN', inviteSent: result.sent },
      })
      return result
    },
  }),

  requestPhoneChange: defineOperation({
    name: 'accounts.requestPhoneChange',
    description:
      'Step 1 of changing an Account’s phone number: send a 6-digit code to the new number by WhatsApp.',
    method: 'POST',
    path: '/admin/accounts/phone/code',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ id: Id, phone: Phone }),
    response: t.Object({ expiresInSeconds: t.Number() }),
    handler: ({ actor, input }) => admin.requestPhoneChange(actor, input),
  }),

  changePhone: defineOperation({
    name: 'accounts.changePhone',
    description:
      'Step 2: with the code received on the new number, move the Account’s login to it. Signs the Account out everywhere.',
    method: 'POST',
    path: '/admin/accounts/phone',
    roles: ADMINS,
    destructive: true,
    input: t.Object({ id: Id, phone: Phone, code: t.String({ pattern: '^[0-9]{6}$' }) }),
    response: AccountSummarySchema,
    handler: async ({ actor, input, audit }) => {
      const { before, after } = await admin.changePhone(actor, input)
      audit({
        entityType: 'account',
        entityId: after.id,
        before: { phone: before.phone },
        after: { phone: after.phone },
      })
      return after
    },
  }),
})

export const accountRoutes = (admin: AccountAdmin, ops: Operations) => {
  const op = accountOperations(admin)
  return new Elysia()
    .get(op.list.path, ...ops.route(op.list))
    .get(op.get.path, ...ops.route(op.get))
    .post(op.create.path, ...ops.route(op.create))
    .patch(op.update.path, ...ops.route(op.update))
    .post(op.resendInvite.path, ...ops.route(op.resendInvite))
    .post(op.resetPin.path, ...ops.route(op.resetPin))
    .post(op.requestPhoneChange.path, ...ops.route(op.requestPhoneChange))
    .post(op.changePhone.path, ...ops.route(op.changePhone))
}
