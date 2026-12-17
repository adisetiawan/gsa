import { Elysia, t } from 'elysia'
import { defineOperation, type Operations } from '../../platform/operations'
import type { CreditsService } from './credits'
import { INVOICE_LIMITS, type InvoicesService } from './invoices'
import { INVOICE_STATUSES, LINE_KINDS } from './schema'

const ADMINS = ['owner', 'staff'] as const
const Id = t.String({ minLength: 1, maxLength: 64 })
const LocalDate = t.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })
const Ref = t.Object({ id: t.String(), name: t.String() })
const Status = t.Union([
  t.Literal(INVOICE_STATUSES[0]),
  t.Literal(INVOICE_STATUSES[1]),
  t.Literal(INVOICE_STATUSES[2]),
  t.Literal(INVOICE_STATUSES[3]),
])
const Money = t.Integer({ minimum: -INVOICE_LIMITS.amount, maximum: INVOICE_LIMITS.amount })

export const InvoiceSummarySchema = t.Object({
  id: t.String(),
  number: t.Union([t.String(), t.Null()]),
  status: Status,
  account: t.Object({ id: t.String(), name: t.String(), phone: t.String() }),
  issueDate: t.Union([t.String(), t.Null()]),
  dueDate: t.Union([t.String(), t.Null()]),
  total: t.Number(),
  paid: t.Number(),
  balance: t.Number(),
  overdue: t.Boolean(),
  createdAt: t.String(),
})
const LineSchema = t.Object({
  id: t.String(),
  kind: t.Union([
    t.Literal(LINE_KINDS[0]),
    t.Literal(LINE_KINDS[1]),
    t.Literal(LINE_KINDS[2]),
    t.Literal(LINE_KINDS[3]),
  ]),
  description: t.String(),
  member: t.Union([Ref, t.Null()]),
  membershipId: t.Union([t.String(), t.Null()]),
  amount: t.Number(),
})

export const InvoiceDetailSchema = t.Composite([
  InvoiceSummarySchema,
  t.Object({
    lines: t.Array(LineSchema),
    payments: t.Array(
      t.Object({
        id: t.String(),
        amount: t.Number(),
        paidOn: t.String(),
        method: t.String(),
        recordedBy: Ref,
        recordedAt: t.String(),
      }),
    ),
    /** The Account's Members, for lines. */
    members: t.Array(Ref),
  }),
])
const Lines = t.Array(
  t.Object({
    description: t.String({ maxLength: INVOICE_LIMITS.description + 100 }),
    amount: Money,
    memberId: t.Optional(t.Union([Id, t.Null()])),
    membershipId: t.Optional(t.Union([Id, t.Null()])),
  }),
  { maxItems: INVOICE_LIMITS.lines + 10 },
)
const AMOUNTS =
  'Amounts are integers in the club currency’s minor units (whole rupiah for IDR); a negative line is a discount.'

/** BIL-1, BIL-2, BIL-8. Admin operations, so also MCP tools; void needs confirm there. */
export const billingOperations = (service: InvoicesService) => ({
  list: defineOperation({
    name: 'invoices.list',
    description:
      'Invoices, newest first, filtered by status (draft, issued = unpaid, paid, void), overdue (issued, unpaid, past due; oldest due first), Account, or text (invoice number, Account name or phone). Returns a page, the number matching, and their total, paid and balance without void invoices.',
    method: 'GET',
    path: '/admin/invoices',
    roles: ADMINS,
    destructive: false,
    input: t.Object({
      status: t.Optional(Status),
      overdue: t.Optional(t.BooleanString()),
      accountId: t.Optional(Id),
      q: t.Optional(t.String({ maxLength: 100 })),
      limit: t.Optional(t.Numeric({ minimum: 1, maximum: 200 })),
      offset: t.Optional(t.Numeric({ minimum: 0 })),
    }),
    response: t.Object({
      items: t.Array(InvoiceSummarySchema),
      total: t.Number(),
      sums: t.Object({ total: t.Number(), paid: t.Number(), balance: t.Number() }),
    }),
    handler: ({ input }) => service.list(input),
  }),

  get: defineOperation({
    name: 'invoices.get',
    description: 'One invoice with its lines, payments, and the Account’s Members.',
    method: 'GET',
    path: '/admin/invoices/one',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ id: Id }),
    response: InvoiceDetailSchema,
    handler: ({ input }) => service.get(input.id),
  }),

  create: defineOperation({
    name: 'invoices.create',
    description: `Create a manual invoice for an Account (BIL-8): lines with a description, an amount and optionally one of the Account's Members (and that Member's Membership). It stays a draft unless issue is true; issuing numbers it (INV-YYYY-NNNN), dates it today and sets the due date (given, or invoice_due_days from today). ${AMOUNTS}`,
    method: 'POST',
    path: '/admin/invoices',
    roles: ADMINS,
    destructive: false,
    input: t.Object({
      accountId: Id,
      lines: Lines,
      dueDate: t.Optional(LocalDate),
      issue: t.Optional(t.Boolean()),
    }),
    response: InvoiceDetailSchema,
    handler: ({ actor, input, audit }) => {
      const invoice = service.create(actor.accountId, input)
      audit({
        entityType: 'invoice',
        entityId: invoice.id,
        after: { status: invoice.status, number: invoice.number, total: invoice.total },
      })
      return invoice
    },
  }),

  update: defineOperation({
    name: 'invoices.update',
    description: `Change a draft, or an issued invoice not yet paid (BIL-8): replace all its lines, or its due date. An issued invoice's total cannot go below what has been paid. ${AMOUNTS}`,
    method: 'PATCH',
    path: '/admin/invoices',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ id: Id, lines: t.Optional(Lines), dueDate: t.Optional(LocalDate) }),
    response: InvoiceDetailSchema,
    handler: ({ input: { id, ...patch }, audit }) => {
      const { before, after } = service.update(id, patch)
      audit({
        entityType: 'invoice',
        entityId: id,
        before: { total: before.total, dueDate: before.dueDate, lines: before.lines.length },
        after: { total: after.total, dueDate: after.dueDate, lines: after.lines.length },
      })
      return after
    },
  }),

  issue: defineOperation({
    name: 'invoices.issue',
    description:
      'Issue a draft (BIL-1): it gets the next number of the year, today’s date, and a due date (given, the draft’s, or invoice_due_days from today).',
    method: 'POST',
    path: '/admin/invoices/issue',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ id: Id, dueDate: t.Optional(LocalDate) }),
    response: InvoiceDetailSchema,
    handler: ({ input, audit }) => {
      const invoice = service.issue(input.id, input.dueDate)
      audit({
        entityType: 'invoice',
        entityId: invoice.id,
        before: { status: 'draft' },
        after: { status: invoice.status, number: invoice.number, dueDate: invoice.dueDate },
      })
      return invoice
    },
  }),

  void: defineOperation({
    name: 'invoices.void',
    description:
      'Void a draft or an unpaid invoice (BIL-8). It keeps its number and stays listed, but leaves every total; payments on it no longer count. A paid invoice cannot be voided. Cannot be undone.',
    method: 'POST',
    path: '/admin/invoices/void',
    roles: ADMINS,
    destructive: true,
    input: t.Object({ id: Id }),
    response: InvoiceDetailSchema,
    handler: ({ input, audit }) => {
      const { before, after } = service.void(input.id)
      audit({
        entityType: 'invoice',
        entityId: input.id,
        before: { status: before.status, total: before.total, paid: before.paid },
        after: { status: 'void' },
      })
      return after
    },
  }),

  pay: defineOperation({
    name: 'invoices.pay',
    description: `Record a payment on an issued invoice (BIL-2): amount up to the balance, the date it was paid (default today, not in the future) and how (free text, e.g. "Transfer BCA"). Partial payments are fine; the invoice becomes paid when the balance reaches 0. ${AMOUNTS}`,
    method: 'POST',
    path: '/admin/invoices/payments',
    roles: ADMINS,
    destructive: false,
    input: t.Object({
      invoiceId: Id,
      amount: Money,
      paidOn: t.Optional(LocalDate),
      method: t.String({ maxLength: INVOICE_LIMITS.method + 100 }),
    }),
    response: InvoiceDetailSchema,
    handler: ({ actor, input, audit }) => {
      const before = service.get(input.invoiceId)
      const { paymentId, invoice } = service.pay(actor.accountId, input)
      audit({
        entityType: 'invoice',
        entityId: invoice.id,
        before: { status: before.status, balance: before.balance },
        after: {
          status: invoice.status,
          balance: invoice.balance,
          payment: { id: paymentId, amount: input.amount, method: input.method.trim() },
        },
      })
      return invoice
    },
  }),
})

export const creditOperations = (credits: CreditsService) => ({
  list: defineOperation({
    name: 'credits.list',
    description:
      "A Member's packs (BIL-7): credits granted, used (net of reversals) and left, with each pack's start and end date (credits are usable only within them). Newest first.",
    method: 'GET',
    path: '/admin/credits',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ memberId: Id }),
    response: t.Object({
      items: t.Array(
        t.Object({
          membershipId: t.String(),
          name: t.String(),
          startDate: t.String(),
          endDate: t.String(),
          granted: t.Number(),
          used: t.Number(),
          left: t.Number(),
        }),
      ),
    }),
    handler: ({ input }) => ({ items: credits.forMember(input.memberId) }),
  }),

  uncovered: defineOperation({
    name: 'credits.uncovered',
    description:
      'Attendance flagged attended_without_membership (BIL-7): Members marked present at a session that no period Membership covered and no pack had a credit for. Newest session first, with the total count.',
    method: 'GET',
    path: '/admin/credits/uncovered',
    roles: ADMINS,
    destructive: false,
    input: t.Object({
      limit: t.Optional(t.Integer({ minimum: 1, maximum: 200 })),
      offset: t.Optional(t.Integer({ minimum: 0 })),
    }),
    response: t.Object({
      items: t.Array(
        t.Object({
          sessionId: t.String(),
          startsAt: t.String(),
          className: t.String(),
          member: Ref,
          flaggedAt: t.String(),
        }),
      ),
      total: t.Number(),
    }),
    handler: ({ input }) => credits.uncovered(input.limit, input.offset),
  }),
})

/** BIL-9: a holder's own invoices and packs. Not MCP tools: holders are not admins. */
export const holderBillingOperations = (
  service: InvoicesService,
  credits: CreditsService,
  today: () => string,
) => ({
  mine: defineOperation({
    name: 'invoices.mine',
    description:
      'The signed-in Account’s invoices (not drafts), newest first, with the balance left to pay.',
    method: 'GET',
    path: '/invoices',
    roles: ['holder'],
    destructive: false,
    input: t.Object({}),
    response: t.Object({ items: t.Array(InvoiceSummarySchema), balance: t.Number() }),
    handler: ({ actor }) => service.mine(actor.accountId),
  }),

  getMine: defineOperation({
    name: 'invoices.getMine',
    description: 'One of the signed-in Account’s invoices, with its lines and payments.',
    method: 'GET',
    path: '/invoices/one',
    roles: ['holder'],
    destructive: false,
    input: t.Object({ id: Id }),
    response: t.Composite([
      InvoiceSummarySchema,
      t.Object({
        lines: t.Array(LineSchema),
        payments: t.Array(
          t.Object({ id: t.String(), amount: t.Number(), paidOn: t.String(), method: t.String() }),
        ),
      }),
    ]),
    handler: ({ actor, input }) => service.getMine(actor.accountId, input.id),
  }),

  credits: defineOperation({
    name: 'credits.mine',
    description: 'The signed-in Account’s packs still to use, with each Member and credits left.',
    method: 'GET',
    path: '/invoices/credits',
    roles: ['holder'],
    destructive: false,
    input: t.Object({}),
    response: t.Object({
      items: t.Array(
        t.Object({
          membershipId: t.String(),
          member: Ref,
          name: t.String(),
          startDate: t.String(),
          endDate: t.String(),
          left: t.Number(),
        }),
      ),
    }),
    handler: ({ actor }) => ({ items: credits.forAccount(actor.accountId, today()) }),
  }),
})

export const billingRoutes = (
  service: InvoicesService,
  credits: CreditsService,
  ops: Operations,
  today: () => string,
) => {
  const op = billingOperations(service)
  const cr = creditOperations(credits)
  const own = holderBillingOperations(service, credits, today)
  return new Elysia()
    .get(own.mine.path, ...ops.route(own.mine))
    .get(own.getMine.path, ...ops.route(own.getMine))
    .get(own.credits.path, ...ops.route(own.credits))
    .get(cr.list.path, ...ops.route(cr.list))
    .get(cr.uncovered.path, ...ops.route(cr.uncovered))
    .get(op.list.path, ...ops.route(op.list))
    .get(op.get.path, ...ops.route(op.get))
    .post(op.create.path, ...ops.route(op.create))
    .patch(op.update.path, ...ops.route(op.update))
    .post(op.issue.path, ...ops.route(op.issue))
    .post(op.void.path, ...ops.route(op.void))
    .post(op.pay.path, ...ops.route(op.pay))
}
