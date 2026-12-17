import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { Elysia } from 'elysia'
import type { ApiTokens } from '../modules/identity/api-tokens'
import type { Operations } from '../platform/operations'

export const MCP_PATH = '/mcp'

/** A JSON-RPC error outside any request: the caller is not signed in, or used the wrong method. */
const rejection = (status: number, message: string, headers: Record<string, string> = {}) =>
  Response.json({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }, { status, headers })

/**
 * MCP-1: MCP over Streamable HTTP, stateless and answering in plain JSON. Only
 * `Authorization: Bearer <api token>` signs a caller in, never the session
 * cookie, so a page in an admin's browser cannot call tools for them. Each
 * request gets its own server over the shared operation registry (MCP-3);
 * tool failures come back as `isError` results with the API's error body.
 */
export function createMcpHandler({
  operations,
  tokens,
}: {
  operations: Operations
  tokens: ApiTokens
}) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'POST')
      return rejection(405, 'Method not allowed: send JSON-RPC with POST', { allow: 'POST' })
    const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]
    const caller = bearer ? tokens.authenticate(bearer) : null
    if (!caller)
      return rejection(401, 'Unauthorized: send Authorization: Bearer <api token>', {
        'www-authenticate': 'Bearer',
      })

    const server = new Server(
      // The tools change with the app; there is no separate API version to report.
      { name: 'gymnastics-club', version: '1.0.0' },
      { capabilities: { tools: {} } },
    )
    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: operations.tools(caller.actor).map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema as { type: 'object' },
        annotations: { readOnlyHint: tool.readOnly, destructiveHint: tool.destructive },
      })),
    }))
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      const outcome = await operations.callTool(params.name, caller.actor, params.arguments ?? {}, {
        tokenId: caller.tokenId,
      })
      return outcome.ok
        ? { content: [{ type: 'text' as const, text: JSON.stringify(outcome.value) }] }
        : {
            isError: true,
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify({ status: outcome.status, ...outcome.body }),
              },
            ],
          }
    })

    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    })
    await server.connect(transport)
    try {
      return await transport.handleRequest(request)
    } finally {
      await server.close()
    }
  }
}

/** Mounted at the root, next to `/api`, ahead of the SPA's catch-all. */
export const mcpRoutes = (handler: (request: Request) => Promise<Response>) =>
  new Elysia().all(MCP_PATH, ({ request }) => handler(request), { parse: 'none' })
