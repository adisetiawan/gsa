import { desc } from 'drizzle-orm'
import { auditLog } from './audit.schema'
import type { Clock } from './clock'
import type { Db } from './db'

export type AuditSource = 'rest' | 'mcp' | 'system'
export type AuditStatus = 'ok' | 'denied' | 'error'

export type AuditEntry = {
  actorAccountId: string | null
  source: AuditSource
  /** The API token behind an MCP call (ADR 0009), never the token itself. */
  apiTokenId?: number
  action: string
  entityType?: string
  entityId?: string
  status: AuditStatus
  errorCode?: string
  summary?: Record<string, unknown>
}

/** Secrets, and health data (a Member's medical notes), which the audit log has no need to keep. */
const SECRET_KEY = /pin|otp|token|secret|password|^code$|medical/i
const REDACTED = '[redacted]'

/** Deep-copies a value with secret-looking keys replaced, so PINs, OTPs, tokens and medical notes never reach the log. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact)
  // An upload: what it was, never its bytes.
  if (value instanceof Blob) return { type: value.type, bytes: value.size }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) ? REDACTED : redact(v)]),
    )
  }
  return value
}

export function createAuditLog(db: Db, clock: Clock) {
  return {
    record(entry: AuditEntry) {
      db.insert(auditLog)
        .values({
          at: clock.now().toISOString(),
          actorAccountId: entry.actorAccountId,
          source: entry.source,
          apiTokenId: entry.apiTokenId ?? null,
          action: entry.action,
          entityType: entry.entityType ?? null,
          entityId: entry.entityId ?? null,
          status: entry.status,
          errorCode: entry.errorCode ?? null,
          summary: entry.summary ? redact(entry.summary) : null,
        })
        .run()
    },
    /** Newest first. The owner-facing list operation and pagination arrive with the audit UI. */
    recent(limit = 50) {
      return db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(limit).all()
    },
  }
}

export type AuditLog = ReturnType<typeof createAuditLog>
