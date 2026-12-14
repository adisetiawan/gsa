import { and, asc, eq } from 'drizzle-orm'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { AppError } from '../../platform/errors'
import type { DbOrTx } from '../../platform/events'
import { classTypes } from '../catalog/schema'
import { accountRoles, accounts } from '../identity/schema'
import { classTypeRates, coachRates, type RateSource } from './schema'

/** Hourly rates are whole minor units, at most this (1 billion rupiah). */
export const RATE_MAX = 1_000_000_000

const invalid = (path: string, message: string) =>
  new AppError(422, 'validation_failed', message, [{ path, message }])

/** PAY-1: default rates per class type and per-coach overrides. Only the owner changes them. */
export function createRatesService({ db, clock }: { db: Db; clock: Clock }) {
  const now = () => clock.now().toISOString()

  function checkType(classTypeId: string) {
    const [type] = db
      .select({ id: classTypes.id })
      .from(classTypes)
      .where(eq(classTypes.id, classTypeId))
      .all()
    if (!type) throw invalid('/classTypeId', 'No such class type')
  }

  function checkCoach(coachId: string) {
    const [coach] = db
      .select({ id: accountRoles.accountId })
      .from(accountRoles)
      .where(and(eq(accountRoles.accountId, coachId), eq(accountRoles.role, 'coach')))
      .all()
    if (!coach) throw invalid('/coachId', 'Choose an account with the coach role')
  }

  return {
    /**
     * Every class type with its default rate (null: none set), archived ones
     * last, and every coach with their overrides, by name.
     */
    list() {
      const defaults = db
        .select({
          classType: { id: classTypes.id, name: classTypes.name },
          archived: classTypes.archivedAt,
          rate: classTypeRates.rateMinor,
        })
        .from(classTypes)
        .leftJoin(classTypeRates, eq(classTypeRates.classTypeId, classTypes.id))
        .orderBy(asc(classTypes.archivedAt), asc(classTypes.name))
        .all()
        .map((r) => ({ classType: r.classType, archived: r.archived !== null, rate: r.rate }))
      const coaches = db
        .select({ id: accounts.id, name: accounts.name })
        .from(accountRoles)
        .innerJoin(accounts, eq(accounts.id, accountRoles.accountId))
        .where(eq(accountRoles.role, 'coach'))
        .orderBy(asc(accounts.name), asc(accounts.id))
        .all()
      const overrides = db.select().from(coachRates).all()
      return {
        defaults,
        coaches: coaches.map((c) => ({
          coach: c,
          rates: overrides
            .filter((o) => o.coachId === c.id)
            .map((o) => ({ classTypeId: o.classTypeId, rate: o.rateMinor })),
        })),
      }
    },

    /** Sets (or with null, removes) a class type's default rate. */
    setDefault(actorId: string, classTypeId: string, rate: number | null) {
      checkType(classTypeId)
      const before =
        db
          .select({ rate: classTypeRates.rateMinor })
          .from(classTypeRates)
          .where(eq(classTypeRates.classTypeId, classTypeId))
          .all()[0]?.rate ?? null
      if (rate === null)
        db.delete(classTypeRates).where(eq(classTypeRates.classTypeId, classTypeId)).run()
      else
        db.insert(classTypeRates)
          .values({ classTypeId, rateMinor: rate, updatedBy: actorId, updatedAt: now() })
          .onConflictDoUpdate({
            target: classTypeRates.classTypeId,
            set: { rateMinor: rate, updatedBy: actorId, updatedAt: now() },
          })
          .run()
      return { before, after: rate }
    },

    /** Sets (or with null, removes) one coach's rate for one class type. */
    setCoach(actorId: string, coachId: string, classTypeId: string, rate: number | null) {
      checkCoach(coachId)
      checkType(classTypeId)
      const where = and(eq(coachRates.coachId, coachId), eq(coachRates.classTypeId, classTypeId))
      const before =
        db.select({ rate: coachRates.rateMinor }).from(coachRates).where(where).all()[0]?.rate ??
        null
      if (rate === null) db.delete(coachRates).where(where).run()
      else
        db.insert(coachRates)
          .values({ coachId, classTypeId, rateMinor: rate, updatedBy: actorId, updatedAt: now() })
          .onConflictDoUpdate({
            target: [coachRates.coachId, coachRates.classTypeId],
            set: { rateMinor: rate, updatedBy: actorId, updatedAt: now() },
          })
          .run()
      return { before, after: rate }
    },

    /** The rate a coach is paid for a class type now: their own, else the default, else 0. */
    rateFor(
      tx: DbOrTx,
      coachId: string,
      classTypeId: string,
    ): { rate: number; source: RateSource } {
      const [own] = tx
        .select({ rate: coachRates.rateMinor })
        .from(coachRates)
        .where(and(eq(coachRates.coachId, coachId), eq(coachRates.classTypeId, classTypeId)))
        .all()
      if (own) return { rate: own.rate, source: 'coach' }
      const [base] = tx
        .select({ rate: classTypeRates.rateMinor })
        .from(classTypeRates)
        .where(eq(classTypeRates.classTypeId, classTypeId))
        .all()
      if (base) return { rate: base.rate, source: 'default' }
      return { rate: 0, source: 'none' }
    },
  }
}

export type RatesService = ReturnType<typeof createRatesService>
