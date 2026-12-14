/**
 * Aggregates every module's Drizzle tables. drizzle-kit reads this file to
 * generate migrations, and the typed `Db` is built from it. Each module adds
 * its own `schema.ts` and re-exports it here.
 */

export * from '../modules/billing/schema'
export * from '../modules/catalog/schema'
export * from '../modules/coach-pay/schema'
export * from '../modules/identity/schema'
export * from '../modules/members/schema'
export * from '../modules/memberships/schema'
export * from '../modules/messaging/schema'
export * from '../modules/progress/schema'
export * from '../modules/scheduling/schema'
export * from '../platform/audit.schema'
export * from '../platform/jobs.schema'
export * from '../platform/settings.schema'
