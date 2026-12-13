import type { SkillStatus } from '@gsa/shared'
import { index, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { levels, skills } from '../catalog/schema'
import { accounts } from '../identity/schema'
import { members } from '../members/schema'

/** PRG-1: a Member's current Level. No row: no Level yet. */
export const memberLevels = sqliteTable('member_levels', {
  memberId: text('member_id')
    .primaryKey()
    .references(() => members.id),
  levelId: text('level_id')
    .notNull()
    .references(() => levels.id),
  updatedBy: text('updated_by')
    .notNull()
    .references(() => accounts.id),
  updatedAt: text('updated_at').notNull(),
})

/** PRG-1: every Level change, appended. `level_id` null: the Level was cleared. */
export const memberLevelHistory = sqliteTable(
  'member_level_history',
  {
    id: text('id').primaryKey(),
    memberId: text('member_id')
      .notNull()
      .references(() => members.id),
    levelId: text('level_id').references(() => levels.id),
    note: text('note').notNull().default(''),
    changedBy: text('changed_by')
      .notNull()
      .references(() => accounts.id),
    changedAt: text('changed_at').notNull(),
  },
  (table) => [index('member_level_history_member_idx').on(table.memberId, table.changedAt)],
)

/** PRG-2: a Member's current status on a Skill. No row: `not_started`. */
export const memberSkills = sqliteTable(
  'member_skills',
  {
    memberId: text('member_id')
      .notNull()
      .references(() => members.id),
    skillId: text('skill_id')
      .notNull()
      .references(() => skills.id),
    status: text('status').$type<SkillStatus>().notNull(),
    /** The note of the latest change. */
    note: text('note').notNull().default(''),
    updatedBy: text('updated_by')
      .notNull()
      .references(() => accounts.id),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.memberId, table.skillId] })],
)

/** PRG-2: every skill status change, appended (ADR 0007). */
export const memberSkillHistory = sqliteTable(
  'member_skill_history',
  {
    id: text('id').primaryKey(),
    memberId: text('member_id')
      .notNull()
      .references(() => members.id),
    skillId: text('skill_id')
      .notNull()
      .references(() => skills.id),
    status: text('status').$type<SkillStatus>().notNull(),
    note: text('note').notNull().default(''),
    changedBy: text('changed_by')
      .notNull()
      .references(() => accounts.id),
    changedAt: text('changed_at').notNull(),
  },
  (table) => [index('member_skill_history_member_idx').on(table.memberId, table.changedAt)],
)
