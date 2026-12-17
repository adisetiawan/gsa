# Runbook

Operating the club app: one server running Docker Compose. Every command below runs in `deploy/` on the server unless it says otherwise.

## The stack

| Service      | What it does                                                      | State it keeps                   |
| ------------ | ----------------------------------------------------------------- | -------------------------------- |
| `app`        | API, MCP and the web app, plus scheduled jobs. Exactly one copy.  | `data` volume (SQLite database)  |
| `litestream` | Copies every database change to the replica, about once a second. | none (the replica is off-site)   |
| `wa-gateway` | WAHA, the WhatsApp gateway. Only `app` can reach it.              | `waha` volume (WhatsApp session) |
| `caddy`      | HTTPS on ports 80/443, with automatic certificates.               | `caddy_data` (certificates)      |

| Volume    | Backed up?                                                        |
| --------- | ----------------------------------------------------------------- |
| `data`    | **Yes**, continuously, by Litestream.                             |
| `uploads` | No. Avatars and logos are uploaded again after a loss (ADR 0010). |
| `waha`    | No. Pair the WhatsApp number again after a loss.                  |

## First install

1. Install Docker with the Compose plugin. Point the club's domain (an A/AAAA record) at the server, and open ports 80 and 443.
2. Copy `deploy/` to the server, for example to `/opt/gsa`.
3. Create `/opt/gsa/.env` from `.env.example` in the repository:
   - `APP_IMAGE=ghcr.io/<owner>/<repo>:latest`
   - `SITE_ADDRESS`: the domain. `APP_URL=https://<domain>`.
   - `WAHA_API_KEY`: a long random string, e.g. from `openssl rand -hex 32`.
   - `LITESTREAM_REPLICA_URL`, plus `LITESTREAM_ACCESS_KEY_ID` and `LITESTREAM_SECRET_ACCESS_KEY`. Add `LITESTREAM_ENDPOINT` for an S3-compatible store (Backblaze B2, Cloudflare R2, MinIO).
   - Keep `.env` readable by root only: `chmod 600 .env`.
4. If the GHCR package is private: `docker login ghcr.io` with a token that has `read:packages`.
5. Start everything:

   ```bash
   docker compose pull && docker compose up -d
   ```
6. Check it (see [Health](#health)).
7. Create the owner Account. You are asked for the owner's name and a 4-digit PIN, twice; the PIN is not shown as you type:

   ```bash
   docker compose exec app bun run create-owner 0812xxxxxxxx
   ```

   Running it for a number that already has an Account makes that Account an owner and keeps its PIN.
8. Sign in at `https://<domain>` with that number and PIN, then pair WhatsApp (see [WhatsApp](#whatsapp)).

## Update

Each merge to `main` that passes CI publishes `:latest` and `:sha-<commit>` to GHCR (`.github/workflows/release.yml`).

```bash
docker compose pull app && docker compose up -d app
```

Migrations run when the app starts, with foreign keys off while they run; the app refuses to start if a migration left a broken reference. To roll back, set `APP_IMAGE` to an earlier `:sha-…` tag and run the same command. This only works if no migration has run since that commit: migrations are not reversed, so after a schema change restore from the replica instead (see [Restore](#restore-the-database)).

## Self-registration

- Parents and adult members sign up themselves at `APP_URL/register` (also linked from the sign-in page as **Daftar**). They get a WhatsApp code, choose a name and PIN, then add their children and/or themself.
- New Members are **Menunggu** (pending) until staff assign a membership. They are not invoiced and cannot be put into sessions yet.
- A number that already has an account cannot register again; the page sends the person to sign in (or "Lupa PIN?").
- Another adult in the same family who trains needs an account of their own: one account holds at most one adult profile.

## Members

- **Anggota** lists every Member. Search by name, member number (`0002` is enough) or the holder's phone. The **Menunggu** tab is the queue of new registrations, oldest first: they wait there until a membership is assigned.
- **Tambah anggota** is for sign-ups at the club. Enter the parent's (or adult member's) WhatsApp number and name, then the Member. A new number gets an account and a WhatsApp invite to set a PIN; a known number gets the Member added to its account, with no message.
- Staff cannot add Members to a staff or owner account; the owner can.
- **Photos and profiles:** parents change their children's details and photos from their home page; staff can do it from the Member's page (**Ubah profil**, **Ganti foto**). Photos are JPEG, PNG or WebP up to 5 MB and are stored small (256 px) in the `uploads` volume, which is not backed up: after losing the host, people upload them again.

## Classes

- **Kelas** (under **Lainnya** on phones) lists the club's classes; **Jenis kelas** lists the class types. Group, Private 1-on-1, Trial and Free are there from the start. Trial and Free are not billed.
- A class needs at least one coach. Coaches are accounts with the Pelatih role: add them under **Akun** first.
- Nothing here is deleted. **Arsipkan** hides a class or type from the pickers; tick **Tampilkan yang diarsipkan** to find it again and **Aktifkan lagi** to restore it.
- **Keanggotaan** lists what members can buy. Only the owner adds or changes these; staff see the list. Type prices in whole rupiah (no dots). A new price only affects invoices made afterwards.
- Monthly or pack is chosen once. To switch, add a new membership type and archive the old one. A membership type can be deleted only until a member has it; after that, archive it.

## Memberships

- Open a Member (**Anggota**) and use **Berikan keanggotaan** in **Keanggotaan**. Choose the type and the start date (today by default). A monthly membership can have an end date; leave it empty to keep it going. A pack ends by itself after its valid days; the form shows the date.
- The first membership makes a waiting Member **Aktif**. Each night at 00:15 club time, Members whose memberships have all ended become **Tidak aktif**. A membership starting later still counts, so nobody is lapsed while waiting for it to start.
- **Akhiri** ends a membership today (the end day still counts); **Ubah** changes its dates. Moving the end date later, or giving a new membership, makes an inactive Member active again. Memberships are never deleted, and their type cannot be changed: end one and give the new one.

## Levels and skills

- **Keterampilan** (under **Lainnya** on phones) has three tabs: skills, **Level** and **Kategori**. Add the levels and categories first; a skill needs a category and may belong to a level.
- Change the level order with the arrows on **Level**. A level can also be set on a class (on the class form).
- Nothing here is deleted: archive instead. Coaches' progress records keep pointing at archived levels and skills.

## Schedule

- **Jadwal** shows one week, Monday to Sunday, in the club's time zone. Use the arrows for other weeks and **Minggu ini** to come back.
- Add a session with **Tambah sesi** or a day's **+**. Choose the class and the start time: the end, capacity and coaches fill in from the class, and can be changed.
- Tap a session to change it or delete it. Only a session that is still scheduled can be deleted; once a session has happened or been cancelled, it stays. A cancelled session cannot be changed.
- On a session's page, **Anggota** shows who is in it and how full it is. Type a name or member number to add someone. A Member still waiting for a Membership cannot be added. A private session takes one Member. Going over capacity, or adding someone whose Membership does not cover the class that day, is allowed but shows a warning, and the roster marks them **Tanpa Membership**. Tap **×** to take someone out.
- To repeat sessions, tap **Salin sesi** on **Jadwal**, tap the sessions to copy, then **Lanjut**. Choose **Hari yang sama setiap minggu** with an end date, or pick dates. **Pratinjau** shows every copy and warns where a coach or Member is already in another session then, or a session has more Members than places. Change anything and preview again; **Buat … sesi** creates them all. Copies keep their Members; each copy is its own session afterwards.
- Coaches see their own sessions for the next four weeks under **Jadwal**, with who is in each; tapping a name opens that Member's skill sheet. Families see the sessions their children are in under **Jadwal**.
- **Batalkan sesi** on a session's page cancels it, for example when the hall is closed. Add a reason if you like; it goes into the WhatsApp message that its coaches and each family get (one per family, however many children). A session that has already ended is cancelled quietly. Cancelling cannot be undone, and a session with attendance cannot be cancelled. To remove a session nobody has been told about, delete it instead.
- **Izin (leave):** a coach opens **Izin**, picks **Satu hari**, **Beberapa hari** or **Beberapa jam**, gives the dates or times and a reason, and taps **Kirim izin**. It counts at once; no approval is needed. The owner and staff get a WhatsApp message naming the coach's sessions that now need cover, with a link to that week. On **Jadwal** those sessions show **Perlu pengganti**, and the week lists who is on leave and why. Open the session and choose another coach (the one on leave is tagged **izin**), or cancel it; the mark then goes. A coach can **Tarik izin** before it starts; after that, staff change the sessions by hand. While copying sessions, a coach on leave is flagged in the preview.
- Reminders go out automatically, by default 24 hours before each session, to its coaches and to each family once. The owner can change the number of hours (`sessionReminderHours`, 1–168) through the settings API until a settings page exists.
- **Absensi:** from a session's start, its coach taps **Isi absensi** on **Jadwal**, marks each Member **Hadir** or **Tidak hadir** (**Tandai sisanya hadir** fills the rest), adds a **catatan** for the family where useful, and taps **Kirim absensi**. The session becomes completed. Sessions waiting for attendance stay on the coach's list for 14 days. Afterwards only staff change it: open the session, tap **Absensi**, change it and **Simpan perubahan**; every change is recorded. Families see attendance and notes on their child's **Progres** page. A Member with attendance cannot be removed from the session.
- **Anggota** for staff can be narrowed to one membership type (**Semua jenis membership**), for example to see everyone on a monthly plan.

## Progress

- Coaches open **Anggota** and search by name or member number. On a Member's page they set the **Level** and each skill: **Belum mulai**, **Sedang belajar** or **Sudah bisa**, with an optional note for the family. Staff do the same from the Member's page (**Perkembangan**).
- Every change is kept in **Riwayat**; nothing is deleted. Saving without a change and without a note records nothing.
- Parents see their child's level, the skills of that level, and the achievements with the coach's notes, from the child's page. They cannot change anything.

## Billing

- **Tagihan** lists every invoice, newest first, with the total, paid and balance (**Sisa**) of what is shown; void ones never count. Tabs: **Belum lunas**, **Terlambat** (oldest due first), **Lunas**, **Draf**, **Batal**. Search by invoice number, name or phone.
- **Tagihan baru:** find the family by one of its Members, add lines (a Member per line is optional; start an amount with a minus for a discount), optionally a due date, then **Simpan dan terbitkan** or **Simpan sebagai draf**. Issuing gives the next number (`INV-2026-0001`, restarting each year) and today's date; an empty due date means the club's `invoiceDueDays` (7 by default).
- **Billing day** (owner setting `billingDay`, 1–28, default 1): at 00:30 that day every family gets one invoice for the month ahead, a line per monthly Membership, issued and due after `invoiceDueDays`. Further kids get `siblingDiscountPct` off (the dearest kid pays in full; adults never get it). If the server was down that night, it catches up on the next night. Running it again never makes a second invoice for the same family and month, even if the first was voided.
- Assigning a monthly Membership that starts mid-month issues its own invoice at once, prorated by days; one back-dated to earlier months catches up to this month on that invoice. One that starts on the next billing day waits for the run. To undo a wrong charge, edit or void the invoice; changing a Membership's dates later does not re-bill.
- **Packs:** assigning a pack issues its invoice at once and gives its sessions; the member page shows **Sisa 7 dari 8 sesi** on each pack. Each attendance marked present uses one session from the pack that ends soonest (an absence too, if the pack type says absences count); a monthly Membership covering the class comes first and uses none. Free and trial classes use none. Correcting attendance gives the session back. Sessions can be used until the pack's end date; moving the end date (**Ubah**) moves it.
- A Member marked present with no monthly Membership and no pack session left is flagged as attending without a Membership (it will show on the dashboard). Assigning a pack or Membership that covers that day (back-dated if need be) clears the flag at once; a pack pays for it with a session. Changing the attendance to absent clears it too. Moving a Membership's dates afterwards does not; edit the attendance (a remark is enough) to recheck it.
- **Families** see their invoices under **Tagihan** in their app: what is left to pay, each pack's sessions left (**Sisa sesi paket**) and every issued, paid or cancelled invoice (never drafts). They cannot pay in the app; they pay as the club tells them, and staff record it.
- **WhatsApp:** each issued invoice sends the family a message with the amount and a link to it. At 09:00 every day, unpaid invoices get a reminder `paymentReminderDaysBefore` days before the due date (3 by default; 0 turns it off) and on the due date, then the day after it and every `overdueReminderEveryDays` days (7 by default) until paid or voided. Changing an invoice's due date starts its reminders again. A draft, a paid invoice and a void one get none.
- On an invoice: **Terbitkan tagihan** for a draft; **Catat pembayaran** (amount, **Seluruh sisa** for the rest, date, how) for an unpaid one; it becomes **Lunas** when nothing is left. Payments cannot be undone; if one was wrong, void the invoice and make a new one. **Ubah tagihan** changes lines or the due date until it is paid. **Batalkan tagihan** voids it for good (not once paid).

## Coach pay

- **Lainnya → Pelatih** shows the hourly rates. **Tarif bawaan per jenis kelas** is what every coach gets for that class type; under each coach, **Ubah** sets their own rate (**tarif khusus**), and **Pakai tarif bawaan** removes it. Only the owner changes rates; staff see them.
- A class type with no rate shows **Belum ada tarif: dibayar 0**: its sessions are still recorded, at 0, so set the rate and then edit the session to pay it at the new rate.
- Pay is written when attendance is submitted: the scheduled hours × the rate at that moment. Changing a rate later does not change sessions already completed. Editing a completed session (time, coaches, class) recalculates it: coaches who stay keep their old rate unless the class type changed or they had no rate.
- A coach on leave during the session gets nothing for it. Leave given after the session takes effect when the session is next edited.
- **Jam mingguan** (the first tab under **Pelatih**) shows each coach's completed sessions, hours and pay for a Monday–Sunday week, by class type. It opens on this week; use **‹** for last week, the one to pay. Sessions marked **tanpa tarif** were paid 0: set the rate under **Tarif**, then edit those sessions. **Unduh CSV** downloads the week shown, for a spreadsheet.
- Every Monday at 08:00 each coach who taught last week gets a WhatsApp summary of their sessions, hours and pay. Each coach gets it once per week; if the server was down at 08:00, it goes out when the server is back. Changes made after Monday do not send it again, so tell the coach yourself.

## Dashboard

- **Dasbor** is where the owner and staff land. Each number opens the list it counts: **Pendaftaran baru**, **Sesi perlu pengganti** (this week and next, on the schedule), **tagihan belum lunas** and **tagihan terlambat** (with what is left to pay), **Hadir tanpa membership**, **Pesan gagal**, **Jam pelatih minggu ini**, and active Members per membership type (a Member with two types counts in both).
- A red box at the top means WhatsApp is not connected: messages wait in the queue. The owner fixes it from **Buka WhatsApp**; staff should tell the owner.
- **Hadir tanpa membership** lists Members marked present with nothing covering the class. Assign a Membership or pack that covers that day, or correct the attendance; either clears it.
- **Pesan gagal** lists WhatsApp messages from the last 7 days that could not be sent, with the reason (for example, a number not on WhatsApp). They are not sent again: correct the phone number, and reach the person another way if it matters.

## Accounts and invites

- Admins add people under **Akun**. The new Account gets a WhatsApp invite with a link to `APP_URL/invite` and a code valid for 72 hours, so `APP_URL` must be the address people actually open.
- Staff can add and edit coach and holder Accounts. Only the owner can add staff or owners, change their Accounts, or reset a PIN.
- If someone missed their invite: open their Account and press **Kirim ulang undangan** (only while they have no PIN), or let them use "Lupa PIN?" on the sign-in page.
- **Reset PIN** (owner): their PIN stops working, they are signed out everywhere, and a new invite is sent. If WhatsApp is down, the page shows the code instead: give it to them in person, never through another chat. They enter it at `/invite`.
- **Change number**: a code is sent to the new number; the admin types it in to confirm. The person is then signed out and signs in with the new number.

## Sign-in protection

- 5 wrong PINs in a row lock an Account for 15 minutes. The user sees only "wrong phone number or PIN". To unlock sooner, the user can reset the PIN themselves with "forgot PIN", or the owner can reset it (arrives with account management, T13).
- "Forgot PIN" sends a 6-digit code by WhatsApp, so it only works while the WhatsApp number is paired. A number can ask for 3 codes an hour; each code lasts 5 minutes and allows 5 tries. Setting the new PIN signs the Account out everywhere else.
- If the owner forgets their PIN while WhatsApp is not paired (so "forgot PIN" cannot send a code), set a new one from the server: `docker compose exec app bun run create-owner <their phone> --reset-pin`. It asks for the new PIN twice and signs that Account out everywhere.
- 20 failed sign-ins from one address within 15 minutes block that address until the 15 minutes are up. The block is kept in memory, so restarting `app` clears it.
- The client address comes from Caddy's `X-Forwarded-For` (`TRUST_PROXY=true` in compose). If another proxy or a CDN is put in front of Caddy, configure Caddy's `trusted_proxies` for it; otherwise every visitor shares that proxy's address and its limit.

## Health

```bash
curl -s https://<domain>/api/health
```

| Field       | Meaning                                                                                                                                                   |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`    | `ok`, `degraded` (WhatsApp down or a migration pending) or `down` (database unusable, HTTP 503). Docker marks `app` unhealthy only when it is `down`.     |
| `db`        | `ok` or `error`.                                                                                                                                          |
| `migration` | `applied` is the newest migration in the database; `pending` should be 0.                                                                                 |
| `gateway`   | `ok` while the WhatsApp number is connected; `down` if it is not paired, still starting, or WAHA is unreachable; `not_configured` if `WAHA_URL` is unset. |

Other checks:

```bash
docker compose ps                                   # every service Up, app (healthy)
docker compose logs --tail 100 app                  # job and request errors
docker compose exec litestream litestream ltx /data/gsa.sqlite   # replica files, newest last
```

The `created` time of the newest `ltx` line should be recent whenever the app has written something. If replication stops, look at `docker compose logs litestream` (usually credentials or the bucket).

## Restore the database

Use this after losing the server or the `data` volume, or to roll back a bad change. Litestream restores the newest replicated state. Add `-timestamp 2026-12-01T10:00:00Z` to `restore` to go back to a point in time.

1. Stop the stack:

   ```bash
   docker compose down
   ```
2. On a new server, do steps 1–4 of [First install](#first-install). On the same server, move the damaged database aside first:

   ```bash
   docker volume rm gsa_data
   ```

   (`docker volume ls` shows the exact name.)
3. Restore from the replica, and give the file to the app's user:

   ```bash
   docker compose run --rm --no-deps litestream restore -if-replica-exists /data/gsa.sqlite
   docker compose run --rm --no-deps -u root app chown -R bun:bun /data
   ```
4. Start the stack and check [Health](#health):

   ```bash
   docker compose up -d
   ```
5. Pair WhatsApp again if the `waha` volume was lost too (see [WhatsApp](#whatsapp)).

**Restore drill** — last rehearsed **2026-12-17** on the local trial stack: the seeded club (4 accounts, 1 Member, 1 issued invoice) was written, `gsa_data` was deleted, the steps above restored it from the local `replica`, and the app came back healthy (`db: ok`, `migration: pending 0`) with every row intact. Only avatars (the `uploads` volume, deliberately not backed up) and the WhatsApp pairing are recreated by hand. Re-run this drill whenever the restore path changes, and move the date forward here.

## WhatsApp

The club's number is paired once, by QR code, from **Admin → WhatsApp** (owner only). Pair again after the `waha` volume is lost, or if the phone unlinks the session.

1. Open the page. If it says _Stopped_, press **Start**.
2. When the QR code appears, on the club phone open WhatsApp → **Linked devices** → **Link a device**, and scan it. The code refreshes by itself.
3. The page changes to _Connected_ and shows the number. `/api/health` now reports `gateway: ok`.

While the number is not connected, reminders wait in the outbox and are sent once it is back. Sign-in codes are sent immediately or not at all, so users ask for a new code. **Unlink number** logs the session out; WAHA restarts it in pairing mode.

WAHA's own dashboard and Swagger UI are switched off. WAHA is not published on any port, and every call needs `WAHA_API_KEY`.

## Local trial of the full stack

From `deploy/`, with no domain or bucket needed:

```bash
docker compose --env-file trial.env -f compose.yml -f compose.trial.yml up -d --build
```

The app is at https://localhost:8443 (accept Caddy's local certificate). Litestream replicates to a local `replica` volume. Remove everything with `down -v`.
