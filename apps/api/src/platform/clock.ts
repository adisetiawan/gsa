/**
 * Every rule that depends on "now" (billing day, reminders, lockouts, OTP
 * expiry) takes a Clock so tests can control time.
 */
export interface Clock {
  now(): Date
}

export const systemClock: Clock = {
  now: () => new Date(),
}

export class FakeClock implements Clock {
  #current: Date

  constructor(start: Date | string = '2026-01-01T00:00:00.000Z') {
    this.#current = new Date(start)
  }

  now(): Date {
    return new Date(this.#current)
  }

  set(to: Date | string): void {
    this.#current = new Date(to)
  }

  advance(ms: number): void {
    this.#current = new Date(this.#current.getTime() + ms)
  }
}
