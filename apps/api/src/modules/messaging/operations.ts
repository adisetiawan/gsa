import { Elysia, t } from 'elysia'
import { AppError } from '../../platform/errors'
import { defineOperation, type Operations } from '../../platform/operations'
import { GatewayError, type GatewayState, type WhatsAppGateway } from './gateway'
import type { MessagingService } from './service'

export const WhatsAppStatusSchema = t.Object({
  /**
   * The gateway's session state, or `not_configured` (no WAHA_URL) or
   * `unreachable` (the gateway did not answer).
   */
  state: t.Union([
    t.Literal('working'),
    t.Literal('scan_qr'),
    t.Literal('starting'),
    t.Literal('stopped'),
    t.Literal('failed'),
    t.Literal('not_configured'),
    t.Literal('unreachable'),
  ]),
  account: t.Union([
    t.Object({ phone: t.Union([t.String(), t.Null()]), name: t.String() }),
    t.Null(),
  ]),
})
export type WhatsAppStatus = typeof WhatsAppStatusSchema.static

// The schema lists every gateway state; this fails to compile if one is added without it.
true satisfies GatewayState extends WhatsAppStatus['state'] ? true : false

const toAppError = (error: unknown) => {
  if (error instanceof GatewayError) {
    return error.kind === 'not_pairing'
      ? new AppError(409, 'not_pairing', 'WhatsApp is not waiting for a QR scan')
      : new AppError(502, 'gateway_unavailable', 'The WhatsApp gateway is not responding')
  }
  return error
}

/** MSG-5: the owner's WhatsApp page. Only these operations reach the gateway's session. */
export const whatsappOperations = (gateway: WhatsAppGateway | undefined) => {
  const required = () => {
    if (!gateway) throw new AppError(409, 'not_configured', 'No WhatsApp gateway is configured')
    return gateway
  }
  const run = async <T>(fn: (g: WhatsAppGateway) => Promise<T>) => {
    try {
      return await fn(required())
    } catch (error) {
      throw toAppError(error)
    }
  }
  const status = async (): Promise<WhatsAppStatus> => {
    if (!gateway) return { state: 'not_configured', account: null }
    try {
      return await gateway.status()
    } catch (error) {
      if (error instanceof GatewayError) return { state: 'unreachable', account: null }
      throw error
    }
  }
  const audited = (before: WhatsAppStatus, after: WhatsAppStatus) => ({
    entityType: 'whatsapp_session',
    before: { state: before.state },
    after: { state: after.state },
  })

  return {
    status: defineOperation({
      name: 'whatsapp.status',
      description:
        'State of the club WhatsApp number: working, waiting for a QR scan, starting, stopped or failed.',
      method: 'GET',
      path: '/admin/whatsapp',
      roles: ['owner'],
      destructive: false,
      input: t.Object({}),
      response: WhatsAppStatusSchema,
      handler: status,
    }),
    qr: defineOperation({
      name: 'whatsapp.qr',
      description: 'The QR code to pair the club WhatsApp number, as a PNG data URL.',
      method: 'GET',
      path: '/admin/whatsapp/qr',
      roles: ['owner'],
      destructive: false,
      input: t.Object({}),
      response: t.Object({ image: t.String() }),
      handler: () =>
        run(async (g) => ({
          image: `data:image/png;base64,${Buffer.from(await g.qr()).toString('base64')}`,
        })),
    }),
    start: defineOperation({
      name: 'whatsapp.start',
      description: 'Start the WhatsApp session so the number can be paired or reconnect.',
      method: 'POST',
      path: '/admin/whatsapp/start',
      roles: ['owner'],
      destructive: false,
      input: t.Object({}),
      response: WhatsAppStatusSchema,
      handler: async ({ audit }) => {
        const before = await status()
        await run((g) => g.start())
        const after = await status()
        audit(audited(before, after))
        return after
      },
    }),
    logout: defineOperation({
      name: 'whatsapp.logout',
      description:
        'Unlink the club WhatsApp number. No messages go out until it is paired again by QR code.',
      method: 'POST',
      path: '/admin/whatsapp/logout',
      roles: ['owner'],
      destructive: true,
      input: t.Object({}),
      response: WhatsAppStatusSchema,
      handler: async ({ audit }) => {
        const before = await status()
        await run((g) => g.logout())
        const after = await status()
        audit(audited(before, after))
        return after
      },
    }),
  }
}

/**
 * DSH-1: the gateway's state for the dashboard, giving up after `timeoutMs`
 * (`unreachable`) so a slow gateway never holds the page up.
 */
export function gatewayState(gateway: WhatsAppGateway | undefined, timeoutMs = 1000) {
  return async (): Promise<WhatsAppStatus['state']> => {
    if (!gateway) return 'not_configured'
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<'unreachable'>((resolve) => {
      timer = setTimeout(() => resolve('unreachable'), timeoutMs)
    })
    try {
      return await Promise.race([gateway.status().then((s) => s.state), timeout])
    } catch {
      return 'unreachable'
    } finally {
      clearTimeout(timer)
    }
  }
}

/** DSH-1, ADR 0008: failed messages of the last days, for owner and staff (linked from the dashboard). */
export const messageOperations = (messaging: Pick<MessagingService, 'recentFailures'>) => ({
  failed: defineOperation({
    name: 'messages.failed',
    description:
      'WhatsApp messages that failed for good in the last 7 days, newest first: type, recipient phone, text (secrets masked), attempts and the last error. Up to 100 (or limit); total counts them all.',
    method: 'GET',
    path: '/admin/messages/failed',
    roles: ['owner', 'staff'],
    destructive: false,
    input: t.Object({
      limit: t.Optional(t.Integer({ minimum: 1, maximum: 200 })),
      offset: t.Optional(t.Integer({ minimum: 0 })),
    }),
    response: t.Object({
      since: t.String(),
      days: t.Number(),
      total: t.Number(),
      items: t.Array(
        t.Object({
          id: t.Number(),
          type: t.String(),
          to: t.String(),
          body: t.String(),
          attempts: t.Number(),
          lastError: t.Union([t.String(), t.Null()]),
          createdAt: t.String(),
        }),
      ),
    }),
    handler: ({ input }) => messaging.recentFailures(input.limit, input.offset),
  }),
})

export const messageRoutes = (
  messaging: Pick<MessagingService, 'recentFailures'>,
  ops: Operations,
) => {
  const op = messageOperations(messaging)
  return new Elysia().get(op.failed.path, ...ops.route(op.failed))
}

export const whatsappRoutes = (gateway: WhatsAppGateway | undefined, ops: Operations) => {
  const op = whatsappOperations(gateway)
  return new Elysia()
    .get(op.status.path, ...ops.route(op.status))
    .get(op.qr.path, ...ops.route(op.qr))
    .post(op.start.path, ...ops.route(op.start))
    .post(op.logout.path, ...ops.route(op.logout))
}
