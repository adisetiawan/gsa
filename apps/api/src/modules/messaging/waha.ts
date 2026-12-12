import { GatewayError, type GatewayInfo, type GatewayState, type WhatsAppGateway } from './gateway'
import { SendError, type WhatsAppSender } from './sender'

export type WahaConfig = {
  /** e.g. `http://wa-gateway:3000` inside compose. */
  url: string
  apiKey: string
  /** WAHA Core runs a single session, `default`. */
  session?: string
  fetch?: typeof fetch
  /** Per request. Sending can be slow while WhatsApp Web loads. */
  timeoutMs?: number
}

type WahaSession = {
  status: string
  me?: { id?: string; jid?: string; pushName?: string } | null
}

const STATES: Record<string, GatewayState> = {
  WORKING: 'working',
  SCAN_QR_CODE: 'scan_qr',
  STARTING: 'starting',
  STOPPED: 'stopped',
  FAILED: 'failed',
}

/** WAHA ids look like `628123…@c.us` or `628123…:12@s.whatsapp.net`; `…@lid` ids hide the number. */
function phoneOf(me: NonNullable<WahaSession['me']>): string | null {
  for (const id of [me.id, me.jid]) {
    const match = id?.match(/^(\d+)(?::\d+)?@(c\.us|s\.whatsapp\.net)$/)
    if (match) return `+${match[1]}`
  }
  return null
}

/**
 * HTTP adapter for WAHA (ADR 0008), checked against the API of the image in
 * deploy/compose.yml (2026.11.1). The only code that talks to the gateway.
 *
 * Sending first asks WAHA whether the number is on WhatsApp: a number that is
 * not fails permanently instead of being retried, and the chat id WAHA returns
 * (possibly a `@lid`) is the one messages go to.
 */
export function createWahaClient(config: WahaConfig): WhatsAppSender & WhatsAppGateway {
  const base = config.url.replace(/\/+$/, '')
  const session = config.session ?? 'default'
  const doFetch = config.fetch ?? fetch
  const timeoutMs = config.timeoutMs ?? 15_000

  /** Network failures, 5xx and a rejected API key all mean the gateway is unusable. */
  async function call(
    method: 'GET' | 'POST',
    path: string,
    init: { body?: unknown; accept?: string } = {},
  ) {
    let res: Response
    try {
      res = await doFetch(`${base}${path}`, {
        method,
        headers: {
          'X-Api-Key': config.apiKey,
          Accept: init.accept ?? 'application/json',
          ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new GatewayError('unreachable', `WhatsApp gateway unreachable: ${reason}`)
    }
    if (res.status >= 500 || res.status === 401 || res.status === 403) {
      const what = res.status >= 500 ? 'failed' : 'rejected the API key'
      throw new GatewayError('unreachable', `WhatsApp gateway ${what} (HTTP ${res.status})`)
    }
    return res
  }

  const unexpected = (res: Response, what: string) =>
    new GatewayError('unreachable', `WhatsApp gateway: unexpected HTTP ${res.status} on ${what}`)

  /** 422 from WAHA: the session is not in the state the call needs (e.g. not `WORKING`). */
  const NOT_READY = 422

  async function sendText(phone: string, text: string): Promise<{ id?: string }> {
    const digits = phone.replace(/^\+/, '')
    try {
      const check = await call(
        'GET',
        `/api/contacts/check-exists?phone=${encodeURIComponent(digits)}&session=${encodeURIComponent(session)}`,
      )
      if (check.status === NOT_READY) throw new SendError('WhatsApp session is not connected')
      // 5xx is already a GatewayError; a 4xx here will be refused again.
      if (!check.ok) throw new SendError(`Number check refused (HTTP ${check.status})`, true)
      const exists = (await check.json()) as { numberExists: boolean; chatId?: string }
      if (!exists.numberExists) throw new SendError('Number is not on WhatsApp', true)

      const res = await call('POST', '/api/sendText', {
        // No link preview: WAHA would fetch every link, set-PIN links included.
        body: { session, chatId: exists.chatId ?? `${digits}@c.us`, text, linkPreview: false },
      })
      if (res.status === NOT_READY) throw new SendError('WhatsApp session is not connected')
      // Any other 4xx is a request WAHA will refuse again.
      if (res.status >= 400)
        throw new SendError(`Gateway refused the message (HTTP ${res.status})`, true)
      const sent = (await res.json().catch(() => ({}))) as { id?: unknown }
      return typeof sent.id === 'string' ? { id: sent.id } : {}
    } catch (error) {
      if (error instanceof GatewayError) throw new SendError(error.message)
      throw error
    }
  }

  async function status(): Promise<GatewayInfo> {
    const res = await call('GET', `/api/sessions/${encodeURIComponent(session)}`)
    // Never created: the first start() creates it.
    if (res.status === 404) return { state: 'stopped', account: null }
    if (!res.ok) throw unexpected(res, 'status')
    const body = (await res.json()) as WahaSession
    const state = STATES[body.status] ?? 'starting'
    const me = state === 'working' ? body.me : null
    return { state, account: me ? { phone: phoneOf(me), name: me.pushName ?? '' } : null }
  }

  async function qr(): Promise<Uint8Array> {
    const res = await call('GET', `/api/${encodeURIComponent(session)}/auth/qr?format=image`, {
      accept: 'image/png',
    })
    if (res.status === NOT_READY) {
      throw new GatewayError('not_pairing', 'The WhatsApp session is not waiting for a QR scan')
    }
    if (!res.ok) throw unexpected(res, 'qr')
    return new Uint8Array(await res.arrayBuffer())
  }

  async function start() {
    const res = await call('POST', `/api/sessions/${encodeURIComponent(session)}/start`)
    if (res.status === 404) {
      const created = await call('POST', '/api/sessions', { body: { name: session, start: true } })
      if (!created.ok) throw unexpected(created, 'create session')
      return
    }
    if (!res.ok) throw unexpected(res, 'start')
  }

  async function logout() {
    const res = await call('POST', `/api/sessions/${encodeURIComponent(session)}/logout`)
    if (res.status === 404) return
    if (!res.ok) throw unexpected(res, 'logout')
  }

  return { sendText, status, qr, start, logout }
}
