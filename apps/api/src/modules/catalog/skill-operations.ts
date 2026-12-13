import { Elysia, t } from 'elysia'
import { defineOperation, type Operations } from '../../platform/operations'
import { changes } from './operations'
import type { SkillsService } from './skills'

const ADMINS = ['owner', 'staff'] as const
const Id = t.String({ minLength: 1, maxLength: 64 })
const Name = t.String({ minLength: 1, maxLength: 80 })
const IncludeArchived = t.Object({ includeArchived: t.Optional(t.BooleanString()) })
const Archive = t.Object({ id: Id, archived: t.Boolean() })

export const LevelSchema = t.Object({
  id: t.String(),
  name: t.String(),
  /** 1 is the first level. */
  position: t.Number(),
  archived: t.Boolean(),
})
export const SkillCategorySchema = t.Object({
  id: t.String(),
  name: t.String(),
  archived: t.Boolean(),
})
export const SkillSchema = t.Object({
  id: t.String(),
  name: t.String(),
  category: SkillCategorySchema,
  level: t.Union([LevelSchema, t.Null()]),
  archived: t.Boolean(),
})
type SkillView = ReturnType<SkillsService['getSkill']>
/** Ids in the audit log: names change, ids do not. */
const auditable = ({ category, level, ...rest }: SkillView) => ({
  ...rest,
  categoryId: category.id,
  levelId: level?.id ?? null,
})

/** CAT-4 (ADR 0007). Staff manage it; admin operations, so also MCP tools. */
export const skillOperations = (skills: SkillsService) => ({
  listLevels: defineOperation({
    name: 'levels.list',
    description:
      'The club’s Levels in order (position 1 first). Archived ones only with includeArchived.',
    method: 'GET',
    path: '/admin/levels',
    roles: ADMINS,
    destructive: false,
    input: IncludeArchived,
    response: t.Object({ items: t.Array(LevelSchema) }),
    handler: ({ input }) => ({ items: skills.listLevels(input) }),
  }),

  createLevel: defineOperation({
    name: 'levels.create',
    description: 'Add a Level after the last one.',
    method: 'POST',
    path: '/admin/levels',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ name: Name }),
    response: LevelSchema,
    handler: ({ input, audit }) => {
      const created = skills.createLevel(input)
      audit({ entityType: 'level', entityId: created.id, after: created })
      return created
    },
  }),

  updateLevel: defineOperation({
    name: 'levels.update',
    description: 'Rename a Level.',
    method: 'PATCH',
    path: '/admin/levels',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ id: Id, name: Name }),
    response: LevelSchema,
    handler: ({ input: { id, ...rest }, audit }) => {
      const { before, after } = skills.updateLevel(id, rest)
      audit({ entityType: 'level', entityId: id, ...changes(before, after) })
      return after
    },
  }),

  reorderLevels: defineOperation({
    name: 'levels.reorder',
    description:
      'Put the active Levels in a new order: ids lists every active level exactly once, first level first.',
    method: 'POST',
    path: '/admin/levels/reorder',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ ids: t.Array(Id, { minItems: 1, maxItems: 200 }) }),
    response: t.Object({ items: t.Array(LevelSchema) }),
    handler: ({ input, audit }) => {
      const { before, after, items } = skills.reorderLevels(input.ids)
      audit({ entityType: 'level', before: { order: before }, after: { order: after } })
      return { items }
    },
  }),

  archiveLevel: defineOperation({
    name: 'levels.archive',
    description:
      'Archive a Level (archived: true) so it can no longer be chosen, or restore it (archived: false) at the end of the order.',
    method: 'POST',
    path: '/admin/levels/archive',
    roles: ADMINS,
    destructive: false,
    input: Archive,
    response: LevelSchema,
    handler: ({ input, audit }) => {
      const updated = skills.setLevelArchived(input.id, input.archived)
      audit({ entityType: 'level', entityId: input.id, after: { archived: updated.archived } })
      return updated
    },
  }),

  listCategories: defineOperation({
    name: 'skillCategories.list',
    description: 'Skill categories, by name. Archived ones only with includeArchived.',
    method: 'GET',
    path: '/admin/skill-categories',
    roles: ADMINS,
    destructive: false,
    input: IncludeArchived,
    response: t.Object({ items: t.Array(SkillCategorySchema) }),
    handler: ({ input }) => ({ items: skills.listCategories(input) }),
  }),

  createCategory: defineOperation({
    name: 'skillCategories.create',
    description: 'Add a skill category.',
    method: 'POST',
    path: '/admin/skill-categories',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ name: Name }),
    response: SkillCategorySchema,
    handler: ({ input, audit }) => {
      const created = skills.createCategory(input)
      audit({ entityType: 'skill_category', entityId: created.id, after: created })
      return created
    },
  }),

  updateCategory: defineOperation({
    name: 'skillCategories.update',
    description: 'Rename a skill category.',
    method: 'PATCH',
    path: '/admin/skill-categories',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ id: Id, name: Name }),
    response: SkillCategorySchema,
    handler: ({ input: { id, ...rest }, audit }) => {
      const { before, after } = skills.updateCategory(id, rest)
      audit({ entityType: 'skill_category', entityId: id, ...changes(before, after) })
      return after
    },
  }),

  archiveCategory: defineOperation({
    name: 'skillCategories.archive',
    description:
      'Archive a skill category (no new skills can go in it; its skills stay) or restore it (archived: false).',
    method: 'POST',
    path: '/admin/skill-categories/archive',
    roles: ADMINS,
    destructive: false,
    input: Archive,
    response: SkillCategorySchema,
    handler: ({ input, audit }) => {
      const updated = skills.setCategoryArchived(input.id, input.archived)
      audit({
        entityType: 'skill_category',
        entityId: input.id,
        after: { archived: updated.archived },
      })
      return updated
    },
  }),

  listSkills: defineOperation({
    name: 'skills.list',
    description:
      'Skills by category, then name, each with its category and Level (or null). Filter by categoryId, or by levelId (none: skills with no level). Archived ones only with includeArchived.',
    method: 'GET',
    path: '/admin/skills',
    roles: ADMINS,
    destructive: false,
    input: t.Object({
      includeArchived: t.Optional(t.BooleanString()),
      categoryId: t.Optional(Id),
      levelId: t.Optional(Id),
    }),
    response: t.Object({ items: t.Array(SkillSchema) }),
    handler: ({ input }) => ({ items: skills.listSkills(input) }),
  }),

  createSkill: defineOperation({
    name: 'skills.create',
    description:
      'Add a Skill to a category, optionally tied to a Level. Names are unique within a category.',
    method: 'POST',
    path: '/admin/skills',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ name: Name, categoryId: Id, levelId: t.Optional(t.Union([Id, t.Null()])) }),
    response: SkillSchema,
    handler: ({ input, audit }) => {
      const created = skills.createSkill(input)
      audit({ entityType: 'skill', entityId: created.id, after: auditable(created) })
      return created
    },
  }),

  updateSkill: defineOperation({
    name: 'skills.update',
    description: 'Change a Skill’s name, category or Level (levelId: null removes the level).',
    method: 'PATCH',
    path: '/admin/skills',
    roles: ADMINS,
    destructive: false,
    input: t.Object({
      id: Id,
      name: t.Optional(Name),
      categoryId: t.Optional(Id),
      levelId: t.Optional(t.Union([Id, t.Null()])),
    }),
    response: SkillSchema,
    handler: ({ input: { id, ...patch }, audit }) => {
      const { before, after } = skills.updateSkill(id, patch)
      audit({ entityType: 'skill', entityId: id, ...changes(auditable(before), auditable(after)) })
      return after
    },
  }),

  archiveSkill: defineOperation({
    name: 'skills.archive',
    description:
      'Archive a Skill (archived: true) or restore it (archived: false). Progress already recorded stays.',
    method: 'POST',
    path: '/admin/skills/archive',
    roles: ADMINS,
    destructive: false,
    input: Archive,
    response: SkillSchema,
    handler: ({ input, audit }) => {
      const updated = skills.setSkillArchived(input.id, input.archived)
      audit({ entityType: 'skill', entityId: input.id, after: { archived: updated.archived } })
      return updated
    },
  }),
})

export const skillRoutes = (skills: SkillsService, ops: Operations) => {
  const op = skillOperations(skills)
  return new Elysia()
    .get(op.listLevels.path, ...ops.route(op.listLevels))
    .post(op.createLevel.path, ...ops.route(op.createLevel))
    .patch(op.updateLevel.path, ...ops.route(op.updateLevel))
    .post(op.reorderLevels.path, ...ops.route(op.reorderLevels))
    .post(op.archiveLevel.path, ...ops.route(op.archiveLevel))
    .get(op.listCategories.path, ...ops.route(op.listCategories))
    .post(op.createCategory.path, ...ops.route(op.createCategory))
    .patch(op.updateCategory.path, ...ops.route(op.updateCategory))
    .post(op.archiveCategory.path, ...ops.route(op.archiveCategory))
    .get(op.listSkills.path, ...ops.route(op.listSkills))
    .post(op.createSkill.path, ...ops.route(op.createSkill))
    .patch(op.updateSkill.path, ...ops.route(op.updateSkill))
    .post(op.archiveSkill.path, ...ops.route(op.archiveSkill))
}
