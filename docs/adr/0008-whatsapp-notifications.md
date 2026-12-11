# 0008 — WhatsApp notifications

- Status: Accepted
- Date: 2026-12-11

## Context

All one-time codes and notifications go over WhatsApp through an unofficial API. Unofficial gateways can disconnect or the number can be banned, so the app must not depend on gateway internals.

## Decision

- **Gateway:** WAHA runs as its own compose service (`wa-gateway`) with a persistent session volume. The club's sender number is paired once, by scanning a QR code on an owner-only admin page that proxies WAHA's QR screen.
- **The app sends only through a `WhatsAppSender` interface** (`sendText(phone, text)`), with a WAHA HTTP adapter behind it. Swapping to Evolution API or a hosted provider means writing a new adapter, with no domain changes.
- **Outbox:** every message is written to an `outbound_messages` table (status `queued` | `sent` | `failed`, attempt count, last error) before it is sent.
  - A worker sends queued messages, rate-limited to about 1 message every 2–4 seconds with jitter, to reduce the risk of a ban.
  - Failed messages are retried with backoff up to 5 times.
  - Admins can see failures on the dashboard.
- **One-time codes jump the queue:** registration and forgot-PIN codes are sent immediately and bypass the rate limit.
- **Message types** and their timing (owner-configurable where noted):
  - registration OTP; forgot-PIN code; set-PIN invite
  - session reminder to holders and coaches — default 24 h before (setting)
  - session cancelled
  - invoice issued
  - payment due reminder — default 3 days before and on the due date
  - overdue reminder — default every 7 days while unpaid
  - weekly coach summary
  - leave notice to staff
- **Templates** are plain text with placeholders, kept in code for v1.
- **Gateway health:** a gateway health check is shown on the admin dashboard, and the owner is alerted on the dashboard when the session is disconnected.

## Consequences

- If the gateway is down, codes cannot be delivered. Owner-triggered PIN reset ([0002](0002-accounts-roles-and-authentication.md)) is the fallback.
- Using an unofficial API breaks WhatsApp's terms of service, so the sender number may be banned. A dedicated club number is recommended.
