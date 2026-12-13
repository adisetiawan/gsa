import { addDays, isLocalDate } from '@gsa/shared'
import { and, asc, count, eq, gte, inArray, isNull, lte, notExists, or } from 'drizzle-orm'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { AppError } from '../../platform/errors'
import type { EventBus } from '../../platform/events'
import type { MembershipTypesService } from '../catalog/membership-types'
import { membershipTypeClassTypes, membershipTypes } from '../catalog/schema'
import { members } from '../members/schema'
import type { MembersService } from '../members/service'
import { memberships } from './schema'

declare module '../../platform/events' {
  interface EventMap {
    /** A Membership was assigned (MSH-4): billing creates a pack's invoice and credits. */
    'membership.assigned': {
      membershipId: string
      memberId: string
      accountId: string
      membershipTypeId: string
      kind: 'period' | 'pack'
      startDate: string
      endDate: string | null
    }
  }
}

export type AssignInput = {
  memberId: string
  membershipTypeId: string
  startDate: string
  /** Period types only; a pack's end comes from its validity. */
  endDate?: string | null
}
export type MembershipState = 'upcoming' | 'current' | 'ended'

const invalid = (path: string, message: string) =>
  new AppError(422, 'validation_failed', message, [{ path, message }])
const noMember = () => new AppError(404, 'not_found', 'No such Member')

function checkDate(value: string, path: string) {
  if (!isLocalDate(value)) throw invalid(path, 'Not a valid date')
}

export type MembershipsDeps = {
  db: Db
  clock: Clock
  events: EventBus
  members: Pick<MembersService, 'statusOf' | 'setStatus'>
  types: Pick<MembershipTypesService, 'registerUsage'>
  /** Today in the club timezone, `YYYY-MM-DD`. */
  today: () => string
}

/**
 * Memberships (MSH-1…4, ADR 0004). A Membership "counts" until its end date
 * has passed, including one that starts later: a Member waiting for it is not
 * lapsed. Members are activated here and lapsed by the nightly job.
 */
export function createMembershipsService({
  db,
  clock,
  events,
  members: memberSvc,
  types,
  today,
}: MembershipsDeps) {
  const now = () => clock.now().toISOString()
  const notEnded = (date: string) => or(isNull(memberships.endDate), gte(memberships.endDate, date))

  types.registerUsage(
    (membershipTypeId) =>
      db
        .select({ n: count() })
        .from(memberships)
        .where(eq(memberships.membershipTypeId, membershipTypeId))
        .get()?.n ?? 0,
  )

  function state(startDate: string, endDate: string | null, on: string): MembershipState {
    if (endDate !== null && endDate < on) return 'ended'
    return startDate > on ? 'upcoming' : 'current'
  }

  function views(where: ReturnType<typeof eq>) {
    const on = today()
    return db
      .select()
      .from(memberships)
      .innerJoin(membershipTypes, eq(membershipTypes.id, memberships.membershipTypeId))
      .where(where)
      .orderBy(asc(memberships.startDate), asc(memberships.createdAt))
      .all()
      .map((r) => ({
        id: r.memberships.id,
        memberId: r.memberships.memberId,
        type: {
          id: r.membership_types.id,
          name: r.membership_types.name,
          kind: r.membership_types.kind,
          archived: r.membership_types.archivedAt !== null,
        },
        startDate: r.memberships.startDate,
        endDate: r.memberships.endDate,
        state: state(r.memberships.startDate, r.memberships.endDate, on),
      }))
  }
  const mustGet = (id: string) => {
    const [view] = views(eq(memberships.id, id))
    if (!view) throw new AppError(404, 'not_found', 'No such Membership')
    return view
  }

  /** MSH-2: a Member holding a Membership that has not ended is active. */
  function activate(memberId: string) {
    const member = memberSvc.statusOf(memberId)
    if (!member || member.status === 'active') return false
    const holding = db
      .select({ id: memberships.id })
      .from(memberships)
      .where(and(eq(memberships.memberId, memberId), notEnded(today())))
      .get()
    if (!holding) return false
    memberSvc.setStatus(memberId, 'active')
    return true
  }

  return {
    /** Members holding a Membership of this type that has not ended (admin member filter). */
    holdersOf(membershipTypeId: string) {
      return db
        .selectDistinct({ memberId: memberships.memberId })
        .from(memberships)
        .where(and(eq(memberships.membershipTypeId, membershipTypeId), notEnded(today())))
        .all()
        .map((r) => r.memberId)
    },

    /**
     * SCH-4: which of these Members hold a Membership covering the class type
     * on that club-local date (started, not ended, its type allowing the class type).
     */
    covered(memberIds: string[], classTypeId: string, date: string) {
      return new Set(
        db
          .selectDistinct({ memberId: memberships.memberId })
          .from(memberships)
          .innerJoin(
            membershipTypeClassTypes,
            eq(membershipTypeClassTypes.membershipTypeId, memberships.membershipTypeId),
          )
          .where(
            and(
              inArray(memberships.memberId, memberIds),
              eq(membershipTypeClassTypes.classTypeId, classTypeId),
              lte(memberships.startDate, date),
              notEnded(date),
            ),
          )
          .all()
          .map((r) => r.memberId),
      )
    },

    /** For responses: the Member's status now. */
    memberStatus(memberId: string) {
      const member = memberSvc.statusOf(memberId)
      if (!member) throw noMember()
      return member.status
    },

    listForMember(memberId: string) {
      if (!memberSvc.statusOf(memberId)) throw noMember()
      return views(eq(memberships.memberId, memberId))
    },

    get: mustGet,

    /**
     * MSH-1. The type must not be archived. A pack ends `validDays` after its
     * start (copied now: later changes to the type do not move it). Emits
     * `membership.assigned` inside the transaction, so billing's invoice and
     * credits commit with it or not at all.
     */
    assign(actorId: string, input: AssignInput) {
      const member = memberSvc.statusOf(input.memberId)
      if (!member) throw noMember()
      const type = db
        .select()
        .from(membershipTypes)
        .where(eq(membershipTypes.id, input.membershipTypeId))
        .get()
      if (!type || type.archivedAt)
        throw invalid('/membershipTypeId', 'Choose a membership type that is not archived')
      checkDate(input.startDate, '/startDate')
      let endDate: string | null
      if (type.kind === 'pack') {
        if (input.endDate != null)
          throw invalid('/endDate', 'A pack ends when its validity runs out')
        endDate = addDays(input.startDate, (type.validDays ?? 1) - 1)
      } else {
        endDate = input.endDate ?? null
        if (endDate !== null) checkDate(endDate, '/endDate')
        if (endDate !== null && endDate < input.startDate)
          throw invalid('/endDate', 'The end date cannot be before the start date')
      }

      const id = Bun.randomUUIDv7()
      const at = now()
      const activated = events.transaction(() => {
        db.insert(memberships)
          .values({
            id,
            memberId: input.memberId,
            membershipTypeId: type.id,
            startDate: input.startDate,
            endDate,
            assignedBy: actorId,
            createdAt: at,
            updatedAt: at,
          })
          .run()
        const changed = activate(input.memberId)
        events.emit('membership.assigned', {
          membershipId: id,
          memberId: input.memberId,
          accountId: member.accountId,
          membershipTypeId: type.id,
          kind: type.kind,
          startDate: input.startDate,
          endDate,
        })
        return changed
      })
      return { membership: mustGet(id), activated }
    },

    /**
     * Changes the dates; the type stays. Ending a Membership is setting its
     * end date (MSH-3). A pack always keeps an end date.
     */
    update(id: string, patch: { startDate?: string; endDate?: string | null }) {
      const before = mustGet(id)
      if (patch.startDate !== undefined) checkDate(patch.startDate, '/startDate')
      if (patch.endDate != null) checkDate(patch.endDate, '/endDate')
      if (before.type.kind === 'pack' && patch.endDate === null)
        throw invalid('/endDate', 'A pack always has an end date')
      const startDate = patch.startDate ?? before.startDate
      const endDate = patch.endDate === undefined ? before.endDate : patch.endDate
      if (endDate !== null && endDate < startDate)
        throw invalid('/endDate', 'The end date cannot be before the start date')
      const activated = events.transaction(() => {
        db.update(memberships)
          .set({ startDate, endDate, updatedAt: now() })
          .where(eq(memberships.id, id))
          .run()
        return activate(before.memberId)
      })
      return { before, after: mustGet(id), activated }
    },

    /**
     * MSH-2, nightly: active Members with no Membership that has not ended
     * on `date` become inactive. Running it again changes nothing.
     */
    lapse(date: string) {
      return db
        .update(members)
        .set({ status: 'inactive', updatedAt: now() })
        .where(
          and(
            eq(members.status, 'active'),
            notExists(
              db
                .select({ id: memberships.id })
                .from(memberships)
                .where(and(eq(memberships.memberId, members.id), notEnded(date))),
            ),
          ),
        )
        .returning({ id: members.id })
        .all()
        .map((r) => r.id)
    },
  }
}

export type MembershipsService = ReturnType<typeof createMembershipsService>
export type MembershipView = ReturnType<MembershipsService['get']>
