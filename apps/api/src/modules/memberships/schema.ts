import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { membershipTypes } from '../catalog/schema'
import { accounts } from '../identity/schema'
import { members } from '../members/schema'

/**
 * A Member's Membership (MSH-1, ADR 0004): a membership type from a start
 * date, until an end date (optional for period types; a pack's is set from
 * its validity when assigned). The type never changes once assigned.
 */
export const memberships = sqliteTable(
  'memberships',
  {
    id: text('id').primaryKey(),
    memberId: text('member_id')
      .notNull()
      .references(() => members.id),
    membershipTypeId: text('membership_type_id')
      .notNull()
      .references(() => membershipTypes.id),
    /** `YYYY-MM-DD`, club timezone. */
    startDate: text('start_date').notNull(),
    /** `YYYY-MM-DD`, inclusive; null: no end yet. */
    endDate: text('end_date'),
    assignedBy: text('assigned_by')
      .notNull()
      .references(() => accounts.id),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('memberships_member_idx').on(table.memberId),
    index('memberships_type_idx').on(table.membershipTypeId),
  ],
)
