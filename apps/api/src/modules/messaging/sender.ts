/** The only way the app talks to WhatsApp (ADR 0008, MSG-4). WAHA is the adapter (T9). */
export interface WhatsAppSender {
  /** `phone` is E.164 (`+62812…`). Resolves with the provider's message id, if any. */
  sendText(phone: string, text: string): Promise<{ id?: string }>
}

/**
 * A send that failed. `permanent` failures (e.g. the number is not on
 * WhatsApp) are not retried.
 */
export class SendError extends Error {
  constructor(
    message: string,
    readonly permanent = false,
  ) {
    super(message)
    this.name = 'SendError'
  }
}

/** Records what would have been sent. Queue failures with `failNext`. */
export class FakeSender implements WhatsAppSender {
  readonly sent: { phone: string; text: string }[] = []
  #failures: Error[] = []
  #counter = 0

  failNext(...errors: Error[]) {
    this.#failures.push(...errors)
  }

  async sendText(phone: string, text: string) {
    const failure = this.#failures.shift()
    if (failure) throw failure
    this.sent.push({ phone, text })
    return { id: `fake-${++this.#counter}` }
  }
}
