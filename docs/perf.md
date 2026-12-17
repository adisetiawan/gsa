# Performance and security pass (T37)

Status: done 2026-12-17. This is a snapshot of the load test and the security
review, not a living benchmark — re-run `scripts/load-test.ts` and
`bun run check:authz` when the numbers need to be current.

## Load test

Run with `docker compose -f deploy/compose.test.yml up -d --build --wait`, then
`bun scripts/load-test.ts` (400 requests × 20 concurrent against the app in the
test container, on the development machine — **not** the target VPS, so treat
these as indicative, not the SPEC's "target VPS" numbers).

| Endpoint                                        |   n |      p50 |      p95 |      max |
| ----------------------------------------------- | --: | -------: | -------: | -------: |
| `/api/health` (public)                          | 400 |   3.0 ms |   7.2 ms |  11.8 ms |
| `/api/admin/sessions?week=` (week grid, authed) | 400 | 114.9 ms | 155.9 ms | 296.6 ms |

- **API p95 < 200 ms**: met — 7.2 ms for the health check and 155.9 ms for the
  week grid (the heaviest read), both under 200 ms.
- **Week grid < 1 s**: the grid's API response is 155.9 ms p95; the SPEC's 1 s
  target is a page-load budget on a 4G connection, so the API component is well
  inside it.

## Security review

- **Authorization coverage** — `bun run check:authz` walks every registered
  operation and checks it is referenced by a test (route path, Eden client call
  or action name) whose file also asserts a denial. Result: **102 operations,
  all covered.** The script runs in CI (`.github/workflows/ci.yml`).
- **No secrets in logs** — the only `console.*` calls in the API are job counts,
  paths and error messages (`apps/api/src/app.ts`, `platform/jobs.ts`,
  `platform/events.ts`, `modules/messaging/worker.ts`); none print a PIN, OTP,
  session token or API token. The audit log redacts `pin|otp|token|secret|password|^code$|medical`
  (`platform/audit.ts`), and the outbox masks secret placeholders (`messaging`).
  The `create-owner` CLI reads the PIN at a hidden prompt and never logs it.
- **Flaky test fixed** — `identity/admin.test.ts` "phone change (IDN-8)"
  asserted `not.toContain(code)` on the audit JSON, which failed whenever the
  random 6-digit OTP happened to be a substring of the phone number. It now
  asserts the code key is redacted (`"[redacted]"`), which is the property that
  matters, and is deterministic.

## Dependency audit

`bun audit` reports **5 moderate** advisories, all in build/test tooling rather
than the runtime path:

| Package                    | Via                                 | Severity |
| -------------------------- | ----------------------------------- | -------- |
| `minimatch` (2 advisories) | `@vue/test-utils`                   | moderate |
| `glob` (2 advisories)      | `@vue/test-utils`                   | moderate |
| `esbuild`                  | `drizzle-kit`, `vite`, `vue-router` | moderate |

None affects the deployed API or the built SPA; they are development-time
(dev server, test runner, migration generator). To clear them, update the
transitive dev dependencies when Bun's audit suggests a compatible range.
