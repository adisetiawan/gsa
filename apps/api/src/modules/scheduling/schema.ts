import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { classes } from '../catalog/schema'
import { accounts } from '../identity/schema'
import { members } from '../members/schema'

export const SESSION_STATUSES = ['scheduled', 'cancelled', 'completed'] as const
export type SessionStatus = (typeof SESSION_STATUSES)[number]

/**
 * A dated session of a class (SCH-1, ADR 0005). Named `class_sessions` so it
 * never meets the sign-in `sessions` table of `identity`. Times are UTC instants,
 * entered in club time. There is no recurring template: clones are rows.
 */
export const classSessions = sqliteTable(
  'class_sessions',
  {
    id: text('id').primaryKey(),
    classId: text('class_id')
      .notNull()
      .references(() => classes.id),
    /** ISO 8601 UTC, e.g. `2026-03-04T09:00:00.000Z`: sorts and compares as text. */
    startsAt: text('starts_at').notNull(),
    endsAt: text('ends_at').notNull(),
    capacity: integer('capacity').notNull(),
    status: text('status').$type<SessionStatus>().notNull().default('scheduled'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('class_sessions_starts_at_idx').on(table.startsAt),
    index('class_sessions_class_idx').on(table.classId),
  ],
)

/** A class session's coaches (one or more): Accounts with the coach role when assigned. */
export const sessionCoaches = sqliteTable(
  'session_coaches',
  {
    sessionId: text('session_id')
      .notNull()
      .references(() => classSessions.id, { onDelete: 'cascade' }),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.accountId] }),
    index('session_coaches_account_idx').on(table.accountId),
  ],
)

/** A session's Members (SCH-4). Never a pending Member; a Private session holds one. */
export const sessionMembers = sqliteTable(
  'session_members',
  {
    sessionId: text('session_id')
      .notNull()
      .references(() => classSessions.id, { onDelete: 'cascade' }),
    memberId: text('member_id')
      .notNull()
      .references(() => members.id),
    assignedBy: text('assigned_by')
      .notNull()
      .references(() => accounts.id),
    assignedAt: text('assigned_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.memberId] }),
    index('session_members_member_idx').on(table.memberId),
  ],
)

export const ATTENDANCE_STATUSES = ['present', 'absent'] as const
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number]

/** SCH-6: one row per Member of a submitted session, with the remark for the family. */
export const attendance = sqliteTable(
  'attendance',
  {
    sessionId: text('session_id')
      .notNull()
      .references(() => classSessions.id),
    memberId: text('member_id')
      .notNull()
      .references(() => members.id),
    status: text('status', { enum: ATTENDANCE_STATUSES }).notNull(),
    remark: text('remark').notNull().default(''),
    markedBy: text('marked_by')
      .notNull()
      .references(() => accounts.id),
    markedAt: text('marked_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.memberId] }),
    index('attendance_member_idx').on(table.memberId),
  ],
)

export const LEAVE_KINDS = ['day', 'days', 'hours'] as const
export type LeaveKind = (typeof LEAVE_KINDS)[number]

/**
 * SCH-8 (ADR 0006): a coach's leave notice. It takes effect when submitted and
 * needs no approval. The club-local dates and times are kept as entered; the
 * UTC span is what overlap is judged on. Withdrawing deletes it (the audit
 * log keeps the record). Needs-cover is not stored: a scheduled session needs
 * cover while one of its coaches has a notice overlapping it.
 */
export const leaveNotices = sqliteTable(
  'leave_notices',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    kind: text('kind', { enum: LEAVE_KINDS }).notNull(),
    /** Club-local `YYYY-MM-DD`; equal to `endDate` unless `kind` is `days`. */
    startDate: text('start_date').notNull(),
    endDate: text('end_date').notNull(),
    /** Club-local `HH:mm`, only for `hours`. */
    startTime: text('start_time'),
    endTime: text('end_time'),
    startsAt: text('starts_at').notNull(),
    endsAt: text('ends_at').notNull(),
    reason: text('reason').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('leave_notices_account_idx').on(table.accountId, table.endsAt),
    index('leave_notices_ends_at_idx').on(table.endsAt),
  ],
)
