import { GENDERS, MEMBER_STATUSES } from '@gsa/shared'
import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { accounts } from '../identity/schema'

/**
 * A person who trains (MEM-2, ADR 0003). Owned by exactly one Account: a
 * parent's kids, or the holder themself (`is_kid` false).
 */
export const members = sqliteTable(
  'members',
  {
    id: text('id').primaryKey(),
    /** 1, 2, 3…: the number in `member_no`, never reused. */
    seq: integer('seq').notNull().unique(),
    /** `GSA-0001`. */
    memberNo: text('member_no').notNull().unique(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    name: text('name').notNull(),
    /** `YYYY-MM-DD`. */
    dateOfBirth: text('date_of_birth').notNull(),
    gender: text('gender', { enum: GENDERS }).notNull(),
    isKid: integer('is_kid', { mode: 'boolean' }).notNull(),
    medicalNotes: text('medical_notes').notNull().default(''),
    emergencyName: text('emergency_name').notNull(),
    /** E.164. */
    emergencyPhone: text('emergency_phone').notNull(),
    status: text('status', { enum: MEMBER_STATUSES }).notNull().default('pending'),
    /** File name on the uploads volume (MEM-6, T16). */
    avatarFile: text('avatar_file'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('members_account_idx').on(table.accountId),
    index('members_status_idx').on(table.status),
  ],
)
