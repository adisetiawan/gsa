import { fromUtc } from '@gsa/shared'
import { Elysia, status } from 'elysia'
import { createMcpHandler, mcpRoutes } from './mcp/server'
import { createBillingRun, periodToRun } from './modules/billing/billing-run'
import { createCreditsService } from './modules/billing/credits'
import { createInvoicesService } from './modules/billing/invoices'
import { createInvoiceMessages } from './modules/billing/jobs'
import { billingRoutes } from './modules/billing/operations'
import { createMembershipTypes } from './modules/catalog/membership-types'
import { catalogRoutes } from './modules/catalog/operations'
import { createCatalogService } from './modules/catalog/service'
import { skillRoutes } from './modules/catalog/skill-operations'
import { createSkillsService } from './modules/catalog/skills'
import { coachPayRoutes } from './modules/coach-pay/operations'
import { createPayService } from './modules/coach-pay/pay'
import { createRatesService } from './modules/coach-pay/rates'
import { createCoachSummaries, createPayReport } from './modules/coach-pay/report'
import { dashboardRoutes } from './modules/dashboard/operations'
import { createDashboard } from './modules/dashboard/service'
import { createAccountAdmin } from './modules/identity/admin-service'
import { apiTokenRoutes } from './modules/identity/api-token-operations'
import { createApiTokens } from './modules/identity/api-tokens'
import { accountRoutes } from './modules/identity/operations'
import { createOtpService, createPinFlows } from './modules/identity/otp'
import { createRegistration } from './modules/identity/registration'
import { identityRoutes, sessionActorResolver } from './modules/identity/routes'
import { createIdentityService, type IdentityOptions } from './modules/identity/service'
import { createMemberAdmin } from './modules/members/admin-service'
import { createAvatarStore } from './modules/members/avatar'
import { memberRoutes } from './modules/members/operations'
import { createMembersService } from './modules/members/service'
import { membershipRoutes } from './modules/memberships/operations'
import { createMembershipsService } from './modules/memberships/service'
import type { WhatsAppGateway } from './modules/messaging/gateway'
import { gatewayState, messageRoutes, whatsappRoutes } from './modules/messaging/operations'
import type { WhatsAppSender } from './modules/messaging/sender'
import { createMessagingService } from './modules/messaging/service'
import { createOutboxWorker } from './modules/messaging/worker'
import { progressRoutes } from './modules/progress/operations'
import { createProgressService } from './modules/progress/service'
import { createAssignmentService } from './modules/scheduling/assignment'
import { createAttendanceService } from './modules/scheduling/attendance'
import { attendanceRoutes } from './modules/scheduling/attendance-operations'
import { createCloneService } from './modules/scheduling/clone'
import { createLeaveService } from './modules/scheduling/leave'
import { leaveRoutes } from './modules/scheduling/leave-operations'
import { createSessionNotices } from './modules/scheduling/notices'
import { schedulingRoutes } from './modules/scheduling/operations'
import { createSchedulingService } from './modules/scheduling/service'
import { createAuditLog } from './platform/audit'
import { createAuthz } from './platform/authz'
import type { Clock } from './platform/clock'
import type { Db } from './platform/db'
import { AppError } from './platform/errors'
import { createEventBus } from './platform/events'
import { createHealthCheck, HealthSchema } from './platform/health'
import { createJobRunner } from './platform/jobs'
import { type ActorResolver, createOperations } from './platform/operations'
import { createSettingsService } from './platform/settings'
import { settingsRoutes } from './platform/settings.routes'

export type AppDeps = {
  db: Db
  clock: Clock
  /** Who is calling. Defaults to the session cookie (IDN-2); tests inject their own. */
  resolveActor?: ActorResolver
  /** Take the client IP for login rate limiting from X-Forwarded-For (set behind Caddy). */
  trustProxy?: boolean
  /** Public address of the app (`APP_URL`), for links in WhatsApp messages. */
  appUrl?: string
  /** argon2id cost for PIN hashes; tests lower it. */
  argon2?: IdentityOptions['argon2']
  /**
   * The WhatsApp session (WAHA adapter): the owner's WhatsApp page and the
   * `gateway` field of `/api/health`. Without one, both report `not_configured`.
   */
  gateway?: WhatsAppGateway
  /** WhatsApp sender (the same WAHA adapter in production). Without one, messages stay queued. */
  sender?: WhatsAppSender
  /** The uploads volume (`UPLOADS_DIR`): avatars live in its `avatars/` folder (ADR 0010). */
  uploadsDir?: string
}

/**
 * Builds the HTTP app and its operation registry. The registry also feeds the
 * MCP server at `/mcp` (returned as `mcp`). The exported `App` type is the
 * contract the web client consumes through Eden Treaty, so every route must
 * declare its input and response schemas, and routes must stay statically
 * chained.
 */
export const buildApp = ({
  db,
  clock,
  resolveActor,
  trustProxy,
  appUrl = 'http://localhost:5173',
  argon2,
  gateway,
  sender,
  uploadsDir = './uploads',
}: AppDeps) => {
  const authz = createAuthz()
  const audit = createAuditLog(db, clock)
  const identity = createIdentityService({ db, clock, argon2 })
  const operations = createOperations({
    authz,
    audit,
    resolveActor: resolveActor ?? sessionActorResolver(identity),
  })
  const settings = createSettingsService(db, clock)
  const events = createEventBus(db)
  // Modules register their jobs here; `start()` is called by the server entry only.
  const health = createHealthCheck(
    db,
    gateway && (async () => ((await gateway.status()).state === 'working' ? 'ok' : 'down')),
  )
  const messaging = createMessagingService({ db, clock, sender })
  // Started by the server entry only, like the job runner.
  const outbox = sender ? createOutboxWorker({ db, clock, sender }) : undefined
  const jobs = createJobRunner({ db, clock, timezone: () => settings.getAll().timezone })
  const otp = createOtpService({
    db,
    clock,
    messaging,
    clubName: () => settings.getAll().clubName,
    argon2,
  })
  const pins = createPinFlows(identity, otp)
  const registration = createRegistration(identity, otp)
  const today = () => fromUtc(clock.now(), settings.getAll().timezone).date
  const members = createMembersService({ db, clock, today })
  const skills = createSkillsService({ db, clock })
  const catalog = createCatalogService({ db, clock, skills })
  const membershipTypes = createMembershipTypes({ db, clock })
  const memberships = createMembershipsService({
    db,
    clock,
    events,
    members,
    types: membershipTypes,
    today,
  })
  const accountAdmin = createAccountAdmin({ db, clock, authz, identity, otp, appUrl })
  const memberAdmin = createMemberAdmin({ authz, identity, accounts: accountAdmin, members })
  // MSH-2: just after local midnight, Members whose last Membership ended yesterday lapse.
  const progress = createProgressService({ db, clock, members, skills })
  const scheduling = createSchedulingService({
    db,
    clock,
    events,
    catalog,
    timezone: () => settings.getAll().timezone,
  })
  const assignment = createAssignmentService({ db, clock, scheduling, members, memberships })
  const attendance = createAttendanceService({ db, clock, events, scheduling, assignment })
  const leave = createLeaveService({
    db,
    clock,
    messaging,
    scheduling,
    timezone: () => settings.getAll().timezone,
    appUrl,
  })
  const cloner = createCloneService({
    db,
    clock,
    scheduling,
    catalog,
    timezone: () => settings.getAll().timezone,
    onLeave: leave.onLeave,
  })
  const invoices = createInvoicesService({
    db,
    clock,
    events,
    timezone: () => settings.getAll().timezone,
    dueDays: () => settings.getAll().invoiceDueDays,
  })
  const billingRun = createBillingRun({
    db,
    events,
    invoices,
    today,
    billingDay: () => settings.getAll().billingDay,
    dueDays: () => settings.getAll().invoiceDueDays,
    siblingPct: () => settings.getAll().siblingDiscountPct,
  })
  const credits = createCreditsService({ db, clock, scheduling, invoices })
  // BIL-4, BIL-6: a Membership's invoice (and a pack's credits) commit with the assignment, or neither does.
  events.on('membership.assigned', (e, { tx }) => void billingRun.onAssigned(tx, e.membershipId), {
    phase: 'inTransaction',
  })
  events.on('membership.assigned', (e, { tx }) => void credits.onAssigned(tx, e.membershipId), {
    phase: 'inTransaction',
  })
  // BIL-7: credits follow attendance in the same transaction.
  events.on('session.completed', (e, { tx }) => credits.onCompleted(tx, e.sessionId), {
    phase: 'inTransaction',
  })
  events.on('attendance.changed', (e, { tx }) => credits.onChanged(tx, e.sessionId, e.changes), {
    phase: 'inTransaction',
  })
  const notices = createSessionNotices({
    db,
    clock,
    events,
    messaging,
    scheduling,
    clubName: () => settings.getAll().clubName,
    reminderHours: () => settings.getAll().sessionReminderHours,
  })
  // From the tick's own time, so a session that has just started is not reminded.
  jobs.registerJob('sessions.remind', { every: 15 }, ({ now }) => {
    const queued = notices.remind(now)
    if (queued > 0) console.info(`[sessions] ${queued} reminder(s) queued`)
  })
  jobs.registerJob('memberships.lapse', { daily: '00:15' }, ({ slot, timezone }) => {
    const lapsed = memberships.lapse(fromUtc(slot, timezone).date)
    if (lapsed.length > 0) console.info(`[memberships] ${lapsed.length} Member(s) now inactive`)
  })
  // BIL-3: after the lapse job, so a Membership that ended yesterday is not billed.
  jobs.registerJob('billing.run', { daily: '00:30' }, ({ slot, lastSuccess, timezone }) => {
    const period = periodToRun(
      fromUtc(slot, timezone).date,
      lastSuccess ? fromUtc(lastSuccess, timezone).date : null,
      settings.getAll().billingDay,
    )
    if (period === null) return
    const issued = billingRun.run(period)
    console.info(`[billing] period ${period}: ${issued} invoice(s) issued`)
  })
  // PAY-1, PAY-2: pay rows commit with the attendance (or the edit) that completes them.
  const rates = createRatesService({ db, clock })
  const pay = createPayService({ db, clock, scheduling, rates, onLeave: leave.onLeave })
  events.on('session.completed', (e, { tx }) => pay.recalculate(tx, e.sessionId), {
    phase: 'inTransaction',
  })
  events.on('session.updated', (e, { tx }) => pay.recalculate(tx, e.sessionId), {
    phase: 'inTransaction',
  })
  // BIL-10: the "invoice issued" message commits with the invoice; reminders go out at 09:00.
  const invoiceMessages = createInvoiceMessages({
    db,
    messaging,
    clubName: () => settings.getAll().clubName,
    appUrl,
    money: () => settings.getAll(),
    daysBefore: () => settings.getAll().paymentReminderDaysBefore,
    everyDays: () => settings.getAll().overdueReminderEveryDays,
  })
  events.on('invoice.issued', (e, { tx }) => invoiceMessages.onIssued(tx, e.invoiceId), {
    phase: 'inTransaction',
  })
  jobs.registerJob('billing.remind', { daily: '09:00' }, ({ slot, timezone }) => {
    const queued = invoiceMessages.remind(fromUtc(slot, timezone).date)
    if (queued > 0) console.info(`[billing] ${queued} payment reminder(s) queued`)
  })
  // PAY-3, PAY-4: the weekly report, and each coach's summary of last week on Monday morning.
  const payReport = createPayReport({ db, clock, timezone: () => settings.getAll().timezone })
  const coachSummaries = createCoachSummaries({
    db,
    report: payReport,
    messaging,
    clubName: () => settings.getAll().clubName,
    money: () => settings.getAll(),
  })
  jobs.registerJob(
    'coach-pay.summary',
    { weekly: { weekday: 1, at: '08:00' } },
    ({ slot, timezone }) => {
      const queued = coachSummaries.send(fromUtc(slot, timezone).date)
      if (queued > 0) console.info(`[coach-pay] ${queued} weekly summary(ies) queued`)
    },
  )
  // DSH-1: the admin home page, reading each list's own service.
  const dashboard = createDashboard({
    clock,
    timezone: () => settings.getAll().timezone,
    members,
    holdersOf: (typeId) => memberships.holdersOf(typeId),
    membershipTypes,
    scheduling,
    invoices,
    credits,
    messaging,
    payReport,
    gatewayState: gatewayState(gateway),
  })
  jobs.registerJob('identity.cleanup', { daily: '03:00' }, () => {
    identity.purgeExpiredSessions()
    otp.purge()
  })

  const apiTokens = createApiTokens({ db, clock, rolesOf: identity.rolesOf })
  const mcp = mcpRoutes(createMcpHandler({ operations, tokens: apiTokens }))

  const app = new Elysia({ prefix: '/api' })
    .onError(({ code, error, set }) => {
      // Elysia's own request validation: answer in the same shape as AppError.
      if (code === 'VALIDATION') {
        set.status = 422
        return new AppError(422, 'validation_failed', 'Invalid request', [
          ...error.all.map((e) => ({
            path: 'path' in e ? e.path || '/' : '/',
            message: e.summary ?? e.message ?? 'Invalid value',
          })),
        ]).toBody()
      }
    })
    .get(
      '/health',
      async () => {
        const report = await health()
        return report.db === 'ok' ? report : status(503, report)
      },
      { response: { 200: HealthSchema, 503: HealthSchema } },
    )
    .use(identityRoutes(identity, pins, registration, { trustProxy }))
    .use(settingsRoutes(settings, operations))
    .use(whatsappRoutes(gateway, operations))
    .use(messageRoutes(messaging, operations))
    .use(dashboardRoutes(dashboard, operations))
    .use(accountRoutes(accountAdmin, operations))
    .use(apiTokenRoutes(apiTokens, operations))
    .use(catalogRoutes(catalog, membershipTypes, operations))
    .use(skillRoutes(skills, operations))
    .use(membershipRoutes(memberships, operations))
    .use(progressRoutes(progress, members, operations))
    .use(schedulingRoutes(scheduling, assignment, cloner, notices, operations))
    .use(attendanceRoutes(attendance, members, operations))
    .use(leaveRoutes(leave, operations))
    .use(coachPayRoutes(rates, pay, payReport, () => settings.getAll().currency, operations))
    .use(
      billingRoutes(
        invoices,
        credits,
        operations,
        () => fromUtc(clock.now(), settings.getAll().timezone).date,
      ),
    )
    .use(
      memberRoutes(
        members,
        memberAdmin,
        createAvatarStore(uploadsDir),
        operations,
        (typeId) => memberships.holdersOf(typeId),
        (coachId, memberId) => assignment.coaches(coachId, memberId),
      ),
    )

  return {
    app,
    /** `/mcp`, mounted next to `app` by the server entry (MCP-1). */
    mcp,
    apiTokens,
    operations,
    authz,
    audit,
    events,
    jobs,
    settings,
    messaging,
    outbox,
    identity,
    otp,
    members,
    catalog,
    membershipTypes,
    skills,
    memberships,
    progress,
    scheduling,
    assignment,
    attendance,
    notices,
    leave,
    invoices,
    billingRun,
    credits,
    invoiceMessages,
    rates,
    pay,
    payReport,
    coachSummaries,
    dashboard,
  }
}

export const createApp = (deps: AppDeps) => buildApp(deps).app

export type App = ReturnType<typeof createApp>
