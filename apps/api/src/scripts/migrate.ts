import { openDatabase, runMigrations } from '../platform/db'

const path = process.env.DATABASE_PATH ?? './data/gsa.sqlite'
const { db, close } = openDatabase(path)
runMigrations(db)
close()
console.log(`migrations applied to ${path}`)
