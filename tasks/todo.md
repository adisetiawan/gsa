# Task List

The ordering and checkpoints are in [plan.md](plan.md). Requirement IDs refer to [SPEC.md](../SPEC.md).

Every task is done only when:

- `bun run lint`, `bun run typecheck` and `bun run test` pass.
- Each new operation has an authorization test and a happy-path test.
- Each new job has a run-twice idempotency test.

## Phase 0 — Platform

- [x] **T1: Monorepo scaffold**
  - Acceptance: Bun workspaces (`apps/api`, `apps/web`, `packages/shared`); strict TypeScript project refs; Biome; root scripts from the SPEC Commands section; `.env.example`; `.gitignore`; GitHub Actions workflow running lint, typecheck and test on every pull request.
  - Verify: `bun install && bun run lint && bun run typecheck && bun run test` passes on an empty test.
  - Files: `package.json`, `tsconfig*.json`, `biome.json`, `.github/workflows/ci.yml`, `.env.example`
  - Note: once T7 exists, add a job on `main` that builds the Docker image and pushes it to GHCR.

- [x] **T2: Database layer and test harness** (PLT-6)
  - Acceptance:
    - `bun:sqlite` connection with WAL, `foreign_keys=ON` and `busy_timeout`.
    - Drizzle config, migration runner, and `db:generate`, `db:migrate` and `db:seed` scripts.
    - `createTestDb()` returns a migrated in-memory database.
    - Injectable `clock`.
  - Verify: an integration test creates a table row in a fresh test DB; migrations run on startup.
  - Files: `apps/api/src/platform/db.ts`, `clock.ts`, `test-utils.ts`, `drizzle.config.ts`
  - Done: the first migration creates the `settings` table (key/value JSON), which T3 builds on. CI fails if the schema changes without a generated migration.

- [x] **T3: Settings and time helpers** (PLT-2, PLT-6)
  - Acceptance:
    - `settings` table with defaults, and an owner-only `settings.get` / `settings.update`.
    - Branding settings: `club_name`, `logo`, `primary_color`, with placeholder defaults.
    - `packages/shared/time.ts` provides: `weekRange(date, tz)`, `billingPeriod(date, billingDay, tz)`, `toUtc` / `fromUtc`, `daysInPeriod`.
    - `money.ts` handles minor units and formatting. IDR has no decimal places and is formatted as `Rp 1.250.000` (`id-ID`).
    - `phone.ts`: `08…` → `+628…`; `+62` is the default country code.
  - Verify: table-driven unit tests, including week boundaries, billing day at month end, and a DST zone.
  - Files: `platform/settings.ts`, `packages/shared/{time,money,phone}.ts`, tests
  - Done:
    - Settings service: defaults, validation, and a public read at `GET /api/settings/public`.
    - The owner-only full read and update routes are added in **T4** as operations, gated as owner-only once T10 provides accounts.

- [x] **T4: Operation registry, authorization hook and audit log** (IDN-9, PLT-4, MCP-3)
  - Acceptance:
    - `defineOperation({name, method, path, roles, destructive, input, response, handler})` adds the operation to an MCP tool registry (no transport yet).
    - The same definition is mounted on the module's Elysia plugin as a statically chained route, so `App` keeps full Eden types. A web test with `expectTypeOf` proves a sample operation's types reach the client.
    - Destructive operations require `confirm: true` when called through MCP.
    - Admin mutations are written to `audit_log`.
    - Owner-only `settings.get` / `settings.update` operations built on the T3 settings service.
    - `can()` helper.
    - Parity test: every admin operation is in both registries.
  - Verify: a sample operation is reachable over REST; the parity test passes; the audit row is written.
  - Files: `platform/operations.ts`, `platform/audit.ts`, `platform/authz.ts`, tests
  - Notes:
    - Operations take their input from the JSON body, or from the query for GET. There are no path params yet: ids go in the input. Add params support when a module first needs `/:id` paths.
    - `ops.route(op)` registers the operation (registry, MCP tool, `can()` rule) and returns `[handler, hook]` for `.get(op.path, ...)` and the like. The parity test checks that every operation is mounted at its declared method and path, that every `/api/admin` route is an operation, and that every destructive tool requires `confirm`.
    - Until T10 there is no actor resolver, so every operation answers 401. `buildApp` takes `resolveActor`; T10 replaces the default.
    - Audit rows: every REST mutation (including denied attempts and failures) and every MCP call, with secret-looking keys redacted. Not yet atomic with the mutation; revisit if a handler can fail after writing.
    - Errors are `{ code, message, details? }`. Elysia's own validation errors use the same shape (422).

- [x] **T5: Job runner and event bus** (PLT-3)
  - Acceptance:
    - `registerJob(name, schedule, fn)` evaluated in the club timezone, with a `job_runs` table.
    - Missed runs execute once at startup.
    - In-process typed event bus (`emit` / `on`), with handlers running in the caller's transaction or after commit, as configured.
  - Verify: tests with the fake clock check that a job fires once and that running it twice does nothing.
  - Files: `platform/jobs.ts`, `platform/events.ts`, tests
  - Notes:
    - Schedules are `{ every: minutes }`, `{ daily: 'HH:mm' }` or `{ weekly: { weekday, at } }`, all in the club timezone, which is read from settings on every tick. There is no cron syntax, so no new dependency.
    - `job_runs` has one row per job per slot. A slot that succeeded never runs again. A failed slot retries on later ticks, up to 3 attempts. After downtime only the latest missed slot runs, and the job gets `lastSuccess` so it can catch up (for example, billing when the billing day was missed).
    - The server ticks at startup and then every 30 s. Tests call `tick()` with a fake clock and never start the timer.
    - Events: modules declare theirs by adding to `EventMap`. Emit inside `bus.transaction(...)`: `inTransaction` handlers share the caller's transaction and can roll it back; `afterCommit` handlers (the default) run only after a commit, and their errors are logged, not thrown.

- [x] **T6: SPA shell**
  - Acceptance:
    - Vue 3, Vite, Router, Pinia, PrimeVue (unstyled + Tailwind preset) and Tailwind. The Eden client (`src/api/client.ts`) is already in place.
    - vue-i18n with `id` (default) and `en`; a language switcher saves the choice to the Account.
    - Theme takes the primary colour, logo and club name from settings, with neutral placeholders until they are set.
    - Layouts and route guards for `auth`, `holder`, `coach` and `admin` (desktop sidebar, mobile bottom nav).
    - PWA manifest, using the club name and icons from branding settings.
    - Elysia serves the built assets with SPA fallback.
  - Verify: `bun run dev` shows the shell in both languages; a Vitest test checks a route-guard redirect.
  - Files: `apps/web/src/{main.ts,router.ts,theme.ts,layouts/*,i18n/{id,en}.json}`, `apps/api/src/app.ts`
  - Notes:
    - **PrimeVue is pinned to 4.5 (MIT).** PrimeVue 5 is now a commercial PrimeUI product that needs a license key, and shows an "Invalid PrimeUI License" badge without one. PrimeVue is installed in unstyled mode. Volt components (Tailwind-styled, added with `npx volt-vue add X` plus `tailwind-merge`) come in with the first screen that needs them.
    - **TypeScript is pinned to 6.0.** `vue-tsc` cannot run on TypeScript 7 (the native port). `bun run typecheck` is now `vue-tsc -b` across all packages.
    - The language choice is saved in localStorage. Saving it to the Account waits for T10 (`session` store), as does `load()` for the signed-in user. Until then every protected page sends you to login.
    - The brand colour is the CSS variable `--color-primary`, so the `bg-primary`/`text-primary` utilities follow settings at runtime. The PWA manifest is `GET /manifest.webmanifest`, built from settings by the API. There is no service worker yet.
    - The API serves `apps/api/public` (the `vite build` output; set `PUBLIC_DIR` to override) with an SPA fallback. Unknown `/api/*` paths return JSON 404s, and files outside the folder are never served.
    - Role constants moved to `@gsa/shared` (`roles.ts`) so the web guards and API authorization share them.
    - Biome: Tailwind directives are enabled, and the unused-import/variable rules are off for `*.vue` (Biome does not read templates).

- [x] **T7: Deployment** (PLT-1, PLT-5)
  - Acceptance:
    - Multi-stage Dockerfile on a Debian-slim base, with a `sharp` smoke check.
    - `deploy/compose.yml` with `app`, `litestream`, `wa-gateway` and `caddy`, and volumes `data`, `uploads` and `waha`.
    - `litestream.yml` driven by environment variables.
    - `GET /api/health`.
    - First draft of `docs/runbook.md`.
    - GitHub Actions job on `main` that builds the image and pushes it to GHCR; the compose file pulls the image from GHCR.
  - Verify: `docker compose up -d --build`; `/api/health` is OK over Caddy; `litestream snapshots` lists a replica.
  - Files: `Dockerfile`, `deploy/*`, `docs/runbook.md`, `platform/health.ts`, `.github/workflows/release.yml`
  - Notes:
    - **Litestream 0.5** has no `snapshots` command; `litestream ltx /data/gsa.sqlite` replaces it. The config uses `replica: url:` with environment expansion.
    - **Verified on the local trial stack** (`deploy/compose.trial.yml` + `trial.env`):
      - all four services come up;
      - `/api/health` and the SPA work through Caddy over HTTPS;
      - Litestream replicates;
      - full disaster drill: the `data` volume was deleted, restored from the replica, and the app came back with its data.
    - **Not verified:** S3 replication (no bucket), and the GHCR release workflow (no remote yet).
    - **WAHA:** the API key is enforced (401 without it), the dashboard and Swagger are off, and the port is not published.
    - **Health:** `gateway` reports `not_configured` until T8 passes `checkGateway` to `buildApp`.
    - **Image:** about 410 MB. It also installs the web package's runtime deps, which the server does not need; trim this if size matters.
    - **Restored files:** a restored database belongs to root, so the runbook `chown`s it to the app's `bun` user before starting.
    - `sharp` is now an API dependency; the Docker build smoke-checks it.

**▶ Checkpoint A**

## Phase 1 — Messaging and identity

- [x] **T8: Outbox and sender** (MSG-1…4, MSG-6)
  - Acceptance:
    - `outbound_messages` table, with a dedupe key unique on (type, target, occurrence).
    - `WhatsAppSender` interface and `FakeSender`.
    - Worker with 2–4 s jitter, backoff, 5 attempts, and an OTP fast-lane.
    - Template module with strict placeholders; templates written in Bahasa Indonesia.
  - Verify: tests cover the retry→failed path, the OTP bypassing the queue, dedupe, and a missing placeholder throwing.
  - Files: `modules/messaging/{schema,service,worker,templates}.ts`, tests
  - Notes:
    - **Secrets are never stored.** `invite.setPin` and the two OTP templates have secret placeholders. They can only be sent with `sendNow` (immediate). The stored row masks the secret, so a failed send is recorded, not retried. `enqueue` refuses these types at compile time (`QueueType`) and at runtime. Recorded in SPEC MSG-3.
    - **Templates:** `MessageVars<T>` derives the required variables from the template text, so a missing or misspelled variable is a type error as well as a runtime error.
    - **Dedupe:** pass both `target` and `occurrence` (e.g. account id plus `session:42`). Without them, nothing is deduped.
    - **Retries:** 5 attempts with backoff of 30 s, 1 m, 2 m and 4 m. A `SendError(…, permanent = true)` gives up at once.
    - **Restarts:** a normal message caught mid-send is requeued (it may arrive twice); an OTP caught mid-send is marked failed.
    - **No sender until T9:** `buildApp` takes `sender`; without one, messages stay queued and the worker does not start.

- [x] **T9: WAHA adapter and owner WhatsApp page** (MSG-5)
  - Acceptance:
    - HTTP adapter (send, status, QR, logout) configured through environment variables.
    - Owner-only page showing status and QR, with a logout button.
    - Gateway status included in `/api/health`.
  - Verify: manually pair a test number and send a test message; the adapter is unit-tested against a mocked fetch.
  - Files: `modules/messaging/waha.ts`, `operations.ts`, `apps/web/src/routes/admin/whatsapp.vue`
  - Notes:
    - **Checked against the real image.** The adapter's paths, status codes and bodies come from the OpenAPI spec and live responses of `devlikeapro/waha:2026.11.1`. A missing session is 404; calls made in the wrong session state are 422; logout restarts straight into QR mode.
    - **Files:** `modules/messaging/{gateway,waha,operations}.ts` and `apps/web/src/views/admin/WhatsAppView.vue` (views/ is where pages live).
    - **Sending:** the adapter checks the number first and sends to the chat id WAHA returns, which may be an `@lid`. Not on WhatsApp, or any other 4xx, fails permanently. Not connected (422), 5xx, timeouts and a rejected API key are retried. Link previews are off, so WAHA never fetches set-PIN links.
    - **Wiring:** `buildApp` takes `gateway` (status, QR, start, logout) and `sender`; production passes the same WAHA client for both. `checkGateway` is gone: health derives it from `gateway`. Set `WAHA_URL` and `WAHA_API_KEY` to turn WhatsApp on; without them, health and the page say `not_configured`.
    - **New error status:** 502 `gateway_unavailable` joins the operation error contract.
    - **Owner-only pages inside the admin area:** a nav item may carry `roles`. The router checks roles at every level, and the layout hides items the Account cannot open.
    - **Not verified:** pairing a real phone and delivering a message (needs the club phone to scan the QR), and the page in a browser (sign-in arrives in T10). The live check ran against a real WAHA container: start, QR PNG, health, the send failure while unpaired, logout, and staff getting 403.

- [x] **T10: Accounts, PIN login and sessions** (IDN-1…3)
  - Acceptance:
    - `accounts`, `account_roles` and `sessions` tables.
    - E164 normalization.
    - argon2id PIN hashing.
    - Login and logout.
    - Cookie session with 30-day sliding expiry.
    - Lockout after 5 failures for 15 minutes, plus a per-IP rate limit.
    - `bun run create-owner <phone>` CLI for bootstrap.
  - Verify: tests check that a locked account gives the same error as a wrong PIN, and that the session expires.
  - Files: `modules/identity/{schema,service,operations}.ts`, `scripts/create-owner.ts`, tests
  - Notes:
    - **Login routes are not operations:** `POST /api/auth/login`, `POST /api/auth/logout` and `GET /api/auth/me` (in `modules/identity/routes.ts`) are anonymous by nature. They are plain typed routes, not MCP tools.
    - **Session resolver:** `ActorResolver` now takes `{ request, cookie }`. The default, `sessionActorResolver`, reads `__Host-gsa_session` and re-sends it when the expiry moves, at most once an hour. Tests still inject `headerActorResolver`.
    - **Lockout under concurrency:** each attempt is counted in one SQL update before argon2 runs. A test sends 8 guesses in parallel, including the right PIN, and none gets in.
    - **Per-IP limit:** 20 failed logins per 15 minutes; the spec gave no number, so this was chosen here. It is kept in memory: one app instance, reset on restart. With `TRUST_PROXY=true` (set in compose) the address is the last `X-Forwarded-For` entry. The Caddy 2.11 image was checked to replace a forged header.
    - **New error status:** 429 joins the error contract.
    - **create-owner:** `bun run create-owner <phone> [--name …]`. The PIN goes in at a hidden prompt, twice, or piped on stdin; never as an argument. For an existing Account it adds the owner role and keeps the PIN.
    - **Expired sessions:** the daily job `identity.cleanup` (named `identity.purgeSessions` until T11) deletes them at 03:00 club time.
    - **Web:** the session store has `load` / `login` / `logout`. The router waits for `load()` before the first guard, and there is a working minimal login form plus a sign-out button. `?redirect=` only accepts same-site paths. T12 replaces the form with the PIN boxes and forgot-PIN.
    - **Fixed during verification:** clearing the cookie on logout first went out without `Secure`, which browsers ignore for `__Host-` cookies. It now carries every attribute.
    - **Verified in the browser:** against the dev server with a live WAHA: a wrong PIN shows an error, the right PIN returns to the page that asked, the cookie is unreadable from page JavaScript, the session survives a reload, and sign-out deletes the server session.

- [x] **T11: OTP service and forgot-PIN** (IDN-4, IDN-5)
  - Acceptance:
    - `otp_codes` table, with codes hashed and tagged with a purpose.
    - 5-minute expiry, at most 5 attempts per code, at most 3 requests per phone per hour.
    - Forgot-PIN API: request code → verify → set PIN; this revokes all of the Account's sessions.
  - Verify: tests cover expiry, too many attempts, rate limiting and session revocation, using the fake clock and FakeSender.
  - Files: `modules/identity/otp.ts`, `operations.ts`, tests
  - Notes:
    - **Routes, not operations:** `POST /api/auth/forgot-pin/request {phone}`, `…/verify {phone, code}` → `{grant}`, `…/reset {grant, pin}`. Like login they are anonymous, so they live in `routes.ts`; there is no `operations.ts` change.
    - **Grant token:** a correct code is exchanged for a random grant, stored as SHA-256, valid 10 minutes and spendable once. Splitting verify from set-PIN matches the two T12 screens; MEM-1 registration (T14) reuses `otp.issue/verify/consume` with purpose `register`.
    - **Reset signs in:** after the new PIN is set, all sessions are revoked and the browser gets a fresh session cookie. Proving the phone by OTP plus choosing the PIN is at least as strong as a login.
    - **Only the newest code counts** for a phone and purpose; a new request makes the earlier code useless.
    - **Concurrency:** each verify is counted in one SQL update before the argon2 check (as for PINs), and a correct code is marked used in a guarded update, so parallel requests get at most 5 tries and one grant.
    - **No account enumeration by answer:** an unknown number gets the same `200 {expiresInSeconds}` and the same hourly limit; a code is recorded but never sent. Response time still differs by the WhatsApp send, and registration (T14) has to say whether a number is taken anyway.
    - **Errors:** 422 `invalid_code` (wrong), 422 `code_expired` (expired, used, 5 tries spent, or none), 422 `grant_expired`, 429 `too_many_codes`, 502 `code_not_sent` when WhatsApp fails.
    - **`set_pin` purpose** exists in the table; sending it as an invite link is T13.
    - **Cleanup:** the daily `identity.cleanup` job also deletes old codes (after a day; 4 days since T13, to outlive 72-hour invites).
    - **Owner recovery:** `create-owner <phone> --reset-pin` sets a new PIN from the server shell and ends that Account's sessions. Without it, an owner who forgot their PIN while WhatsApp was unpaired could neither sign in to pair it nor receive a code.
    - **Not checked against a live WhatsApp:** the number is not paired in dev; the route tests drive the full flow through `FakeSender`. The UI arrives in T12.
    - **Mutation checks:** 20 mutations, from a 6th attempt and longer expiries to a reusable grant, a missing session revoke and a plain-text code, all fail a test. Tests use the spec's literal numbers, not the constants, so changing a constant is caught.

- [x] **T12: Auth UI**
  - Acceptance:
    - Login, forgot-PIN and set-PIN screens.
    - 4-box PIN input, and an OTP input with `autocomplete="one-time-code"`.
    - Each role is sent to its own home page after login.
  - Verify: Vitest tests of the PIN/OTP components; manual run on a phone-sized viewport.
  - Files: `apps/web/src/routes/auth/*`, `components/PinInput.vue`, `OtpInput.vue`
  - Notes:
    - **Files:** the project keeps pages in `views/`, so the screens are `views/auth/{Login,ForgotPin,SetPin}View.vue`, not `routes/auth/*`. Forgot-PIN state lives in `stores/pinReset.ts`.
    - **One field behind the boxes:** `components/CodeInput.vue` draws the boxes over a single transparent `<input>`. Paste, phone autofill (`one-time-code`), password managers, backspace and screen readers then work as for a normal field (one label, boxes `aria-hidden`). `PinInput` (4, masked, `current-password` / `new-password`) and `OtpInput` (6, `one-time-code`) wrap it. The boxes shrink to fit a 320 px screen.
    - **Auto-submit:** the 4th PIN digit signs in (when a number is filled), the 6th code digit verifies, and on set-PIN the first PIN moves focus to the repeat field, whose 4th digit saves. The buttons stay for anyone who prefers them. After an error the boxes clear and keep focus.
    - **Flow:** the number typed on login is carried to forgot-PIN. The code step says "if this number has an account" (matching the API's same-answer rule) and offers "send a new code" after 60 seconds. `/set-pin` without a grant (reload, opened directly) shows "expired, send a new code". The grant is dropped from memory once used.
    - **Role homes:** owner/staff → admin dashboard, coach → today, holder → home; the most powerful role wins. Unchanged from T10's `homeFor`, now tested per role.
    - **Biome and Vue:** Biome cannot see component use in templates, and its `useImportType` fix turned `import PinInput` into `import type`, which broke rendering while typecheck passed. `useImportType` is now off for `*.vue`.
    - **Verified in the browser** at 375×812 and 320×640, against the real API with a scratch sender that logged messages: number carried over, wrong code (red, cleared, focus kept), right code auto-advances, PIN mismatch caught, success lands the holder on home, the old PIN is refused and the new one works, `/set-pin` after a reload shows the expired state. Fixed during the run: the 6 boxes overflowed the card at 375 px, and set-PIN did not focus its first field.
    - **Mutation checks:** 24 mutations, from a missing digit filter or `one-time-code` to a grant kept after use and the guest guard dropped from the new routes, all fail a test (two needed new tests first).

- [x] **T13: Admin account management** (IDN-6…8)
  - Acceptance:
    - Owner manages admin Accounts and roles; staff cannot grant `owner`.
    - Creating an Account sends a set-PIN invite.
    - Owner can trigger a PIN reset for any Account.
    - Phone change requires an OTP sent to the new number.
    - Admin UI list and forms.
  - Verify: authorization tests for owner vs staff; the invite message is recorded in the outbox.
  - Files: `modules/identity/admin-service.ts`, `operations.ts`, `apps/web/src/routes/admin/accounts/*`

**▶ Checkpoint B**

## Phase 2 — Members and catalog (two parallel tracks)

- Notes:
  - **Decisions (2026-12-12, asked first):** invite codes live 72 hours; the owner's PIN reset shows the code only when WhatsApp fails; staff manage coach and holder Accounts only. Recorded in SPEC IDN-4/6/7 and as an amendment to ADR 0002.
  - **Operations** (REST + MCP tools): `accounts.list`, `.get`, `.create`, `.update`, `.resendInvite`, `.resetPin` (owner, destructive), `.requestPhoneChange`, `.changePhone` (destructive). The operation layer has no path parameters, so `id` travels in the query or body (`/admin/accounts/one?id=…`, `PATCH /admin/accounts {id,…}`).
  - **Authorization:** the role check is per operation; the staff-vs-admin-Account rule is `identity.manageAccount`, checked in `admin-service.ts` through `authz.can` (IDN-9). The last owner keeps the role (409 `last_owner`).
  - **Invite:** `otp.invite()` records a 72-hour `set_pin` code and sends `invite.setPin` with `APP_URL/invite` (new `APP_URL` → `appUrl` dep). Public routes `/auth/invite/verify` and `/auth/invite/set-pin`; forgot-PIN and invite now share `createPinFlows`. Code rows are kept 4 days instead of 1, so an invite is not purged while still valid.
  - **Phone change:** new purpose `change_phone` (sent with the `otp.register` "Kode verifikasi" text). A taken or unchanged number is refused before any code goes out.
  - **Web:** `/invite` (number + code → the existing set-PIN screen), Accounts list with search and role filter, new-account form, and an account page (details, resend invite, owner reset with the handover box, change number). New nav item **Akun**.
  - **Message wording:** a PIN reset reuses `invite.setPin`, whose text says the account "sudah dibuat" (has been created). Changing it, or adding a separate reset message, is an ask-first template change; left as is for now.
  - **Audit:** the reset row says `{cleared: 'PIN', inviteSent}`. A key named `pinCleared` was itself redacted by the audit's secret-key filter, which hid the fact; found in the browser run.
  - **Verified in the browser** against the real API with a scratch sender (failing on purpose for one number): staff see only coach/holder roles and no WhatsApp page; creating a coach sends the invite; the invitee sets a PIN at `/invite` on a phone viewport and lands on the coach home; the owner's reset with a failing send shows the code, and the scratch database and logs hold no copy of it.
  - **Phone nav:** with 8 admin items the bottom bar truncated labels. It now holds at most 5 slots: the first 4 items and **Lainnya** (More), which opens a sheet with the rest. The holder and coach navs (4 items) are unchanged. More is highlighted when the current page is in the sheet; Escape, the backdrop or choosing a page closes it, and focus goes into the sheet and back to the button. An item also counts as current on its sub-pages (`admin.accounts.detail` keeps Akun marked), in the sidebar too. Checked at 375×812 and 320×640: no label truncated, no sideways scroll.
  - **Mutation checks:** 22 API and 19 web mutations; all real ones fail a test. Three were equivalent and the code was simplified instead: a grant step in the phone change, a redundant number hand-off on the invite page, and auditing the code (the audit already redacts a `code` key).

* [x] **T14: Self-registration** (MEM-1…3)
  - Acceptance:
    - Registration wizard: phone → OTP → PIN → add Members (kid or self).
    - New Members get `member_no` and status `pending`.
  - Verify: an integration test of the full flow; the duplicate-phone path routes the user to login.
  - Files: `modules/members/{schema,service,operations}.ts`, `apps/web/src/routes/auth/register/*`
  - Notes:
    - **Files:** pages live in `views/`, so the wizard is `views/auth/RegisterView.vue` (steps 1–3) and `views/auth/RegisterMembersView.vue` (step 4), not `routes/auth/register/*`. The Member form is `components/members/MemberForm.vue`, ready for T15/T16. The flow is in `modules/identity/registration.ts`; the Member table, service and holder operations are in `modules/members/`.
    - **API:** public `POST /auth/register/request|verify|complete` reuse the OTP service with purpose `register` (5-minute code, 5 tries, 3 per hour, 10-minute grant). `complete {grant, name, pin}` creates a `holder` Account and sets the session cookie. Holder operations `members.listOwn` (`GET /members`) and `members.addOwn` (`POST /members`); holders are not admins, so these are not MCP tools.
    - **Duplicate phone:** refused at step 1 with 409 `phone_taken` before a code goes out, and the page links to login with the number filled in. If an admin creates an Account for the number between the code and the PIN, `createAccount` refuses it with the same 409. This tells anyone whether a number is registered; registration cannot avoid that, as noted in T11.
    - **Decisions within the spec:** the account holder's name is asked at step 3 (an Account needs one). Emergency contact and gender are required, health notes optional. At most one adult ("self") Member per Account (409 `self_exists`), per ADR 0003's "an adult Member is managed by their own Account". `member_no` is `GSA-` + a club-wide sequence (`seq` column, unique), so numbers are never reused. The `avatar_file` column is in place for T16. Date of birth is checked against today in the club timezone.
    - **Audit:** `members.addOwn` is audited like every mutation. The audit's redaction now also hides any `medical…` key, so health notes never reach the log.
    - **Step 4 needs a sign-in:** `/register/members` uses the registration card but requires the `holder` role; `/register` itself is for signed-out users only. "Selesai" (done) is enabled once one Member exists and goes to the holder home. Choosing "Myself" fills in the Account's name; once a self Member exists, only kids can be added.
    - **Verified in the browser** at 375×812 and 320×640, against the real API with a scratch sender: a coach's number is refused with a link to login and gets no message; a new number gets one code, step 3 focuses the name, the Account is created and step 4 opens; a kid and then the parent were added (GSA-0001, GSA-0002, both pending); the list survives a reload; no sideways scroll at 320 px. The scratch database had the holder Account with an argon2 PIN hash, two pending Members, and no PIN or health note in the audit log or server log.
    - **Mutation checks:** 21 API and 24 web mutations. All real ones fail a test; two needed new tests first (PIN checked before the grant is spent, gender required). Two changes broke no test because the code they removed was redundant, so I deleted that code instead: a second phone-taken check (`createAccount` already does it) and a watcher that forced "Child" in the form.
* [x] **T15: Admin member management** (MEM-4, MEM-7)
  - Acceptance:
    - Admins create an Account + Member directly.
    - Member list with search and filters.
    - Member detail page.
    - Pending-registrations list.
  - Verify: tests of search and filters, and that a holder is forbidden.
  - Files: `modules/members/*`, `apps/web/src/routes/admin/members/*`
  - Notes (done 2026-12-12):
    - **Files:** pages are in `views/admin/` (`MembersView`, `MemberNewView`, `MemberDetailView`), not `routes/admin/members/*`; the status badge is `components/members/MemberStatus.vue`. The API adds `modules/members/admin-service.ts` (create) and `search`/`detail` in `service.ts`.
    - **API:** `members.list` (`GET /admin/members`, `q`, `status`, `limit`, `offset` → items with holder, `total`, per-status `counts`), `members.get` (`GET /admin/members/one`, with the holder and the Account's other Members) and `members.create` (`POST /admin/members {holderPhone, holderName, member}`). All admin operations, so also MCP tools; `members.create` is audited without health notes.
    - **Search:** the member number matches by its digits, so `GSA-0002`, `gsa 0002` and `0002` all work. The holder's phone matches only when the text is phone characters with 6+ digits, so `GSA-0002` does not also find a phone ending in 0002.
    - **Create:** a new number gets a `holder` Account and the invite (the page says whether it was sent). An existing number gets the Member, plus the `holder` role if missing; staff are refused (403) for owner and staff Accounts, as in T13. The Member is validated before the Account is made.
    - **Deferred:** the Membership-type filter (T20, no Memberships yet); editing a Member as admin (T16, with holder editing).
    - **Eden dates:** Eden Treaty turned every date-looking string in a response (a date of birth, `createdAt`) into a `Date` at runtime while the type still said `string`, which crashed the detail page. The client now sets `parseDate: false`; a client test guards it. Mocked view tests could not catch this; the browser check did.
    - **Pending link:** the status tab lives in the URL, so the dashboard (T29) can link to `/admin/members?status=pending`.
    - **Verified in the browser** at 375×812 and desktop, against the real API with a scratch sender: list, pending queue, phone search with counts, walk-in with a new number (one invite, Member GSA-0004 pending), a second adult on an existing Account refused, a kid added to it with no message sent, detail page with holder link and the other Members, Indonesian and English.
    - **Mutation checks:** 23 API and 20 web mutations, all caught. Two survivors between the two member-number matches were one rule written twice; merged into the digits match with a new test.

* [x] **T16: Holder member views and avatars** (MEM-5, MEM-6)
  - Acceptance:
    - Holder home lists their Members; holders edit their Members' profiles.
    - Avatar upload: up to 5 MB, resized by `sharp` to 256 px WebP, random file name.
    - Authorization-checked avatar route.
  - Verify: a test that a holder cannot read another Account's Member or avatar; the resize produces a 256 px WebP.
  - Files: `modules/members/avatar.ts`, `apps/web/src/routes/holder/*`
  - Notes (done 2026-12-12):
    - **Files:** the store is `modules/members/avatar.ts` as planned. Pages are `views/holder/` (`HomeView`, `MemberView`, `MemberNewView`), not `routes/holder/*`. Shared pieces: `components/members/AvatarPicker.vue`, `MemberAvatar.vue` (photo or initials) and `errors.ts` (one mapping of Member errors to messages). `MemberForm` gained an edit mode (`initial`): it starts from the Member, does not ask kid-or-adult, and saves only a change.
    - **API:** `members.getOwn` (`GET /members/one`), `members.updateOwn` (`PATCH /members`), `members.update` (`PATCH /admin/members`, MCP tool), `members.setAvatar` (`POST /members/avatar`, multipart `id` + `file`) and `members.avatar` (`GET /members/avatar?file=`). Members now carry `avatarUrl`. `UPLOADS_DIR` (already set to `/uploads` in the image) is now read; avatars go in its `avatars/` folder.
    - **Decisions within the spec:** kid-or-adult cannot be edited (it would break the one-adult rule). Holders and admins upload through the same route; a holder asking about another Account's Member gets 404, a coach 403 until rosters exist (T22). There is no "remove photo" yet: a new photo replaces the old one and deletes its file. Holders add further Members from home (`/members/new`); the admin list shows no photos.
    - **Off MCP:** operations gained `mcp: false` for actions that mean nothing to an AI assistant. Only the two avatar operations use it; the parity test pins that list, so another opt-out is a visible decision. The audit log records an upload as `{ type, bytes }`, never its content.
    - **Caching, found in the browser:** I first served photos as `private, max-age=1 year, immutable` (the name changes with each photo). The browser then showed a child's photo after sign-out, and to another holder on the same device, without asking the server, while the server itself answered 401 and 404. Photos are now `private, no-store`; the browser check confirmed 401 after sign-out.
    - **Verified in the browser** at 375×812 against the real API with a scratch uploads folder: holder home lists only Sari's Members; a 900×600 PNG became a 256×256 WebP with no EXIF; a profile save normalised the phone and the audit row lists only changed fields with health notes redacted; Raka's page and edit are 404 for Sari; staff replaced the photo (old file deleted, one file on disk) and edited health notes; no sideways scroll.
    - **Mutation checks:** 20 API and 18 web mutations. All real ones fail a test; four needed new tests first (EXIF rotation with a two-colour photo, the stored-name check on the store itself, the form reloading the server's normalised values, the self_exists message on the holder's add page). One is equivalent by design: `update` drops kid-or-adult before writing.

* [x] **T17: Class types and classes** (CAT-1, CAT-2)
  - Acceptance:
    - Seeded class types: Group, Private, Trial, Free.
    - Create, edit and archive class types and classes.
    - Classes have default coaches (one or more).
    - Admin UI.
  - Verify: integration tests; archived types are hidden from pickers.
  - Files: `modules/catalog/{schema,service,operations}.ts`, `apps/web/src/routes/admin/catalog/classes*`
  - Notes (done 2026-12-13):
    - **Files:** `modules/catalog/{schema,service,operations}.ts` as planned; pages are `views/admin/classes/` (`ClassesView`, `ClassFormView` for new and edit, `ClassTypesView`, and `CatalogTabs` linking the two lists), not `routes/admin/catalog/*`. A **Kelas** item joins the admin nav after **Pelatih**; on phones it sits in the **Lainnya** sheet.
    - **Seeding:** migration `0007_catalog` inserts Group (12, billable), Private 1-on-1 (1, billable), Trial (6) and Free (20) with the fixed ids `group`, `private`, `trial`, `free`. A fresh database gets them once; a restored one keeps its own.
    - **API:** `classTypes.list|create|update|archive` (`/admin/class-types`, `/archive`) and `classes.list|get|create|update|archive` (`/admin/classes`, `/one`, `/archive`). Archive takes `archived: true|false`, so restoring is the same call. All admin operations, so all MCP tools.
    - **Decisions within the spec:** archive instead of delete (sessions and pay rows will point at these). Names unique across archived rows too, so a restore never clashes. A class keeps an archived type through edits but cannot pick one anew. Duration 15–480 minutes in 5-minute steps; capacity 1–100. A class's capacity is copied from its type when created and never follows later type changes. Coaches are any Account with the coach role (picked from the Accounts list); a coach who later loses the role stays on the class until edited.
    - **Deferred:** the class level (needs Levels, T19) and the club default pay rate per class type (coach pay).
    - **Checks in one place:** duration and "at least one coach" are checked only by the operations' input schemas, which both REST and MCP apply. The service copies of those checks were removed after mutation testing showed they could never fail.
    - **Found by the tests:** the class form pushed an archived type into the list it got from the API; it now copies the list first.
    - **Verified in the browser** at 375×812 against the real API: the empty list, a class added through the form (the capacity followed the type from Private to Group, then stayed), Group archived and gone from the new-class picker but kept and labelled on its class, a duplicate type name explained, the API's own 422 for 52 minutes shown at the duration field, the class archived and hidden from the list.
    - **Mutation checks:** 20 API and 16 web mutations. All real ones fail a test; the one survivor was the duplicate coach-count check, now removed.

* [x] **T18: Membership types** (CAT-3)
  - Acceptance:
    - Owner-only create, edit and archive.
    - `period` and `pack` fields validated by kind.
    - Allowed class types.
    - Delete is blocked once the type is in use.
  - Verify: tests that staff are forbidden and that validation applies per kind.
  - Files: `modules/catalog/membership-types.ts`, admin UI
  - Notes (done 2026-12-13):
    - **Files:** `modules/catalog/membership-types.ts` (service) with its operations in `modules/catalog/operations.ts`; migration `0008_membership_types` (`membership_types`, `membership_type_class_types`). Pages are `views/admin/classes/MembershipTypesView.vue` and `MembershipTypeFormView.vue`, a third **Keanggotaan** tab beside the classes and class types (`/admin/classes/memberships`, so the **Kelas** nav item stays current), not a separate admin UI. `components/money.ts` turns typed prices into minor units in the club currency.
    - **API:** `membershipTypes.list|get` (owner and staff), `membershipTypes.create|update|archive|delete` (owner only). Delete is `POST /admin/membership-types/delete` and is `destructive`, so MCP asks for `confirm: true`.
    - **Decisions within the spec:** the kind is fixed at creation, so a period type never becomes a pack with invoices already made from it. Fields of the other kind are refused, not dropped; `weeklyCap: null` is accepted for any kind because it means "no cap". Staff may read the types, since T20 has them assign Memberships. Limits: price 0–10¹² minor units, weekly cap 1–14, credits 1–500, valid days 1–1095, at most 50 class types. `period` is always `month` in v1, so it is stored, not asked.
    - **"In use":** the service has `registerUsage(check)`; T20's memberships module registers its count there, so catalog does not depend on memberships. Until then every type is unused and can be deleted.
    - **Verified in the browser** at 375×812 against the real API as owner: a monthly type with a cap and a pack added through the form (the price preview reads `Rp 450.000`), the pack's price edited, the pack deleted after the confirmation; then as staff: the list without links or the add button, the new-type page sends them back to the dashboard, and a direct create is 403. Found and fixed: the **Kelas** nav item was not highlighted on these pages (route names now start with `admin.classes.`), and a long name pushed the price onto its own line.
    - **Mutation checks:** 24 API and 25 web mutations (including the money helper), all caught. One survivor (a pack sent `weeklyCap: null` was refused) led to a test; that behaviour is correct as written.

* [x] **T19: Levels, skill categories and skills** (CAT-4)
  - Acceptance:
    - Ordered Levels with reordering.
    - Skill categories.
    - Skills, each in a category and optionally linked to a Level.
    - Admin UI.
    - Classes get their optional Level (CAT-2, deferred from T17): a nullable `level_id` on `classes`, editable on the class form.
  - Verify: integration tests.
  - Files: `modules/catalog/skills.ts`, admin UI
  - Notes (done 2026-12-13):
    - **Files:** `modules/catalog/skills.ts` (service) and `modules/catalog/skill-operations.ts` (13 operations, mounted by `skillRoutes`); migration `0009_levels_and_skills` (`levels`, `skill_categories`, `skills`, and `classes.level_id`). Pages are `views/admin/skills/`: `SkillsView` (grouped by category, level filter, inline form), `NamedListView` (shared by Levels and Categories, with `kind` as a route prop) and `SkillTabs`. A **Keterampilan** nav item follows **Kelas** (in **Lainnya** on phones). The class form has a level picker and the class list shows the level.
    - **API:** `levels.list|create|update|reorder|archive`, `skillCategories.list|create|update|archive`, `skills.list|create|update|archive`, all owner and staff and all MCP tools. `skills.list` filters by `categoryId` or `levelId` (`none` for skills without a level). `classes.create|update` take an optional `levelId` (`null` clears it).
    - **Decisions within the spec:** archive instead of delete, as for classes. Unique names: levels and categories club-wide, skills within their category. Reorder sends the full list of active level ids, checked against the database (missing, extra or repeated ids are refused), and is audited as a before and after order. Archived levels always list after active ones; a restored level goes last. Reordering uses up and down buttons (keyboard and screen-reader friendly, no drag-and-drop package). Archiving a category does not archive its skills.
    - **Coaches** cannot read these yet; T21 adds what the skill sheet needs.
    - **Verified in the browser** at 375×812 against the real API as staff: four levels added, one moved up and one archived; categories and skills added; skills grouped, filtered by "no level", and a duplicate name in a category explained; a class saved with a level that then shows on the class list. Found and fixed: rows with long names pushed their buttons onto a second line.
    - **Mutation checks:** 20 API and 25 web mutations. One survivor showed that re-numbering archived levels on reorder did nothing (they already list last), so that code was removed; another led to a test that a skill without a category is not sent.

## Phase 3 — Memberships and progress

- [x] **T20: Membership assignment** (MSH-1…4)
  - Acceptance:
    - Staff assign, edit and end Memberships.
    - The first assignment activates a pending Member.
    - Assigning emits `membership.assigned`.
    - Nightly job sets Members with no current Membership to `inactive`.
    - Member detail UI shows Memberships.
    - Register the Membership count with `membershipTypes.registerUsage` (T18), so a used membership type can no longer be deleted.
    - Only non-archived membership types can be assigned.
  - Verify: tests cover activation, the inactive job (run twice) and the emitted event.
  - Files: `modules/memberships/*`, `apps/web/src/routes/admin/members/[id]/memberships.vue`
  - Notes (done 2026-12-13):
    - **Files:** `modules/memberships/{schema,service,operations}.ts`, migration `0010_memberships`; `members/service.ts` gains `statusOf` and `setStatus`. The UI is a **Memberships** section on the admin member page, `components/members/MemberMemberships.vue`, not a separate route.
    - **API:** `memberships.list` (`GET /admin/memberships?memberId`), `memberships.assign` (`POST /admin/memberships`) and `memberships.update` (`PATCH /admin/memberships {id, startDate?, endDate?}`, `endDate: null` reopens a period Membership). Assign and update answer with the Membership (with `state` upcoming, current or ended), the Member's status and whether it was just activated. All owner and staff, all MCP tools, both writes audited.
    - **Decisions within the spec:** a Member stays active while any Membership has not ended, upcoming ones included (otherwise the nightly job would lapse someone who has paid for next month). Re-opening or extending a Membership, or a new one, re-activates an inactive Member. A pack's end is start + valid days − 1, copied at assignment, movable but never empty; a pack takes no end date when assigned. The type is fixed and there is no delete: end a Membership instead. The event is emitted inside the transaction, so a failing in-transaction handler (billing, T30) undoes the Membership and the activation. The job (`memberships.lapse`, daily 00:15) lapses as of its slot's date, not the clock's, and only touches `active` Members.
    - **Tests:** the web suite had unhandled errors from earlier tasks: the forgot-PIN and login tests landed on pages whose requests were not mocked, and the layout tests made a real request to port 3000. Each now has a mock, and the run is clean.
    - **Still deferred:** the member list's Membership-type filter (from T14), now added to T23.
    - **Verified in the browser** at 375×812 against the real API as staff: a pending kid was given a 90-day pack, whose end date was shown before saving; the badge turned Active and the pending hint went away. A monthly one was added, an end before its start was explained at the field, and ending it today kept it current (the end day counts).
    - **Mutation checks:** 20 API and 15 web mutations, all caught. Survivors on the way led to tests that the job uses its slot's date (a run just after midnight, before 00:15), that "today" is the club's and not the browser's UTC date, and that the member page's badge follows the section.

- [x] **T21: Progress** (PRG-1…3)
  - Acceptance:
    - Coach and staff set a Member's Level and skill statuses with a note, with history appended.
    - Coaches can read the Levels, skill categories and skills they need for the skill sheet (T19's operations are owner and staff only).
    - Coach UI shows a Member's skill sheet.
    - Holder progress view shows the current Level, skills grouped by category, and a timeline. The attendance section is added in T25.
  - Verify: tests that holders have read-only access and that history is appended.
  - Files: `modules/progress/*`, `apps/web/src/routes/{coach,holder}/progress*`
  - Notes (done 2026-12-13):
    - **Files:** `modules/progress/{schema,service,operations}.ts`, migration `0011_progress` (`member_levels`, `member_level_history`, `member_skills`, `member_skill_history`); `SKILL_STATUSES` in `@gsa/shared`. UI: `components/progress/{SkillSheet,ProgressTimeline}.vue`; `views/coach/MembersView` (a new **Anggota** coach nav item), `views/progress/MemberProgressView` (coach at `/coach/members/:id`, staff at `/admin/members/:id/progress`, linked from the member page) and `views/holder/ProgressView` (`/members/:id/progress`, linked from the holder's member page).
    - **API:** `progress.members` (`GET /progress/members?q`), `progress.get` (`GET /progress?memberId`, the sheet), `progress.history` (`GET /progress/history?memberId`), `progress.setLevel` (`POST /progress/level`, `levelId: null` clears) and `progress.setSkill` (`POST /progress/skill`). Coaches, staff and the owner; holders also read the sheet and history of their own Members (404 for others). All five are MCP tools.
    - **Decisions within the spec:** coaches can reach every Member, since rosters do not exist yet; T23 links the roster to the sheet. Coach search leaves the parent's phone out (`members.search` gained `byPhone: false`) and returns only name, number, status and Level. Coaches get the Levels and Skills through the sheet, not through T19's admin operations. A save with the same value and no note records nothing, so retries over MCP are harmless; it is still audited as a call, without a change. One timeline merges Level and skill history, newest first. The holder sees achievements only, without who recorded them.
    - **Verified in the browser** at 375×812 against the real API: a coach found a kid by name (not by the parent's phone), set Level 1 with a note, and marked a skill achieved with a note for the family; the sheet narrowed to Level 1 and the timeline showed both. Signed in as the parent: the read-only sheet, the achievement and its note, and a 403 from the coach search.
    - **Mutation checks:** 21 API and 27 web mutations, all caught. Survivors on the way led to tests for the order of two changes in the same moment, and for timeline dates in the club's timezone when it differs from the device's.

**▶ Checkpoint C**

## Phase 4 — Scheduling

- [x] **T22: Sessions and week grid** (SCH-1, SCH-2)
  - Acceptance:
    - Session CRUD with coaches (one or more).
    - Week grid (Mon–Sun, club timezone) with previous/next week navigation.
    - Create a session from a class with its defaults applied.
    - Delete only when the session is `scheduled` and has no attendance.
  - Verify: tests that times are stored in UTC and that the week query respects timezone boundaries; Vitest test of the grid.
  - Files: `modules/scheduling/{schema,service,operations}.ts`, `apps/web/src/routes/admin/schedule/*`
  - Notes (done 2026-12-13):
    - **Files:** `modules/scheduling/{schema,service,operations}.ts`; migration `0012_class_sessions` (`class_sessions`, `session_coaches`). The table is `class_sessions` because `identity` already has the sign-in `sessions` table; the first generated migration pointed the coach table at that one and was redone before commit. The catalog service now exposes `checkCoaches`. Pages are `views/admin/schedule/` (`ScheduleView`, the week grid on **Jadwal**; `SessionFormView` at `/admin/schedule/new?date=` and `/admin/schedule/:id`).
    - **API:** `sessions.week` (`GET /admin/sessions?week=` any day of the week, default today in club time → `startDate`, `endDate`, `timezone`, items), `sessions.get`, `sessions.create` (`POST /admin/sessions`), `sessions.update` (`PATCH`) and `sessions.delete` (`POST /admin/sessions/delete`, destructive). Each session carries club-local `date`, `startTime`, `endTime` and UTC `startsAt`, `endsAt`. All owner and staff, all MCP tools, writes audited.
    - **Decisions within the spec:** times are entered as a club-local date, start and end on the same day (15 minutes to 8 hours); the end defaults to the class's duration, capacity and coaches to the class's. Moving a session keeps its length. A cancelled session is final; a completed one stays editable for corrections. Delete refuses anything not `scheduled` (409 `not_deletable`); attendance does not exist yet, see T25. The grid lists days one under another on phones and as seven columns on wide screens, with the week in the URL (`?week=`).
    - **Also fixed (T20):** `memberships.update` is now destructive, so changing a Membership's dates (ending it) needs `confirm: true` over MCP, as MCP-4 asks. Tested.
    - **Verified in the browser** at 375×812 and 1280×800 against the real API as staff: today's session on its club-local day; next week, a private session added from Tuesday's **+** with its class's defaults (1 hour, capacity 1, its coach); an end before the start explained at the field; the end moved; the session deleted after the confirmation. Found and fixed: the coach list said "Default coaches" (the class form's wording), and on wide screens the weekday names wrapped (now short).
    - **Mutation checks:** 22 API and 29 web mutations, all caught. Survivors on the way led to tests for the order of sessions of different classes, the message for an end before the start, and that an invalid date from the link or an end past midnight keeps **Jadwalkan** disabled.

- [x] **T23: Member assignment and coach/holder schedule views** (SCH-4, SCH-5)
  - Acceptance:
    - Assign and unassign Members.
    - Pending Members blocked; Private sessions limited to 1 Member.
    - Warnings for over capacity and for no covering Membership.
    - Coach "my sessions" view and holder "upcoming" view.
    - The admin member list filters by Membership type (deferred from T14 and T20).
    - From the coach's session roster, link each Member to their skill sheet (`coach.members.detail`, T21). Coach search (`progress.members`) reaches every Member until then; decide whether to narrow it to the coach's rosters.
    - Add `session_members` (T22 left it out) and show each session's Member count against its capacity on the week grid and the session page.
  - Verify: tests for each rule; authorization tests (a coach sees only their own sessions).
  - Files: `modules/scheduling/assignment.ts`, `apps/web/src/routes/{coach,holder}/schedule.vue`
  - Notes (done 2026-12-13):
    - **Files:** `modules/scheduling/assignment.ts` (rules, coach and holder schedules), `session_members` in `modules/scheduling/schema.ts` (migration `0013_session_members`, cascading with its session); `memberships.covered` and `memberships.holdersOf`; the `membershipTypeId` filter on `members.list`; the photo check for coaches in `members/operations.ts`. Pages: `components/schedule/SessionRoster.vue` on the session page, `views/coach/ScheduleView.vue` (**Jadwal** for coaches), `views/holder/ScheduleView.vue` (**Jadwal** for holders), the type filter on `views/admin/MembersView.vue`; `components/schedule/dates.ts` holds the club-date formatting the grid used.
    - **API:** `sessions.assignMember` (`POST /admin/sessions/members` → session with roster, `added`, `warnings`), `sessions.unassignMember` (`POST /admin/sessions/members/remove`, destructive), `sessions.get` now returns the roster (each Member with `covered` and `avatarUrl`), every session view has `memberCount`; `GET /coach/sessions` (`sessions.mine`) and `GET /sessions/upcoming` (`sessions.upcoming`), not MCP tools since coaches and holders are not admins; `GET /admin/members?membershipTypeId=`.
    - **Decisions within the spec:** Private means the seeded `private` class type. Coverage is judged on the session's club-local date: a Membership started on or before it and not ended, whose type covers the class type; a pack's credits are not checked until attendance (T25). Warnings are worked out after the change, so adding someone to an already over-full session still says so. "Upcoming" is not yet ended and starting within 28 days, including a session under way and cancelled ones (shown as such). Holders see only their own Members' names in a session. Coaches see each Member's photo for any session they coach, which the spec promised once rosters existed. The roster sits above the session's details, since adding Members is the more frequent job. Coach search (`progress.members`) still reaches every Member, not just the coach's rosters: coaches stand in for each other (needs-cover, T27), and the search shows no contact details.
    - **Verified in the browser** at 375×812 against the real API: staff filled a two-place group session with three Members from the search (the pending Member shown but not pickable; the over-capacity warning on the third), and gave a private session its one Member, warned of no covering Membership, after which the search is gone. As the coach, both sessions with their Members, a Member opening their skill sheet; as the holder, both sessions naming the right children; as staff, the member list narrowed by membership type. Found and fixed: the roster was below the whole edit form on a phone. The photos on the coach's chips are covered by tests only (the seeded Members had none).
    - **Mutation checks:** 40 API and 36 web mutations, all caught. Survivors on the way led to tests for each Member's own coverage, the coverage lookup returning only the Members asked about, a session exactly at capacity not shown as over, a slower older search answer, search waiting for typing to pause, club dates when the browser is west of UTC, and photo access for a former coach and for a coach whose session has other Members. Four empty-list guards turned out equivalent (this Drizzle turns `inArray(x, [])` into false) and were removed.

- [x] **T24: Clone with preview** (SCH-3)
  - Acceptance:
    - Select sessions, then choose dates or "weekly until X".
    - The preview lists conflicts: coach or Member double-booked, coach on leave, over capacity.
    - Confirming creates independent copies in one transaction.
  - Verify: unit tests of conflict detection; integration test that the copies are independent.
  - Files: `modules/scheduling/clone.ts`, `apps/web/src/routes/admin/schedule/CloneDialog.vue`
  - Notes (done 2026-12-13):
    - **Files:** `modules/scheduling/clone.ts` (plan, conflicts, clone); the scheduling service exposes `span`. Pages: selection on the week grid (`ScheduleView`: **Salin sesi**, tap sessions, **Lanjut**) and `views/admin/schedule/CloneView.vue` at `/admin/schedule/clone?ids=&week=`, a page rather than a dialog so it fits a phone.
    - **API:** `sessions.clonePreview` (`POST /admin/sessions/clone/preview`) and `sessions.clone` (`POST /admin/sessions/clone`), both `{ sessionIds, dates }` or `{ sessionIds, until }`, both returning the copies with their conflicts (`coach_busy`, `member_busy`, `coach_on_leave`, `over_capacity`); the clone adds each copy's id and audits the created ids. Both MCP tools, not destructive.
    - **Decisions within the spec:** each session goes to each chosen date; weekly goes to the source's weekday every week after it up to the end date. Copies keep club-local times, class, capacity, coaches and Members and start `scheduled`, whatever the source's status. Conflicts count overlaps with live sessions and with the other copies, both ways; touching is not a clash; a copy on its source's own day clashes with the source. Conflicts warn; staff decide. No stored preview: the clone recomputes the plan, and the page drops the preview whenever the input changes, so staff confirm what they saw. Limits are 50 sessions, 60 dates, 500 copies, 365 days ahead. Cancelled sources, archived classes and coaches who lost the role are refused. **Coach on leave** is detected through an `onLeave` check that has nothing to ask until leave notices exist (T27).
    - **Verified in the browser** at 375×812 against the real API as staff: chose this week's two sessions on the grid (the bar stays above the bottom navigation), copied them weekly to 28 December, saw five copies with the one on 21 December flagged because the coach already teaches then, confirmed, and landed on the first copy's week with "5 sessions created" and the copies carrying their Members.
    - **Mutation checks:** 35 API and 28 web mutations caught. Survivors led to tests for roster order, sessions touching or after the copy, class-name order of same-time copies, copies that only touch, the audit of created ids, a bad "created" count in the link, and a link where some sessions are gone. A bug found on the way: dates were sorted before being checked, so an error pointed at the wrong date. Equivalent and kept: the coach and Member id filters in the busy lookup (they narrow the query; conflicts are only reported for the copy's own people). Equivalent and simplified: the end-date check on the page (a date input holds a full date or nothing).

- [x] **T25: Attendance** (SCH-6, PRG-3 attendance part)
  - Acceptance:
    - Mobile attendance sheet for coaches (and staff): present/absent with a remark.
    - Submit sets the session to `completed` and emits `session.completed`.
    - Staff can edit later, with an audit entry and `attendance.changed`.
    - Holder views show remarks.
    - Add the attendance history with remarks to the holder's progress page (`views/holder/ProgressView.vue`, T21), as PRG-3 asks.
    - `sessions.delete` (T22) refuses only non-`scheduled` sessions; also refuse one with attendance (SCH-2). Submitting attendance moves a session to `completed`; a completed session stays editable (T22).
    - The sheet lists the session's `session_members` (T23); attendance for a Member who is not on the roster is out of scope unless the spec says otherwise. `AssignmentService.roster` already gives each Member's `covered` flag for the session date.
  - Verify: tests that only an assigned coach or staff can submit, and that events are emitted; Vitest test of the sheet.
  - Files: `modules/scheduling/attendance.ts`, `apps/web/src/routes/coach/attendance/*`
  - Notes (done 2026-12-13):
    - **Files:** `modules/scheduling/attendance.ts` (sheet, submit, staff edits, history) and `attendance-operations.ts`; `attendance` table (migration 0014, one row per session and Member). Web: `views/attendance/AttendanceView.vue` (one page for coaches at `/coach/sessions/:id/attendance` and staff at `/admin/schedule/:id/attendance`), `components/progress/AttendanceHistory.vue` on the progress pages (holder, coach, staff), links from the coach's schedule and the session page.
    - **API:** `attendance.get` (`GET /sessions/attendance?id=`), `attendance.submit` (`POST /sessions/attendance`, owner, staff, coach), `attendance.update` (`PATCH /sessions/attendance`, owner and staff), `attendance.history` (`GET /members/attendance?memberId=`, holders only their own Members, newest first, at most 100). All MCP tools. Events `session.completed { sessionId }` and `attendance.changed { sessionId, changes: [{ memberId, before, after }] }`, both emitted inside the transaction, so an in-transaction handler that throws rolls the submission back.
    - **Decisions within the spec:** a coach reaches only the sessions they coach (others 404). Attendance opens at the start time and is submitted once, with every Member marked; nobody in the session is fine. Coaches cannot change it afterwards; staff can, sending only what changes, and may mark a Member added since. `attendance.changed` fires for every edit that changed something, remarks included (`before` equals `after` then), and the audit holds each Member's status and remark before and after. A marked Member cannot be removed from the session (409 `has_attendance`). Deleting a session already needs it `scheduled`, which a session with attendance never is, so no second check. The coach's list keeps unsubmitted sessions from the last 14 days, so a coach can take attendance after class. Members flagged "no membership covers this date" can still be marked; billing flags them (T30).
    - **Verified in the browser** at 375×812 against the real API: the coach saw yesterday's session with **Take attendance** (and none on a future one), marked one Member absent, added a remark, marked the rest present and submitted; the sheet turned read-only. Staff opened it from the session page, changed the absent Member to present with a remark and saved. The holder saw the attendance and the remark on their child's progress page.
    - **Mutation checks:** 38 API and 35 web mutations caught. Survivors led to tests for a status change with the same remark, the audit's absent count, the saved notice clearing on a new mark, and an unknown error code. Equivalent and simplified: the page's "not started" check no longer looks at submission (a submitted session has started), and readiness no longer repeats the start check (the button only shows after the start); the history mapping no longer filters sessions the foreign key guarantees.

- [x] **T26: Cancel and session reminders** (SCH-7, SCH-9)
  - Acceptance:
    - Cancel sends notices to coaches and holders (one per holder).
    - Reminder job runs `session_reminder_hours` ahead, with dedupe per session per recipient.
  - Verify: job run-twice test; a holder with 2 kids in the session gets 1 message.
  - Files: `modules/scheduling/{cancel,jobs}.ts`, templates
  - Notes (done 2026-12-13):
    - **Files:** `modules/scheduling/notices.ts` (cancel and reminders in one place, sharing the recipient lookups) instead of separate `cancel.ts` and `jobs.ts`; job `sessions.remind` registered in `app.ts`. The templates already existed (`session.cancelled`, `session.reminder`, `session.reminderCoach`), so no message type was added. Web: **Cancel session** on the session page (`SessionFormView`).
    - **API:** `sessions.cancel` (`POST /admin/sessions/cancel`, `{ id, reason? }`, owner and staff, destructive), returning the session with its roster and `notified`, the number of messages queued. Audited with the reason and that number.
    - **Decisions within the spec:** completed sessions cannot be cancelled (409 `not_cancellable`), so SCH-7's "excluded from pay and credits" holds without undoing anything. No notices for a session that has already ended. Notices are queued in the same transaction as the cancel. Dedupe keys: `session:<id>` for the notice (one per account, so a coach who is also a holder in it hears once), `session:<id>:<startsAt>` for reminders (a moved session is reminded about again). The job runs every 15 minutes from the tick's own time, so a session that has just started is not reminded about. The reason is kept in the audit only, not on the session. An empty reason leaves a trailing space after "dibatalkan." because the template's `{reason}` follows a space.
    - **Not built:** a place for the owner to change `session_reminder_hours` in the app; it is set through `settings.update` (REST or MCP) until a settings page exists. No task in this list builds that page yet.
    - **Verified in the browser** at 375×812 against the real API: one reminder run queued three messages for a session the next day (one holder with two children named together, another holder, the coach). Staff cancelled it from the session page with a reason; the page said three messages were going out and showed the session as cancelled with its Members, and the outbox held one notice each for the coach and the two holders, with the reason.
    - **Mutation checks:** 32 API and 13 web mutations caught. Survivors led to tests for dates when the server is west of UTC (the formatter is now built per call, so the test can change the timezone), coaches of another session hearing nothing, the count after a rerun, cancelled and completed sessions inside the window, reminding from the tick's time rather than its slot, and the error clearing after a failed try.

- [x] **T27: Leave notices and needs-cover** (SCH-8)
  - Acceptance:
    - Coach submits a single-day, day-range or hour-range notice, and can withdraw a future one.
    - Staff get a WhatsApp alert.
    - Overlapping sessions are flagged; the flag clears when the coach is unassigned or the session is cancelled.
    - Flag visible in the week grid.
    - Pass the leave check to `createCloneService({ onLeave })` in `app.ts` (T24), so the clone preview flags `coach_on_leave`; it is called with the coach's id and the copy's UTC start and end.
    - Cancelling (T26, `notices.cancel`) emits no event: clear `needs_cover` there, in the same transaction, or have needs-cover readers ignore cancelled sessions.
  - Verify: unit tests of the overlap matrix for the three range kinds; integration tests that flags set and clear.
  - Files: `modules/scheduling/leave.ts`, `apps/web/src/routes/coach/leave.vue`
  - Notes (done 2026-12-13):
    - **Files:** `modules/scheduling/leave.ts` (span, needs-cover lookup, the week's leave, the service) and `leave-operations.ts`; `leave_notices` table (migration 0015). Sessions gain `onLeave` (in `service.ts`), the week gains `leave`. Web: `views/coach/LeaveView.vue` at `/coach/leave` (the nav item already existed); the admin week grid marks **Needs cover** and lists the week's leave; the session page names the coaches on leave and tags them in the coach list.
    - **API:** `leave.create` (`POST /coach/leave`, `{ kind: day | days | hours, date, endDate?, startTime?, endTime?, reason }`), `leave.mine` (`GET /coach/leave`), `leave.withdraw` (`POST /coach/leave/withdraw`, `{ id }`): coach only, so not MCP tools. `create` returns the notice and the sessions that now need cover, and audits the span, reason, session ids and how many were alerted; `withdraw` audits the notice it removed. `sessions.week` returns `leave` (notices overlapping the week, with coach and reason) and every session view has `onLeave` (its coaches with leave during it, scheduled sessions only). The clone service gets `onLeave` in `app.ts`.
    - **Decisions within the spec:** needs-cover is derived, not a stored flag, so it clears on unassign, cancel (the T26 carry-over), completion and withdrawal without anyone writing to it; a session added during the leave is flagged too. A notice may be under way but not over, at most a year ahead; ranges are 2–60 days; a reason is required (200 characters). Withdrawing deletes the notice (the audit log keeps it) and tells nobody; only the coach's own, before it starts (409 `leave_started`). The alert goes to the owner and staff, never the coach themself, once per notice (dedupe `leave:<id>`), and links to the week of the leave's first day. The `leave.notice` template has no `{reason}`, so staff see the reason on the week grid, not in the message; no message type was added or changed. The coach list of the session form tags who is on leave.
    - **Verified in the browser** at 375×812 against the real API: Coach Budi gave a day's leave for a Monday; the page listed his two sessions that day as needing cover (not Coach Citra's session in between), and the outbox held one alert each for the owner and staff with both sessions and the week link. He added an hours leave for Wednesday and withdrew it. Staff saw "Coaches on leave this week" with the reason and **Needs cover** on Budi's two sessions; the session page said who was on leave and tagged him; after Citra replaced him on one session, only the other stayed flagged. Checked in Indonesian too.
    - **Mutation checks:** 52 API and 40 web mutations. Survivors led to tests for leave touching a session's end, the clone check's own coach and boundaries, an Account with both owner and staff roles (one alert), the alert count, a time range with only the end filled, a withdrawal error clearing, the date field's width, and the empty message with notices shown. Equivalent and simplified: counting alerts by enqueue result (a new notice is never deduped), and the explicit plural count on "need cover" (vue-i18n picks the form from `n`). Kept as defensive: the 404 for a coach Account that does not exist (the actor always does).

**▶ Checkpoint D**

## Phase 5 — Billing and coach pay (two parallel tracks)

- [x] **T28: Invoices and payments** (BIL-1, BIL-2, BIL-8)
  - Acceptance:
    - Invoice and line tables, with `INV-YYYY-NNNN` sequence numbers.
    - Manual invoice create and edit.
    - Issue, void, and record payment (partial payments allowed).
    - Status and balance derived from payments.
    - Admin invoice list (filters: status, overdue) and detail page.
  - Verify: tests for numbering across a year boundary, partial→paid, and that void is excluded from totals.
  - Files: `modules/billing/{schema,invoices,payments,operations}.ts`, `apps/web/src/routes/admin/invoices/*`
  - Notes (done 2026-12-13):
    - **Files:** `modules/billing/schema.ts` (`invoices`, `invoice_lines`, `payments`; migration 0016), `invoices.ts` (the service, payments included, so no separate `payments.ts`), `operations.ts`. Web: `views/admin/billing/InvoicesView.vue` (`/admin/billing`, the existing nav item), `InvoiceView.vue` (`/admin/billing/:id`), `InvoiceFormView.vue` (`/admin/billing/new` and `/:id/edit`), `components/billing/InvoiceStatus.vue`; `errorPath` in `api/errors.ts` (with its first tests).
    - **API:** `invoices.list` (`GET /admin/invoices`: `status`, `overdue`, `accountId`, `q`, `limit`, `offset` → `{ items, total, sums }`), `invoices.get` (`GET /admin/invoices/one`), `invoices.create` (`POST /admin/invoices`), `invoices.update` (`PATCH /admin/invoices`), `invoices.issue` (`POST /admin/invoices/issue`), `invoices.void` (`POST /admin/invoices/void`, destructive), `invoices.pay` (`POST /admin/invoices/payments`). Owner and staff; all MCP tools; each audited with status, number and totals before and after. Details carry lines (with Member), payments (with who recorded them) and the Account's Members for the line picker. The event `invoice.issued` is declared and emitted.
    - **Decisions within the spec:** numbered on issue, by club-local issue year (max seq + 1 in the issuing transaction; unique `(year, seq)` and `number`); `paid` and overdue are derived in SQL, not stored. A total below 0 cannot be issued; zero is paid at once. No overpayment and no payment edits or deletes; payment dates not in the future. A paid invoice cannot be voided or edited; a partly paid one can be voided (its payments then stop counting, and the confirmation says so). An issued invoice's lines can change but not below what is paid. Phone search accepts "0813…" and "+62 813…". The family is chosen through a Member search, and a new line defaults to the chosen Member (or the only Member).
    - **Verified in the browser** at 375×812 against the real API: the list with sums, tabs, an overdue invoice in red with what is left; recorded the rest of a part-paid invoice with **Seluruh sisa** and it became **Lunas** without edit or void; created an invoice for Zahra's family with a discount line (total Rp 135.000), saved and issued it (INV-2026-0003, due in 7 days), voided it through the confirmation, and saw the sums leave it out; edited a draft's amount. Fixed on the way: the number and due date line was cut off on a phone, so it now wraps.
    - **Mutation checks:** 51 API and 42 web mutations. Survivors led to tests for a draft with a negative total not counting as paid, due today not being overdue, paid invoices not being overdue, payment order by paid date, fractions and huge amounts refused by the service itself (the REST schema already refuses them), lines alone keeping the due date, a field error clearing after success, the void confirmation closing after a failure, a blank description, the only Member preselected on a new line, and `errorPath` taking the first issue. Equivalent and simplified: the "Membership without a Member" check (the lookup already fails) and the minus sign when loading a discount (`toMajor` keeps it).

- [x] **T29: Billing-day run** (BIL-3, BIL-4, BIL-5)
  - Acceptance:
    - Daily job, active only on `billing_day`.
    - One invoice per Account per period (unique constraint).
    - Prorated invoice when a mid-period Membership is assigned.
    - Sibling discount lines.
    - Period Memberships come from `memberships` (T20): a month is billed while the Membership has started and its end date (the last day that counts) is empty or in that month or later.
    - Invoices from T28 (`createInvoicesService` in `modules/billing/invoices.ts`): lines have `kind` `period` and `discount` here (the service's `saveLines` writes `manual` only, so add a way to pass the kind). "Once per Account per period" needs its own constraint, e.g. a `period` column on `invoices` with a unique `(account_id, period)`. Issue through the same numbering (`issueIn`) so `invoice.issued` fires.
  - Verify: table-driven unit tests for proration and the sibling discount (1, 2 and 3 kids; adult plus kids; kid with a pack); job run-twice test.
  - Files: `modules/billing/{billing-run,proration,sibling-discount}.ts`, tests
  - Notes (done 2026-12-13):
    - **Files:** `modules/billing/proration.ts` (`chargesOnAssign`, `chargeFor`), `sibling-discount.ts`, `billing-run.ts` (the run, the assignment hook, `periodToRun`, line wording); `invoices.ts` gains `generate` (an issued invoice from given lines in the caller's transaction) and keeps line kinds and periods on edit; schema: `invoices.period_start` with unique `(account_id, period_start)`, `invoices.created_by` nullable (the run), `invoice_lines.period_start` (migration 0017). Shared: `billingPeriodOf(date, billingDay)`. `app.ts` subscribes to `membership.assigned` (in transaction) and registers `billing.run` (daily 00:30). Platform: `runMigrations` turns foreign keys off around the migrator and checks them after (0017 rebuilds `invoices`; with them on, the drop would have deleted every invoice line).
    - **API:** no new operations: the run is a job, and the assignment invoice comes with `memberships.assign`. Both show in `invoices.*` with lines of kind `period` and `discount`. No message type added.
    - **Decisions within the spec:** see the SPEC notes under BIL-3…5. In short: dedupe per Membership and period through period lines (so assigning on the billing day before the run, or a back-dated assignment, never double-bills), plus the unique per Account and period for the run; a back-dated Membership catches up in one invoice; a late run catches up after downtime; the discount is per invoice, so assignment invoices are never discounted.
    - **Verified in the browser** at 375×812 against the real API, with billing day 13: three Memberships back-dated to 13 November each got one invoice catching up November and December; a Membership starting 20 December got a prorated one (24/31 days); the January run issued one invoice per Account, with Ayu's 10% sibling discount on Ibu Sari's (Rp 1.170.000), adult not discounted, due in 7 days. Lines wrap cleanly on a phone.
    - **Mutation checks:** 41 API mutations. Survivors led to tests for the run's start-date rule (hidden by dedupe until an assignment invoice is voided), who created an assignment invoice, a name tie decided against id order, editing a catch-up invoice keeping each period, and an edited discount line becoming manual. Earlier, both new migration tests failed without the foreign-key fix.

- [x] **T30: Packs and credit ledger** (BIL-6, BIL-7)
  - Acceptance:
    - On `membership.assigned` for a pack: issued invoice plus credit grant.
    - On `session.completed` / `attendance.changed`: consume a credit, or reverse one, from the soonest-expiring eligible pack.
    - `absent_consumes_credit` honoured.
    - The pack invoice uses T28's invoices with a `pack` line (`membershipId` set) and is issued in the same transaction as the assignment: call `invoices.generate(tx, { accountId, createdBy, periodStart: null, lines })` (T29), as `billingRun.onAssigned` does for period kinds; that handler already ignores packs.
    - Flag `attended_without_membership`.
    - Subscribe to `membership.assigned` (T20) with `phase: 'inTransaction'`: the payload has `kind`, `startDate` and `endDate` (a pack's end is set at assignment and is when its credits expire). A pack's end date can later be moved by staff (`memberships.update`); decide whether that moves the grant's expiry.
    - Subscribe to `session.completed` and `attendance.changed` (T25) with `phase: 'inTransaction'`. `session.completed` carries only `sessionId`: read its marks from `attendance` (status per Member). `attendance.changed` lists `{ memberId, before, after }`; `before` is `null` for a Member marked for the first time, and equals `after` when only the remark changed (no credit change then).
  - Verify: tests for the selection rule, correction producing a reversal, expiry, class-type eligibility, and the flag.
  - Files: `modules/billing/credits.ts`, tests
  - Notes (done 2026-12-13):
    - **Files:** `modules/billing/credits.ts` (the pack invoice and grant, `settle` for one Member's mark, `forMember`, `uncovered`) and `credits.test.ts`; schema `credit_entries` (kind `grant`/`consume`/`reverse`, amount, session, `reverses_id` unique) and `uncovered_attendance` (session, Member) in migration 0018; `operations.ts` gains `credits.list` (`GET /admin/credits?memberId=`) and `credits.uncovered` (`GET /admin/credits/uncovered`); `app.ts` subscribes to `membership.assigned`, `session.completed` and `attendance.changed` in the transaction. Web: `MemberMemberships.vue` shows "Sisa 7 dari 8 sesi" on each pack (red at 0).
    - **API:** two read operations, owner and staff, MCP tools. No message type added. New foreign keys are safe: sessions can be deleted only while scheduled, before any credit or flag exists.
    - **Decisions within the spec:** see the SPEC note under BIL-7. In short: a covering period Membership comes first (no credit); the soonest-ending eligible pack, then the earliest start; the pack's end date is its expiry, so moving it (`memberships.update`) moves the expiry; Free and Trial (not billable) never use a credit or get flagged; absences are never flagged; a correction keeps the credit when the new mark still uses that pack, and otherwise reverses it and chooses again; the flag is a row, set and cleared as marks change, and assigning any Membership re-settles that Member's flagged attendance (so a back-dated Membership, already billed by T29, clears it at once). `memberships.update` emits no event, so moving dates later does not re-settle. `onChanged` settles every change and relies on `settle` being idempotent (a remark-only change leaves the ledger alone).
    - **Verified in the browser** at 375×812 against the real API: Ayu had an 8-session pack and a stricter 4-session pack ending sooner. Present on 11 December and absent on 12 December both came from the 4-session pack: the member page showed "Sisa 8 dari 8 sesi" and "Sisa 2 dari 4 sesi". Both pack invoices showed under Tagihan (Rp 400.000 and Rp 220.000, due 20 Dec). Zahra, with no cover for Group, was flagged for both sessions in `credits.uncovered`.
    - **Mutation checks:** 40 mutations on `credits.ts`. Survivors led to two tests with two Members (each Member's credit and flag are their own; completing a session settles only its own marks; assigning one Member a pack leaves another's flag) and to dropping the redundant status filter in `onChanged`. One equivalent mutant is kept: the `pack` kind filter in `pickPack`, because a covering period Membership has already returned.

- [x] **T31: Holder billing view and invoice reminders** (BIL-9, BIL-10)
  - Acceptance:
    - Holder sees invoices, lines, balance and pack credits remaining.
    - "Invoice issued" message.
    - Due-before, due-day and overdue-every-N reminder job.
    - Pack credits: `credits.forMember(memberId)` (T30) gives each pack's name, start and end, granted, used and left; the holder route needs its own ownership check, as `credits.list` is admin-only.
    - Subscribe to `invoice.issued` (T28, `{ invoiceId, accountId }`, emitted inside the issuing transaction) for the "invoice issued" message. The billing run (T29) issues many at 00:30 and assignment invoices come with `memberships.assign`; both emit it. Run-made invoices have `created_by` null. Status is derived (`statusOf` in `invoices.ts`): remind only `issued` invoices with a balance, which already excludes paid and void ones.
  - Verify: test that a holder sees only their own invoices; job run-twice test; paid invoices get no reminders.
  - Files: `modules/billing/jobs.ts`, `apps/web/src/routes/holder/invoices*`
  - Notes (done 2026-12-14):
    - **Files:** `modules/billing/jobs.ts` (`reminderFor`, the rule; `createInvoiceMessages` with `onIssued` and `remind`) and `jobs.test.ts`; `invoices.ts` gains `mine` and `getMine`; `credits.ts` gains `forAccount`; `operations.ts` gains `holderBillingOperations` (`GET /invoices`, `/invoices/one`, `/invoices/credits`); `app.ts` subscribes to `invoice.issued` in the transaction and registers `billing.remind` (daily 09:00). Web: `views/holder/InvoicesView.vue` (the Invoices tab, which was a placeholder) and `InvoiceView.vue` (`/invoices/:id`), with `HolderBilling.test.ts`. The notice tests' outbox now reads only session messages.
    - **API:** three holder operations, not MCP tools. No message type added: the three templates were already in `messaging/templates.ts`.
    - **Decisions within the spec:** see the SPEC notes under BIL-9 and BIL-10. In short: holders see issued, paid and void invoices but never drafts; payments show without who recorded them; reminders at 09:00 club time; "before" only for an invoice issued before its window; a due date moved by staff restarts the reminders; downtime is caught up once per occasion; amounts in messages are what is left to pay.
    - **Verified in the browser** at 375×812 against the real API as holder Ibu Sari:
      - The Invoices tab showed Rp 819.355 left to pay: an overdue uniform invoice in red, a prorated monthly invoice, and a pack invoice with Rp 250.000 left. Zahra's pack showed 8 sessions until 8 Jan 2027. Neither the draft nor Pak Tono's invoice appeared.
      - The pack invoice page showed its line, totals and the BCA transfer. Pak Tono's invoice link answered "Tagihan ini tidak ditemukan".
      - The outbox held one "invoice issued" message per issued invoice, each to the right phone with its link; the draft sent none.
    - **Mutation checks:** 27 mutations. Survivors led to tests for the job's count, ordering by issue date, and a later failure in the issuing transaction removing the message. One check was dropped as redundant (`daysBefore > 0`). Three equivalent mutants are kept: `<` vs `<=` after the due-day return; the due-date filter in the query (an optimisation); and passing `tx` to `enqueue` (one SQLite connection, so it rolls back either way, as the test shows).

- [x] **T32: Coach rates and pay rows** (PAY-1, PAY-2)
  - Acceptance:
    - Owner-only default rate per class type, plus per-coach overrides.
    - On `session.completed`, write pay rows with a rate snapshot.
    - Skip coaches whose leave overlaps.
    - Recalculate when a session is edited or reopened.
    - Subscribe to `session.completed` (T25). Attendance edits (`attendance.changed`) do not change pay; a session cannot be reopened yet, so recalculation starts with session edits.
    - The leave check is `LeaveService.onLeave(accountId, startsAt, endsAt)` (T27). Withdrawn leave is deleted, so it never counts; leave given after a session was completed still overlaps it, so decide whether a recalculation should then drop the coach's row.
  - Verify: tests that a rate change leaves past rows unchanged, the leave skip, recalculation, and that staff cannot set rates.
  - Files: `modules/coach-pay/{schema,rates,pay}.ts`, admin rates UI
  - Notes (done 2026-12-14):
    - **Files:** `modules/coach-pay/schema.ts` (`class_type_rates`, `coach_rates`, `coach_session_pay`; migration `0019_coach_pay`), `rates.ts` (`list`, `setDefault`, `setCoach`, `rateFor`), `pay.ts` (`payFor`, `recalculate`, `forSession`), `operations.ts`, `pay.test.ts`. `scheduling/service.ts` now takes `events`, runs `update` in `events.transaction` and emits the new `session.updated`. `app.ts` subscribes pay to `session.completed` and `session.updated` in the transaction. Web: `views/admin/coaches/RatesView.vue` (the Coaches tab, which was a placeholder) with `Rates.test.ts`; i18n `rates.*`.
    - **API:** `rates.list` (`GET /admin/rates`, owner and staff), `rates.setDefault` (`PUT /admin/rates/default`) and `rates.setCoach` (`PUT /admin/rates/coach`), owner only, `rate: null` removes; `pay.session` (`GET /admin/pay/session?sessionId`). All MCP tools; writes audited with the rate before and after.
    - **Decisions within the spec:** see the SPEC note under PAY-2. In short: no rate means 0 marked `none`; scheduled length, not attendance; half-up rounding (the shared `prorate` refuses more than one hour, so pay has its own `payFor`); snapshot kept on edits unless the class type or coach changes, or the row had no rate; leave rechecked on every rewrite; rows keep their first `created_at`. Rates live on the admin Coaches tab, read-only for staff.
    - **Verified in the browser** at 375×812 against the real API: as owner, set Group to Rp 100.000 per hour and Coach Budi's Group rate to Rp 150.000; the coach cards showed "tarif khusus" and "bawaan". Submitting attendance for a 90-minute session wrote Budi Rp 225.000 and Citra Rp 150.000. As staff the page showed "Hanya pemilik yang dapat mengubah tarif." with no edit buttons, and a direct PUT answered 403.
    - **Mutation checks:** 26 mutations, all caught. Survivors on the first run led to tests that an edit keeps that session's own snapshot (not another's), that rows carry the session's new start, and that archived class types are listed last and marked. Writing the runbook showed that a 0 row with no rate would have kept 0 after the rate was set, so a `none` row now looks the rate up again (tested).

- [x] **T33: Weekly report and coach summary** (PAY-3, PAY-4)
  - Acceptance:
    - Report for any week: per coach, per class type, hours and earnings.
    - CSV export.
    - Monday 08:00 WhatsApp summary job.
    - Sum `coach_session_pay` (T32): one row per session and coach, with `starts_at` (UTC instant, indexed with `coach_id`), `class_type_id`, `minutes`, `rate_minor`, `rate_source` (`coach`, `default`, `none`) and `amount_minor`. Rows exist only for completed sessions and are rewritten on edits, so the report reads them as they stand. Show `none` rows so a missing rate is noticed. The admin Coaches tab (`views/admin/coaches/RatesView.vue`) holds the rates; the report gets its own page.
  - Verify: test that the report equals the sum of pay rows; CSV snapshot test; job run-twice test.
  - Files: `modules/coach-pay/{report,jobs}.ts`, `apps/web/src/routes/admin/reports/coach-hours.vue`
  - Notes (done 2026-12-14):
    - **Files:** `modules/coach-pay/report.ts` (`createPayReport().week`, `reportCsv`, `createCoachSummaries().send`) and `report.test.ts`; the report and summaries live together, so there is no separate `jobs.ts`. `operations.ts` gains `pay.report` and `pay.reportCsv`; `app.ts` registers `coach-pay.summary` (weekly, Monday 08:00). `scheduling/service.ts` exports `weekOf(day, tz)`, now shared by the week grid and the report. `parity.test.ts` lists `pay.reportCsv` as kept off MCP (its data is on MCP as `pay.report`). Web: the Coaches tab now opens on `views/admin/coaches/ReportView.vue`, and the rates moved to `/admin/coaches/rates` (`admin.coaches.rates`), with `CoachTabs.vue` between them; `Report.test.ts`; i18n `payReport.*`, `rates.tab`.
    - **API:** `pay.report` (`GET /admin/pay/report?week`) and `pay.reportCsv` (`GET /admin/pay/report.csv?week&lang`), owner and staff. No message type added.
    - **Decisions within the spec:** see the SPEC note under PAY-4. In short: the CSV is a file served by the API and downloaded through a plain link, so no client-side CSV code; the screen defaults to this week, like the schedule, with last week one tap back; coaches with no sessions get no summary; hours are as scheduled.
    - **Verified in the browser** at 375×812 against the real API as owner: this week was empty; one tap back showed 7–13 Dec with 6 sessions, 7,25 hours and Rp 750.000, Budi's private session at his own rate, and Citra's trial flagged "tanpa tarif" with the warning. The CSV link downloaded `coach-hours-2026-12-07.csv` with the same figures. The Tarif tab opened the rates. Staff could read the report and the CSV; a coach got 403 for both.
    - **Mutation checks:** 30 mutations. Survivors led to tests for coach order by name (not creation), class type order by name, and a summary's session count across class types. One equivalent mutant is kept: running the summary job daily instead of weekly sends the same messages, because each run targets the previous week and the outbox drops repeats. Running the checks also showed that the formatter had turned the BOM escape into an invisible literal character, so it is now a named constant.

**▶ Checkpoint E**

## Phase 6 — Dashboard, MCP and hardening

- [x] **T34: Admin dashboard** (DSH-1)
  - Acceptance: every DSH-1 card, each with a count and a link to the filtered list.
  - "Unpaid and overdue invoices, with totals": `invoices.list({ status: 'issued' })` and `invoices.list({ overdue: true })` (T28) give the count and sums; link to `/admin/billing?status=issued` and `?status=overdue`.
  - "Failed messages" includes invoice messages and reminders (T31: types `invoice.issued`, `payment.dueReminder`, `payment.overdue`) and the weekly coach summary (T33: `coach.weeklySummary`).
  - "This week's coach hours": `payReport.week()` (T33) gives `totals` (`sessions`, `minutes`, `amount`, `unrated`) for the current club week; link to `/admin/coaches` (the report opens on this week). Consider showing `unrated` too, as sessions paid 0 for want of a rate.
  - "Attendances without a valid membership": `credits.uncovered(limit)` (T30) returns `{ items, total }`, newest session first; there is no list page yet, so link to one or add it here.
  - "Sessions that need cover" are scheduled sessions with a non-empty `onLeave` (T27); `coachesOnLeave(db, ids)` in `scheduling/leave.ts` answers it for many sessions at once, and the week grid (`/admin/schedule?week=`) is the list to link to.
  - Verify: integration test of the overview query; manual check against seed data.
  - Files: `modules/dashboard/*`, `apps/web/src/routes/admin/index.vue`
  - Notes (done 2026-12-14):
    - **Files:** `modules/dashboard/{service,operations}.ts` and `dashboard.test.ts`; `messaging/service.ts` gains `recentFailures(limit)` (window `FAILED_WINDOW_DAYS` = 7); `messaging/operations.ts` gains `gatewayState(gateway, timeoutMs)` (the only gateway call, still inside messaging) and `messages.failed`; `app.ts` wires both. Web: `views/admin/DashboardView.vue` (the Dashboard tab, which was a placeholder), `UncoveredView.vue` (`admin.uncovered`, `/admin/attendance/uncovered`), `FailedMessagesView.vue` (`admin.messages`, `/admin/messages`), `Dashboard.test.ts`; i18n `dashboard.*`. `layouts/AppLayout.test.ts`: the "more" sheet test now waits for the lazily loaded page with `vi.waitFor` (same assertion); it failed on the last commit too, under machine load.
    - **API:** `dashboard.overview` (`GET /admin/dashboard`) and `messages.failed` (`GET /admin/messages/failed`), owner and staff, both MCP tools. No message type added; no schema change.
    - **Decisions within the spec:** see the SPEC note under DSH-1. In short: every count is its list's own total, tested pair by pair; failed messages over a 7-day window; the gateway state is visible to staff, the link owner-only; a 1-second gateway wait; archived membership types only while held; zero counts shown in grey, waiting ones in amber, overdue and failed in red.
    - **Verified in the browser** at 375×812 against the real API as owner, with a stopped gateway: the warning with "Buka WhatsApp"; 2 new registrations; 1 session needing cover this week and 1 next; 2 unpaid invoices (Rp 450.000) and 1 overdue (Rp 150.000); 1 attendance without a membership; 1 failed message; 1,5 coach hours; Bulanan 1 and Gratis 1. Each link opened a list with the same items: the two pending Members, the overdue invoice, Ayu's 07.00 session, and the failed invoice message with its error. As staff the warning said "Beri tahu pemilik." and the WhatsApp card was not a link.
    - **Mutation checks:** 22 mutations. Survivors led to test data that tells the variants apart: a session this week with no leave, a part-paid invoice, an active type nobody holds and an archived type someone does, two uncovered attendances, a failure whose time order differs from its id order, a paging test, and a club-week case where UTC is still on Sunday. The dashboard's own "scheduled" check was removed as redundant: the grid only sets `onLeave` on scheduled sessions. Two equivalent mutants are kept: dropping `status: 'active'` from the per-type count (holding an unexpired Membership keeps a Member active), and the id tie-break between messages queued at the same instant (SQLite's order for ties cannot be pinned in a test; the tie-break keeps it stable).

- [x] **T35: MCP transport and API tokens** (MCP-1, MCP-2, MCP-4, MCP-5)
  - Acceptance:
    - `/mcp` Streamable HTTP endpoint serving the T4 registry.
    - Bearer API tokens, hashed, with expiry and revoke, plus a token UI.
    - `confirm` guard on destructive tools.
    - Audit entries with `source = mcp`.
    - Paginated list tools.
    - T34 added `dashboard.overview` and `messages.failed` as MCP tools (owner and staff); a staff token should see both.
  - Verify:
    - Tested with the MCP Inspector: a staff token can list invoices and record a payment, but is denied rate changes.
    - Integration tests confirm the parity test still passes.
  - Files: `apps/api/src/mcp/*`, `modules/identity/api-tokens.ts`, `apps/web/src/routes/admin/tokens.vue`
  - Notes (done 2026-12-17):
    - **Files:** `mcp/server.ts` (`createMcpHandler` + `mcpRoutes`, mounted at `/mcp`) and `mcp/mcp.test.ts`; `modules/identity/{api-tokens.ts, api-token-operations.ts, api-tokens.test.ts}`; the `api_tokens` table in `identity/schema.ts` (migration `0020_api_tokens`, which also adds `audit_log.api_token_id`); `app.ts` returns `mcp` and `apiTokens`, and `server.ts` mounts `mcp` next to `/api`. The `@modelcontextprotocol/sdk` dependency is added to `apps/api`. Web: `views/admin/ApiTokensView.vue` at `/admin/ai` (nav item **AI**, spark icon, in **Lainnya** on phones) — pages live in `views/`, not `routes/` — plus `ApiTokens.test.ts`; i18n `apiTokens.*`.
    - **API:** three admin operations, all `mcp: false` (a token must not mint or revoke tokens): `apiTokens.list` (`GET /admin/api-tokens`), `apiTokens.create` (`POST /admin/api-tokens`, returns the token once) and `apiTokens.revoke` (`POST /admin/api-tokens/revoke`, destructive). `/mcp` is Streamable HTTP, POST-only, answering plain JSON, and authenticates **only** by `Authorization: Bearer <token>` — never the session cookie, so a signed-in browser page cannot call tools for its admin (MCP-1).
    - **Tokens (MCP-2):** prefix `gsa_` then 43 random characters; only the SHA-256 is stored, plus a short `prefix` so an admin can tell tokens apart; optional expiry in days (1–365); a revoked token stays in the table so the audit log can still name it. A token acts as its Account **with the roles that Account has at call time**: taking a role away takes it from the token at once, and once the Account is neither owner nor staff the token stops (401), per ADR 0009.
    - **Confirm (MCP-4):** destructive tools get `confirm` (literal `true`) in their schema and a `destructiveHint` annotation; calling without it answers `400 confirm_required` and changes nothing. `rates.setDefault` and `rates.setCoach` were `destructive: false`; they are now destructive, since MCP-4 lists "changing a rate".
    - **Paging (MCP-5):** list tools (GET answering `items`) are paged with `cursor`/`limit` (default 50, max 200) and return `total` + `nextCursor`. Operations that already page themselves (`limit`/`offset`, e.g. `invoices.list`, `accounts.list`) page natively and their `total` covers every match; the rest return all items and the registry slices. `credits.uncovered` and `messaging.recentFailures` gained `offset` so their lists page natively. `sessions.week` is a bounded view, not a list, and is not paged. A bad `cursor` or `limit` is reported once, at that argument, before the operation's own validation.
    - **Audit (MCP-5):** every MCP call is audited with `source = 'mcp'` and the token's `apiTokenId`; the token value never reaches the log. Denied and failed calls are audited too.
    - **Parity:** the parity test now pins the off-MCP list to the three token operations plus the file upload/download and the CSV, and a new test checks the MCP-4 destructive set (void, delete session, unassign, rate change, end Membership, delete reference data).
    - **Verified:** `mcp.test.ts` covers MCP-1…5 — initialize names the server; only Bearer tokens sign in (GET is 405); revoked/expired tokens stop at once; a token follows its Account's roles; the SPEC story (a staff token lists unpaid invoices and records a payment, and is denied `rates_setDefault`, with every call audited to the right token); confirm-required; and paging (default 50, cursor walks to the end, bad cursor/limit refused at that argument). The parity test still passes. The MCP-Inspector step from the acceptance criteria is exercised by the equivalent integration tests rather than the Inspector itself.
    - **Not verified in a browser:** the token UI at `/admin/ai` is covered by `ApiTokens.test.ts` but not checked against the dev server (no seeded admin to sign in here).

- [x] **T36: E2E smoke suite**
  - Acceptance: Playwright flows from the SPEC Testing strategy, run against `compose.test.yml` with the fake sender enabled.
  - Admins now land on the dashboard (T34), which waits up to 1 second for the WhatsApp gateway; a stopped or missing gateway shows a warning at the top.
  - Verify: `bun run e2e` passes locally and in CI.
  - Files: `e2e/*`, `deploy/compose.test.yml`
  - Notes (done 2026-12-17):
    - **Fake sender (the enabler):** `server.ts` gains `fakeSender?: boolean` (from `FAKE_SENDER=1` in `index.ts`). When on, the app uses a `FakeSender` instead of WAHA and mounts `GET /e2e/messages?phone=` (`modules/messaging/e2e.ts`) before the SPA catch-all, so the suite reads the OTP codes, invites and reminders the app would have sent. It is never mounted in production.
    - **Seed:** `apps/api/src/scripts/seed.ts` now builds a deterministic demo club (owner `+6281200000001`, staff `…02`, coach `…03`, holder `…04`, all PIN `1234`; the kid Member Ayu; period + pack membership types; a class; a level/category/skill; four sessions — one completed, one started-but-unmarked for the attendance flow, two upcoming; a period Membership that activates Ayu and issues her invoice). Idempotent: a second run finds the owner and stops.
    - **Stack:** `deploy/compose.test.yml` runs just the app (no WAHA/Litestream/Caddy), with `FAKE_SENDER=1`, seeds on first boot (`command: … seed.ts && … index.ts`), and exposes `:3000`.
    - **Suite:** `playwright.config.ts` (single worker, `testIdAttribute: 'data-test'`), `e2e/helpers.ts` (`login`, `otpFor` polling `/e2e/messages` for the newest 6-digit code, `freshPhone`) and `e2e/flows.spec.ts` — seven serial tests: the dashboard warning, then the six SPEC flows (register+approve, login+forgot PIN, build+clone a week, coach attendance, billing+mark paid, holder progress).
    - **Runner + CI:** `bun run e2e` runs `e2e/run.sh` (compose up --build --wait, playwright, `down -v` on exit). CI adds an `e2e` job (`playwright install --with-deps chromium`, then `bun run e2e`), after `check`.
    - **Decisions within the spec:** the fake sender records messages in memory and exposes them over a test-only route rather than writing secrets anywhere; `otpFor` takes the newest code because a fresh request supersedes an earlier one (IDN-4). The seed's `APP_URL` default (`localhost:5173`) appears in the one seeded invoice message; cosmetic only, since no flow clicks message links. The coach's "today" page is a placeholder, so the attendance flow goes to `/coach/schedule`.
    - **Verified:** `bun run e2e` passes end-to-end (7/7) against a built image with the fake sender — including reading a real OTP code back through `/e2e/messages` and driving the actual Vue UI in Chromium. The seed was also verified directly (`seeded … GSA-0001 (Ayu)`, idempotent on re-run). `typecheck` and `lint` pass.
    - **Not verified:** the GitHub Actions `e2e` job itself (no remote/CI run here); the compose stack, Playwright and the seed were all exercised locally.

- [x] **T37: Security and performance pass**
  - Acceptance:
    - Every operation has an authorization test (checked by a script).
    - No secrets or PINs appear in logs.
    - `bun audit` / dependency review.
    - Load test at target volume: p95 under 200 ms; week grid under 1 s.
  - Verify: script output and load-test report saved to `docs/perf.md`.
  - Files: `scripts/check-authz-coverage.ts`, `docs/perf.md`
  - Notes (done 2026-12-17):
    - **Authorization coverage script:** `scripts/check-authz-coverage.ts` (`bun run check:authz`) builds the app, lists all 102 operations, and checks each is referenced by a test (by route path, Eden client call `admin.accounts.one.get(`, action name, or MCP tool name) in a file that also asserts a denial (403/401/forbidden/denied). It reports the gaps and exits non-zero; it is wired into CI after `bun run test`. It is a guardrail, not a proof — it catches operations with no test at all.
    - **No secrets in logs:** audited every `console.*` in the API — only job counts, paths and error messages, never a PIN/OTP/token. The audit log redacts `pin|otp|token|secret|password|^code$|medical` (`platform/audit.ts`); the outbox masks secret placeholders; `create-owner` reads the PIN at a hidden prompt and never logs it.
    - **Flaky test fixed (security-adjacent):** `identity/admin.test.ts` "phone change (IDN-8)" asserted `not.toContain(code)` on the audit JSON, which failed whenever the random 6-digit OTP collided with the phone number's digits. It now asserts the code key is redacted (`"[redacted]"`), the actual property, and is deterministic.
    - **Dependency audit:** `bun audit` → 5 moderate advisories, all in build/test tooling (`minimatch` + `glob` via `@vue/test-utils`, `esbuild` via `drizzle-kit`/`vite`/`vue-router`), none in the deployed API or built SPA. Recorded in `docs/perf.md`.
    - **Load test:** `scripts/load-test.ts` (400 × 20 concurrent) against the test container: `/api/health` p95 **7.2 ms**, week grid `/api/admin/sessions?week=` p95 **155.9 ms** — both under the 200 ms target, and the grid's API is well inside the 1 s page-load budget. Measured on the dev machine, not the target VPS; noted as indicative in the report.
    - **Verified:** `lint`, `typecheck`, `bun run check:authz` (102/102) all pass; the flaky test passes on re-run; `docs/perf.md` holds the load-test and security findings.

- [x] **T38: Restore drill and runbook**
  - Acceptance: on a fresh host, the runbook steps restore the database from Litestream and re-pair WhatsApp; everything except avatars is intact.
  - Verify: the drill is done once, and the date is recorded in `docs/runbook.md`.
  - Files: `docs/runbook.md`
  - Notes (done 2026-12-17):
    - The runbook already carried the full restore procedure from T7; T38 rehearsed it for real and recorded the date. The drill, on the local trial stack (`compose.trial.yml`, replica at `file:///replica/gsa`): seeded the demo club (4 accounts, 1 Member `GSA-0001`, 1 issued invoice), confirmed Litestream had replicated it (`litestream ltx` showed the segments), then followed the runbook verbatim — `docker compose down`, `docker volume rm gsa_data`, `litestream restore -if-replica-exists /data/gsa.sqlite`, `chown -R bun:bun /data`, `docker compose up -d`. The app came back healthy (`db: ok`, `migration: pending 0`) with every row intact.
    - The only steps the drill cannot automate are the two the runbook already says are manual: re-uploading avatars (the `uploads` volume is deliberately not backed up, ADR 0010) and re-pairing WhatsApp by QR (the `waha` volume is not backed up). Both are documented.
    - `docs/runbook.md` now records the drill date (2026-12-17) and result under **Restore the database**, and asks to move the date forward whenever the restore path changes.

**▶ Checkpoint F:** all SPEC success criteria pass.
