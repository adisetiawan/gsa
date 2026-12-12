import type { Role } from '@gsa/shared'
import { Elysia, status, t } from 'elysia'
import { AppError, ErrorBodySchema, type ErrorStatus } from '../../platform/errors'
import type { ActorResolver, Cookies } from '../../platform/operations'
import type { PinFlows } from './otp'
import type { Registration } from './registration'
import { type IdentityService, SESSION_TTL_MS } from './service'

/** `__Host-`: the browser only accepts it Secure, on Path=/ and without a Domain. */
export const SESSION_COOKIE = '__Host-gsa_session'

export const RoleSchema = t.Union([
  t.Literal('owner'),
  t.Literal('staff'),
  t.Literal('coach'),
  t.Literal('holder'),
])

// The schema lists every role; this fails to compile if one is added without it.
true satisfies Role extends typeof RoleSchema.static ? true : false

export const MeSchema = t.Object({
  id: t.String(),
  name: t.String(),
  phone: t.String(),
  roles: t.Array(RoleSchema),
})

const Phone = t.String({ minLength: 1, maxLength: 32 })
const Pin = t.String({ pattern: '^[0-9]{4}$' })
const LoginSchema = t.Object({ phone: Phone, pin: Pin })

/** Max-Age 0 clears it. Clearing needs the same attributes: browsers drop a `__Host-` cookie without Secure. */
function setSessionCookie(cookie: Cookies, token: string, maxAge = SESSION_TTL_MS / 1000) {
  cookie[SESSION_COOKIE]?.set({
    value: token,
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge,
  })
}

const tokenOf = (cookie: Cookies) => {
  const value = cookie[SESSION_COOKIE]?.value
  return typeof value === 'string' ? value : ''
}

/**
 * Resolves the session cookie to an Actor for every REST operation, and
 * re-sends the cookie when the session's expiry moved forward (sliding, IDN-2).
 */
export const sessionActorResolver =
  (identity: IdentityService): ActorResolver =>
  ({ cookie }) => {
    const token = tokenOf(cookie)
    const found = identity.authenticate(token)
    if (!found) return null
    if (found.refreshed) setSessionCookie(cookie, token)
    return found.actor
  }

export type IdentityRouteOptions = {
  /**
   * Behind Caddy every request comes from the proxy, so the client address is
   * the last `X-Forwarded-For` entry (Caddy replaces what the client sent).
   * Only enable this when the app cannot be reached except through the proxy.
   */
  trustProxy?: boolean
}

const err = ErrorBodySchema
/** An AppError as its declared response. `S` is any status the route declares; the type only picks Elysia's overload. */
const asResponse = <S extends ErrorStatus = 401>(error: unknown) => {
  if (error instanceof AppError) return status(error.status as S, error.toBody())
  throw error
}

/** Sign-in endpoints. Anonymous by nature, so they are plain routes, not operations or MCP tools. */
export const identityRoutes = (
  identity: IdentityService,
  pins: PinFlows,
  registration: Registration,
  options: IdentityRouteOptions = {},
) =>
  new Elysia({ prefix: '/auth' })
    .post(
      '/login',
      async ({ body, cookie, request, server }) => {
        const forwarded = options.trustProxy
          ? request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim()
          : undefined
        const ip = forwarded || server?.requestIP(request)?.address || 'unknown'
        try {
          const { token, account } = await identity.login({ ...body, ip })
          setSessionCookie(cookie, token)
          return account
        } catch (error) {
          return asResponse(error)
        }
      },
      {
        body: LoginSchema,
        response: { 200: MeSchema, 401: err, 422: err, 429: err },
        detail: { summary: 'Sign in with phone number and PIN; sets the session cookie.' },
      },
    )
    .post(
      '/logout',
      ({ cookie }) => {
        identity.logout(tokenOf(cookie))
        setSessionCookie(cookie, '', 0)
        return { ok: true as const }
      },
      {
        response: { 200: t.Object({ ok: t.Literal(true) }) },
        detail: { summary: 'End this session and clear the cookie.' },
      },
    )
    .get(
      '/me',
      ({ cookie }) => {
        const found = identity.authenticate(tokenOf(cookie))
        const me = found && identity.me(found.actor.accountId)
        if (!me) return status(401, { code: 'unauthorized', message: 'Sign in to continue' })
        if (found.refreshed) setSessionCookie(cookie, tokenOf(cookie))
        return me
      },
      {
        response: { 200: MeSchema, 401: err },
        detail: { summary: 'The signed-in Account, or 401.' },
      },
    )
    .post(
      '/forgot-pin/request',
      async ({ body }) => {
        try {
          return await pins.request(body.phone)
        } catch (error) {
          return asResponse<422>(error)
        }
      },
      {
        body: t.Object({ phone: Phone }),
        response: {
          200: t.Object({ expiresInSeconds: t.Number() }),
          422: err,
          429: err,
          502: err,
        },
        detail: {
          summary:
            'Forgot PIN, step 1: send a 6-digit code by WhatsApp. The same answer whether or not the number has an Account.',
        },
      },
    )
    .post(
      '/forgot-pin/verify',
      async ({ body }) => {
        try {
          return await pins.verify('reset_pin', body.phone, body.code)
        } catch (error) {
          return asResponse<422>(error)
        }
      },
      {
        body: t.Object({ phone: Phone, code: t.String({ pattern: '^[0-9]{6}$' }) }),
        response: { 200: t.Object({ grant: t.String() }), 422: err },
        detail: {
          summary:
            'Forgot PIN, step 2: check the code. Returns a grant for step 3, valid 10 minutes.',
        },
      },
    )
    .post(
      '/forgot-pin/reset',
      async ({ body, cookie }) => {
        try {
          const { token, account } = await pins.setPin('reset_pin', body.grant, body.pin)
          setSessionCookie(cookie, token)
          return account
        } catch (error) {
          return asResponse<422>(error)
        }
      },
      {
        body: t.Object({ grant: t.String({ minLength: 1, maxLength: 128 }), pin: Pin }),
        response: { 200: MeSchema, 422: err },
        detail: {
          summary:
            'Forgot PIN, step 3: set the new PIN. Ends every session of the Account and signs this browser in.',
        },
      },
    )
    .post(
      '/invite/verify',
      async ({ body }) => {
        try {
          return await pins.verify('set_pin', body.phone, body.code)
        } catch (error) {
          return asResponse<422>(error)
        }
      },
      {
        body: t.Object({ phone: Phone, code: t.String({ pattern: '^[0-9]{6}$' }) }),
        response: { 200: t.Object({ grant: t.String() }), 422: err },
        detail: {
          summary:
            'Invite, step 1: check the code from the set-PIN invite (valid 72 hours). Returns a grant, valid 10 minutes.',
        },
      },
    )
    .post(
      '/invite/set-pin',
      async ({ body, cookie }) => {
        try {
          const { token, account } = await pins.setPin('set_pin', body.grant, body.pin)
          setSessionCookie(cookie, token)
          return account
        } catch (error) {
          return asResponse<422>(error)
        }
      },
      {
        body: t.Object({ grant: t.String({ minLength: 1, maxLength: 128 }), pin: Pin }),
        response: { 200: MeSchema, 422: err },
        detail: { summary: 'Invite, step 2: choose a PIN. Signs this browser in.' },
      },
    )
    .post(
      '/register/request',
      async ({ body }) => {
        try {
          return await registration.request(body.phone)
        } catch (error) {
          return asResponse<422>(error)
        }
      },
      {
        body: t.Object({ phone: Phone }),
        response: {
          200: t.Object({ expiresInSeconds: t.Number() }),
          409: err,
          422: err,
          429: err,
          502: err,
        },
        detail: {
          summary:
            'Register, step 1: send a 6-digit code by WhatsApp. 409 phone_taken if the number already has an Account.',
        },
      },
    )
    .post(
      '/register/verify',
      async ({ body }) => {
        try {
          return await registration.verify(body.phone, body.code)
        } catch (error) {
          return asResponse<422>(error)
        }
      },
      {
        body: t.Object({ phone: Phone, code: t.String({ pattern: '^[0-9]{6}$' }) }),
        response: { 200: t.Object({ grant: t.String() }), 422: err },
        detail: { summary: 'Register, step 2: check the code. Returns a grant, valid 10 minutes.' },
      },
    )
    .post(
      '/register/complete',
      async ({ body, cookie }) => {
        try {
          const { token, account } = await registration.complete(body)
          setSessionCookie(cookie, token)
          return account
        } catch (error) {
          return asResponse<422>(error)
        }
      },
      {
        body: t.Object({
          grant: t.String({ minLength: 1, maxLength: 128 }),
          name: t.String({ minLength: 1, maxLength: 100 }),
          pin: Pin,
        }),
        response: { 200: MeSchema, 409: err, 422: err },
        detail: {
          summary:
            'Register, step 3: name and PIN create a holder Account and sign this browser in. Members are added next (POST /members).',
        },
      },
    )
