# 0005 — Classes, scheduling and attendance

- Status: Accepted
- Date: 2026-12-11

## Decision

- **Class types** are rows that staff manage. They are seeded with Group, Private (1-on-1), Trial and Free. Each has a default capacity, and an `is_billable` flag (Free and Trial are not billable).
- **Classes** belong to a class type and have a name, a default duration, a default capacity, default coaches (one or more), and a default level (optional).
- **Sessions are concrete dated rows.** There is no recurring template. A session has:
  - date, start and end time (UTC, entered in club time)
  - its class
  - coaches (many-to-many)
  - members (many-to-many)
  - capacity
  - status: `scheduled` | `cancelled` | `completed`
- **Week view:** staff manage a Monday–Sunday grid in the club timezone. Each day can hold multiple sessions.
- **Clone:** staff pick one or more sessions and the target dates (specific dates, or "every week until date X"). Each clone copies the session's time, class, coaches and members. Clones are independent rows, so later edits to one never change another. A conflict check warns when a coach or member is double-booked, or a coach is on leave.
- **Member assignment:** staff add and remove Members per session.
  - The UI warns, without blocking, when the session is over capacity.
  - It also warns when the Member has no Membership covering that class type.
  - A Private session holds exactly one Member.
- **Attendance:** after a session (or during it), an assigned coach or any staff member marks each Member `present` or `absent`, with an optional **remark**.
  - The remark is the session review that the holder sees.
  - Submitting attendance moves the session to `completed`, which triggers credit use ([0004](0004-membership-types-and-billing.md)) and coach hours ([0006](0006-coach-pay-and-leave.md)).
  - Attendance can be edited later, and edits are logged.
- **Cancelling** a session notifies the assigned Members' holders and the coaches by WhatsApp. Cancelled sessions never count toward pay or credits.
