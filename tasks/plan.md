# Implementation Plan

Implements [SPEC.md](../SPEC.md). Requirement IDs (`PLT-n`, `BIL-n`, …) refer to that spec. Tasks are in [todo.md](todo.md).

## Approach

The build follows the capability map in dependency order, delivered as **vertical slices**: each task ships schema, service, operation (REST + MCP registration), UI and tests together. That way each checkpoint ends with a demonstrable app.

Two foundations come first, because every later task relies on them:

1. **`defineOperation` registry** (T4). Every admin feature is registered once and gets both a REST route and an MCP tool, so MCP parity (ADR-0009) costs nothing per feature. The `/mcp` transport itself comes last, in T35.
2. **Test harness** (T2): an in-memory migrated database, a fake clock, a fake `WhatsAppSender` and an event bus. These make the billing, pay and job rules testable without wall-clock time.

## Phases and checkpoints

| Phase                       | Tasks   | Checkpoint — demo before moving on                                                                                                                                                                                   |
| --------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 Platform                  | T1–T7   | **A:** `docker compose up` serves the SPA shell, `/api/health` is green, and Litestream replicates. CI runs lint, typecheck and tests.                                                                               |
| 1 Messaging + identity      | T8–T13  | **B:** owner pairs WhatsApp; owner creates a staff Account; staff receives the set-PIN invite, sets a PIN and logs in; forgot-PIN works; lockout works.                                                              |
| 2 Members + catalog         | T14–T19 | —                                                                                                                                                                                                                    |
| 3 Memberships + progress    | T20–T21 | **C:** a parent self-registers 2 kids; staff approve them by assigning a membership; a coach sets skills; the parent sees progress.                                                                                  |
| 4 Scheduling                | T22–T27 | **D:** staff build and clone a week; a coach gets a reminder, marks attendance and posts a leave notice; the affected session shows needs-cover; the parent sees the remark.                                         |
| 5 Billing + coach pay       | T28–T33 | **E:** a billing-day run issues the bundled, sibling-discounted invoice; a pack credit is consumed; a payment is recorded; the weekly report matches the completed sessions and the coach gets the WhatsApp summary. |
| 6 Dashboard, MCP, hardening | T34–T38 | **F:** all success criteria in SPEC.md pass; the restore drill is done.                                                                                                                                              |

## Parallelism

- After checkpoint B:
  - **Members track:** T14–T16
  - **Catalog track:** T17–T19
- After T25:
  - **Billing track:** T28–T31
  - **Coach-pay track:** T32–T33
- T34 (dashboard) and T35 (MCP transport) are independent of each other.
- Everything else is sequential.

## Risks and mitigations

| Risk                                                                    | Mitigation                                                                                                                                                                                     |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WAHA instability, or the sender number gets banned                      | Outbox with retries (T8), adapter behind an interface, health shown on the dashboard, owner PIN-reset fallback (T13). Pair a dedicated number early in phase 1 so instability shows up sooner. |
| Timezone and week-boundary bugs (billing day, weekly report, reminders) | One time-helper module (T3) with table-driven tests, including DST zones, even though the club is likely in a zone without DST. All jobs take an injected clock.                               |
| Duplicate invoices or messages after a restart                          | Unique constraints: one invoice per (account, period), and a dedupe key on outbox messages per (type, target, occurrence). A run-twice test for every job.                                     |
| Credit and pay recalculation after attendance edits                     | The credit ledger uses reversal entries, never updates. Pay rows are recalculated from the session's current state inside one transaction.                                                     |
| MCP and REST getting out of sync                                        | Both are built from one registry, plus a parity test in CI from T4 onward.                                                                                                                     |
| SQLite allows only one writer                                           | A single `app` replica, WAL mode, `busy_timeout`, and short transactions. Fine at the target load; checked in T38.                                                                             |
| `sharp` native binary on Bun/Alpine                                     | Use a Debian-slim base image; check this in T7 before avatars depend on it.                                                                                                                    |

## Resolved inputs

All SPEC open questions were answered on 2026-12-11:

- **Components:** PrimeVue with Tailwind (T6).
- **Language:** the UI is in Bahasa Indonesia and English, and WhatsApp templates are in Bahasa Indonesia (T6, T8).
- **Money and phone numbers:** IDR with no decimal places, and `+62` normalization (T3, T10).
- **Branding:** placeholder branding stored as owner settings (T3, T6).
- **CI:** GitHub Actions, publishing images to GHCR (T1, T7).
