import { bootstrap } from './server'

const port = Number(process.env.PORT ?? 3000)
const databasePath = process.env.DATABASE_PATH ?? './data/gsa.sqlite'

const wahaUrl = process.env.WAHA_URL
const wahaKey = process.env.WAHA_API_KEY
if (wahaUrl && !wahaKey) throw new Error('WAHA_API_KEY is required when WAHA_URL is set')

const { app, jobs, outbox } = bootstrap({
  databasePath,
  publicDir: process.env.PUBLIC_DIR,
  trustProxy: process.env.TRUST_PROXY === 'true',
  appUrl: process.env.APP_URL,
  uploadsDir: process.env.UPLOADS_DIR,
  fakeSender: process.env.FAKE_SENDER === '1',
  waha:
    wahaUrl && wahaKey
      ? { url: wahaUrl, apiKey: wahaKey, session: process.env.WAHA_SESSION || undefined }
      : undefined,
})
app.listen(port)
jobs.start()
outbox?.start()
console.log(`api listening on :${port}`)
