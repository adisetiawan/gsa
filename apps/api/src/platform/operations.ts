import type { Static, TObject, TSchema } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { type Context, status, t } from 'elysia'
import type { AuditLog, AuditSource } from './audit'
import { type Actor, type Authz, anyRole, isAdmin, type Role } from './authz'
import { AppError, type ErrorBody, ErrorBodySchema } from './errors'

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
type MaybePromise<T> = T | Promise<T>

/** What a handler may say about the entity it changed; it lands in the audit row. */
export type AuditDetail = {
  entityType?: string
  entityId?: string
  before?: unknown
  after?: unknown
}

export type OperationContext<I> = {
  actor: Actor
  input: I
  source: AuditSource
  /** Describe the change for the audit log (PLT-4 before/after summary). */
  audit: (detail: AuditDetail) => void
}

export type OperationDef<
  M extends HttpMethod = HttpMethod,
  P extends string = string,
  I extends TObject = TObject,
  R extends TSchema = TSchema,
> = {
  /** `module.verb`, e.g. `settings.update`. Also the authorization action. */
  name: string
  /** Shown to AI assistants as the MCP tool description. */
  description: string
  method: M
  /** Relative to the `/api` prefix, e.g. `/admin/settings`. */
  path: P
  roles: readonly Role[]
  /** Over MCP, requires `confirm: true` (MCP-4). */
  destructive: boolean
  /**
   * `false` keeps an admin operation off MCP: a file upload or an image
   * response means nothing to an AI assistant. Default true.
   */
  mcp?: boolean
  /** Query for GET, JSON body otherwise. */
  input: I
  response: R
  handler: (ctx: OperationContext<Static<I>>) => MaybePromise<Static<R>>
}

// biome-ignore lint/suspicious/noExplicitAny: heterogeneous registry of operations
export type AnyOperation = OperationDef<HttpMethod, string, any, any>

/** Identity function that pins down literal types (method, path) for the typed route. */
export const defineOperation = <
  const M extends HttpMethod,
  const P extends string,
  I extends TObject,
  R extends TSchema,
>(
  def: OperationDef<M, P, I, R>,
) => def

type ErrorSchema = typeof ErrorBodySchema
type Responses<R extends TSchema> = {
  200: R
  400: ErrorSchema
  401: ErrorSchema
  403: ErrorSchema
  404: ErrorSchema
  409: ErrorSchema
  422: ErrorSchema
  /** Rate limited. */
  429: ErrorSchema
  /** An upstream service (the WhatsApp gateway) failed or is unreachable. */
  502: ErrorSchema
}
type RouteHook<M extends HttpMethod, I extends TObject, R extends TSchema> = M extends 'GET'
  ? { query: I; response: Responses<R>; detail: { summary: string } }
  : { body: I; response: Responses<R>; detail: { summary: string } }

/** Elysia's cookie jar for the request: read a cookie's `.value`, or `.set()` / `.remove()` it. */
export type Cookies = Context['cookie']

type RouteContext = { body: unknown; query: unknown; request: Request; cookie: Cookies }

export type Outcome<T> = { ok: true; value: T } | { ok: false; status: number; body: ErrorBody }

export type McpTool = {
  name: string
  operation: string
  description: string
  destructive: boolean
  inputSchema: TObject
}

/**
 * Who is calling a REST operation. The identity module's resolver reads the
 * session cookie and may re-send it to extend the session (IDN-2).
 */
export type ActorResolver = (ctx: {
  request: Request
  cookie: Cookies
}) => MaybePromise<Actor | null>

export type OperationsDeps = {
  authz: Authz
  audit: AuditLog
  resolveActor: ActorResolver
}

/** MCP tool names allow `[a-zA-Z0-9_-]`; operation names use dots. */
export const toolName = (operation: string) => operation.replaceAll('.', '_')

/** Admin operations are MCP tools unless they opt out. */
const onMcp = (op: AnyOperation) => isAdmin(op.roles) && op.mcp !== false

const fail = (error: AppError): Outcome<never> => ({
  ok: false,
  status: error.status,
  body: error.toBody(),
})

/**
 * One registry behind both transports (MCP-3). `route(op)` registers the
 * operation and returns the `[handler, hook]` pair a module mounts with a
 * statically chained `.get(op.path, ...ops.route(op))`, so the App type keeps
 * every route for Eden. Admin operations become MCP tools at the same moment,
 * so the two can never drift.
 */
export function createOperations({ authz, audit, resolveActor }: OperationsDeps) {
  const operations = new Map<string, AnyOperation>()

  function register(op: AnyOperation) {
    if (operations.has(op.name)) throw new Error(`Operation already registered: ${op.name}`)
    if (op.roles.length === 0) throw new Error(`Operation ${op.name} must allow at least one role`)
    operations.set(op.name, op)
    authz.define(op.name, anyRole(op.roles))
  }

  async function execute<I extends TObject, R extends TSchema>(
    op: OperationDef<HttpMethod, string, I, R>,
    actor: Actor | null,
    input: Static<I>,
    source: AuditSource,
    guard?: () => AppError | undefined,
  ): Promise<Outcome<Static<R>>> {
    if (!actor) return fail(new AppError(401, 'unauthorized', 'Sign in to continue'))

    // GETs over REST are not audited; every mutation and every MCP call is.
    const audited = source === 'mcp' || op.method !== 'GET'
    const detail: AuditDetail = {}
    const write = (statusValue: 'ok' | 'denied' | 'error', errorCode?: string) => {
      if (!audited) return
      audit.record({
        actorAccountId: actor.accountId,
        source,
        action: op.name,
        entityType: detail.entityType,
        entityId: detail.entityId,
        status: statusValue,
        errorCode,
        summary: {
          input,
          ...(detail.before !== undefined ? { before: detail.before } : {}),
          ...(detail.after !== undefined ? { after: detail.after } : {}),
        },
      })
    }

    if (!authz.can(actor, op.name)) {
      write('denied', 'forbidden')
      return fail(new AppError(403, 'forbidden', 'You do not have access to this action'))
    }

    const rejected = guard?.()
    if (rejected) {
      write('error', rejected.code)
      return fail(rejected)
    }

    try {
      const value = await op.handler({
        actor,
        input,
        source,
        audit: (d) => Object.assign(detail, d),
      })
      write('ok')
      return { ok: true, value }
    } catch (error) {
      if (error instanceof AppError) {
        write('error', error.code)
        return fail(error)
      }
      write('error', 'internal')
      throw error
    }
  }

  function route<M extends HttpMethod, P extends string, I extends TObject, R extends TSchema>(
    op: OperationDef<M, P, I, R>,
  ) {
    register(op)
    const handler = async ({ body, query, request, cookie }: RouteContext) => {
      const input = (op.method === 'GET' ? query : body) as Static<I>
      const outcome = await execute(op, await resolveActor({ request, cookie }), input, 'rest')
      if (outcome.ok) return outcome.value
      return status(outcome.status as 400, outcome.body)
    }
    const error = ErrorBodySchema
    const hook = {
      [op.method === 'GET' ? 'query' : 'body']: op.input,
      response: {
        200: op.response,
        400: error,
        401: error,
        403: error,
        404: error,
        409: error,
        422: error,
        429: error,
        502: error,
      },
      detail: { summary: op.description },
    } as unknown as RouteHook<M, I, R>
    return [handler, hook] as const
  }

  function tools(): McpTool[] {
    return [...operations.values()].filter(onMcp).map((op) => ({
      name: toolName(op.name),
      operation: op.name,
      description: op.destructive
        ? `${op.description} Destructive: pass confirm: true.`
        : op.description,
      destructive: op.destructive,
      inputSchema: op.destructive
        ? t.Object({ ...op.input.properties, confirm: t.Literal(true) })
        : op.input,
    }))
  }

  /**
   * MCP entry point (transport arrives in T35). Checks access, then `confirm`
   * for destructive tools, then validates arguments; every outcome is audited.
   */
  async function callTool(
    name: string,
    actor: Actor | null,
    args: Record<string, unknown>,
  ): Promise<Outcome<unknown>> {
    const op = [...operations.values()].find((o) => toolName(o.name) === name && onMcp(o))
    if (!op) return fail(new AppError(404, 'unknown_tool', `Unknown tool: ${name}`))

    const { confirm, ...input } = args
    return execute(op, actor, input, 'mcp', () => {
      if (op.destructive && confirm !== true) {
        return new AppError(
          400,
          'confirm_required',
          `${op.name} is destructive; call it again with confirm: true`,
        )
      }
      const issues = [...Value.Errors(op.input, input)].map((e) => ({
        path: e.path || '/',
        message: e.message,
      }))
      if (issues.length > 0) {
        return new AppError(422, 'validation_failed', 'Invalid arguments', issues)
      }
      return undefined
    })
  }

  return {
    route,
    tools,
    callTool,
    list: () => [...operations.values()],
  }
}

export type Operations = ReturnType<typeof createOperations>
