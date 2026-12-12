import type { Role } from '@gsa/shared'
import { Elysia, status, t } from 'elysia'
import { AppError, ErrorBodySchema } from '../../platform/errors'
import type { ActorResolver, Cookies } from '../../platform/operations'
import { type IdentityService, SESSION_TTL_MS } from './service'

/** `__Host-`: the browser only accepts it Secure, on Path=/ and without a Domain. */
export const SESSION_COOKIE = '__Host-gsa_session'

export const MeSchema = t.Object({
  id: t.String(),
  name: t.String(),
  phone: t.String(),
  roles: t.Array(
    t.Union([t.Literal('owner'), t.Literal('staff'), t.Literal('coach'), t.Literal('holder')]),
  ),
})

// The schema lists every role; this fails to compile if one is added without it.
true satisfies Role extends (typeof MeSchema.static)['roles'][number] ? true : false

const LoginSchema = t.Object({
  phone: t.String({ minLength: 1, maxLength: 32 }),
  pin: t.String({ pattern: '^[0-9]{4}$' }),
})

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
const asResponse = (error: unknown) => {
  if (error instanceof AppError) return status(error.status as 401, error.toBody())
  throw error
}

/** Sign-in endpoints. Anonymous by nature, so they are plain routes, not operations or MCP tools. */
export const identityRoutes = (identity: IdentityService, options: IdentityRouteOptions = {}) =>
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
