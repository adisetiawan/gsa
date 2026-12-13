import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { accounts } from '../identity/schema'
import { members } from '../members/schema'
import { memberships } from '../memberships/schema'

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
