# 0003 — Member registration and lifecycle

- Status: Accepted
- Date: 2026-12-11

## Decision

- **Self-registration:** the user enters a phone number and receives a WhatsApp OTP. After verifying it they set a PIN, and the Account is created with the `holder` role. They then add one or more Member profiles: themself (adult) and/or kids (name, date of birth, gender, medical notes, emergency contact).
- **New Members start as `pending`.** The Account can log in right away, but a pending Member is not invoiced and cannot be added to sessions. Admins see a "New registrations" queue on the dashboard. A Member becomes `active` when an admin assigns at least one Membership.
- **Member statuses:** `pending` → `active` → `inactive`. A Member becomes inactive when no Membership is current, or when an admin sets it.
- **Kid or adult** is a flag on the Member, not a separate entity. Kids are managed by their holder Account. An adult Member is managed by their own Account. A parent who also trains has a self Member under the same Account.
- **Admins can also create Accounts and Members directly**, for walk-ins, without the OTP step ([0002](0002-accounts-roles-and-authentication.md)).
- **Holders can see and edit** for their Members:
  - profile, and avatar upload ([0010](0010-file-storage-and-backup.md))
  - Memberships and credits remaining
  - upcoming sessions
  - attendance with coach remarks
  - Level, and skills with history
  - invoices and their status

  Holders cannot change Memberships, schedules or skills.
