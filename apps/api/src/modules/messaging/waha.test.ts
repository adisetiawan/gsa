import { describe, expect, test } from 'bun:test'
import { GatewayError } from './gateway'
import { SendError } from './sender'
import { createWahaClient } from './waha'

type Call = { method: string; url: string; headers: Headers; body: unknown }
type Reply = Response | Error

/**
 * Fake WAHA: routes `METHOD /path` (query ignored) to canned replies. Bodies are
 * shaped like the real 2026.11.1 responses, captured from the image.
 */
function fakeWaha(routes: Record<string, Reply | Reply[]>) {
  const calls: Call[] = []
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    calls.push({
      method,
      url: url.pathname + url.search,
      headers: new Headers(init?.headers),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    })
    const route = routes[`${method} ${url.pathname}`]
    const reply = Array.isArray(route) ? route.shift() : route
    if (!reply) return Response.json({ statusCode: 404, message: 'Cannot GET' }, { status: 404 })
    if (reply instanceof Error) throw reply
    return reply
  }) as typeof fetch
  const client = createWahaClient({
    url: 'http://waha.test/',
    apiKey: 'k3y',
    fetch: fetcher,
  })
  return { client, calls }
}

const json = (body: unknown, status = 200) => Response.json(body, { status })
const notReady = (expected: string) =>
  json(
    { error: 'Session status is not as expected.', status: 'STOPPED', expected: [expected] },
    422,
  )
const exists = (chatId = '6281234567890@c.us') =>
  json({ numberExists: true, chatId, pn: '6281234567890@c.us' })

const errorOf = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (error) {
    return error
  }
  throw new Error('expected a rejection')
}

describe('sendText', () => {
  test('checks the number, then sends to the chat id WAHA returned', async () => {
    const { client, calls } = fakeWaha({
      'GET /api/contacts/check-exists': exists('111111111111111@lid'),
      'POST /api/sendText': json({ id: 'true_111111111111111@lid_ABC', fromMe: true }, 201),
    })

    const result = await client.sendText('+6281234567890', 'Halo')

    expect(result).toEqual({ id: 'true_111111111111111@lid_ABC' })
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET /api/contacts/check-exists?phone=6281234567890&session=default',
      'POST /api/sendText',
    ])
    expect(calls[1]?.body).toEqual({
      session: 'default',
      chatId: '111111111111111@lid',
      text: 'Halo',
      linkPreview: false,
    })
    for (const c of calls) expect(c.headers.get('x-api-key')).toBe('k3y')
  })

  test('a number not on WhatsApp fails permanently without sending', async () => {
    const { client, calls } = fakeWaha({
      'GET /api/contacts/check-exists': json({ numberExists: false }),
    })

    const error = await errorOf(client.sendText('+6281234567890', 'Halo'))

    expect(error).toBeInstanceOf(SendError)
    expect(error).toMatchObject({ permanent: true, message: 'Number is not on WhatsApp' })
    expect(calls).toHaveLength(1)
  })

  test('a session that is not connected is a retryable failure', async () => {
    const { client } = fakeWaha({ 'GET /api/contacts/check-exists': notReady('WORKING') })
    const error = await errorOf(client.sendText('+6281234567890', 'Halo'))
    expect(error).toMatchObject({ permanent: false, message: 'WhatsApp session is not connected' })
  })

  test('the session dropping between check and send is retryable too', async () => {
    const { client } = fakeWaha({
      'GET /api/contacts/check-exists': exists(),
      'POST /api/sendText': notReady('WORKING'),
    })
    const error = await errorOf(client.sendText('+6281234567890', 'Halo'))
    expect(error).toMatchObject({ permanent: false })
  })

  test('network errors, timeouts, 5xx and a rejected API key are retryable', async () => {
    for (const reply of [
      new TypeError('fetch failed'),
      new DOMException('timed out', 'TimeoutError'),
      json({ message: 'boom' }, 500),
      json({ message: 'Unauthorized' }, 401),
    ]) {
      const { client } = fakeWaha({ 'GET /api/contacts/check-exists': reply })
      const error = await errorOf(client.sendText('+6281234567890', 'Halo'))
      expect(error).toBeInstanceOf(SendError)
      expect(error).toMatchObject({ permanent: false })
    }
  })

  test('any other 4xx on send will be refused again, so it is permanent', async () => {
    const { client } = fakeWaha({
      'GET /api/contacts/check-exists': exists(),
      'POST /api/sendText': json({ message: ['text must be a string'] }, 400),
    })
    const error = await errorOf(client.sendText('+6281234567890', 'Halo'))
    expect(error).toMatchObject({ permanent: true })
  })

  test('a response without a string id still counts as sent', async () => {
    const { client } = fakeWaha({
      'GET /api/contacts/check-exists': exists(),
      'POST /api/sendText': json({ id: { _serialized: 'x' } }, 201),
    })
    expect(await client.sendText('+6281234567890', 'Halo')).toEqual({})
  })
})

describe('session', () => {
  test('maps WAHA statuses and reads the paired account', async () => {
    const { client, calls } = fakeWaha({
      'GET /api/sessions/default': [
        json({ name: 'default', status: 'SCAN_QR_CODE', me: null }),
        json({
          name: 'default',
          status: 'WORKING',
          me: { id: '6281111111111@c.us', pushName: 'Garuda Gym' },
        }),
        json({
          name: 'default',
          status: 'WORKING',
          me: { id: '1234@lid', jid: '6282222222222:7@s.whatsapp.net', pushName: 'G' },
        }),
        json({ name: 'default', status: 'WORKING', me: { id: '1234@lid', pushName: 'G' } }),
        json({ name: 'default', status: 'PASSKEY_REQUIRED', me: null }),
        json({ name: 'default', status: 'FAILED', me: null }),
      ],
    })

    const states = []
    for (let i = 0; i < 6; i++) states.push(await client.status())

    expect(states).toEqual([
      { state: 'scan_qr', account: null },
      { state: 'working', account: { phone: '+6281111111111', name: 'Garuda Gym' } },
      { state: 'working', account: { phone: '+6282222222222', name: 'G' } },
      { state: 'working', account: { phone: null, name: 'G' } },
      { state: 'starting', account: null },
      { state: 'failed', account: null },
    ])
    expect(calls[0]?.url).toBe('/api/sessions/default')
  })

  test('a session that was never created is stopped', async () => {
    const { client } = fakeWaha({
      'GET /api/sessions/default': json({ message: 'Session not found' }, 404),
    })
    expect(await client.status()).toEqual({ state: 'stopped', account: null })
  })

  test('an unreachable gateway is a GatewayError', async () => {
    const { client } = fakeWaha({ 'GET /api/sessions/default': new TypeError('fetch failed') })
    const error = await errorOf(client.status())
    expect(error).toBeInstanceOf(GatewayError)
    expect(error).toMatchObject({ kind: 'unreachable' })
  })

  test('qr returns the PNG, and fails with not_pairing outside SCAN_QR_CODE', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2])
    const { client, calls } = fakeWaha({
      'GET /api/default/auth/qr': [
        new Response(png, { headers: { 'Content-Type': 'image/png' } }),
        notReady('SCAN_QR_CODE'),
      ],
    })

    expect(await client.qr()).toEqual(png)
    expect(calls[0]?.url).toBe('/api/default/auth/qr?format=image')
    expect(calls[0]?.headers.get('accept')).toBe('image/png')
    expect(await errorOf(client.qr())).toMatchObject({ kind: 'not_pairing' })
  })

  test('start creates the session when WAHA does not have it yet', async () => {
    const { client, calls } = fakeWaha({
      'POST /api/sessions/default/start': json({ message: 'Session not found' }, 404),
      'POST /api/sessions': json({ name: 'default', status: 'STARTING' }, 201),
    })

    await client.start()

    expect(calls.map((c) => [c.url, c.body])).toEqual([
      ['/api/sessions/default/start', undefined],
      ['/api/sessions', { name: 'default', start: true }],
    ])
  })

  test('start on an existing session just starts it', async () => {
    const { client, calls } = fakeWaha({
      'POST /api/sessions/default/start': json({ name: 'default', status: 'STARTING' }, 201),
    })
    await client.start()
    expect(calls).toHaveLength(1)
  })

  test('logout posts to the session, and a missing session is fine', async () => {
    const { client, calls } = fakeWaha({
      'POST /api/sessions/default/logout': [
        json({ name: 'default', status: 'STARTING' }, 201),
        json({ message: 'Session not found' }, 404),
      ],
    })
    await client.logout()
    await client.logout()
    expect(calls.map((c) => c.url)).toEqual([
      '/api/sessions/default/logout',
      '/api/sessions/default/logout',
    ])
  })

  test('uses the configured session name', async () => {
    const calls: string[] = []
    const client = createWahaClient({
      url: 'http://waha.test',
      apiKey: 'k',
      session: 'club',
      fetch: (async (input: string | URL | Request) => {
        calls.push(String(input))
        return Response.json({ name: 'club', status: 'STOPPED' })
      }) as typeof fetch,
    })
    await client.status()
    expect(calls).toEqual(['http://waha.test/api/sessions/club'])
  })
})
