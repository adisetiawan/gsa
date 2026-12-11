import { describe, expect, test } from 'bun:test'
import { treaty } from '@elysiajs/eden'
import { createApp } from './app'

// Eden Treaty against the in-process app: no network, same types as the web client.
const api = treaty(createApp())

describe('GET /api/health', () => {
  test('returns ok', async () => {
    const { data, error, status } = await api.api.health.get()

    expect(error).toBeNull()
    expect(status).toBe(200)
    expect(data).toEqual({ status: 'ok' })
  })
})
