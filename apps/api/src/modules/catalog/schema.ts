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
