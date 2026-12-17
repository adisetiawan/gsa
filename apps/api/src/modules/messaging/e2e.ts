import { Elysia, t } from 'elysia'
import type { FakeSender } from './sender'

/**
 * T36: the E2E suite reads the messages a `FakeSender` would have sent —
 * OTP codes, set-PIN invites, reminders — so it can drive the real UI without
 * WhatsApp. Mounted only when the server runs with `FAKE_SENDER=1`; it is
 * never part of the production app.
 */
export const e2eRoutes = (sender: FakeSender) =>
  new Elysia().get(
    '/e2e/messages',
    ({ query }) => ({
      messages: query.phone ? sender.sent.filter((m) => m.phone === query.phone) : sender.sent,
    }),
    { query: t.Object({ phone: t.Optional(t.String()) }) },
  )
