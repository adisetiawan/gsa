# 0010 — File storage and backup

- Status: Accepted
- Date: 2026-12-11

## Decision

- **Avatars** are uploaded by holders (and admins). On upload they are resized to 256 px WebP and stored as files on the `uploads` Docker volume, under random file names. The app serves them only to users allowed to see that Member.
- **Litestream** replicates the SQLite database continuously to a replica target configured through environment variables. The bucket or path is chosen at deploy time.
- **The uploads volume is deliberately not backed up.** If the host is lost, avatars are lost and holders upload them again. Nothing else of value is stored outside the database.
- **The WAHA session volume is not backed up either.** If it is lost, the owner pairs the number again by QR code.
- **Restore runbook:**
  1. `litestream restore` the database.
  2. Start the compose stack.
  3. Pair WhatsApp again.

## Consequences

- If a future feature stores important files (e.g. invoice PDFs, documents), it must either keep them in the database or add a volume backup by superseding this ADR.
