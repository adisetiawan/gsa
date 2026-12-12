import { Elysia, status } from 'elysia'
import type { WhatsAppGateway } from './modules/messaging/gateway'
import { whatsappRoutes } from './modules/messaging/operations'
import type { WhatsAppSender } from './modules/messaging/sender'
import { createMessagingService } from './modules/messaging/service'
import { createOutboxWorker } from './modules/messaging/worker'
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
  /**
   * Who is calling. Until sign-in exists (T10) nobody is, so every operation
   * answers 401. Tests inject their own resolver.
   */
  resolveActor?: ActorResolver
  /**
   * The WhatsApp session (WAHA adapter): the owner's WhatsApp page and the
   * `gateway` field of `/api/health`. Without one, both report `not_configured`.
   */
  gateway?: WhatsAppGateway
  /** WhatsApp sender (the same WAHA adapter in production). Without one, messages stay queued. */
  sender?: WhatsAppSender
}

/**
 * Builds the HTTP app and its operation registry. The registry also feeds the
 * MCP server (T35). The exported `App` type is the contract the web client
 * consumes through Eden Treaty, so every route must declare its input and
 * response schemas, and routes must stay statically chained.
 */
export const buildApp = ({ db, clock, resolveActor = () => null, gateway, sender }: AppDeps) => {
  const authz = createAuthz()
  const audit = createAuditLog(db, clock)
  const operations = createOperations({ authz, audit, resolveActor })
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
    .use(settingsRoutes(settings, operations))
    .use(whatsappRoutes(gateway, operations))

  return { app, operations, authz, audit, events, jobs, settings, messaging, outbox }
}

export const createApp = (deps: AppDeps) => buildApp(deps).app

export type App = ReturnType<typeof createApp>
