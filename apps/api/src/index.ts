import { bootstrap } from './server'

const port = Number(process.env.PORT ?? 3000)
const databasePath = process.env.DATABASE_PATH ?? './data/gsa.sqlite'

const { app, jobs, outbox } = bootstrap({ databasePath, publicDir: process.env.PUBLIC_DIR })
app.listen(port)
jobs.start()
outbox?.start()
console.log(`api listening on :${port}`)
