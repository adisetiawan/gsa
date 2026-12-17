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
  /** A GET: reads, changes nothing. */
  readOnly: boolean
  inputSchema: TObject
}

/** Who made an MCP call, for the audit row (ADR 0009): the token, never its value. */
export type McpCaller = { tokenId: number }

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

/** MCP-5: list tools return this many items unless asked for another `limit` (up to 200). */
export const DEFAULT_PAGE = 50
export const MAX_PAGE = 200
/** Has an `items` array but is one bounded view, not a list: a week of sessions. */
const NOT_LISTS = new Set(['sessions.week'])

/** A list tool: a GET answering `items`. MCP pages it with `cursor` and `limit` (MCP-5). */
export const isListOperation = (op: AnyOperation) =>
  op.method === 'GET' &&
  !NOT_LISTS.has(op.name) &&
  (op.response as TObject).properties?.items?.type === 'array'

/** The operation pages itself (`limit` and `offset`), so the count covers every match. */
const pagesItself = (op: AnyOperation) =>
  'limit' in op.input.properties && 'offset' in op.input.properties

/** Opaque to callers; it only carries where the next page starts. */
const encodeCursor = (offset: number) => Buffer.from(`o:${offset}`).toString('base64url')
function decodeCursor(cursor: unknown): number | null {
  if (cursor === undefined) return 0
  if (typeof cursor !== 'string') return null
  const match = /^o:(\d{1,9})$/.exec(Buffer.from(cursor, 'base64url').toString())
  return match ? Number(match[1]) : null
}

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
    caller?: McpCaller,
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
        apiTokenId: caller?.tokenId,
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

  /** The MCP tools; given an actor, only those it may call. */
  function tools(actor?: Actor): McpTool[] {
    return [...operations.values()]
      .filter((op) => onMcp(op) && (!actor || authz.can(actor, op.name)))
      .map((op) => {
        const list = isListOperation(op)
        const { limit: _limit, offset: _offset, ...own } = op.input.properties
        const properties = {
          ...(list ? own : op.input.properties),
          ...(list
            ? {
                cursor: t.Optional(t.String({ description: 'nextCursor from the previous page' })),
                limit: t.Optional(
                  t.Integer({ minimum: 1, maximum: MAX_PAGE, default: DEFAULT_PAGE }),
                ),
              }
            : {}),
          ...(op.destructive ? { confirm: t.Literal(true) } : {}),
        }
        let description = op.description
        if (list)
          description += ` Paged: up to limit items (default ${DEFAULT_PAGE}), with total and nextCursor; pass nextCursor as cursor for the next page.`
        if (op.destructive) description += ' Destructive: pass confirm: true.'
        return {
          name: toolName(op.name),
          operation: op.name,
          description,
          destructive: op.destructive,
          readOnly: op.method === 'GET',
          inputSchema: list || op.destructive ? t.Object(properties) : op.input,
        }
      })
  }

  /**
   * The MCP entry point (`/mcp`). Checks access, then `confirm` for
   * destructive tools, then the arguments; every outcome is audited with the
   * token that made the call. List tools are paged here (MCP-5).
   */
  async function callTool(
    name: string,
    actor: Actor | null,
    args: Record<string, unknown>,
    caller?: McpCaller,
  ): Promise<Outcome<unknown>> {
    const op = [...operations.values()].find((o) => toolName(o.name) === name && onMcp(o))
    if (!op) return fail(new AppError(404, 'unknown_tool', `Unknown tool: ${name}`))

    const list = isListOperation(op)
    const { confirm, ...rest } = args
    const { cursor, limit, ...own } = rest
    const offset = list ? decodeCursor(cursor) : 0
    const size = limit === undefined ? DEFAULT_PAGE : limit
    const sizeOk =
      typeof size === 'number' && Number.isInteger(size) && size >= 1 && size <= MAX_PAGE
    const native = list && pagesItself(op)
    // A bad cursor or limit is reported once, at that argument, not again as the operation's own.
    const input = !list
      ? rest
      : native
        ? { ...own, offset: offset ?? 0, limit: sizeOk ? size : DEFAULT_PAGE }
        : own

    const outcome = await execute(
      op,
      actor,
      input,
      'mcp',
      () => {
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
        if (list && offset === null) issues.push({ path: '/cursor', message: 'Not a valid cursor' })
        if (list && !sizeOk)
          issues.push({ path: '/limit', message: `An integer from 1 to ${MAX_PAGE}` })
        if (issues.length > 0) {
          return new AppError(422, 'validation_failed', 'Invalid arguments', issues)
        }
        return undefined
      },
      caller,
    )
    if (!outcome.ok || !list || offset === null) return outcome

    const value = outcome.value as { items: unknown[]; total?: number }
    const from = offset
    const count = size as number
    if (native) {
      const total = value.total ?? value.items.length
      const next = from + value.items.length
      return {
        ok: true,
        value: {
          ...value,
          nextCursor: next < total && value.items.length > 0 ? encodeCursor(next) : null,
        },
      }
    }
    const items = value.items.slice(from, from + count)
    return {
      ok: true,
      value: {
        ...value,
        items,
        total: value.items.length,
        nextCursor: from + count < value.items.length ? encodeCursor(from + count) : null,
      },
    }
  }

  return {
    route,
    tools,
    callTool,
    list: () => [...operations.values()],
  }
}

export type Operations = ReturnType<typeof createOperations>
