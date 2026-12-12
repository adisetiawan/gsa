import type { PublicSettings, Settings } from '@gsa/shared'
import { describe, expect, expectTypeOf, test } from 'vitest'
import { createApiClient } from './client'

describe('api client (Eden Treaty)', () => {
  test('response data is typed from the server App', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = []
    const body = {
      status: 'ok',
      db: 'ok',
      migration: { applied: '0002_job_runs', pending: 0 },
      gateway: 'not_configured',
    }
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init })
      return Response.json(body)
    }) as typeof fetch

    const client = createApiClient('http://api.test', { fetcher })
    const { data, error } = await client.api.health.get()

    expectTypeOf<NonNullable<typeof data>['status']>().toEqualTypeOf<'ok' | 'degraded' | 'down'>()
    expectTypeOf<NonNullable<typeof data>['migration']['pending']>().toEqualTypeOf<number>()
    expect(error).toBeNull()
    expect(data).toEqual(body)
    expect(calls[0]?.url).toBe('http://api.test/api/health')
    expect(calls[0]?.init?.credentials).toBe('include')
  })

  test('public settings are typed from the shared schema', async () => {
    const fetcher = (async () =>
      Response.json({
        clubName: 'Garuda Gym',
        logo: null,
        primaryColor: '#4f46e5',
        timezone: 'Asia/Jakarta',
        currency: 'IDR',
        locale: 'id-ID',
      })) as unknown as typeof fetch
    const { data } = await createApiClient('http://api.test', { fetcher }).api.settings.public.get()

    expectTypeOf(data).toEqualTypeOf<PublicSettings | null>()
    expect(data?.currency).toBe('IDR')
  })

  test('operation routes carry input, data and error types to the client', async () => {
    const fetcher = (async () =>
      Response.json(
        { code: 'forbidden', message: 'No' },
        { status: 403 },
      )) as unknown as typeof fetch
    const client = createApiClient('http://api.test', { fetcher })

    const { data, error } = await client.api.admin.settings.patch({ billingDay: 5 })

    expectTypeOf(data).toEqualTypeOf<Settings | null>()
    expectTypeOf<NonNullable<typeof error>['status']>().toEqualTypeOf<
      400 | 401 | 403 | 404 | 409 | 422 | 429 | 502
    >()
    expect(data).toBeNull()
    expect(error?.status).toBe(403)
    if (error?.status === 403) expect(error.value.code).toBe('forbidden')

    // @ts-expect-error -- billingDay is a number in the shared settings schema
    void client.api.admin.settings.patch({ billingDay: 'soon' })
  })

  test('date strings stay strings, as the types say', async () => {
    const member = { id: 'm1', dateOfBirth: '2018-02-01', createdAt: '2026-03-04T05:06:07.000Z' }
    const fetcher = (async () =>
      Response.json({ ...member, others: [] })) as unknown as typeof fetch
    const { data } = await createApiClient('http://api.test', {
      fetcher,
    }).api.admin.members.one.get({
      query: { id: 'm1' },
    })

    expectTypeOf<NonNullable<typeof data>['dateOfBirth']>().toEqualTypeOf<string>()
    expect(data?.dateOfBirth).toBe('2018-02-01')
    expect(data?.createdAt).toBe('2026-03-04T05:06:07.000Z')
  })

  test('unknown routes do not compile', () => {
    const client = createApiClient('http://api.test')
    // @ts-expect-error -- route does not exist on the server
    expect(client.api.nope).toBeDefined()
  })
})
