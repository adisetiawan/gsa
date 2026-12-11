# 0001 — Tech stack, repository and deployment

- Status: Accepted
- Date: 2026-12-11

## Context

One gymnastics club needs a web app for members, parents, coaches and admins. The operator wants a small, self-hosted stack that is cheap to run and simple to restore.

## Decision

- **Single tenant.** One deployment serves one club. No `club_id` columns. Club-wide settings (timezone, billing day, sibling discount, reminder timings) live in a `settings` table.
- **Runtime/API:** Bun + ElysiaJS. The API serves REST (`/api/*`), the MCP endpoint ([0009](0009-mcp-server.md)) and the built Vue assets.
- **Layered code:** HTTP and MCP handlers are thin adapters over one domain/service layer. All business rules (billing, credits, pay calculation, permission checks) live in services, never in handlers.
- **Web UI:** One Vue 3 SPA (Vite), mobile-first, with role-based route groups: holder (parent/adult), coach, admin. Admin screens are also usable on desktop. It has an installable PWA manifest and no offline mode.
- **Single repository** (Bun workspaces): `apps/api`, `apps/web` and `packages/shared` (shared types and validation schemas).
- **Database:** SQLite through `bun:sqlite` with Drizzle ORM and Drizzle migrations. WAL mode is on. Litestream replicates the database file continuously ([0010](0010-file-storage-and-backup.md)).
- **Time:** All timestamps are stored in UTC. The club timezone (an IANA name, set by the owner) is used to show times, to work out "the week", to evaluate the billing day and to fire reminders. Changing it does not rewrite stored data.
- **Background jobs:** An in-process scheduler in the API container runs these jobs: billing run, reminders, weekly coach summary and report, leave and cover checks. Each job is idempotent and records its last run in the database, so a restart never sends duplicates.
- **Deployment:** Docker Compose with these services:
  - `app` — Bun API plus static UI
  - `litestream` — sidecar replicating the database
  - `wa-gateway` — WAHA ([0008](0008-whatsapp-notifications.md))
  - a reverse proxy with TLS, e.g. Caddy

  Named volumes hold `data/` (the database) and `uploads/`.

## Consequences

- Only one process may write to the database, so the `app` service runs as a single replica. This is acceptable at one-club scale.
- In-process jobs mean there is no queue infrastructure. Each job must be made safe to re-run.
- Adding a second club later means another deployment, not a schema change.
