import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { accounts } from '../identity/schema'

/**
 * Kinds of class (CAT-1, ADR 0005). Seeded by the migration with Group,
 * Private 1-on-1, Trial and Free; staff add more. Archived, never deleted:
 * classes, sessions and pay rows point at them.
 */
export const classTypes = sqliteTable('class_types', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  defaultCapacity: integer('default_capacity').notNull(),
  /** Free and Trial are not billable (ADR 0004). */
  isBillable: integer('is_billable', { mode: 'boolean' }).notNull(),
  archivedAt: text('archived_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/** A class (CAT-2): the defaults each of its sessions starts from. */
export const classes = sqliteTable(
  'classes',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    classTypeId: text('class_type_id')
      .notNull()
      .references(() => classTypes.id),
    durationMinutes: integer('duration_minutes').notNull(),
    capacity: integer('capacity').notNull(),
    /** Default level (optional, CAT-2). */
    levelId: text('level_id').references(() => levels.id),
    archivedAt: text('archived_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('classes_type_idx').on(table.classTypeId)],
)

/** A class's default coaches: Accounts with the coach role. */
export const classCoaches = sqliteTable(
  'class_coaches',
  {
    classId: text('class_id')
      .notNull()
      .references(() => classes.id, { onDelete: 'cascade' }),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
  },
  (table) => [primaryKey({ columns: [table.classId, table.accountId] })],
)

/**
 * What a Member can buy (CAT-3, ADR 0004), managed by the owner. `period`:
 * a monthly price, optionally capped per week. `pack`: N credits valid for
 * D days. The kind never changes after creation.
 */
export const membershipTypes = sqliteTable('membership_types', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  kind: text('kind', { enum: ['period', 'pack'] }).notNull(),
  /** Integer minor units of the club currency; copied onto invoice lines. */
  priceMinor: integer('price_minor').notNull(),
  /** `period` only: `month` in v1. */
  period: text('period', { enum: ['month'] }),
  /** `period` only, optional: at most this many sessions a week. */
  weeklyCap: integer('weekly_cap'),
  /** `pack` only. */
  credits: integer('credits'),
  /** `pack` only: days the credits last from the Membership's start. */
  validDays: integer('valid_days'),
  /** `pack` only: an Absent uses a credit too. */
  absentConsumesCredit: integer('absent_consumes_credit', { mode: 'boolean' })
    .notNull()
    .default(false),
  archivedAt: text('archived_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/** The class types a membership type covers. */
export const membershipTypeClassTypes = sqliteTable(
  'membership_type_class_types',
  {
    membershipTypeId: text('membership_type_id')
      .notNull()
      .references(() => membershipTypes.id, { onDelete: 'cascade' }),
    classTypeId: text('class_type_id')
      .notNull()
      .references(() => classTypes.id),
  },
  (table) => [primaryKey({ columns: [table.membershipTypeId, table.classTypeId] })],
)

/** Ordered Levels (CAT-4, ADR 0007). Active ones by `position`; archived ones list after them. */
export const levels = sqliteTable('levels', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  position: integer('position').notNull(),
  archivedAt: text('archived_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/** Groups Skills on the progress view (CAT-4). */
export const skillCategories = sqliteTable('skill_categories', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  archivedAt: text('archived_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/** A Skill, in one category and optionally tied to a Level (CAT-4). */
export const skills = sqliteTable(
  'skills',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    categoryId: text('category_id')
      .notNull()
      .references(() => skillCategories.id),
    levelId: text('level_id').references(() => levels.id),
    archivedAt: text('archived_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('skills_category_idx').on(table.categoryId),
    index('skills_level_idx').on(table.levelId),
  ],
)
