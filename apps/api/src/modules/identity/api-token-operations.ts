import { Elysia, t } from 'elysia'
import { defineOperation, type Operations } from '../../platform/operations'
import { type ApiTokens, MAX_TOKEN_DAYS } from './api-tokens'

const ADMINS = ['owner', 'staff'] as const

const TokenSchema = t.Object({
  id: t.Number(),
  name: t.String(),
  prefix: t.String(),
  createdAt: t.String(),
  lastUsedAt: t.Union([t.String(), t.Null()]),
  expiresAt: t.Union([t.String(), t.Null()]),
  expired: t.Boolean(),
})

/**
 * MCP-2: each admin manages their own API tokens. Not MCP tools (`mcp: false`):
 * a token must not be able to mint or revoke tokens.
 */
export const apiTokenOperations = (tokens: ApiTokens) => ({
  list: defineOperation({
    name: 'apiTokens.list',
    description: 'Your own API tokens, newest first, without the token itself.',
    method: 'GET',
    path: '/admin/api-tokens',
    roles: ADMINS,
    destructive: false,
    mcp: false,
    input: t.Object({}),
    response: t.Object({ items: t.Array(TokenSchema) }),
    handler: ({ actor }) => ({ items: tokens.list(actor.accountId) }),
  }),

  create: defineOperation({
    name: 'apiTokens.create',
    description: 'Create an API token for an AI assistant. The token is returned once.',
    method: 'POST',
    path: '/admin/api-tokens',
    roles: ADMINS,
    destructive: false,
    mcp: false,
    input: t.Object({
      name: t.String({ minLength: 1, maxLength: 60 }),
      expiresInDays: t.Optional(t.Integer({ minimum: 1, maximum: MAX_TOKEN_DAYS })),
    }),
    response: t.Object({ token: t.String(), item: TokenSchema }),
    handler: ({ actor, input, audit }) => {
      const created = tokens.create(actor.accountId, input)
      // Never the token itself.
      audit({ entityType: 'api_token', entityId: String(created.item.id), after: created.item })
      return created
    },
  }),

  revoke: defineOperation({
    name: 'apiTokens.revoke',
    description: 'Revoke one of your API tokens; it stops working at once.',
    method: 'POST',
    path: '/admin/api-tokens/revoke',
    roles: ADMINS,
    destructive: true,
    mcp: false,
    input: t.Object({ id: t.Integer({ minimum: 1 }) }),
    response: TokenSchema,
    handler: ({ actor, input, audit }) => {
      const revoked = tokens.revoke(actor.accountId, input.id)
      audit({ entityType: 'api_token', entityId: String(revoked.id), before: revoked })
      return revoked
    },
  }),
})

export const apiTokenRoutes = (tokens: ApiTokens, ops: Operations) => {
  const op = apiTokenOperations(tokens)
  return new Elysia()
    .get(op.list.path, ...ops.route(op.list))
    .post(op.create.path, ...ops.route(op.create))
    .post(op.revoke.path, ...ops.route(op.revoke))
}
