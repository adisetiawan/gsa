import { Elysia, t } from 'elysia'
import { defineOperation, type Operations } from '../../platform/operations'
import type { MembershipTypesService } from './membership-types'
import { type CatalogService, DURATION } from './service'

const ADMINS = ['owner', 'staff'] as const
const Id = t.String({ minLength: 1, maxLength: 64 })
const Name = t.String({ minLength: 1, maxLength: 80 })
const Capacity = t.Integer({ minimum: 1, maximum: 100 })
const Duration = t.Integer({
  minimum: DURATION.min,
  maximum: DURATION.max,
  multipleOf: DURATION.step,
})

export const ClassTypeSchema = t.Object({
  id: t.String(),
  name: t.String(),
  defaultCapacity: t.Number(),
  isBillable: t.Boolean(),
  archived: t.Boolean(),
})
export const ClassSchema = t.Object({
  id: t.String(),
  name: t.String(),
  classType: ClassTypeSchema,
  durationMinutes: t.Number(),
  capacity: t.Number(),
  /** Default level (optional, CAT-2). */
  level: t.Union([t.Object({ id: t.String(), name: t.String(), archived: t.Boolean() }), t.Null()]),
  coaches: t.Array(t.Object({ id: t.String(), name: t.String() })),
  archived: t.Boolean(),
})

/** The fields that changed, before and after, for the audit log. */
export function changes<T extends Record<string, unknown>>(before: T, after: T) {
  const keys = Object.keys(after).filter(
    (k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]),
  )
  return {
    before: Object.fromEntries(keys.map((k) => [k, before[k]])),
    after: Object.fromEntries(keys.map((k) => [k, after[k]])),
  }
}
/** Coaches as ids in the audit log: names change, ids do not. */
const auditable = ({
  coaches,
  classType,
  level,
  ...rest
}: ReturnType<CatalogService['getClass']>) => ({
  ...rest,
  classTypeId: classType.id,
  levelId: level?.id ?? null,
  coachIds: coaches.map((c) => c.id),
})

/** CAT-1, CAT-2. Admin operations, so also MCP tools. */
export const catalogOperations = (catalog: CatalogService) => ({
  listTypes: defineOperation({
    name: 'classTypes.list',
    description:
      'Class types (Group, Private 1-on-1, Trial, Free, and any the club added): default capacity and whether sessions are billable. Archived types only with includeArchived.',
    method: 'GET',
    path: '/admin/class-types',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ includeArchived: t.Optional(t.BooleanString()) }),
    response: t.Object({ items: t.Array(ClassTypeSchema) }),
    handler: ({ input }) => ({ items: catalog.listTypes(input) }),
  }),

  createType: defineOperation({
    name: 'classTypes.create',
    description: 'Add a class type with its default capacity and whether it is billable.',
    method: 'POST',
    path: '/admin/class-types',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ name: Name, defaultCapacity: Capacity, isBillable: t.Boolean() }),
    response: ClassTypeSchema,
    handler: ({ input, audit }) => {
      const type = catalog.createType(input)
      audit({ entityType: 'class_type', entityId: type.id, after: type })
      return type
    },
  }),

  updateType: defineOperation({
    name: 'classTypes.update',
    description:
      'Rename a class type or change its default capacity or billable flag. Existing classes keep their own capacity.',
    method: 'PATCH',
    path: '/admin/class-types',
    roles: ADMINS,
    destructive: false,
    input: t.Object({
      id: Id,
      name: t.Optional(Name),
      defaultCapacity: t.Optional(Capacity),
      isBillable: t.Optional(t.Boolean()),
    }),
    response: ClassTypeSchema,
    handler: ({ input: { id, ...patch }, audit }) => {
      const { before, after } = catalog.updateType(id, patch)
      audit({ entityType: 'class_type', entityId: id, ...changes(before, after) })
      return after
    },
  }),

  archiveType: defineOperation({
    name: 'classTypes.archive',
    description:
      'Archive a class type (archived: true) so it leaves the pickers, or bring it back (archived: false). Classes that use it keep it.',
    method: 'POST',
    path: '/admin/class-types/archive',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ id: Id, archived: t.Boolean() }),
    response: ClassTypeSchema,
    handler: ({ input, audit }) => {
      const type = catalog.setTypeArchived(input.id, input.archived)
      audit({ entityType: 'class_type', entityId: input.id, after: { archived: type.archived } })
      return type
    },
  }),

  list: defineOperation({
    name: 'classes.list',
    description:
      'Classes by name, with class type, default duration, capacity and default coaches. Archived classes only with includeArchived; classTypeId narrows to one type.',
    method: 'GET',
    path: '/admin/classes',
    roles: ADMINS,
    destructive: false,
    input: t.Object({
      includeArchived: t.Optional(t.BooleanString()),
      classTypeId: t.Optional(Id),
    }),
    response: t.Object({ items: t.Array(ClassSchema) }),
    handler: ({ input }) => ({ items: catalog.listClasses(input) }),
  }),

  get: defineOperation({
    name: 'classes.get',
    description: 'One class by id.',
    method: 'GET',
    path: '/admin/classes/one',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ id: Id }),
    response: ClassSchema,
    handler: ({ input }) => catalog.getClass(input.id),
  }),

  create: defineOperation({
    name: 'classes.create',
    description:
      'Add a class: name, class type, default duration in minutes (15–480, steps of 5), capacity (defaults to the type’s), one or more default coaches (Accounts with the coach role), and optionally a default levelId.',
    method: 'POST',
    path: '/admin/classes',
    roles: ADMINS,
    destructive: false,
    input: t.Object({
      name: Name,
      classTypeId: Id,
      durationMinutes: Duration,
      capacity: t.Optional(Capacity),
      coachIds: t.Array(Id, { minItems: 1, maxItems: 20 }),
      levelId: t.Optional(t.Union([Id, t.Null()])),
    }),
    response: ClassSchema,
    handler: ({ input, audit }) => {
      const created = catalog.createClass(input)
      audit({ entityType: 'class', entityId: created.id, after: auditable(created) })
      return created
    },
  }),

  update: defineOperation({
    name: 'classes.update',
    description:
      'Change a class’s name, type, default duration, capacity, default coaches or default level (levelId: null removes it). Sessions already scheduled keep their own time, capacity and coaches.',
    method: 'PATCH',
    path: '/admin/classes',
    roles: ADMINS,
    destructive: false,
    input: t.Object({
      id: Id,
      name: t.Optional(Name),
      classTypeId: t.Optional(Id),
      durationMinutes: t.Optional(Duration),
      capacity: t.Optional(Capacity),
      coachIds: t.Optional(t.Array(Id, { minItems: 1, maxItems: 20 })),
      levelId: t.Optional(t.Union([Id, t.Null()])),
    }),
    response: ClassSchema,
    handler: ({ input: { id, ...patch }, audit }) => {
      const { before, after } = catalog.updateClass(id, patch)
      audit({ entityType: 'class', entityId: id, ...changes(auditable(before), auditable(after)) })
      return after
    },
  }),

  archive: defineOperation({
    name: 'classes.archive',
    description:
      'Archive a class (archived: true) so no new sessions use it, or bring it back (archived: false).',
    method: 'POST',
    path: '/admin/classes/archive',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ id: Id, archived: t.Boolean() }),
    response: ClassSchema,
    handler: ({ input, audit }) => {
      const updated = catalog.setClassArchived(input.id, input.archived)
      audit({ entityType: 'class', entityId: input.id, after: { archived: updated.archived } })
      return updated
    },
  }),
})

const OWNER = ['owner'] as const
const Price = t.Integer({ minimum: 0, maximum: 1_000_000_000_000 })
const WeeklyCap = t.Integer({ minimum: 1, maximum: 14 })
const Credits = t.Integer({ minimum: 1, maximum: 500 })
const ValidDays = t.Integer({ minimum: 1, maximum: 1095 })
const ClassTypeIds = t.Array(Id, { minItems: 1, maxItems: 50 })

export const MembershipTypeSchema = t.Object({
  id: t.String(),
  name: t.String(),
  kind: t.Union([t.Literal('period'), t.Literal('pack')]),
  /** Integer minor units of the club currency. */
  priceMinor: t.Number(),
  period: t.Union([t.Literal('month'), t.Null()]),
  weeklyCap: t.Union([t.Number(), t.Null()]),
  credits: t.Union([t.Number(), t.Null()]),
  validDays: t.Union([t.Number(), t.Null()]),
  absentConsumesCredit: t.Boolean(),
  classTypes: t.Array(t.Object({ id: t.String(), name: t.String(), archived: t.Boolean() })),
  archived: t.Boolean(),
  /** Memberships use it: it can be archived, not deleted. */
  inUse: t.Boolean(),
})
type MembershipTypeView = ReturnType<MembershipTypesService['get']>
const auditableType = ({ classTypes, inUse: _, ...rest }: MembershipTypeView) => ({
  ...rest,
  classTypeIds: classTypes.map((c) => c.id),
})

/**
 * CAT-3. Staff read them (they assign Memberships); only the owner changes
 * them. Admin operations, so also MCP tools; delete asks for confirm there.
 */
export const membershipTypeOperations = (types: MembershipTypesService) => ({
  list: defineOperation({
    name: 'membershipTypes.list',
    description:
      'Membership types: period (monthly price, optional weekly session cap) or pack (credits valid for N days), with price in minor units of the club currency and the class types they cover. Archived ones only with includeArchived.',
    method: 'GET',
    path: '/admin/membership-types',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ includeArchived: t.Optional(t.BooleanString()) }),
    response: t.Object({ items: t.Array(MembershipTypeSchema) }),
    handler: ({ input }) => ({ items: types.list(input) }),
  }),

  get: defineOperation({
    name: 'membershipTypes.get',
    description: 'One membership type by id.',
    method: 'GET',
    path: '/admin/membership-types/one',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ id: Id }),
    response: MembershipTypeSchema,
    handler: ({ input }) => types.get(input.id),
  }),

  create: defineOperation({
    name: 'membershipTypes.create',
    description:
      'Owner only. Add a membership type. kind period: priceMinor per month, optional weeklyCap. kind pack: priceMinor for credits sessions, valid validDays days from the start, absentConsumesCredit (default false). classTypeIds: the class types it covers.',
    method: 'POST',
    path: '/admin/membership-types',
    roles: OWNER,
    destructive: false,
    input: t.Object({
      name: Name,
      kind: t.Union([t.Literal('period'), t.Literal('pack')]),
      priceMinor: Price,
      classTypeIds: ClassTypeIds,
      weeklyCap: t.Optional(t.Union([WeeklyCap, t.Null()])),
      credits: t.Optional(Credits),
      validDays: t.Optional(ValidDays),
      absentConsumesCredit: t.Optional(t.Boolean()),
    }),
    response: MembershipTypeSchema,
    handler: ({ input, audit }) => {
      const created = types.create(input)
      audit({ entityType: 'membership_type', entityId: created.id, after: auditableType(created) })
      return created
    },
  }),

  update: defineOperation({
    name: 'membershipTypes.update',
    description:
      'Owner only. Change a membership type; its kind stays. A new price applies to invoices made from now on, never to existing ones. weeklyCap: null removes the cap.',
    method: 'PATCH',
    path: '/admin/membership-types',
    roles: OWNER,
    destructive: false,
    input: t.Object({
      id: Id,
      name: t.Optional(Name),
      priceMinor: t.Optional(Price),
      classTypeIds: t.Optional(ClassTypeIds),
      weeklyCap: t.Optional(t.Union([WeeklyCap, t.Null()])),
      credits: t.Optional(Credits),
      validDays: t.Optional(ValidDays),
      absentConsumesCredit: t.Optional(t.Boolean()),
    }),
    response: MembershipTypeSchema,
    handler: ({ input: { id, ...patch }, audit }) => {
      const { before, after } = types.update(id, patch)
      audit({
        entityType: 'membership_type',
        entityId: id,
        ...changes(auditableType(before), auditableType(after)),
      })
      return after
    },
  }),

  archive: defineOperation({
    name: 'membershipTypes.archive',
    description:
      'Owner only. Archive a membership type (archived: true) so it can no longer be assigned, or restore it (archived: false).',
    method: 'POST',
    path: '/admin/membership-types/archive',
    roles: OWNER,
    destructive: false,
    input: t.Object({ id: Id, archived: t.Boolean() }),
    response: MembershipTypeSchema,
    handler: ({ input, audit }) => {
      const updated = types.setArchived(input.id, input.archived)
      audit({
        entityType: 'membership_type',
        entityId: input.id,
        after: { archived: updated.archived },
      })
      return updated
    },
  }),

  remove: defineOperation({
    name: 'membershipTypes.delete',
    description:
      'Owner only. Delete a membership type that no Membership has used; a used one must be archived instead (409 in_use).',
    method: 'POST',
    path: '/admin/membership-types/delete',
    roles: OWNER,
    destructive: true,
    input: t.Object({ id: Id }),
    response: t.Object({ deleted: t.Literal(true) }),
    handler: ({ input, audit }) => {
      const removed = types.remove(input.id)
      audit({ entityType: 'membership_type', entityId: input.id, before: auditableType(removed) })
      return { deleted: true as const }
    },
  }),
})

export const catalogRoutes = (
  catalog: CatalogService,
  types: MembershipTypesService,
  ops: Operations,
) => {
  const op = catalogOperations(catalog)
  const mt = membershipTypeOperations(types)
  return new Elysia()
    .get(op.listTypes.path, ...ops.route(op.listTypes))
    .post(op.createType.path, ...ops.route(op.createType))
    .patch(op.updateType.path, ...ops.route(op.updateType))
    .post(op.archiveType.path, ...ops.route(op.archiveType))
    .get(op.list.path, ...ops.route(op.list))
    .get(op.get.path, ...ops.route(op.get))
    .post(op.create.path, ...ops.route(op.create))
    .patch(op.update.path, ...ops.route(op.update))
    .post(op.archive.path, ...ops.route(op.archive))
    .get(mt.list.path, ...ops.route(mt.list))
    .get(mt.get.path, ...ops.route(mt.get))
    .post(mt.create.path, ...ops.route(mt.create))
    .patch(mt.update.path, ...ops.route(mt.update))
    .post(mt.archive.path, ...ops.route(mt.archive))
    .post(mt.remove.path, ...ops.route(mt.remove))
}
