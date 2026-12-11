import { type DbHandle, openDatabase, runMigrations } from './db'

/** A fresh, fully migrated in-memory database. Close it in afterEach/afterAll. */
export function createTestDb(): DbHandle {
  const handle = openDatabase(':memory:')
  runMigrations(handle.db)
  return handle
}
