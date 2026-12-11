import { describe, expect, expectTypeOf, test } from 'vitest'
import { createApiClient } from './client'

describe('api client (Eden Treaty)', () => {
  test('response data is typed from the server App', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = []
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init })
      return Response.json({ status: 'ok' })
    }) as typeof fetch

    const client = createApiClient('http://api.test', { fetcher })
    const { data, error } = await client.api.health.get()

    expectTypeOf(data).toEqualTypeOf<{ status: 'ok' } | null>()
    expect(error).toBeNull()
    expect(data).toEqual({ status: 'ok' })
    expect(calls[0]?.url).toBe('http://api.test/api/health')
    expect(calls[0]?.init?.credentials).toBe('include')
  })

  test('unknown routes do not compile', () => {
    const client = createApiClient('http://api.test')
    // @ts-expect-error -- route does not exist on the server
    expect(client.api.nope).toBeDefined()
  })
})
