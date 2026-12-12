import { formatMemberNo, type Gender, isLocalDate, normalizePhone } from '@gsa/shared'
import { and, asc, eq, sql } from 'drizzle-orm'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { AppError } from '../../platform/errors'
import { members } from './schema'

export type MemberInput = {
  name: string
  dateOfBirth: string
  gender: Gender
  isKid: boolean
  medicalNotes?: string
  emergencyName: string
  emergencyPhone: string
}

export type MembersOptions = {
  db: Db
  clock: Clock
  /** Today in the club timezone, `YYYY-MM-DD`: no date of birth after it. */
  today: () => string
}

const invalid = (path: string, message: string) =>
  new AppError(422, 'validation_failed', message, [{ path, message }])

/** Members (ADR 0003). Self-registration and holder access; admin access comes in T15. */
export function createMembersService({ db, clock, today }: MembersOptions) {
  const view = (row: typeof members.$inferSelect) => ({
    id: row.id,
    memberNo: row.memberNo,
    name: row.name,
    dateOfBirth: row.dateOfBirth,
    gender: row.gender,
    isKid: row.isKid,
    medicalNotes: row.medicalNotes,
    emergencyName: row.emergencyName,
    emergencyPhone: row.emergencyPhone,
    status: row.status,
    createdAt: row.createdAt,
  })

  function check(input: MemberInput) {
    const name = input.name.trim()
    const emergencyName = input.emergencyName.trim()
    if (!name) throw invalid('/name', 'A name is required')
    if (!emergencyName) throw invalid('/emergencyName', 'An emergency contact is required')
    if (
      !isLocalDate(input.dateOfBirth) ||
      input.dateOfBirth > today() ||
      input.dateOfBirth < '1900-01-01'
    )
      throw invalid('/dateOfBirth', 'Not a valid date of birth')
    const emergencyPhone = normalizePhone(input.emergencyPhone)
    if (!emergencyPhone) throw invalid('/emergencyPhone', 'Not a valid phone number')
    return {
      name,
      dateOfBirth: input.dateOfBirth,
      gender: input.gender,
      isKid: input.isKid,
      medicalNotes: (input.medicalNotes ?? '').trim(),
      emergencyName,
      emergencyPhone,
    }
  }

  return {
    /**
     * MEM-1 step 4 / MEM-3: the holder adds a Member, which starts `pending`.
     * An Account has at most one adult "self" Member: another adult who trains
     * gets an Account of their own (ADR 0003).
     */
    add(accountId: string, input: MemberInput) {
      const fields = check(input)
      const now = clock.now().toISOString()
      const id = Bun.randomUUIDv7()
      db.transaction((tx) => {
        if (!fields.isKid) {
          const self = tx
            .select({ id: members.id })
            .from(members)
            .where(and(eq(members.accountId, accountId), eq(members.isKid, false)))
            .get()
          if (self)
            throw new AppError(
              409,
              'self_exists',
              'This Account already has its own Member profile',
            )
        }
        // One writer (SQLite), so max + 1 inside the transaction cannot collide.
        const seq =
          (tx
            .select({ max: sql<number | null>`max(${members.seq})` })
            .from(members)
            .get()?.max ?? 0) + 1
        tx.insert(members)
          .values({
            id,
            seq,
            memberNo: formatMemberNo(seq),
            accountId,
            ...fields,
            status: 'pending',
            createdAt: now,
            updatedAt: now,
          })
          .run()
      })
      return view(
        db.select().from(members).where(eq(members.id, id)).get() as typeof members.$inferSelect,
      )
    },

    /** The Account's own Members, oldest first. Never another Account's (MEM-5). */
    listForAccount(accountId: string) {
      return db
        .select()
        .from(members)
        .where(eq(members.accountId, accountId))
        .orderBy(asc(members.seq))
        .all()
        .map(view)
    },
  }
}

export type MembersService = ReturnType<typeof createMembersService>
export type MemberView = ReturnType<MembersService['listForAccount']>[number]
