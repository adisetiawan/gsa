import { type Page, request } from '@playwright/test'

/**
 * T36 helpers. The app runs with `FAKE_SENDER=1`, so messages it "sends" are
 * recorded and read back at `/e2e/messages`; `otpFor` polls that for the code
 * a real WhatsApp would have delivered.
 */

export const BASE = process.env.BASE_URL ?? 'http://localhost:3000'

/** The six-digit code most recently "sent" to `phone`, polling until it arrives. */
export async function otpFor(phone: string): Promise<string> {
  const ctx = await request.newContext()
  try {
    for (let i = 0; i < 40; i++) {
      const res = await ctx.get(`${BASE}/e2e/messages?phone=${encodeURIComponent(phone)}`)
      const { messages } = (await res.json()) as { messages: { text: string }[] }
      // The newest code wins: a fresh request supersedes an earlier one (IDN-4).
      const codes = [
        ...messages
          .map((m) => m.text)
          .join('\n')
          .matchAll(/\b(\d{6})\b/g),
      ].map((m) => m[1])
      if (codes.length > 0) return codes[codes.length - 1] as string
      await new Promise((r) => setTimeout(r, 250))
    }
    throw new Error(`no OTP code received for ${phone}`)
  } finally {
    await ctx.dispose()
  }
}

/** Sign in: the PIN's 4th digit submits on its own, then the app routes to the role's home. */
export async function login(page: Page, phone: string, pin: string) {
  await page.goto('/login')
  await page.locator('input[name="phone"]').fill(phone)
  await page.locator('input[name="pin"]').fill(pin)
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 10_000 })
}

/** A fresh, valid Indonesian number each run, so retries never collide. */
export function freshPhone(): string {
  return `+62812${String(Date.now() % 100_000_000).padStart(8, '0')}`
}

/** Seed accounts (see apps/api/src/scripts/seed.ts). */
export const seed = {
  owner: { phone: '+6281200000001', pin: '1234' },
  staff: { phone: '+6281200000002', pin: '1234' },
  coach: { phone: '+6281200000003', pin: '1234' },
  holder: { phone: '+6281200000004', pin: '1234' },
} as const
