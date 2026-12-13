import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { AppError } from '../../platform/errors'
import { classTypes, membershipTypeClassTypes, membershipTypes } from './schema'

export const MEMBERSHIP_KINDS = ['period', 'pack'] as const
export type MembershipKind = (typeof MEMBERSHIP_KINDS)[number]

/** Fields that belong to one kind only. */
const PERIOD_ONLY = ['weeklyCap'] as const
const PACK_ONLY = ['credits', 'validDays', 'absentConsumesCredit'] as const

export type MembershipTypeFields = {
  name: string
  priceMinor: number
  classTypeIds: string[]
  /** `period` only; null clears it. */
  weeklyCap?: number | null
  credits?: number
  validDays?: number
  absentConsumesCredit?: boolean
}
export type MembershipTypeInput = MembershipTypeFields & { kind: MembershipKind }

/** How many Memberships use a type. The memberships module (T20) registers the real count. */
export type UsageCheck = (membershipTypeId: string) => number

const invalid = (path: string, message: string) =>
  new AppError(422, 'validation_failed', message, [{ path, message }])

/** Membership types (CAT-3, ADR 0004). Archived when used; deleted only while unused. */
export function createMembershipTypes({ db, clock }: { db: Db; clock: Clock }) {
  const now = () => clock.now().toISOString()
  const usage: UsageCheck[] = []
  const usedBy = (id: string) => usage.reduce((n, check) => n + check(id), 0)

  function view(row: typeof membershipTypes.$inferSelect) {
    const covered = db
      .select({ id: classTypes.id, name: classTypes.name, archivedAt: classTypes.archivedAt })
      .from(membershipTypeClassTypes)
      .innerJoin(classTypes, eq(classTypes.id, membershipTypeClassTypes.classTypeId))
      .where(eq(membershipTypeClassTypes.membershipTypeId, row.id))
      .orderBy(asc(classTypes.createdAt), sql`${classTypes}.rowid`)
      .all()
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      priceMinor: row.priceMinor,
      period: row.period,
      weeklyCap: row.weeklyCap,
      credits: row.credits,
      validDays: row.validDays,
      absentConsumesCredit: row.absentConsumesCredit,
      classTypes: covered.map((c) => ({ id: c.id, name: c.name, archived: c.archivedAt !== null })),
      archived: row.archivedAt !== null,
      inUse: usedBy(row.id) > 0,
    }
  }
  const row = (id: string) => {
    const found = db.select().from(membershipTypes).where(eq(membershipTypes.id, id)).get()
    if (!found) throw new AppError(404, 'not_found', 'No such membership type')
    return found
  }

  function cleanName(name: string, except?: string) {
    const clean = name.trim().replace(/\s+/g, ' ')
    if (!clean) throw invalid('/name', 'A name is required')
    const clash = db
      .select({ id: membershipTypes.id })
      .from(membershipTypes)
      .where(
        and(
          sql`lower(${membershipTypes.name}) = lower(${clean})`,
          except ? sql`${membershipTypes.id} <> ${except}` : undefined,
        ),
      )
      .get()
    if (clash)
      throw new AppError(
        409,
        'name_taken',
        'Another membership type already has this name (archived ones count too)',
      )
    return clean
  }

  /** A field of the other kind is refused, not ignored: it would mean the owner expects it to apply. */
  function checkKind(kind: MembershipKind, fields: Partial<MembershipTypeFields>) {
    const foreign = kind === 'period' ? PACK_ONLY : PERIOD_ONLY
    for (const key of foreign)
      if (fields[key] !== undefined && fields[key] !== null)
        throw invalid(`/${key}`, `Not used by ${kind} membership types`)
  }

  /** Covered class types: known ones; archived only if the membership type covers it already. */
  function checkClassTypes(ids: string[], current: string[] = []) {
    const unique = [...new Set(ids)]
    const found = db
      .select({ id: classTypes.id, archivedAt: classTypes.archivedAt })
      .from(classTypes)
      .where(inArray(classTypes.id, unique))
      .all()
    if (
      found.length !== unique.length ||
      found.some((c) => c.archivedAt && !current.includes(c.id))
    )
      throw invalid('/classTypeIds', 'Choose class types that are not archived')
    return unique
  }

  function linkClassTypes(tx: Pick<Db, 'insert' | 'delete'>, id: string, classTypeIds: string[]) {
    tx.delete(membershipTypeClassTypes)
      .where(eq(membershipTypeClassTypes.membershipTypeId, id))
      .run()
    tx.insert(membershipTypeClassTypes)
      .values(classTypeIds.map((classTypeId) => ({ membershipTypeId: id, classTypeId })))
      .run()
  }
  const covered = (id: string) =>
    db
      .select({ id: membershipTypeClassTypes.classTypeId })
      .from(membershipTypeClassTypes)
      .where(eq(membershipTypeClassTypes.membershipTypeId, id))
      .all()
      .map((r) => r.id)

  return {
    /** For T20: count the Memberships that use a type, so it cannot be deleted. */
    registerUsage(check: UsageCheck) {
      usage.push(check)
    },

    list({ includeArchived = false } = {}) {
      return db
        .select()
        .from(membershipTypes)
        .where(includeArchived ? undefined : isNull(membershipTypes.archivedAt))
        .orderBy(asc(membershipTypes.name))
        .all()
        .map(view)
    },

    get: (id: string) => view(row(id)),

    create(input: MembershipTypeInput) {
      checkKind(input.kind, input)
      if (input.kind === 'pack') {
        if (input.credits === undefined)
          throw invalid('/credits', 'A pack needs a number of credits')
        if (input.validDays === undefined)
          throw invalid('/validDays', 'A pack needs a number of valid days')
      }
      const name = cleanName(input.name)
      const classTypeIds = checkClassTypes(input.classTypeIds)
      const id = Bun.randomUUIDv7()
      const at = now()
      const pack = input.kind === 'pack'
      db.transaction((tx) => {
        tx.insert(membershipTypes)
          .values({
            id,
            name,
            kind: input.kind,
            priceMinor: input.priceMinor,
            period: pack ? null : 'month',
            weeklyCap: pack ? null : (input.weeklyCap ?? null),
            credits: pack ? (input.credits ?? null) : null,
            validDays: pack ? (input.validDays ?? null) : null,
            absentConsumesCredit: pack ? (input.absentConsumesCredit ?? false) : false,
            createdAt: at,
            updatedAt: at,
          })
          .run()
        linkClassTypes(tx, id, classTypeIds)
      })
      return view(row(id))
    },

    /**
     * Changes only what is given; the kind stays. A new price applies to
     * invoices made from now on: existing invoice lines keep theirs (ADR 0004).
     */
    update(id: string, patch: Partial<MembershipTypeFields>) {
      const current = row(id)
      const before = view(current)
      checkKind(current.kind, patch)
      const name = patch.name === undefined ? undefined : cleanName(patch.name, id)
      const classTypeIds =
        patch.classTypeIds === undefined
          ? undefined
          : checkClassTypes(patch.classTypeIds, covered(id))
      db.transaction((tx) => {
        tx.update(membershipTypes)
          .set({
            ...(name !== undefined ? { name } : {}),
            ...(patch.priceMinor !== undefined ? { priceMinor: patch.priceMinor } : {}),
            ...(patch.weeklyCap !== undefined ? { weeklyCap: patch.weeklyCap } : {}),
            ...(patch.credits !== undefined ? { credits: patch.credits } : {}),
            ...(patch.validDays !== undefined ? { validDays: patch.validDays } : {}),
            ...(patch.absentConsumesCredit !== undefined
              ? { absentConsumesCredit: patch.absentConsumesCredit }
              : {}),
            updatedAt: now(),
          })
          .where(eq(membershipTypes.id, id))
          .run()
        if (classTypeIds) linkClassTypes(tx, id, classTypeIds)
      })
      return { before, after: view(row(id)) }
    },

    setArchived(id: string, archived: boolean) {
      const current = row(id)
      if ((current.archivedAt !== null) !== archived)
        db.update(membershipTypes)
          .set({ archivedAt: archived ? now() : null, updatedAt: now() })
          .where(eq(membershipTypes.id, id))
          .run()
      return view(row(id))
    },

    /** Only while no Membership uses it; otherwise archive it (CAT-3). */
    remove(id: string) {
      const found = view(row(id))
      if (found.inUse)
        throw new AppError(
          409,
          'in_use',
          'This membership type has Memberships: archive it instead',
        )
      db.delete(membershipTypes).where(eq(membershipTypes.id, id)).run()
      return found
    },
  }
}

export type MembershipTypesService = ReturnType<typeof createMembershipTypes>
