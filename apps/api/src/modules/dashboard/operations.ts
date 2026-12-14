import { Elysia, t } from 'elysia'
import { defineOperation, type Operations } from '../../platform/operations'
import { WhatsAppStatusSchema } from '../messaging/operations'
import type { Dashboard } from './service'

const Count = t.Number()
const Week = t.Object({ startDate: t.String(), count: Count })
const Money = t.Object({ count: Count, balance: t.Number() })

/** DSH-1: one call for the whole admin home page. */
export const dashboardOperations = (dashboard: Dashboard) => ({
  overview: defineOperation({
    name: 'dashboard.overview',
    description:
      'The admin overview (DSH-1): new registrations waiting for a Membership; sessions needing cover (a coach on leave) this week and next; unpaid and overdue invoices with what is left to pay (minor units); attendances without a valid membership; WhatsApp messages failed in the last 7 days; the WhatsApp gateway state; this week’s coach sessions, minutes and pay (unrated: sessions paid 0 for want of a rate); and active Members holding each membership type (a Member with two types counts in both).',
    method: 'GET',
    path: '/admin/dashboard',
    roles: ['owner', 'staff'],
    destructive: false,
    input: t.Object({}),
    response: t.Object({
      pendingRegistrations: Count,
      needsCover: t.Object({ thisWeek: Week, nextWeek: Week }),
      invoices: t.Object({ unpaid: Money, overdue: Money }),
      uncoveredAttendance: Count,
      failedMessages: t.Object({ count: Count }),
      gateway: WhatsAppStatusSchema.properties.state,
      coachHours: t.Object({
        startDate: t.String(),
        sessions: Count,
        minutes: Count,
        amount: t.Number(),
        unrated: Count,
      }),
      membersByType: t.Array(
        t.Object({
          membershipType: t.Object({ id: t.String(), name: t.String() }),
          archived: t.Boolean(),
          count: Count,
        }),
      ),
    }),
    handler: () => dashboard.overview(),
  }),
})

export const dashboardRoutes = (dashboard: Dashboard, ops: Operations) => {
  const op = dashboardOperations(dashboard)
  return new Elysia().get(op.overview.path, ...ops.route(op.overview))
}
