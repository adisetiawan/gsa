/**
 * The WhatsApp session the club's number is paired to (MSG-5): what the
 * owner's WhatsApp page and `/api/health` read and control. WAHA is the only
 * implementation (`waha.ts`); tests use `FakeGateway`.
 */
export interface WhatsAppGateway {
  status(): Promise<GatewayInfo>
  /** The pairing QR code as PNG bytes. Fails with `not_pairing` unless the state is `scan_qr`. */
  qr(): Promise<Uint8Array>
  /** Starts the session (creating it on first use). It then asks for a QR scan or reconnects. */
  start(): Promise<void>
  /** Unlinks the number. The session restarts and asks for a new QR scan. */
  logout(): Promise<void>
}

/**
 * `scan_qr`: waiting for the owner to scan the QR code.
 * `starting`: connecting, or a pairing step this app does not handle yet.
 * `stopped`: not running (or never created); `start()` it.
 */
export const GATEWAY_STATES = ['working', 'scan_qr', 'starting', 'stopped', 'failed'] as const
export type GatewayState = (typeof GATEWAY_STATES)[number]

export type GatewayInfo = {
  state: GatewayState
  /** The paired WhatsApp account, once `working`. `phone` is E.164 when the gateway reveals it. */
  account: { phone: string | null; name: string } | null
}

/**
 * `unreachable`: the gateway did not answer, answered with a server error, or
 * rejected the API key. `not_pairing`: a QR code was asked for outside `scan_qr`.
 */
export class GatewayError extends Error {
  constructor(
    readonly kind: 'unreachable' | 'not_pairing',
    message: string,
  ) {
    super(message)
    this.name = 'GatewayError'
  }
}

/** In-memory gateway for tests: change `info`, or make every call fail with `down`. */
export class FakeGateway implements WhatsAppGateway {
  info: GatewayInfo = { state: 'stopped', account: null }
  down = false
  readonly calls: string[] = []

  #reach(call: string) {
    this.calls.push(call)
    if (this.down) throw new GatewayError('unreachable', 'gateway down')
  }

  async status() {
    this.#reach('status')
    return this.info
  }

  async qr() {
    this.#reach('qr')
    if (this.info.state !== 'scan_qr') throw new GatewayError('not_pairing', 'not pairing')
    return new Uint8Array([0x89, 0x50, 0x4e, 0x47])
  }

  async start() {
    this.#reach('start')
    this.info = { state: 'scan_qr', account: null }
  }

  async logout() {
    this.#reach('logout')
    this.info = { state: 'starting', account: null }
  }
}
