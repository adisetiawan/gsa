import { bootstrap } from './server'

const port = Number(process.env.PORT ?? 3000)
const databasePath = process.env.DATABASE_PATH ?? './data/gsa.sqlite'

const { app, jobs } = bootstrap({ databasePath })
app.listen(port)
jobs.start()
console.log(`api listening on :${port}`)
