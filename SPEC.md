# Spec: GSA — Gymnastics Club Management

> Source of truth for _what_ to build. The _why_ behind each decision lives in [docs/adr/](docs/adr/README.md); terms are defined in [docs/GLOSSARY.md](docs/GLOSSARY.md). If this spec and an ADR disagree, the ADR wins: fix this spec.

## Implementation decisions (beyond the ADRs; agreed 2026-12-11)

1. **Tooling:**
   - Biome for lint and format.
   - `bun test` for API unit and integration tests.
   - Vitest with @vue/test-utils for web components.
   - Playwright for a small end-to-end smoke suite.
2. **Web stack:**
   - Vue 3 with `<script setup>` and TypeScript, Vue Router and Pinia.
   - **PrimeVue** (unstyled/pass-through mode with the Tailwind preset) supplies the components: DataTable, DatePicker, Dialog and form inputs.
   - **Tailwind CSS** handles layout and theming.
3. **API contract — end-to-end type safety with Eden Treaty:**
   - Every route declares its input and `response` schemas with TypeBox (Elysia's `t`). Shared enums and schemas live in `packages/shared`.
   - `apps/api` exports `type App` (from `src/app.ts`).
   - `apps/web` calls the API only through `treaty<App>` in `apps/web/src/api/client.ts`. Requests, responses and errors are inferred from the server, so a breaking route change fails `bun run typecheck` in the web app.
   - Routes must stay _statically chained_ on Elysia instances. Each module exports an Elysia plugin and `app.ts` composes them with `.use()`. Routes added in a loop or at runtime would erase the types Eden relies on.
   - Errors are returned with `status(code, body)`, and their body schemas are declared per status code, so the client can narrow on `error.status`.
4. **Locale:**
   - The UI ships in **Bahasa Indonesia (default) and English**, through `vue-i18n`. Each user can switch language, and their choice is stored on the Account.
   - WhatsApp templates are in **Bahasa Indonesia**.
   - Currency is **IDR**, with no decimal places. Number and date formatting use `id-ID`. The default phone prefix is **+62**, so a local `08…` number is normalized to `+628…`.
   - Currency and locale remain club settings.
5. **Branding:** the club name, logo, primary colour and PWA icons are owner settings. They are uploaded through the settings page and stored on the `uploads` volume, with neutral placeholders until set, so real branding needs no code change.
6. **CI:** GitHub Actions.
   - On every pull request: lint, typecheck, unit and integration tests, and E2E tests.
   - On `main`: also build the Docker image and push it to GHCR.
7. **Target load:** about 500 Members, 20 coaches and 150 sessions a week, all on a single VPS (2 vCPU, 2 GB RAM).

## Objective

A self-hosted web app for one gymnastics club. It replaces spreadsheets and manual WhatsApp messages for:

- managing members and memberships
- weekly class schedules and attendance
- invoicing, with payments recorded by hand
- coach hours and pay reports
- tracking each member's skill progress

**Users:**

| Role         | Who                                                                                     | Primary device  |
| ------------ | --------------------------------------------------------------------------------------- | --------------- |
| Holder       | A parent managing kid Members, and/or an adult managing their own Member                | Phone           |
| Coach        | Admin-created. Sees own schedule, marks attendance, updates skills, sends leave notices | Phone           |
| Staff        | Day-to-day admin                                                                        | Desktop + phone |
| Owner        | Staff powers + settings, pricing, coach rates, admin accounts                           | Desktop         |
| AI assistant | Acts as an admin through MCP, using that admin's API token                              | —               |

**Success:**

- Each week, admins build the next week's schedule by cloning sessions.
- Coaches mark attendance on their phones.
- Period invoices generate themselves on the billing day.
- Holders and coaches receive WhatsApp reminders without staff sending anything by hand.

## Capability map

| Module id     | Responsibility                                                                                                                   | Depends on            | ADR              |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ---------------- |
| `platform`    | Repo scaffold, DB and migrations, settings, job runner, audit log, HTTP app shell, SPA shell, compose deployment                 | —                     | 0001, 0010       |
| `messaging`   | `WhatsAppSender`, WAHA adapter, outbox and worker, gateway health/QR                                                             | platform              | 0008             |
| `identity`    | Accounts, roles, PIN login, sessions, OTP / forgot-PIN / set-PIN flows, admin-account management                                 | platform, messaging   | 0002             |
| `members`     | Self-registration, Member profiles, pending queue, avatars, holder views of profile                                              | identity              | 0003, 0010       |
| `catalog`     | Class types, classes, membership types, levels, skill categories, skills                                                         | platform              | 0004, 0005, 0007 |
| `memberships` | Assigning Memberships to Members, start/end, activation of pending Members                                                       | members, catalog      | 0003, 0004       |
| `scheduling`  | Sessions, week grid, clone, member/coach assignment, attendance, cancel, leave notices, needs-cover                              | memberships, identity | 0005, 0006       |
| `billing`     | Invoices, payments, billing-day job, proration, sibling discount, pack invoices, credit ledger, payment reminders                | scheduling            | 0004             |
| `coach-pay`   | Rates, pay rows on completion, weekly report + CSV, weekly WhatsApp summary                                                      | scheduling            | 0006             |
| `progress`    | Member Level, skill status + history, holder progress view                                                                       | members, catalog      | 0007             |
| `dashboard`   | Admin overview: pending registrations, needs-cover, unpaid/overdue, attended-without-membership, failed messages, gateway health | all above             | —                |
| `mcp`         | `/mcp` endpoint, API tokens, tool registry with admin parity, confirm guard, audit                                               | all admin services    | 0009             |

Build order: `platform` → `messaging` → `identity` → `members`, `catalog` → `memberships`, `progress` → `scheduling` → `billing`, `coach-pay` → `dashboard` → `mcp` (the MCP registration pattern is set up early; see plan).

Session reminders and cancellation notices belong to `scheduling`. Invoice notices and reminders belong to `billing`. The weekly coach summary belongs to `coach-pay`. Each module sends through `messaging`.

## Functional requirements

Each requirement has an ID (`MOD-n`) that tasks refer to.

### platform

- PLT-1: `GET /api/health` returns database status, migration version and gateway status. It answers 503 only when the database is unusable; a pending migration or a WhatsApp outage is `degraded`.
- PLT-2: The `settings` table holds:
  - `club_name`, `logo`, `primary_color` (branding; placeholders until set)
  - `timezone` (IANA)
  - `billing_day` (1–28)
  - `invoice_due_days`
  - `sibling_discount_pct`
  - `currency`
  - `locale`
  - `session_reminder_hours`
  - `payment_reminder_days_before`
  - `overdue_reminder_every_days`

  Only the owner can change them.
- PLT-3: The job runner runs registered jobs on a cron-like schedule, evaluated in the club timezone. Each job records its last successful run and is idempotent.
- PLT-4: Every mutation made by an admin (REST or MCP) is written to `audit_log` (actor, source, action, entity, before/after summary).
- PLT-5: `docker compose up -d` brings up these services:
  - `app`
  - `litestream`
  - `wa-gateway` (WAHA)
  - `caddy`

  The `data` and `uploads` volumes are persistent. A restore runbook exists in `docs/runbook.md`.
- PLT-6: All timestamps are stored in UTC. The UI shows them in the club timezone, and date inputs are read in the club timezone.

### messaging

- MSG-1: Every outbound message is first written to `outbound_messages` with status `queued`.
- MSG-2: A worker sends queued messages one at a time, waiting a random 2–4 seconds between sends. On failure it retries with exponential backoff, up to 5 attempts, then marks the message `failed`.
- MSG-3: `priority = otp` messages bypass the delay and are sent immediately. Messages that carry a secret (OTP codes, the set-PIN invite link and code) always take this lane: their outbox row stores the text with the secret masked, so a failed send is not retried and the user asks for a new code.
- MSG-4: `WhatsAppSender` is an interface. The WAHA adapter is the only implementation. In tests, a fake sender records what would have been sent.
- MSG-5: The owner has a WhatsApp page showing the session status, the QR code to pair the number (proxied from WAHA), and a logout button. Staff do not see it. Before sending, the adapter asks WAHA whether the number is on WhatsApp; a number that is not fails permanently instead of being retried. If the gateway does not answer, the page says so, and actions on it fail with HTTP 502 `gateway_unavailable`. `/api/health` reports the gateway as `ok` only while the session is connected.
- MSG-6: Message templates are plain text with `{placeholders}`, kept in one module. A missing placeholder, or a value with no placeholder, makes rendering fail with an error. Each template lists which placeholders are secret.

### identity

- IDN-1: The phone number is normalized to E.164 and unique per Account. An Account holds any of the roles `owner | staff | coach | holder`.
- IDN-2: Login takes a phone number and a 4-digit PIN. On success the server creates an opaque token, stores only its hash, and sets it in an HttpOnly, Secure, SameSite=Lax cookie. The session expires 30 days after last use. The cookie is `__Host-gsa_session`. The new expiry is written, and the cookie re-sent, at most once an hour.
- IDN-3: After 5 consecutive failed logins the Account is locked for 15 minutes. Each attempt is counted before the PIN is checked, so parallel requests cannot try more than 5 PINs. Attempts while locked do not extend the lock. An unknown phone, an Account without a PIN, a wrong PIN and a locked Account all get the same 401 `invalid_credentials`, and each one runs a full argon2id check so response times match. Per IP: 20 failed logins within 15 minutes block that address with 429 `too_many_attempts` until the window ends. Behind Caddy the address comes from `X-Forwarded-For` (`TRUST_PROXY=true`).
- IDN-4: OTP codes are 6 digits, stored hashed, valid for 5 minutes, and allow at most 5 attempts. Each attempt is counted before the code is checked. Only the newest code for a phone and purpose is valid. A phone number can request at most 3 per hour, across purposes (429 `too_many_codes`). Codes have a purpose: `register`, `reset_pin`, `set_pin` or `change_phone`. A `set_pin` invite code is the exception to the 5 minutes: it is valid for 72 hours (decided 2026-12-12), because the invitee may read WhatsApp hours later. Code rows are deleted 4 days after they were created. A correct code returns a grant token (stored hashed) that is valid for 10 minutes and can be used once, for the step that needed the code.
- IDN-5: Forgot-PIN flow (`/api/auth/forgot-pin/request`, `/verify`, `/reset`):
  1. The user enters their phone number and receives a code. An unknown number gets the same answer, but no message.
  2. The user verifies the code and gets a grant.
  3. The user sets a new PIN with the grant. This clears any lockout.
  4. All of the Account's sessions are revoked, and this browser is signed in with a new session.

  In the web app the screens are `/login` → `/forgot-pin` (number, then code) → `/set-pin`. The grant stays in page memory only, never in the URL or browser storage, so a reload starts again.
- IDN-6: When an admin creates an Account (coach, staff, holder), a `set_pin` invite link (`APP_URL/invite`) and code are sent by WhatsApp. On the invite page the user enters their number and the code, then chooses a PIN and is signed in. Admins never see or set PINs. If the send fails, the Account is still created and the admin can send the invite again while the Account has no PIN. An expired invite is recovered through forgot-PIN, which works for an Account without a PIN.
- IDN-7: The owner can trigger a PIN reset for any Account: the PIN is cleared, every session ends, and a new invite is sent. Only if WhatsApp fails is the invite code shown to the owner, to hand over in person; it is never stored or audited in plain text. The owner manages admin Accounts and their roles. Staff create and edit coach and holder Accounts only: they cannot touch an Account that holds `owner` or `staff`, nor grant those roles (decided 2026-12-12). The last owner cannot lose the `owner` role.
- IDN-8: Changing an Account's phone number is admin-only and requires an OTP (`change_phone`) sent to the new number. A number used by another Account is refused before any code is sent. The change ends every session of the Account.
- IDN-9: All authorization runs in the service layer through `can(actor, action, resource)`. REST and MCP handlers never check roles themselves.

### members

- MEM-1: Self-registration has 4 steps:
  1. The user enters a phone number and receives an OTP.
  2. The user verifies the OTP.
  3. The user enters their name and sets a PIN. An Account is created with the `holder` role, and the browser is signed in.
  4. The user adds one or more Members: kids, and/or themself.

  A number that already has an Account is refused at step 1 (409 `phone_taken`), before any code is sent, and the user is pointed to login. Registration codes count towards the same 3-an-hour limit as every other code (IDN-4).
- MEM-2: A Member has:
  - a generated `member_no` (`GSA-0001`)
  - name
  - date of birth
  - gender
  - `is_kid`
  - medical notes
  - emergency contact name and phone
  - status: `pending | active | inactive`
  - an avatar (optional)

  Required: name, date of birth (a real date, from 1900 up to today in the club timezone), gender (`female | male`), and the emergency contact's name and phone. Medical notes are optional and are never written to the audit log. `member_no` numbers run across the whole club and are never reused. An Account has at most one Member with `is_kid` false (409 `self_exists`): another adult who trains gets their own Account (ADR 0003).
- MEM-3: New self-registered Members are `pending`. They are not invoiced and cannot be assigned to sessions.
- MEM-4: Admins can create Accounts and Members directly. Members created this way are also `pending` until a Membership is assigned.

  The admin enters the holder's phone and name with the Member; no OTP is needed. A number without an Account gets a new `holder` Account and the set-PIN invite (IDN-7). A number with an Account gets the Member added to it, and the `holder` role if it lacked it; staff may do that only for coach and holder Accounts (IDN-8). The Member is checked before any Account is created, so a refused Member leaves nothing behind.
- MEM-5: A holder can view and edit their own Members' profiles and avatars. A holder can never see another Account's Members.

  Editable: name, date of birth, gender, health notes and emergency contact, with the same checks as at registration. Whether a Member is a kid or the adult holder stays as created (ADR 0003's one adult per Account). Admins edit any Member's profile the same way (`members.update`, also an MCP tool). Another Account's Member answers 404, as if it did not exist.
- MEM-6: Avatar upload:
  - Accepts JPEG, PNG or WebP, up to 5 MB.
  - The image is resized to 256 px WebP and saved under a random name on the `uploads` volume.
  - It is served only to users allowed to see that Member.

  The server checks the bytes, not the file name or browser type: anything sharp cannot read as JPEG, PNG or WebP is refused (422 `unsupported_image`), as is a file over 5 MB (422 `file_too_large`) or over 40 megapixels. The photo is turned upright from its EXIF orientation, cropped to a 256 px square, and saved without any metadata (camera, GPS). A new photo replaces and deletes the old file. Holders upload for their own Members, admins for any. Photos are served with `Cache-Control: private, no-store`, so a shared device keeps no copy after sign-out. Coaches see the photo of a Member who is in a session they coach (any session, past or upcoming), and of no one else; an account still listed on a session but no longer a coach does not.
- MEM-7: Admins can search and filter Members by name, member number, phone, status and Membership type.

  One search box matches the name, the member number by its digits (`GSA-0002`, `gsa 0002` and `0002` all find GSA-0002), and the holder's phone when the text is only phone characters with at least 6 digits. The status filter shows a count per status; `pending` is the new-registrations queue, oldest first, while the other views show the newest first. Pages of 50. The Membership-type filter comes with Memberships in T20.

### catalog

- CAT-1: Class types are seeded with these defaults, which staff can create, edit and archive:

  | Class type     | Default capacity | Billable |
  | -------------- | ---------------- | -------- |
  | Group          | 12               | yes      |
  | Private 1-on-1 | 1                | yes      |
  | Trial          | 6                | no       |
  | Free           | 20               | no       |

- CAT-2: A class has:
  - a name
  - a class type
  - a default duration
  - a default capacity
  - default coaches (one or more)
  - a level (optional)

  Class types and classes are archived, never deleted: classes, sessions and pay rows point at them. Archived ones leave the pickers and lists unless asked for; a class keeps an archived type it already has, but no class can newly choose one. Names are unique without regard to case or extra spaces, archived ones included (409 `name_taken`). Capacity is 1–100; a new class starts from its type's default capacity. Duration is 15 minutes to 8 hours in 5-minute steps. Default coaches are Accounts with the coach role. Staff and the owner manage all of it, and every operation is also an MCP tool. The class level, added with Levels (T19), is optional and follows the same archived rule as the type. The club default pay rate per class type arrives with coach pay.
- CAT-3: A membership type (managed by the owner) has:
  - name and `kind` (`period | pack`)
  - price
  - allowed class types
  - for `period` types: period (monthly in v1) and a weekly cap (optional)
  - for `pack` types: `credits`, `valid_days` and `absent_consumes_credit`

  A membership type can be archived but not deleted once it has been used.

  Prices are integer minor units of the club currency, typed in its major unit (whole rupiah for IDR). The kind is chosen once and never changes; a field of the other kind is refused (422 at that field), not ignored. A pack needs both credits (1–500) and valid days (1–1095); the weekly cap is 1–14 or none. A membership type covers at least one class type; an archived class type it already covers stays, but none can be newly added. Names are unique without regard to case or extra spaces, archived ones included. Staff can read membership types (they assign them); only the owner creates, edits, archives or deletes them, over REST and MCP alike. Delete is offered only while no Membership uses the type, and over MCP needs `confirm: true`. A new price applies to invoices made afterwards.
- CAT-4: Staff manage ordered Levels, Skill categories, and Skills. Each Skill belongs to a category and can be tied to a Level (optional).

  Like the rest of the catalog, they are archived, never deleted: member progress points at them. Level and category names are unique; a skill's name is unique within its category (all without regard to case or extra spaces, archived rows included). Reordering sends every active level exactly once; archived levels list after the active ones, and a restored level goes last. An archived category or level cannot be newly chosen, for a skill or a class, but one a row already has stays. Archiving a category leaves its skills as they are. Owner and staff manage all of it, over REST and MCP. Coaches do not use these operations: the skill sheet (PRG) brings them the Levels and Skills they need.

### memberships

- MSH-1: Staff assign a Membership to a Member: the type, a start date, and an end date (optional). A Member can hold several.
- MSH-2: When a pending Member gets their first Membership, they become `active`. When a Member has no current Membership, a nightly job sets them `inactive`.
- MSH-3: Ending a Membership (setting its end date) stops future period invoices. Past invoices are not changed.
- MSH-4: Assigning a `pack` Membership creates its invoice and its credit grant. Both are handled by `billing` (BIL-6), triggered by an event emitted when the Membership is assigned.

  Dates are club-local days, and the end date is the last day that counts. A Membership is _upcoming_ before its start, _current_ from its start through its end, and _ended_ after it. A Member stays `active` while they hold any Membership that has not ended, an upcoming one included, so a Member waiting for next month's start is not lapsed. Assigning, or changing dates so that a not-ended Membership exists, makes a `pending` or `inactive` Member `active`. A pack's end date is its start plus its valid days, minus one; it is set when assigned and can be moved but never removed. The type of a Membership never changes, and Memberships are not deleted: end one instead. Only membership types that are not archived can be assigned. The nightly job runs at 00:15 club time, works as of its slot's date (so a late run gives the same result), and is not audited; assigning and date changes are. `membership.assigned` is emitted inside the assignment's transaction, carrying the Membership, Member, holder Account, type, kind and dates. Owner and staff manage Memberships, over REST and MCP; changing a Membership's dates (which is how one is ended) needs `confirm: true` over MCP (MCP-4).

### scheduling

- SCH-1: A session has:
  - date, start and end time (stored in UTC)
  - a class
  - a capacity
  - coaches (one or more)
  - Members (zero or more)
  - status: `scheduled | cancelled | completed`
- SCH-2: The week grid shows Monday–Sunday in the club timezone. Staff can create, edit and delete sessions in it. Deleting is allowed only for a `scheduled` session with no attendance.

  Staff enter a session as a club-local date with start and end times; it is stored as UTC instants (`class_sessions`, named apart from the sign-in `sessions` table). It ends the same day, 15 minutes to 8 hours after it starts. A new session takes its class's duration, capacity and default coaches unless they are given; every coach must hold the coach role, and an archived class takes no new sessions (a session keeps one it already has). Moving a session keeps its length unless an end time is given. A week runs from Monday 00:00 to the next Monday 00:00 in club time, and "this week" is the club's. A cancelled session cannot be edited; a completed one can (coach pay recalculates later, PAY-2). Owner and staff manage sessions, over REST and MCP; deleting over MCP needs `confirm: true`.
- SCH-3: Clone copies selected sessions (time, class, coaches, Members) to a list of target dates, or to the same weekday every week up to an end date. It shows a preview with conflict warnings, and staff confirm before anything is created.

  The conflict warnings are:
  - a coach is double-booked
  - a Member is double-booked
  - a coach is on leave
  - the session is over capacity

  Copies keep the source's club-local times (so a copy across a clock change starts at the same local time), class, capacity, coaches and Members, and start `scheduled`. Weekly copies go on the source's weekday from the next week through the end date. A conflict is an overlap with another session that is not cancelled, or with another copy in the same clone; sessions that only touch do not clash. Conflicts warn but do not block. The preview and the clone work the plan out afresh from the same input, and the clone creates every copy or none. Limits: 50 sessions, 60 dates, 500 copies, dates at most 365 days ahead. A cancelled session cannot be cloned, nor one whose class is archived or with a coach who no longer has the coach role. Owner and staff clone, over REST and MCP (`sessions.clonePreview`, then `sessions.clone`).
- SCH-4: When staff assign or remove Members on a session:
  - pending Members are blocked
  - going over capacity gives a warning
  - a Member with no Membership covering that class type gives a warning
  - a Private class type session holds at most 1 Member (hard limit)
- SCH-5: Coaches see their own upcoming sessions. Holders see their Members' upcoming sessions.

  A session's Members are kept in `session_members`; each session reports its Member count against its capacity. Adding a pending Member is refused (409 `member_pending`) and a session of the Private class type takes one Member (409 `private_full`); going over capacity, or no Membership covering the class type on the session's club-local date (started, not ended), is allowed and returned as warnings (`over_capacity`, `no_membership`). Adding someone already in changes nothing. A cancelled session's Members cannot change. An inactive Member may be added, with the warning. Owner and staff add and remove Members, over REST and MCP; removing over MCP needs `confirm: true`. "Upcoming" means not yet ended and starting within the next 28 days: a coach sees the sessions they coach with each Member's name, number and photo; a holder sees the sessions their own Members are in, naming only their own Members. The admin member list can be filtered by a membership type its Members hold (not ended).
- SCH-6: Attendance:
  - An assigned coach or staff marks each Member `present | absent`, with an optional remark (the "review").
  - Submitting attendance sets the session to `completed` and emits `session.completed`.
  - Staff can edit attendance later. Every edit is audited and emits `attendance.changed`.

  The sheet lists the session's Members, by name, flagging any whose membership does not cover the date. Attendance is taken from the session's start time, once: every Member is marked, remarks (up to 500 characters, trimmed) are for the family, and a session nobody is in can be completed too. A cancelled session has no attendance. Afterwards only staff change it; they send just the Members that change, including one added since, and `attendance.changed` lists each change with the status before and after (the same when only the remark changed). An edit that changes nothing records nothing. A Member with attendance cannot be taken out of the session, and a session with attendance cannot be deleted. A coach's list also keeps their unsubmitted sessions from the last 14 days. Over REST and MCP: `attendance.get`, `attendance.submit`, `attendance.update`, `attendance.history`.
- SCH-7: Cancelling a session sends a WhatsApp notice to its coaches and to its Members' holders. Cancelled sessions are excluded from pay and credits.

  Only a `scheduled` session can be cancelled: a completed one (attendance taken) cannot, so a cancelled session never has credits or pay to undo. Cancelling is final and keeps the roster. Staff may add a reason (up to 200 characters, trimmed) that goes into the message. Each coach and each holder gets one notice, even with several Members in the session or with both roles; a session that has already ended is cancelled without notices. Over REST and MCP (`sessions.cancel`, destructive).
- SCH-8: A leave notice covers either a single day, a range of days, or an hour range on one day, plus a reason. It takes effect immediately. Staff are alerted by WhatsApp, and each overlapping assigned session is flagged `needs_cover`.
  - The flag clears when the coach is unassigned or the session is cancelled.
  - The coach can withdraw a future leave notice, which clears its flags.

  A notice is one club-local day, a range of 2–60 days (first and last included), or a start and end time on one day, with a reason (required, up to 200 characters, trimmed). It may already be under way but not over, and starts at most a year ahead. Leave is judged on the UTC span: a day is midnight to midnight in club time; sessions or leave that only touch do not overlap. Needs-cover is worked out when read, not stored: a `scheduled` session needs cover while one of its coaches has a notice overlapping it, so the flag clears by itself when that coach is replaced, the session is cancelled or completed, or the notice is withdrawn, and a session added during the leave is flagged too. Sessions report it as `onLeave`, the ids of their coaches on leave. The owner and staff (not the coach themself) get one WhatsApp alert per notice, naming up to 5 affected sessions and linking to that week. A coach withdraws only their own notice, before it starts; withdrawing deletes it (the audit log keeps it) and sends nothing. Coaches use `leave.create`, `leave.mine` and `leave.withdraw` over REST; these are not MCP tools. Staff see the week's notices, with reasons, in `sessions.week` (`leave`). Clone's `coach_on_leave` uses the same overlap.
- SCH-9: A session reminder job sends a WhatsApp message `session_reminder_hours` before each `scheduled` session, to its coaches and to its Members' holders. Each holder gets one message per session, even with several Members in it.

  The job runs every 15 minutes and reminds about each `scheduled` session that starts after the run and within `session_reminder_hours` of it, so a session created closer to its start than that is still reminded about at the next run. A holder's message names all their Members in the session; a coach's gives the number of Members. Each holder and coach is reminded once per session, and once more if the session moves to another start. Messages give the date in Bahasa Indonesia and the club-local time.

### billing

- BIL-1: An invoice belongs to an Account and has:
  - a number: `INV-YYYY-NNNN`, sequential per year
  - lines (each with an optional Member and Membership)
  - status: `draft | issued | paid | void`
  - issue date and due date
  - total, amount paid and balance

  A draft has no number; issuing gives it the next number in the club-local year of its issue date, so voided drafts leave no gaps. A voided issued invoice keeps its number. The issue date is today in club time. The due date is the one given, else the draft's, else `invoice_due_days` after issuing; it is never before the issue date. A total below 0 cannot be issued (a draft may hold one while staff work on it). `paid` is not stored: an `issued` invoice whose payments cover its total is `paid`, so a total of 0 is paid on issue, and an invoice is overdue while it is `issued`, unpaid, and past its due date. Lines carry a kind (`manual` here; `period`, `pack` and `discount` are for the billing run and packs). A line's Member must be one of the Account's, and its Membership that Member's. Amounts are whole minor units, non-zero, negative for a discount or credit.
- BIL-2: Payments record amount, date, method (free text) and who recorded them. Partial payments are allowed. When the balance reaches 0 the invoice becomes `paid`. A `void` invoice is excluded from all totals.

  A payment is above 0 and at most the balance (no overpayment, so no credit to carry), dated today or earlier in club time, with a method of up to 60 characters. Payments are recorded only on an `issued` invoice that is not yet paid; they cannot be edited or removed. Lists add up total, paid and balance without void invoices; a void invoice still shows what was paid on it.
- BIL-3: The period billing job runs daily and acts only on `billing_day`. For each Account it creates one invoice for the coming period, with one line per current period Membership, and issues it with `due = billing_day + invoice_due_days`. It runs at most once per Account per period.
- BIL-4: Proration: a period Membership that starts mid-period gets an invoice when it is assigned. Its line is prorated by days remaining: `price × remaining_days / days_in_period`, rounded to a whole currency unit.

  The job runs daily at 00:30 club time (after the nightly lapse) and acts when that day is the billing day; if the server was down over the billing day, the next run catches up, issued that day and due `billing_day + invoice_due_days` or that day, whichever is later. A first run ever acts only on a billing day. A period runs from the billing day to the day before the next one. The run bills, in full, each period Membership that started on or before the billing day and has not ended before it (one ending within the period is billed in full: no partial credit, ADR 0004). The invoice carries the period (`period_start`); a unique `(account, period_start)` keeps it to one per Account and period, even once voided. A Membership is never billed twice for a period: a `period` line records the Membership and the period it covers, and the run leaves out any with such a line on an invoice that is not void. An Account with nothing left to bill gets no invoice. Line text is Indonesian, e.g. "Bulanan · 1 Apr 2026 – 30 Apr 2026".
- BIL-4 (detail): assigning a period Membership issues its own invoice at once, in the assignment's transaction (if it fails, neither happens), for what the run will not bill: its first period from its start date, prorated by days ("(prorata 22/31 hari)") when it starts after that period's billing day, even a period still to come; and every period that has already begun, in full after the first, so a back-dated Membership catches up to the current one (one invoice, a line per period). A Membership starting on a billing day still to come is left to the run. Nothing is billed for periods starting after its end date, nor for a price of 0. Rounding is to a whole minor unit (a whole rupiah for IDR). Later changes to a Membership's dates do not re-bill; staff edit the invoices. Editing lines keeps a Membership's lines `period`, with their periods, in order.
- BIL-5: Sibling discount, per invoice:
  1. Take the kid Members with period lines.
  2. Rank them by their period subtotal, highest first.
  3. For every kid after the first, add a discount line of `-sibling_discount_pct%` of their period subtotal.

  Adults and pack lines are never discounted.

  Kids with equal subtotals are ranked by name, then id, so the same kid pays in full every month. The line reads "Diskon saudara 10% · Zahra", names the kid, and is left out when it rounds to 0 (or the setting is 0). An assignment invoice holds one Membership, so it never has a sibling discount; siblings are discounted on the billing day's invoice.
- BIL-6: Assigning a pack creates an issued invoice for it, and a credit grant of `credits`, valid until `start + valid_days`.
- BIL-7: The credit ledger (`credit_entries`) records grants, consumptions and reversals.

  On `session.completed` or `attendance.changed`, a credit is consumed for each `present` Member. A credit is also consumed for an `absent` Member if `absent_consumes_credit` is set. The credit comes from an eligible pack with credits left: one that allows the class type and is still valid. If several qualify, the one expiring soonest is used.

  Changing attendance reverses the consumption. If no eligible pack or period Membership covers the session, the attendance is flagged `attended_without_membership`.

  A pack's invoice has one `pack` line ("Paket 8x · 8 sesi, berlaku 1 Mar 2026 – 30 Mar 2026") and is issued in the assignment's transaction, together with the grant (a price of 0 gives the grant alone). Credits are the sum of the pack's ledger entries; entries are never changed or deleted, and a reversal names the consumption it undoes. A pack is valid from its start date to its end date inclusive, so staff moving a pack's end date also moves when its credits expire. A period Membership covering the class type on the session's date comes first, so no credit is used then. Among eligible packs, the soonest end wins, then the earliest start. An absence uses a credit only from a pack whose type says so, even when another pack ends sooner. A correction keeps a credit already taken while the new mark still uses one from that pack; otherwise it reverses it and chooses again. Assigning any Membership settles that Member's flagged attendance again, so a back-dated one covers it at once (a back-dated pack pays for as much as its credits allow). A remark alone changes nothing. A class type that is not billable (Free, Trial) uses no credit and is never flagged. An absent Member is never flagged. The flag is cleared when the attendance no longer needs cover or a credit pays for it. Operations (owner and staff, MCP tools): `credits.list` (a Member's packs: granted, used, left) and `credits.uncovered` (flagged attendance, newest session first, with the count).
- BIL-8: Staff can create manual invoices and lines, edit `draft` and `issued` invoices, void invoices, and record payments.

  An invoice has 1–50 lines, each with a description (1–200 characters, trimmed). Editing replaces the lines and/or changes the due date; an issued invoice's new total cannot fall below what has been paid. Paid and void invoices cannot change (409 `invoice_paid`, `invoice_void`). Voiding is final; a paid invoice cannot be voided, a partly paid one can. Operations (owner and staff, all MCP tools): `invoices.list` (status, overdue, Account, search by number, name or phone; newest first, overdue oldest due first; paged, with the count and sums of every match), `invoices.get`, `invoices.create` (draft, or `issue: true`), `invoices.update`, `invoices.issue`, `invoices.void` (destructive) and `invoices.pay`. Issuing emits `invoice.issued` (`invoiceId`, `accountId`) for the message (BIL-10).
- BIL-9: Holders see their Account's invoices, lines and balances, and their pack credits remaining.

  The Invoices tab (`/invoices`) shows what is left to pay (unpaid issued invoices), each pack still usable (not past its end date) with its Member and sessions left, soonest end first, and the invoices: issued, paid and void, newest issue date first. Drafts are staff work and never shown. An invoice's page (`/invoices/:id`, the link in the messages) shows its lines, total, paid, balance and payments (date, method, amount; not who recorded them). Another Account's invoice, or a draft, is not found (404). Operations, for the `holder` role and not MCP tools: `invoices.mine`, `invoices.getMine`, `credits.mine`.
- BIL-10: Invoice messages:
  - An "invoice issued" WhatsApp message is sent when an invoice is issued.
  - A due reminder is sent `payment_reminder_days_before` days before the due date, and on the due date.
  - An overdue reminder is sent every `overdue_reminder_every_days` days while the invoice is unpaid.

  Messages go to the Account's phone, with the amount left to pay and a link to the invoice's page. The "invoice issued" message is queued in the issuing transaction (manual, billing run, assignment), so a failed issue sends nothing; a total of 0 is paid on issue and sends none. Reminders come from a daily job at 09:00 club time for issued invoices with a balance (never drafts, paid or void ones). "Before" is sent once, from `payment_reminder_days_before` days ahead up to the day before; only for an invoice issued before that window opened, since a later one has just had its "issued" message, and never when the setting is 0. "Due" is sent on the due date. "Overdue" is sent the day after the due date, then every `overdue_reminder_every_days` days. Each is deduped in the outbox per invoice, due date and occasion, so running the job twice sends nothing twice, a day missed through downtime is caught up once, and a due date moved by staff starts its reminders afresh.

### coach-pay

- PAY-1: The owner sets a default hourly rate per class type. The owner can also set a rate for one coach and one class type, which overrides the default.
- PAY-2: On `session.completed`, one `coach_session_pay` row is written for each assigned coach: hours, rate used, and amount. No row is written for a coach whose leave overlaps the session. If the session is edited or reopened, its rows are recalculated.
  - Note (T32): rates are whole minor units per hour (0 to 1 000 000 000); no rate at all means a row of 0 marked `none`, so a forgotten rate shows rather than hides the session. Staff can read rates; only the owner sets or removes them (audited). Hours are the scheduled length, not attendance; amount = rate × minutes ÷ 60, rounded half up. Rows are written in the attendance transaction (`session.completed`) and rewritten in the edit's transaction (`session.updated`, a new event from `scheduling.update`). A rewrite keeps a kept coach's rate snapshot while the class type is the same; a new coach, another class type, or a row that had no rate (`none`) takes today's rate. Leave is checked afresh each time, so leave given after the session drops that coach on the next edit. Attendance edits change nothing.
- PAY-3: The weekly report (Monday–Sunday, club timezone) shows hours and earnings for each coach, broken down by class type. It is shown on screen and can be exported as CSV.
- PAY-4: Every Monday at 08:00 club time, each coach receives a WhatsApp summary of the previous week.
  - Note (T33): the report sums the week's `coach_session_pay` rows by session start (club week, Monday 00:00 to Monday 00:00), so it shows completed sessions only, as they stand after edits; scheduled and cancelled sessions count nothing. Per coach and class type: sessions, minutes, amount, and `unrated` (sessions paid 0 for want of a rate, flagged on screen). Owner and staff see it (`pay.report`, an MCP tool) and download it (`pay.reportCsv`, `GET /admin/pay/report.csv?week&lang`, a file, so not an MCP tool): a row per coach and class type, then a total row; hours to two decimals and amounts in major units with a dot; UTF-8 with a BOM, CRLF; names quoted when needed and prefixed with `'` if they start like a formula. The screen opens on this week, like the schedule. The summary job (`coach-pay.summary`, weekly, Monday 08:00) sends each coach who has rows in the week before their sessions, hours and earnings (template `coach.weeklySummary`, unchanged); coaches with no sessions get nothing. It is sent once per coach and week (`coach-week:<coach>:<Monday>`), and a missed Monday is caught up at startup. Edits made after it was sent do not send it again.

### progress

- PRG-1: Coaches and staff set a Member's current Level. Each change is stored in history.
- PRG-2: Coaches and staff set a Member's status on any Skill: `not_started | learning | achieved`, with an optional note. Each change is appended to `member_skill_history`.
- PRG-3: The holder's progress view shows:
  - the current Level
  - the skills for that Level, grouped by category, with their statuses
  - a timeline of achievements
  - attendance history with remarks

  Coaches, staff and the owner set progress, over REST and MCP; a holder reads only their own Members' sheet and history, and changes nothing. Coaches find Members by name or member number (not a parent's phone) and see their current Level; the sheet lists every active Skill, `not_started` until set. A change with the same value and no note records nothing; a note on its own is kept as a remark, so the history holds every real change and every note. Notes are for the family (up to 500 characters) and are trimmed. Clearing the Level is a change too. An archived Level or Skill cannot be newly chosen or changed, but a Member keeps an archived Level they already have. The holder's view shows the skills of the current Level (all skills while there is none) and, as achievements, the Levels reached and the skills achieved, in club time and without who recorded them.

### dashboard

- DSH-1: The admin home page shows counts and links for:
  - pending registrations
  - sessions that need cover, this week and next
  - unpaid and overdue invoices, with totals
  - attendances without a valid membership
  - failed messages
  - WhatsApp gateway status
  - this week's coach hours
  - active Members by type
  - Note (T34): one call, `dashboard.overview` (`GET /admin/dashboard`, owner and staff, an MCP tool). Each count comes from the same service call, with the same filter, as the list it links to, and a test checks every pair. Unpaid is every issued invoice with a balance (overdue ones included) and shows what is left to pay; overdue is the subset past its due date. Sessions needing cover are those the week grid flags, this club week and next. Attendance without a valid membership links to a new list (`/admin/attendance/uncovered`, newest session first, each row opening the Member). Failed messages are those that failed in the last 7 days (`messages.failed`, `GET /admin/messages/failed`, a new list at `/admin/messages` with recipient, text, time and error): a failed message is final and cannot be dismissed, so an all-time count would never go down. The gateway state is shown to staff too; only the owner gets the link to the WhatsApp page, and the page warns whenever the state is not `working`. The dashboard waits at most 1 second for the gateway, then shows it as not responding. Active Members are counted per membership type, archived types only while someone holds them; a Member with two types counts in both. Coach hours are this club week's report totals, with sessions paid 0 for want of a rate called out.

### mcp

- MCP-1: The app serves MCP over Streamable HTTP at `/mcp`. Requests are authenticated with `Authorization: Bearer <api token>`.
- MCP-2: Admins create, list and revoke their own API tokens. A token is shown once and stored hashed, and has an optional expiry. A token acts as its Account, with that Account's roles.
- MCP-3: Every admin service operation is exposed both as a REST route and as an MCP tool. Both are registered from one definition (`defineOperation`), so they cannot get out of sync. A test checks that every admin operation has both.
- MCP-4: Destructive operations require `confirm: true`. These include:
  - voiding an invoice
  - deleting a session
  - unassigning a Member
  - changing a rate
  - ending a Membership
  - deleting reference data
- MCP-5: Every MCP call is audited (PLT-4, source = `mcp`). List tools are paginated with `cursor` and `limit`, default limit 50.

## Non-functional requirements

- **Performance:** at the target load in Implementation decision 7, the API answers in under 200 ms at p95, measured on the target VPS. The week grid loads in under 1 s on a 4G connection.
- **Security:**
  - PINs, OTPs, session tokens and API tokens are all stored hashed.
  - Every endpoint has an authorization test that a holder cannot reach another Account's data.
  - No secrets are committed to the repository. Secrets come from `.env`, which is git-ignored, and `.env.example` is kept up to date.
- **Accessibility:** WCAG 2.1 AA. Forms are usable on a phone, and the PIN and OTP inputs support autofill (`autocomplete="one-time-code"`).
- **Reliability:**
  - All jobs are idempotent.
  - Restarting the `app` container never causes a duplicate invoice or a duplicate WhatsApp message.
  - Litestream lag stays under 10 seconds under normal conditions.

## Tech stack

- Bun ≥ 1.2, ElysiaJS ≥ 1.2, TypeScript 6 (strict mode). Stay on 6.x: `vue-tsc` needs the JavaScript compiler, which TypeScript 7 no longer ships.
- Drizzle ORM, with `bun:sqlite` and `drizzle-kit` migrations. SQLite runs in WAL mode with `foreign_keys=ON`.
- `@modelcontextprotocol/sdk` for the MCP server
- `sharp` for resizing avatars
- Vue 3, Vite, Vue Router, Pinia, PrimeVue 4 (MIT; unstyled, styled with Tailwind through Volt components added per screen). Do not upgrade to PrimeVue 5: it is a commercial PrimeUI product that needs a license key, Tailwind CSS, vue-i18n (`id`, `en`), and Eden Treaty
- GitHub Actions; images published to GHCR
- WAHA (Docker image `devlikeapro/waha`), Litestream, and Caddy

## Commands

```
Install:      bun install
Dev:          bun run dev            # api (watch) + vite, proxied on :5173
Test (all):   bun run test           # api: bun test; web: vitest run
Test (api):   bun test --cwd apps/api
Test (web):   bun run --cwd apps/web test
E2E:          bun run e2e            # playwright against docker compose -f compose.test.yml
Lint:         bun run lint           # biome check .
Format:       bun run format         # biome check --write . (format + sort imports + safe fixes)
Typecheck:    bun run typecheck      # vue-tsc -b (all packages, .vue files included)
DB generate:  bun run db:generate    # drizzle-kit generate
DB migrate:   bun run db:migrate
Seed (dev):   bun run db:seed
Build:        bun run build          # vite build → apps/api/public (the API runs its TypeScript under Bun)
Deploy:       cd deploy && docker compose pull && docker compose up -d   # see docs/runbook.md
```

## Project structure

```
apps/
  api/
    src/
      app.ts                # Elysia app composition
      platform/             # db, settings, jobs, audit, events, http helpers
      modules/<module-id>/  # one folder per capability-map module:
        schema.ts           #   drizzle tables
        service.ts          #   business rules + can() checks
        operations.ts       #   defineOperation() → REST route + MCP tool
        jobs.ts             #   scheduled jobs (if any)
        *.test.ts           #   colocated tests
      mcp/                  # MCP server wiring over operation registry
    drizzle/                # generated migrations
  web/
    src/
      routes/{holder,coach,admin,auth}/
      components/
      stores/
      api/                  # eden treaty client
      i18n/
packages/
  shared/                   # TypeBox schemas, enums, money/time helpers
deploy/
  compose.yml, compose.test.yml, Caddyfile, litestream.yml
docs/
  adr/, GLOSSARY.md, runbook.md
e2e/                        # playwright smoke suite
tasks/                      # plan.md, todo.md
```

## Code style

- TypeScript strict mode, formatted by Biome (2-space indent, single quotes, no semicolons).
- File names are kebab-case. Database tables and columns are snake_case. TypeScript identifiers are camelCase.
- Money is stored as integer minor units (`amount_minor`). Times are ISO strings in UTC at the API boundary.
- Handlers contain no logic. Each module owns its own tables, and other modules call its service; they never query its tables directly.
- Web code reads `{ data, error }` from the Eden client and narrows on `error.status`. It never casts responses.

```ts
// apps/api/src/modules/scheduling/routes.ts
export const cancelSession = (service: SchedulingService) =>
  defineOperation({
    name: 'scheduling.cancelSession',
    description: 'Cancel a session and notify its Members.',
    method: 'POST',
    path: '/admin/sessions/cancel', // relative to the /api prefix
    roles: ['owner', 'staff'],
    destructive: true,
    input: t.Object({ id: t.String(), reason: t.Optional(t.String()) }),
    response: SessionSchema,
    handler: ({ actor, input, audit }) => service.cancel(actor, input, audit),
  })

// Mounted with a statically chained call, so Eden keeps the route's types:
new Elysia().post(op.path, ...ops.route(op))
```

## Testing strategy

- **Unit tests** (`bun test`): pure rules.
  - proration
  - sibling discount
  - credit selection
  - pay calculation
  - leave overlap
  - clone conflict detection
  - timezone and week boundaries
  - OTP and lockout
- **Integration tests** (`bun test`): service and operation tests against a real SQLite database in memory, migrated fresh for each test file. A fake `WhatsAppSender` and a fake clock are injected. Every operation gets:
  - an authorization test (forbidden role; a holder reaching another Account)
  - a happy-path test
- **Parity test:** every operation with an admin role is registered as both a REST route and an MCP tool, and destructive operations reject calls without `confirm`.
- **Job tests:** each job runs twice at the same fake time, and the test checks that the second run creates no new records or messages.
- **Web tests** (Vitest): components with logic, such as the PIN/OTP inputs, week grid, clone preview and attendance sheet.
- **E2E tests** (Playwright, about 6 flows):
  - register and get approved
  - log in, forgot PIN
  - build a week and clone it
  - coach marks attendance
  - billing run and mark paid
  - holder views progress
- **Coverage:** at least 85% line coverage on `modules/*/service.ts`. No threshold elsewhere.

## Boundaries

- **Always:**
  - Put rules in services and call `can()` there.
  - Register each admin operation through `defineOperation`.
  - Add a migration for every schema change.
  - Write tests with every change.
  - Run `lint`, `typecheck` and `test` before committing.
  - Store money as integer minor units and times in UTC.
  - Send WhatsApp messages only through the outbox.
  - Declare `response` schemas on every route, and call the API from the web app only through the Eden client.
- **Ask first:**
  - adding a dependency
  - changing a decision recorded in an ADR (that needs a new ADR)
  - changing the auth or lockout parameters
  - adding a message type
  - changing the order of the module capability map
- **Never:**
  - Store PINs, OTPs or tokens in plain text, or write them to logs.
  - Call WAHA directly from outside `messaging`.
  - Query another module's tables.
  - Commit `.env` or the WAHA session data.
  - Remove a failing test, or lower its threshold, to get a green build.
  - Use hand-written `fetch` calls or `as` casts on API responses in `apps/web`.
  - Register routes dynamically in a way that loses the `App` type.

## Success criteria

1. A new parent registers by WhatsApp OTP and adds 2 kids. Staff assign a period Membership to each. On the next billing day, one invoice is issued to the Account, with the sibling discount on the cheaper kid.
2. Staff build a week of sessions and clone it for 4 weeks. The preview flags a coach who is on leave. After confirming, all 4 weeks exist.
3. A coach marks attendance on a phone. A pack Member's credits go down by 1. Pay rows are written for each coach. The holder sees the remark.
4. On Monday the weekly report and the WhatsApp summaries match the completed sessions × rates. Changing a rate afterwards does not change past rows.
5. A coach submits a leave notice. Affected sessions show as "needs cover" on the dashboard until a coach is reassigned.
6. Through MCP, using a staff token, an AI assistant lists unpaid invoices and records a payment. It cannot change rates (owner-only). Every call appears in the audit log.
7. After `docker compose down -v` on a fresh host, following `docs/runbook.md` restores all data except avatars, and the app works.
8. The parity test, the authorization tests and the job idempotency tests all pass in CI.

## Open questions

None. The four earlier questions were resolved on 2026-12-11; see Implementation decisions 2, 4, 5 and 6.
