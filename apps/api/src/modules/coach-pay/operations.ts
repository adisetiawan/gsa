import type { CurrencyCode } from '@gsa/shared'
import { Elysia, t } from 'elysia'
import { defineOperation, type Operations } from '../../platform/operations'
import type { PayService } from './pay'
import { RATE_MAX, type RatesService } from './rates'
import { type PayReportService, reportCsv } from './report'

const ADMINS = ['owner', 'staff'] as const
const Id = t.String({ minLength: 1, maxLength: 64 })
const Ref = t.Object({ id: t.String(), name: t.String() })
const LocalDate = t.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })
const Totals = {
  sessions: t.Number(),
  minutes: t.Number(),
  amount: t.Number(),
  unrated: t.Number(),
}
const ReportSchema = t.Object({
  startDate: t.String(),
  endDate: t.String(),
  timezone: t.String(),
  coaches: t.Array(
    t.Object({
      coach: Ref,
      ...Totals,
      classTypes: t.Array(t.Object({ classType: Ref, ...Totals })),
    }),
  ),
  totals: t.Object(Totals),
})
/** An hourly rate in minor units (whole rupiah for IDR); null removes it. */
const Rate = t.Union([t.Integer({ minimum: 0, maximum: RATE_MAX }), t.Null()])

/** PAY-1, PAY-2: rates (owner sets, admins read) and a session's pay rows. All MCP tools. */
export const coachPayOperations = (
  rates: RatesService,
  pay: PayService,
  report: PayReportService,
  currency: () => CurrencyCode,
) => ({
  report: defineOperation({
    name: 'pay.report',
    description:
      'The weekly coach report (PAY-3): for the Monday–Sunday club week containing a date (default today), each coach’s completed sessions, minutes and earnings, in total and per class type. Amounts are minor units of the club currency. unrated counts sessions paid 0 because no rate was set.',
    method: 'GET',
    path: '/admin/pay/report',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ week: t.Optional(LocalDate) }),
    response: ReportSchema,
    handler: ({ input }) => report.week(input.week),
  }),

  reportCsv: defineOperation({
    name: 'pay.reportCsv',
    description: 'The weekly coach report as a CSV download (PAY-3).',
    method: 'GET',
    path: '/admin/pay/report.csv',
    roles: ADMINS,
    destructive: false,
    mcp: false,
    input: t.Object({
      week: t.Optional(LocalDate),
      lang: t.Optional(t.Union([t.Literal('id'), t.Literal('en')])),
    }),
    response: t.Any(),
    handler: ({ input }) => {
      const week = report.week(input.week)
      return new Response(reportCsv(week, currency(), input.lang), {
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="coach-hours-${week.startDate}.csv"`,
          'cache-control': 'private, no-store',
        },
      })
    },
  }),

  list: defineOperation({
    name: 'rates.list',
    description:
      'Coach hourly rates (PAY-1): each class type with its default rate (null: none set, so 0 is paid), and each coach with the class types they have their own rate for. Amounts are minor units of the club currency.',
    method: 'GET',
    path: '/admin/rates',
    roles: ADMINS,
    destructive: false,
    input: t.Object({}),
    response: t.Object({
      defaults: t.Array(
        t.Object({ classType: Ref, archived: t.Boolean(), rate: t.Union([t.Number(), t.Null()]) }),
      ),
      coaches: t.Array(
        t.Object({
          coach: Ref,
          rates: t.Array(t.Object({ classTypeId: t.String(), rate: t.Number() })),
        }),
      ),
    }),
    handler: () => rates.list(),
  }),

  setDefault: defineOperation({
    name: 'rates.setDefault',
    description:
      'Owner only. Set the default hourly rate for a class type (minor units), or null to remove it. Applies to sessions completed from now on; pay already written keeps its rate.',
    method: 'PUT',
    path: '/admin/rates/default',
    roles: ['owner'],
    // MCP-4: changing a rate needs confirm: true over MCP.
    destructive: true,
    input: t.Object({ classTypeId: Id, rate: Rate }),
    response: t.Object({ classTypeId: t.String(), rate: t.Union([t.Number(), t.Null()]) }),
    handler: ({ actor, input, audit }) => {
      const { before, after } = rates.setDefault(actor.accountId, input.classTypeId, input.rate)
      audit({
        entityType: 'class_type_rate',
        entityId: input.classTypeId,
        before: { rate: before },
        after: { rate: after },
      })
      return { classTypeId: input.classTypeId, rate: after }
    },
  }),

  setCoach: defineOperation({
    name: 'rates.setCoach',
    description:
      "Owner only. Set one coach's hourly rate for one class type (minor units), overriding the default, or null to fall back to the default. Applies to sessions completed from now on.",
    method: 'PUT',
    path: '/admin/rates/coach',
    roles: ['owner'],
    // MCP-4: changing a rate needs confirm: true over MCP.
    destructive: true,
    input: t.Object({ coachId: Id, classTypeId: Id, rate: Rate }),
    response: t.Object({
      coachId: t.String(),
      classTypeId: t.String(),
      rate: t.Union([t.Number(), t.Null()]),
    }),
    handler: ({ actor, input, audit }) => {
      const { before, after } = rates.setCoach(
        actor.accountId,
        input.coachId,
        input.classTypeId,
        input.rate,
      )
      audit({
        entityType: 'coach_rate',
        entityId: `${input.coachId}:${input.classTypeId}`,
        before: { rate: before },
        after: { rate: after },
      })
      return { coachId: input.coachId, classTypeId: input.classTypeId, rate: after }
    },
  }),

  forSession: defineOperation({
    name: 'pay.session',
    description:
      "A completed session's coach pay rows (PAY-2): minutes, hourly rate used (and whether it was the coach's own, the default, or none), and amount. Empty until attendance is submitted; a coach on leave during it has no row.",
    method: 'GET',
    path: '/admin/pay/session',
    roles: ADMINS,
    destructive: false,
    input: t.Object({ sessionId: Id }),
    response: t.Object({
      items: t.Array(
        t.Object({
          coach: Ref,
          minutes: t.Number(),
          rate: t.Number(),
          rateSource: t.Union([t.Literal('coach'), t.Literal('default'), t.Literal('none')]),
          amount: t.Number(),
        }),
      ),
    }),
    handler: ({ input }) => ({ items: pay.forSession(input.sessionId) }),
  }),
})

export const coachPayRoutes = (
  rates: RatesService,
  pay: PayService,
  report: PayReportService,
  currency: () => CurrencyCode,
  ops: Operations,
) => {
  const op = coachPayOperations(rates, pay, report, currency)
  return new Elysia()
    .get(op.report.path, ...ops.route(op.report))
    .get(op.reportCsv.path, ...ops.route(op.reportCsv))
    .get(op.list.path, ...ops.route(op.list))
    .put(op.setDefault.path, ...ops.route(op.setDefault))
    .put(op.setCoach.path, ...ops.route(op.setCoach))
    .get(op.forSession.path, ...ops.route(op.forSession))
}
