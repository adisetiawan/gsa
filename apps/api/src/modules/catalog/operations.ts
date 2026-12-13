import { Elysia, t } from 'elysia'
import { defineOperation, type Operations } from '../../platform/operations'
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
  coaches: t.Array(t.Object({ id: t.String(), name: t.String() })),
  archived: t.Boolean(),
})

/** The fields that changed, before and after, for the audit log. */
function changes<T extends Record<string, unknown>>(before: T, after: T) {
  const keys = Object.keys(after).filter(
    (k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]),
  )
  return {
    before: Object.fromEntries(keys.map((k) => [k, before[k]])),
    after: Object.fromEntries(keys.map((k) => [k, after[k]])),
  }
}
/** Coaches as ids in the audit log: names change, ids do not. */
const auditable = ({ coaches, classType, ...rest }: ReturnType<CatalogService['getClass']>) => ({
  ...rest,
  classTypeId: classType.id,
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
      'Add a class: name, class type, default duration in minutes (15–480, steps of 5), capacity (defaults to the type’s), and one or more default coaches (Accounts with the coach role).',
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
      'Change a class’s name, type, default duration, capacity or default coaches. Sessions already scheduled keep their own time, capacity and coaches.',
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

export const catalogRoutes = (catalog: CatalogService, ops: Operations) => {
  const op = catalogOperations(catalog)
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
}
