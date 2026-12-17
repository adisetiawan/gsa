import { and, asc, desc, eq, gt, gte, isNull, lte, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import type { DbOrTx } from '../../platform/events'
import { classes, classTypes, membershipTypeClassTypes, membershipTypes } from '../catalog/schema'
import { members } from '../members/schema'
import { memberships } from '../memberships/schema'
import { type AttendanceStatus, attendance, classSessions } from '../scheduling/schema'
import type { SchedulingService } from '../scheduling/service'
import { day } from './billing-run'
import type { InvoicesService } from './invoices'
import { creditEntries, uncoveredAttendance } from './schema'

/** A pack's credits left: the sum of its ledger. */
const leftOf = sql<number>`coalesce((select sum(${creditEntries.amount}) from ${creditEntries} where ${creditEntries.membershipId} = ${memberships.id}), 0)`

/**
 * BIL-6, BIL-7: pack invoices and credit grants, and the credit ledger kept
 * in step with attendance.
 *
 * Which attendance uses a credit: `present`, or `absent` when the pack's type
 * says an absence uses one. A period Membership covering the class type on
 * the session's date comes first: then no credit is used (it is paid for
 * already). Otherwise the credit comes from the Member's eligible pack (its
 * type allows the class type; the session's date is within its start and end;
 * it has credits left) that ends soonest. Present with neither: flagged
 * `attended_without_membership`. A class type that is not billable (Free,
 * Trial) uses no credit and is never flagged.
 */
export function createCreditsService({
  db,
  clock,
  scheduling,
  invoices,
}: {
  db: Db
  clock: Clock
  scheduling: Pick<SchedulingService, 'get'>
  invoices: Pick<InvoicesService, 'generate'>
}) {
  const now = () => clock.now().toISOString()

  /** The consume for this attendance that has not been reversed, with whether its pack counts absences. */
  function openConsume(tx: DbOrTx, sessionId: string, memberId: string) {
    const reversal = alias(creditEntries, 'reversal')
    const [row] = tx
      .select({
        id: creditEntries.id,
        membershipId: creditEntries.membershipId,
        absentCounts: membershipTypes.absentConsumesCredit,
      })
      .from(creditEntries)
      .leftJoin(reversal, eq(reversal.reversesId, creditEntries.id))
      .innerJoin(memberships, eq(memberships.id, creditEntries.membershipId))
      .innerJoin(membershipTypes, eq(membershipTypes.id, memberships.membershipTypeId))
      .where(
        and(
          eq(creditEntries.kind, 'consume'),
          eq(creditEntries.sessionId, sessionId),
          eq(creditEntries.memberId, memberId),
          isNull(reversal.id),
        ),
      )
      .all()
    return row ?? null
  }

  /** Memberships of a kind covering the class type on `date` (started, not ended). */
  const covering = (memberId: string, classTypeId: string, date: string) =>
    and(
      eq(memberships.memberId, memberId),
      eq(membershipTypeClassTypes.classTypeId, classTypeId),
      lte(memberships.startDate, date),
      or(isNull(memberships.endDate), gte(memberships.endDate, date)),
    )

  function periodCovers(tx: DbOrTx, memberId: string, classTypeId: string, date: string) {
    const [row] = tx
      .select({ id: memberships.id })
      .from(memberships)
      .innerJoin(membershipTypes, eq(membershipTypes.id, memberships.membershipTypeId))
      .innerJoin(
        membershipTypeClassTypes,
        eq(membershipTypeClassTypes.membershipTypeId, memberships.membershipTypeId),
      )
      .where(and(eq(membershipTypes.kind, 'period'), covering(memberId, classTypeId, date)))
      .limit(1)
      .all()
    return row !== undefined
  }

  /** The eligible pack ending soonest (then the earliest start, then id), or null. */
  function pickPack(
    tx: DbOrTx,
    memberId: string,
    classTypeId: string,
    date: string,
    status: AttendanceStatus,
  ) {
    const [row] = tx
      .select({ id: memberships.id })
      .from(memberships)
      .innerJoin(membershipTypes, eq(membershipTypes.id, memberships.membershipTypeId))
      .innerJoin(
        membershipTypeClassTypes,
        eq(membershipTypeClassTypes.membershipTypeId, memberships.membershipTypeId),
      )
      .where(
        and(
          eq(membershipTypes.kind, 'pack'),
          covering(memberId, classTypeId, date),
          status === 'absent' ? eq(membershipTypes.absentConsumesCredit, true) : undefined,
          gt(leftOf, 0),
        ),
      )
      .orderBy(asc(memberships.endDate), asc(memberships.startDate), asc(memberships.id))
      .limit(1)
      .all()
    return row?.id ?? null
  }

  function entry(tx: DbOrTx, values: Omit<typeof creditEntries.$inferInsert, 'id' | 'createdAt'>) {
    tx.insert(creditEntries)
      .values({ id: Bun.randomUUIDv7(), createdAt: now(), ...values })
      .run()
  }

  /**
   * Brings the ledger and the flag in line with one Member's attendance at a
   * session. A credit already taken stays while the attendance still uses
   * one from that pack; otherwise it is reversed and the choice made afresh.
   */
  function settle(tx: DbOrTx, sessionId: string, memberId: string, status: AttendanceStatus) {
    const session = scheduling.get(sessionId)
    const open = openConsume(tx, sessionId, memberId)
    if (open && (status === 'present' || open.absentCounts)) return
    if (open)
      entry(tx, {
        membershipId: open.membershipId,
        memberId,
        kind: 'reverse',
        amount: 1,
        sessionId,
        reversesId: open.id,
      })
    tx.delete(uncoveredAttendance)
      .where(
        and(
          eq(uncoveredAttendance.sessionId, sessionId),
          eq(uncoveredAttendance.memberId, memberId),
        ),
      )
      .run()
    const classTypeId = session.class.classType.id
    const [type] = tx
      .select({ billable: classTypes.isBillable })
      .from(classTypes)
      .where(eq(classTypes.id, classTypeId))
      .all()
    // Free and trial sessions use no credit and need no Membership.
    if (!type?.billable) return
    if (periodCovers(tx, memberId, classTypeId, session.date)) return
    const pack = pickPack(tx, memberId, classTypeId, session.date, status)
    if (pack) {
      entry(tx, { membershipId: pack, memberId, kind: 'consume', amount: -1, sessionId })
      return
    }
    if (status === 'present')
      tx.insert(uncoveredAttendance).values({ sessionId, memberId, flaggedAt: now() }).run()
  }

  /** BIL-6: a pack's grant and its issued invoice (none for a price of 0); null for other kinds. */
  function grantPack(tx: DbOrTx, membershipId: string) {
    const [pack] = tx
      .select({
        memberId: memberships.memberId,
        accountId: members.accountId,
        assignedBy: memberships.assignedBy,
        startDate: memberships.startDate,
        endDate: memberships.endDate,
        name: membershipTypes.name,
        price: membershipTypes.priceMinor,
        credits: membershipTypes.credits,
      })
      .from(memberships)
      .innerJoin(membershipTypes, eq(membershipTypes.id, memberships.membershipTypeId))
      .innerJoin(members, eq(members.id, memberships.memberId))
      .where(and(eq(memberships.id, membershipId), eq(membershipTypes.kind, 'pack')))
      .all()
    if (!pack) return null
    // A pack type always has credits and an end (MSH-1); the fallbacks only satisfy the types.
    const credits = pack.credits ?? 0
    const endDate = pack.endDate ?? pack.startDate
    entry(tx, { membershipId, memberId: pack.memberId, kind: 'grant', amount: credits })
    if (pack.price === 0) return null
    return invoices.generate(tx, {
      accountId: pack.accountId,
      createdBy: pack.assignedBy,
      periodStart: null,
      lines: [
        {
          kind: 'pack',
          description: `${pack.name} · ${credits} sesi, berlaku ${day(pack.startDate)} – ${day(endDate)}`,
          memberId: pack.memberId,
          membershipId,
          amount: pack.price,
        },
      ],
    })
  }

  return {
    /**
     * On `membership.assigned` (in its transaction): a pack's grant and its
     * issued invoice (BIL-6); then, for any kind, the Member's flagged
     * attendance is settled again, so a back-dated Membership covers it (or
     * a back-dated pack pays for it) and the flag goes.
     */
    onAssigned(tx: DbOrTx, membershipId: string) {
      const invoiceId = grantPack(tx, membershipId)
      const [held] = tx
        .select({ memberId: memberships.memberId })
        .from(memberships)
        .where(eq(memberships.id, membershipId))
        .all()
      if (!held) return invoiceId
      const flags = tx
        .select({ sessionId: uncoveredAttendance.sessionId })
        .from(uncoveredAttendance)
        .where(eq(uncoveredAttendance.memberId, held.memberId))
        .all()
      // Only `present` is ever flagged.
      for (const f of flags) settle(tx, f.sessionId, held.memberId, 'present')
      return invoiceId
    },

    /** BIL-7, on `session.completed` (in its transaction): every mark of the session. */
    onCompleted(tx: DbOrTx, sessionId: string) {
      const marks = tx
        .select({ memberId: attendance.memberId, status: attendance.status })
        .from(attendance)
        .where(eq(attendance.sessionId, sessionId))
        .all()
      for (const m of marks) settle(tx, sessionId, m.memberId, m.status)
    },

    /**
     * BIL-7, on `attendance.changed` (in its transaction). Settling is
     * idempotent, so a change of remark alone leaves the ledger as it is.
     */
    onChanged(
      tx: DbOrTx,
      sessionId: string,
      changes: { memberId: string; after: AttendanceStatus }[],
    ) {
      for (const c of changes) settle(tx, sessionId, c.memberId, c.after)
    },

    /** A Member's packs: granted, used and left, newest first (BIL-9 shows these to holders, T31). */
    forMember(memberId: string) {
      const sum = (kind: 'grant' | 'used') =>
        kind === 'grant'
          ? sql<number>`coalesce((select sum(${creditEntries.amount}) from ${creditEntries} where ${creditEntries.membershipId} = ${memberships.id} and ${creditEntries.kind} = 'grant'), 0)`
          : sql<number>`coalesce((select -sum(${creditEntries.amount}) from ${creditEntries} where ${creditEntries.membershipId} = ${memberships.id} and ${creditEntries.kind} <> 'grant'), 0)`
      return db
        .select({
          membershipId: memberships.id,
          name: membershipTypes.name,
          startDate: memberships.startDate,
          endDate: memberships.endDate,
          granted: sum('grant'),
          used: sum('used'),
          left: leftOf,
        })
        .from(memberships)
        .innerJoin(membershipTypes, eq(membershipTypes.id, memberships.membershipTypeId))
        .where(and(eq(memberships.memberId, memberId), eq(membershipTypes.kind, 'pack')))
        .orderBy(desc(memberships.startDate), desc(memberships.id))
        .all()
        .map((p) => ({ ...p, endDate: p.endDate ?? p.startDate }))
    },

    /**
     * BIL-9: an Account's packs still to use (not ended by `today`), with
     * their Member and credits left; soonest end first.
     */
    forAccount(accountId: string, today: string) {
      return db
        .select({
          membershipId: memberships.id,
          member: { id: members.id, name: members.name },
          name: membershipTypes.name,
          startDate: memberships.startDate,
          endDate: memberships.endDate,
          left: leftOf,
        })
        .from(memberships)
        .innerJoin(membershipTypes, eq(membershipTypes.id, memberships.membershipTypeId))
        .innerJoin(members, eq(members.id, memberships.memberId))
        .where(
          and(
            eq(members.accountId, accountId),
            eq(membershipTypes.kind, 'pack'),
            gte(memberships.endDate, today),
          ),
        )
        .orderBy(asc(memberships.endDate), asc(members.name), asc(memberships.id))
        .all()
        .map((p) => ({ ...p, endDate: p.endDate ?? p.startDate }))
    },

    /**
     * BIL-7: flagged attendance (`attended_without_membership`), newest
     * session first, with how many there are (the dashboard's count, T34).
     */
    uncovered(limit = 100, offset = 0) {
      const items = db
        .select({
          sessionId: uncoveredAttendance.sessionId,
          startsAt: classSessions.startsAt,
          className: classes.name,
          member: { id: members.id, name: members.name },
          flaggedAt: uncoveredAttendance.flaggedAt,
        })
        .from(uncoveredAttendance)
        .innerJoin(members, eq(members.id, uncoveredAttendance.memberId))
        .innerJoin(classSessions, eq(classSessions.id, uncoveredAttendance.sessionId))
        .innerJoin(classes, eq(classes.id, classSessions.classId))
        .orderBy(desc(classSessions.startsAt), asc(members.name))
        .limit(limit)
        .offset(offset)
        .all()
      const [n] = db.select({ n: sql<number>`count(*)` }).from(uncoveredAttendance).all()
      return { items, total: n?.n ?? 0 }
    },
  }
}

export type CreditsService = ReturnType<typeof createCreditsService>
