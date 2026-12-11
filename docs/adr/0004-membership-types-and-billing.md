# 0004 — Membership types and billing

- Status: Accepted
- Date: 2026-12-11

## Context

The club sells both recurring memberships and session packs. Siblings get a discount. There is no payment integration: payments are collected outside the app and recorded by staff.

## Decision

### Membership types (managed by the owner)

- `kind = period`: a price per period (monthly by default). It can be limited to certain class types, and optionally capped at N sessions per week.
- `kind = pack`: a price for N session credits, valid for D days from the start date, limited to certain class types. A per-type flag `absent_consumes_credit` decides whether an Absent uses a credit; the default is false.
- Membership prices are copied onto invoice lines at the moment the invoice is created. Changing a price later never changes existing invoices.

### Memberships

- A Member may hold several Memberships at once, each with a start date and an optional end date. There is no freeze or pause.
- Ending a Membership stops future invoices. Partial periods are not credited automatically; staff may edit or void an invoice by hand.

### Invoices

- An invoice is billed to an **Account**. Its lines are per Member and Membership, plus discount lines and optional manual lines.
- Statuses: `draft` → `issued` → `paid` | `void`. A payment record stores the amount, date, method (free text) and the person who recorded it. Staff mark invoices paid; partial payments are allowed, and the balance is shown.
- Invoice numbers run in sequence per year (e.g. `INV-2026-0001`).
- **Period billing:** a daily job runs on the club-wide **billing day** (owner setting, default the 1st, evaluated in the club timezone). It creates one invoice per Account, bundling every period Membership that is current for the coming period. It issues the invoice with `due_date = billing day + N days` (setting).
  - A Membership that starts mid-period gets a prorated first line, by days, on its own invoice when it is created.
  - The job is idempotent: one invoice per Account per period.
- **Pack billing:** an invoice is created and issued when an admin assigns a pack Membership. Credits are available straight away, whatever the payment status. Staff can see unpaid packs.
- **Sibling discount:** a single owner setting, X%. It applies only to period lines.
  - For each Account, the kid Members with period lines are ranked by their period subtotal.
  - The most expensive kid pays full price. Each further kid gets X% off their period subtotal, shown as a separate discount line.
  - Adult Members and pack lines are never discounted.

### Credits

- When attendance is marked `present`, one credit is used from the Member's eligible pack Membership: one matching the class type, still valid, with credits left. If several qualify, the one expiring soonest is used.
- If attendance is marked `absent` and the type's `absent_consumes_credit` flag is set, a credit is used the same way.
- Correcting attendance gives the credit back. Credits are stored as a ledger (`credit_entries`), not a counter, so the history can be audited.
- If no eligible credit or period Membership exists, attendance is still saved, and the session is flagged on the admin dashboard as "attended without valid membership".
