import { type Actor, ROLES, type Role } from './authz'
import { type DbHandle, openDatabase, runMigrations } from './db'
import type { ActorResolver } from './operations'

/** A fresh, fully migrated in-memory database. Close it in afterEach/afterAll. */
export function createTestDb(): DbHandle {
  const handle = openDatabase(':memory:')
  runMigrations(handle.db)
  return handle
}

/** Test-only actor resolver: the `x-test-actor` header names a role, e.g. `owner`. */
export const headerActorResolver: ActorResolver = ({ request }) => {
  const role = request.headers.get('x-test-actor')
  if (!role || !ROLES.includes(role as Role)) return null
  return { accountId: `acc-${role}`, roles: [role as Role] }
}

export const asRole = (role: Role) => ({ headers: { 'x-test-actor': role } })
export const actor = (role: Role): Actor => ({ accountId: `acc-${role}`, roles: [role] })

/** Cheap argon2id for tests (PIN hashing); production uses Bun's defaults. */
export const TEST_ARGON2 = { memoryCost: 1024, timeCost: 1 }
