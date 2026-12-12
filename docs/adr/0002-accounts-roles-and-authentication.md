# 0002 — Accounts, roles and authentication

- Status: Accepted
- Date: 2026-12-11

## Context

Everyone logs in with a phone number and a 4-digit PIN. Kids have no phone of their own, a parent may have several kids, and the same phone may belong to someone who is a parent, an adult member and a coach.

## Decision

- **An Account is separate from a Member.** The `accounts` table has a unique phone number (normalized to E.164), a PIN hash and one or more roles. An Account owns 0..n Members. Members have their own generated ID (`GSA-0001` style), so "unique ID by phone" applies to Accounts, not Members.
- **Roles** (an Account can hold several):
  - `owner` — full admin access, plus settings (timezone, billing day, sibling %, reminder timings), membership pricing, coach rates, and managing admin Accounts.
  - `staff` — all other admin work: members, schedules, attendance, invoices (create, edit, void, mark paid), class types, skills, coach profiles except rates, and reports.
  - `coach` — created only by an admin. There is no self-registration for coaches.
  - `holder` — owns Members (kids, self, or both). Holders see only their own Members and invoices.
- **Login:** phone number + 4-digit PIN. The server creates an opaque session token, stored hashed in the `sessions` table and sent in an HttpOnly, Secure, SameSite=Lax cookie. The cookie expires after 30 days, and the expiry is extended on each use.
- **PIN storage:** argon2id hash through `Bun.password`.
- **Brute-force protection:** 5 failed PIN attempts lock the Account for 15 minutes. Requests are also rate-limited per IP.
- **One-time codes:** registration OTPs and forgot-PIN codes are 6-digit codes sent over WhatsApp. They expire after 5 minutes and allow at most 5 tries. A phone can request at most 3 per hour. Codes are stored hashed.
- **Forgot PIN:** the user enters their phone, receives a WhatsApp code, then sets a new PIN. This ends all existing sessions for the Account.
- **Admin- and coach-created Accounts:** the new user gets a WhatsApp message asking them to set a PIN through the same code flow. Admins never see or set PINs.
- **Authorization** is checked in the service layer, so REST and MCP enforce identical rules.

## Consequences

- A 4-digit PIN is weak on its own. The lockout and rate limits above are what make it acceptable, and they must not be removed.
- If WhatsApp delivery fails, users can neither recover a PIN nor register. Owners can trigger a PIN reset for any Account as a fallback.
- Changing a phone number changes the login identity. This is an admin-only action, and it needs a code sent to the new number.

## Amendments

- 2026-12-12 (T13, decided by the club):
  - A `set_pin` invite code lives 72 hours, not 5 minutes. Every other code keeps 5 minutes, 5 tries and 3 per phone per hour.
  - The owner's PIN reset clears the PIN, ends every session and sends a new invite. If WhatsApp fails, the owner sees the invite code to hand over in person. This is the "fallback" above; the owner still never sees or sets a PIN.
  - Staff manage coach and holder Accounts only. Accounts holding `owner` or `staff`, and granting those roles, are the owner's.
