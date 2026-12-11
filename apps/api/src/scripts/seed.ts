import { openDatabase, runMigrations } from '../platform/db'

// Dev seed data is added by later tasks (class types in T17, a demo club, etc.).
const path = process.env.DATABASE_PATH ?? './data/gsa.sqlite'
const { db, close } = openDatabase(path)
runMigrations(db)
close()
console.log(`seeded ${path} (no seed data defined yet)`)
