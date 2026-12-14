import { addDays, fromUtc } from '@gsa/shared'
import type { Clock } from '../../platform/clock'
import type { CreditsService } from '../billing/credits'
import type { InvoicesService } from '../billing/invoices'
import type { MembershipTypesService } from '../catalog/membership-types'
import type { PayReportService } from '../coach-pay/report'
import type { MembersService } from '../members/service'
import type { WhatsAppStatus } from '../messaging/operations'
import type { MessagingService } from '../messaging/service'
import type { SchedulingService } from '../scheduling/service'

/**
 * DSH-1: the admin home page. Every count comes from the same service call,
 * with the same filter, as the list it links to, so the two always agree.
 */
export function createDashboard(deps: {
  clock: Clock
  timezone: () => string
  members: Pick<MembersService, 'search'>
  holdersOf: (membershipTypeId: string) => string[]
  membershipTypes: Pick<MembershipTypesService, 'list'>
  scheduling: Pick<SchedulingService, 'week'>
  invoices: Pick<InvoicesService, 'list'>
  credits: Pick<CreditsService, 'uncovered'>
  messaging: Pick<MessagingService, 'recentFailures'>
  payReport: Pick<PayReportService, 'week'>
  gatewayState: () => Promise<WhatsAppStatus['state']>
}) {
  const { members, scheduling, invoices } = deps

  /** Sessions of the week of `date` needing cover (SCH-8): the grid's own rule; `onLeave` is only ever set on scheduled ones. */
  const needsCover = (date: string) => {
    const week = scheduling.week(date)
    const count = week.items.filter((s) => s.onLeave.length > 0).length
    return { startDate: week.startDate, count }
  }
  const invoiceCard = (filter: Parameters<InvoicesService['list']>[0]) => {
    const page = invoices.list({ ...filter, limit: 1 })
    return { count: page.total, balance: page.sums.balance }
  }

  return {
    async overview() {
      const gateway = deps.gatewayState() // the only wait: started first
      const today = fromUtc(deps.clock.now(), deps.timezone()).date
      const thisWeek = needsCover(today)
      const coachHours = deps.payReport.week(today)
      const membersByType = deps.membershipTypes
        .list({ includeArchived: true })
        .map((type) => ({
          membershipType: { id: type.id, name: type.name },
          archived: type.archived,
          count: members.search({ status: 'active', memberIds: deps.holdersOf(type.id), limit: 1 })
            .total,
        }))
        .filter((t) => !t.archived || t.count > 0)
      return {
        pendingRegistrations: members.search({ status: 'pending', limit: 1 }).total,
        needsCover: { thisWeek, nextWeek: needsCover(addDays(thisWeek.startDate, 7)) },
        invoices: {
          unpaid: invoiceCard({ status: 'issued' }),
          overdue: invoiceCard({ overdue: true }),
        },
        uncoveredAttendance: deps.credits.uncovered(1).total,
        failedMessages: { count: deps.messaging.recentFailures(1).total },
        gateway: await gateway,
        coachHours: { startDate: coachHours.startDate, ...coachHours.totals },
        membersByType,
      }
    },
  }
}

export type Dashboard = ReturnType<typeof createDashboard>
