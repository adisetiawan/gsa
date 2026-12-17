import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/** Append-only record of admin mutations and every MCP call (PLT-4, MCP-5). */
export const auditLog = sqliteTable(
  'audit_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    at: text('at').notNull(),
    actorAccountId: text('actor_account_id'),
    source: text('source', { enum: ['rest', 'mcp', 'system'] }).notNull(),
    /** For `mcp`: the API token used (`api_tokens.id`; no foreign key, the log outlives rows). */
    apiTokenId: integer('api_token_id'),
    action: text('action').notNull(),
    entityType: text('entity_type'),
    entityId: text('entity_id'),
    status: text('status', { enum: ['ok', 'denied', 'error'] }).notNull(),
    errorCode: text('error_code'),
    summary: text('summary', { mode: 'json' }),
  },
  (table) => [
    index('audit_log_at_idx').on(table.at),
    index('audit_log_entity_idx').on(table.entityType, table.entityId),
  ],
)
