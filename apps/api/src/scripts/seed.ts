import { addDays, fromUtc } from '@gsa/shared'
import { buildApp } from '../app'
import { type Clock, systemClock } from '../platform/clock'
import { openDatabase, runMigrations } from '../platform/db'
import { TEST_ARGON2 } from '../platform/test-utils'

/**
 * T36: a deterministic demo club for the E2E smoke suite. Run against an empty
 * database (`bun run db:seed`), it creates the accounts, members, catalog and
 * sessions the Playwright flows drive. Idempotent: a second run finds the
 * owner and does nothing.
 *
 * Every account signs in with PIN `1234`; the OTP/invite messages are captured
 * by the fake sender and read back at `/e2e/messages`.
 */

const TZ = 'Asia/Jakarta'

export const E2E = {
  owner: { phone: '+6281200000001', pin: '1234', name: 'Pemilik' },
  staff: { phone: '+6281200000002', pin: '1234', name: 'Staf Ani' },
  coach: { phone: '+6281200000003', pin: '1234', name: 'Coach Budi' },
  holder: { phone: '+6281200000004', pin: '1234', name: 'Ibu Sari' },
} as const

export async function seedDemoClub(b: ReturnType<typeof buildApp>, clock: Clock) {
  const today = fromUtc(clock.now(), TZ).date
  const day = (n: number) => addDays(today, n)

  const owner = await b.identity.createAccount({ ...E2E.owner, roles: ['owner'] })
  const staff = await b.identity.createAccount({ ...E2E.staff, roles: ['staff'] })
  const coach = await b.identity.createAccount({ ...E2E.coach, roles: ['coach'] })
  const holder = await b.identity.createAccount({ ...E2E.holder, roles: ['holder'] })

  const ayu = b.members.add(holder.id, {
    name: 'Ayu',
    dateOfBirth: '2016-05-10',
    gender: 'female',
    isKid: true,
    emergencyName: 'Ibu Sari',
    emergencyPhone: holder.phone,
  })

  // Catalog (class types `group`/`private`/`trial`/`free` are seeded by migration 0007).
  const bulanan = b.membershipTypes.create({
    kind: 'period',
    name: 'Bulanan',
    priceMinor: 450_000,
    classTypeIds: ['group'],
  })
  const paket = b.membershipTypes.create({
    kind: 'pack',
    name: 'Paket 8 Sesi',
    priceMinor: 400_000,
    classTypeIds: ['group'],
    credits: 8,
    validDays: 90,
  })
  const kelas = b.catalog.createClass({
    name: 'Kelompok Anak',
    classTypeId: 'group',
    durationMinutes: 60,
    coachIds: [coach.id],
  })
  const level1 = b.skills.createLevel({ name: 'Level 1' })
  const category = b.skills.createCategory({ name: 'Senam Lantai' })
  const rollDepan = b.skills.createSkill({
    name: 'Roll depan',
    categoryId: category.id,
    levelId: level1.id,
  })

  // A current period Membership activates Ayu and generates her invoice.
  b.memberships.assign(staff.id, {
    memberId: ayu.id,
    membershipTypeId: bulanan.id,
    startDate: day(-30),
  })

  // Sessions: one completed yesterday (attendance, pay, credits), one started
  // yesterday but unmarked (the coach marks it in the E2E flow), two upcoming.
  const done = b.scheduling.create({
    classId: kelas.id,
    date: day(-1),
    startTime: '09:00',
    coachIds: [coach.id],
  })
  const markable = b.scheduling.create({
    classId: kelas.id,
    date: day(-1),
    startTime: '11:00',
    coachIds: [coach.id],
  })
  const tomorrow = b.scheduling.create({
    classId: kelas.id,
    date: day(1),
    startTime: '09:00',
    coachIds: [coach.id],
  })
  const nextWeek = b.scheduling.create({
    classId: kelas.id,
    date: day(7),
    startTime: '09:00',
    coachIds: [coach.id],
  })
  for (const s of [done, markable, tomorrow, nextWeek]) b.assignment.assign(staff.id, s.id, ayu.id)

  b.attendance.submit({ accountId: coach.id, roles: ['coach'] }, done.id, [
    { memberId: ayu.id, status: 'present' },
  ])

  b.progress.setLevel(coach.id, ayu.id, level1.id, 'Naik ke Level 1')
  b.progress.setSkill(coach.id, ayu.id, rollDepan.id, 'achieved', 'Bagus!')

  return {
    accounts: { owner, staff, coach, holder },
    members: { ayu },
    catalog: { bulanan, paket, kelas, level1, category, rollDepan },
    sessions: { done, markable, tomorrow, nextWeek },
  }
}

if (import.meta.main) {
  const path = process.env.DATABASE_PATH ?? './data/gsa.sqlite'
  const { db, close } = openDatabase(path)
  try {
    runMigrations(db)
    const clock = systemClock
    const b = buildApp({ db, clock, argon2: TEST_ARGON2 })
    if (b.identity.findByPhone(E2E.owner.phone)) {
      console.log(`${path} already seeded`)
    } else {
      const summary = await seedDemoClub(b, clock)
      console.log(`seeded ${path}: ${summary.members.ayu.memberNo} (${summary.members.ayu.name})`)
    }
  } finally {
    close()
  }
}
