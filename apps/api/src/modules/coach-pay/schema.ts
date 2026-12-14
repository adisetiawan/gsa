import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { classTypes } from '../catalog/schema'
import { accounts } from '../identity/schema'
import { classSessions } from '../scheduling/schema'

/** PAY-1: the club's default hourly rate per class type, in minor units. Owner only. */
export const classTypeRates = sqliteTable('class_type_rates', {
  classTypeId: text('class_type_id')
    .primaryKey()
    .references(() => classTypes.id),
  rateMinor: integer('rate_minor').notNull(),
  updatedBy: text('updated_by')
    .notNull()
    .references(() => accounts.id),
  updatedAt: text('updated_at').notNull(),
})

/** PAY-1: one coach's hourly rate for one class type, overriding the default. */
export const coachRates = sqliteTable(
  'coach_rates',
  {
    coachId: text('coach_id')
      .notNull()
      .references(() => accounts.id),
    classTypeId: text('class_type_id')
      .notNull()
      .references(() => classTypes.id),
    rateMinor: integer('rate_minor').notNull(),
    updatedBy: text('updated_by')
      .notNull()
      .references(() => accounts.id),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.coachId, table.classTypeId] })],
)

export const RATE_SOURCES = ['coach', 'default', 'none'] as const
export type RateSource = (typeof RATE_SOURCES)[number]

/**
 * PAY-2: what a coach earned for a completed session. The rate is a
 * snapshot: changing a rate later never changes a row (ADR 0006). The
 * class type is kept so the weekly report can break hours down by it.
 */
export const coachSessionPay = sqliteTable(
  'coach_session_pay',
  {
    sessionId: text('session_id')
      .notNull()
      .references(() => classSessions.id),
    coachId: text('coach_id')
      .notNull()
      .references(() => accounts.id),
    classTypeId: text('class_type_id')
      .notNull()
      .references(() => classTypes.id),
    /** The session's scheduled length (no clock-in). */
    minutes: integer('minutes').notNull(),
    /** Hourly, minor units. */
    rateMinor: integer('rate_minor').notNull(),
    /** Where the rate came from: the coach's own, the class type's default, or none set (0). */
    rateSource: text('rate_source', { enum: RATE_SOURCES }).notNull(),
    amountMinor: integer('amount_minor').notNull(),
    /** The session's start, copied so a week's rows are found without a join. */
    startsAt: text('starts_at').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.coachId] }),
    index('coach_session_pay_coach_idx').on(table.coachId, table.startsAt),
    index('coach_session_pay_starts_idx').on(table.startsAt),
  ],
)
