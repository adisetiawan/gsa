import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { accounts } from '../identity/schema'
import { members } from '../members/schema'
import { memberships } from '../memberships/schema'
import { classSessions } from '../scheduling/schema'

/**
 * Stored states (BIL-1). `paid` is not stored: an issued invoice is paid once
 * its payments cover its total (BIL-2), so status and balance always follow
 * the payments.
 */
export const INVOICE_STATES = ['draft', 'issued', 'void'] as const
export type InvoiceState = (typeof INVOICE_STATES)[number]
export const INVOICE_STATUSES = ['draft', 'issued', 'paid', 'void'] as const
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number]

/** Manual lines (BIL-8); `period` and `discount` from the billing run and assignment (BIL-3…5); `pack` (BIL-6). */
export const LINE_KINDS = ['manual', 'period', 'pack', 'discount'] as const
export type LineKind = (typeof LINE_KINDS)[number]

/**
 * An invoice billed to an Account (BIL-1, ADR 0004). It gets its number when
 * it is issued, `INV-YYYY-NNNN` in sequence within the year of its issue date
 * (club time), so drafts never leave gaps.
 */
export const invoices = sqliteTable(
  'invoices',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    /** `INV-2026-0001`; null while a draft (and for a draft that was voided). */
    number: text('number').unique(),
    year: integer('year'),
    seq: integer('seq'),
    state: text('state', { enum: INVOICE_STATES }).notNull().default('draft'),
    /** Club-local `YYYY-MM-DD`; set when issued. */
    issueDate: text('issue_date'),
    /** Club-local `YYYY-MM-DD`; a draft may not have one yet. */
    dueDate: text('due_date'),
    /** Who created it; null for the billing run (BIL-3). */
    createdBy: text('created_by').references(() => accounts.id),
    /**
     * Set only on the billing run's invoice: the first day of the period it
     * bills. At most one per Account and period (BIL-3), whatever its state.
     */
    periodStart: text('period_start'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    voidedAt: text('voided_at'),
  },
  (table) => [
    uniqueIndex('invoices_year_seq_idx').on(table.year, table.seq),
    uniqueIndex('invoices_account_period_idx').on(table.accountId, table.periodStart),
    index('invoices_account_idx').on(table.accountId),
    index('invoices_due_idx').on(table.state, table.dueDate),
  ],
)

/** A line: amounts in minor units; a discount line is negative. Prices are copied, never looked up. */
export const invoiceLines = sqliteTable(
  'invoice_lines',
  {
    id: text('id').primaryKey(),
    invoiceId: text('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    kind: text('kind', { enum: LINE_KINDS }).notNull(),
    description: text('description').notNull(),
    memberId: text('member_id').references(() => members.id),
    membershipId: text('membership_id').references(() => memberships.id),
    /** A `period` line: the first day of the billing period it covers, so no period is billed twice. */
    periodStart: text('period_start'),
    amountMinor: integer('amount_minor').notNull(),
  },
  (table) => [
    index('invoice_lines_invoice_idx').on(table.invoiceId, table.position),
    index('invoice_lines_period_idx').on(table.membershipId, table.periodStart),
  ],
)

/** A payment recorded by staff (BIL-2); collected outside the app. */
export const payments = sqliteTable(
  'payments',
  {
    id: text('id').primaryKey(),
    invoiceId: text('invoice_id')
      .notNull()
      .references(() => invoices.id),
    amountMinor: integer('amount_minor').notNull(),
    /** Club-local `YYYY-MM-DD`. */
    paidOn: text('paid_on').notNull(),
    /** Free text: "Transfer BCA", "Tunai". */
    method: text('method').notNull(),
    recordedBy: text('recorded_by')
      .notNull()
      .references(() => accounts.id),
    recordedAt: text('recorded_at').notNull(),
  },
  (table) => [index('payments_invoice_idx').on(table.invoiceId)],
)

export const CREDIT_KINDS = ['grant', 'consume', 'reverse'] as const
export type CreditKind = (typeof CREDIT_KINDS)[number]

/**
 * The credit ledger (BIL-7, ADR 0004): a pack's credits are the sum of its
 * entries, never a counter. A grant adds the pack's credits; a consume takes
 * one for a Member's attendance at a session; a reverse gives that one back
 * and names the consume it undoes. Entries are never changed or deleted.
 */
export const creditEntries = sqliteTable(
  'credit_entries',
  {
    id: text('id').primaryKey(),
    /** The pack Membership whose credits these are. */
    membershipId: text('membership_id')
      .notNull()
      .references(() => memberships.id),
    memberId: text('member_id')
      .notNull()
      .references(() => members.id),
    kind: text('kind', { enum: CREDIT_KINDS }).notNull(),
    /** + for a grant or a reverse, −1 for a consume. */
    amount: integer('amount').notNull(),
    /** The session attended (consume, reverse). */
    sessionId: text('session_id').references(() => classSessions.id),
    /** A reverse: the consume it undoes (at most one). */
    reversesId: text('reverses_id').unique(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('credit_entries_membership_idx').on(table.membershipId),
    index('credit_entries_session_idx').on(table.sessionId, table.memberId),
  ],
)

/**
 * BIL-7: a Member marked present at a session that no period Membership
 * covered and no pack paid for (`attended_without_membership`). It goes when
 * the attendance no longer counts, or a credit is taken for it.
 */
export const uncoveredAttendance = sqliteTable(
  'uncovered_attendance',
  {
    sessionId: text('session_id')
      .notNull()
      .references(() => classSessions.id),
    memberId: text('member_id')
      .notNull()
      .references(() => members.id),
    flaggedAt: text('flagged_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.memberId] })],
)
