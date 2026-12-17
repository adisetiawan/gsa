import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bootstrap } from '../../server'
import { e2eRoutes } from './e2e'
import { FakeSender } from './sender'

let path: string
beforeEach(() => {
  path = join(tmpdir(), `gsa-e2e-${Bun.randomUUIDv7()}.sqlite`)
})
afterEach(() => {
  if (existsSync(path)) unlinkSync(path)
})

describe('E2E fake-sender mode (T36)', () => {
  test('the route reads back what the fake sender recorded', async () => {
    const sender = new FakeSender()
    await sender.sendText('+6281200000001', 'Kode verifikasi Klub: 123456\nBerlaku 5 menit.')
    const res = await e2eRoutes(sender).handle(
      new Request('http://club.test/e2e/messages?phone=%2B6281200000001'),
    )
    expect(await res.json()).toEqual({
      messages: [
        { phone: '+6281200000001', text: 'Kode verifikasi Klub: 123456\nBerlaku 5 menit.' },
      ],
    })
  })

  test('bootstrap mounts /e2e/messages when fakeSender is on', async () => {
    const { app } = bootstrap({ databasePath: path, fakeSender: true })
    const res = await app.handle(new Request('http://club.test/e2e/messages'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ messages: [] })
  })
})
