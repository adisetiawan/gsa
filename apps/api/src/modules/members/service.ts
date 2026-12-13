import {
  formatMemberNo,
  type Gender,
  isLocalDate,
  type MemberStatus,
  normalizePhone,
} from '@gsa/shared'
import { and, asc, desc, eq, inArray, like, or, type SQL, sql } from 'drizzle-orm'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { AppError } from '../../platform/errors'
import { accounts } from '../identity/schema'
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

/** What a holder or admin may change on a profile. Kid or adult stays as created. */
export type ProfileInput = Omit<MemberInput, 'isKid'>

export type MembersOptions = {
  db: Db
  clock: Clock
  /** Today in the club timezone, `YYYY-MM-DD`: no date of birth after it. */
  today: () => string
}

const invalid = (path: string, message: string) =>
  new AppError(422, 'validation_failed', message, [{ path, message }])

/** Members (ADR 0003): self-registration, holder access and the admin list (MEM-7). */
/** A new photo has a new random name, so a new URL. */
export const avatarUrlOf = (file: string | null) =>
  file ? `/api/members/avatar?file=${file}` : null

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
    avatarUrl: avatarUrlOf(row.avatarFile),
    createdAt: row.createdAt,
  })
  const row = (id: string) => {
    const found = db.select().from(members).where(eq(members.id, id)).get()
    if (!found) throw new AppError(404, 'not_found', 'No such Member')
    return found
  }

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
      return view(row(id))
    },

    /** Throws the same 422 `add` would, without writing: lets a caller check before creating an Account. */
    validate(input: MemberInput) {
      check(input)
    },

    /**
     * MEM-7: search by name, member number or the holder's phone, and filter
     * by status. Pending Members (the new-registrations queue) come oldest
     * first; otherwise newest first. `counts` covers the search, all statuses.
     */
    /** `byPhone: false` leaves the holder's phone out of the search (coaches, PRG). */
    search(input: {
      q?: string
      status?: MemberStatus
      limit?: number
      offset?: number
      byPhone?: boolean
      /** Only these Members (e.g. those holding a Membership type); empty matches none. */
      memberIds?: string[]
    }) {
      const q = input.q?.trim()
      const digits = q?.replace(/\D/g, '')
      // Only a phone-looking query with 6+ digits searches phones: "0002" or
      // "GSA-0002" is a member number, and would match many phones too.
      const phoneLike =
        input.byPhone !== false && !!q && /^[\d\s+()-]+$/.test(q) && (digits?.length ?? 0) >= 6
      const only = input.memberIds ? inArray(members.id, input.memberIds) : undefined
      const text: SQL | undefined = q
        ? or(
            like(members.name, `%${q}%`),
            // By its digits, so GSA-0002, gsa0002 and 0002 all find GSA-0002.
            digits ? like(members.memberNo, `%${digits}%`) : undefined,
            phoneLike ? like(accounts.phone, `%${digits?.replace(/^0/, '')}%`) : undefined,
          )
        : undefined
      const matches = and(text, only)
      const base = () =>
        db.select().from(members).innerJoin(accounts, eq(accounts.id, members.accountId))

      const counts = { pending: 0, active: 0, inactive: 0 }
      for (const row of db
        .select({ status: members.status, n: sql<number>`count(*)` })
        .from(members)
        .innerJoin(accounts, eq(accounts.id, members.accountId))
        .where(matches)
        .groupBy(members.status)
        .all())
        counts[row.status] = row.n

      const where = and(matches, input.status ? eq(members.status, input.status) : undefined)
      const rows = base()
        .where(where)
        .orderBy(input.status === 'pending' ? asc(members.seq) : desc(members.seq))
        .limit(input.limit ?? 50)
        .offset(input.offset ?? 0)
        .all()
      const total = input.status
        ? counts[input.status]
        : counts.pending + counts.active + counts.inactive
      return {
        items: rows.map((r) => ({
          ...view(r.members),
          holder: { id: r.accounts.id, name: r.accounts.name, phone: r.accounts.phone },
        })),
        total,
        counts,
      }
    },

    /** One Member with its holder Account and the other Members that Account owns. */
    detail(id: string) {
      const row = db
        .select()
        .from(members)
        .innerJoin(accounts, eq(accounts.id, members.accountId))
        .where(eq(members.id, id))
        .get()
      if (!row) throw new AppError(404, 'not_found', 'No such Member')
      return {
        ...view(row.members),
        holder: { id: row.accounts.id, name: row.accounts.name, phone: row.accounts.phone },
        others: db
          .select()
          .from(members)
          .where(and(eq(members.accountId, row.accounts.id), sql`${members.id} <> ${id}`))
          .orderBy(asc(members.seq))
          .all()
          .map(view),
      }
    },

    /**
     * One of the Account's own Members. Another Account's Member is 404, as if
     * it did not exist (MEM-5).
     */
    getOwn(accountId: string, id: string) {
      const found = row(id)
      if (found.accountId !== accountId) throw new AppError(404, 'not_found', 'No such Member')
      return view(found)
    },

    /** Edits the profile (MEM-5); returns the Member before and after. */
    update(id: string, input: ProfileInput) {
      const before = row(id)
      const { isKid: _, ...fields } = check({ ...input, isKid: before.isKid })
      db.update(members)
        .set({ ...fields, updatedAt: clock.now().toISOString() })
        .where(eq(members.id, id))
        .run()
      return { before: view(before), after: view(row(id)) }
    },

    /** Points the Member at a newly stored avatar; returns the file it replaces, if any. */
    setAvatar(id: string, file: string) {
      const before = row(id)
      db.update(members)
        .set({ avatarFile: file, updatedAt: clock.now().toISOString() })
        .where(eq(members.id, id))
        .run()
      return { member: view(row(id)), replaced: before.avatarFile }
    },

    /** The Account that owns a Member, or null when there is no such Member. */
    ownerOf(id: string) {
      return (
        db.select({ accountId: members.accountId }).from(members).where(eq(members.id, id)).get()
          ?.accountId ?? null
      )
    },

    /** A Member's holder and status, or null when there is no such Member. */
    statusOf(id: string) {
      return (
        db
          .select({ accountId: members.accountId, status: members.status })
          .from(members)
          .where(eq(members.id, id))
          .get() ?? null
      )
    },

    /** Lifecycle changes made by memberships (MSH-2). */
    setStatus(id: string, status: MemberStatus) {
      db.update(members)
        .set({ status, updatedAt: clock.now().toISOString() })
        .where(eq(members.id, id))
        .run()
    },

    /** Whose avatar a file is: the Member's id and holder, or null. */
    avatarOwner(file: string) {
      return (
        db
          .select({ id: members.id, accountId: members.accountId })
          .from(members)
          .where(eq(members.avatarFile, file))
          .get() ?? null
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
