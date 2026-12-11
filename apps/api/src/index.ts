import { bootstrap } from './server'

const port = Number(process.env.PORT ?? 3000)
const databasePath = process.env.DATABASE_PATH ?? './data/gsa.sqlite'

const { app } = bootstrap({ databasePath })
app.listen(port)
console.log(`api listening on :${port}`)
