import { asc, eq } from 'drizzle-orm'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import type { DbOrTx } from '../../platform/events'
import { accounts } from '../identity/schema'
import type { SchedulingService } from '../scheduling/service'
import type { RatesService } from './rates'
import { coachSessionPay } from './schema'

/** Pay for `minutes` at an hourly rate, to the nearest whole minor unit (half up: never negative). */
export const payFor = (rateMinor: number, minutes: number) => Math.round((rateMinor * minutes) / 60)

/**
 * PAY-2: a completed session's pay rows, one per assigned coach not on
 * leave during it. Rewritten whenever the session is completed or edited
 * afterwards. A coach who already had a row keeps its rate (a snapshot:
 * rate changes never reach past sessions) unless the class type changed;
 * a coach new to the session gets today's rate. Leave is checked afresh,
 * so leave given after the session drops that coach's row on the next
 * recalculation.
 */
export function createPayService({
  db,
  clock,
  scheduling,
  rates,
  onLeave,
}: {
  db: Db
  clock: Clock
  scheduling: Pick<SchedulingService, 'get'>
  rates: Pick<RatesService, 'rateFor'>
  onLeave: (accountId: string, startsAt: string, endsAt: string) => boolean
}) {
  function recalculate(tx: DbOrTx, sessionId: string) {
    const session = scheduling.get(sessionId)
    const before = new Map(
      tx
        .select()
        .from(coachSessionPay)
        .where(eq(coachSessionPay.sessionId, sessionId))
        .all()
        .map((r) => [r.coachId, r]),
    )
    tx.delete(coachSessionPay).where(eq(coachSessionPay.sessionId, sessionId)).run()
    if (session.status !== 'completed') return
    const classTypeId = session.class.classType.id
    const minutes = session.durationMinutes
    const at = clock.now().toISOString()
    for (const coach of session.coaches) {
      if (onLeave(coach.id, session.startsAt, session.endsAt)) continue
      const kept = before.get(coach.id)
      // A kept coach keeps the rate they were paid; "no rate" is not a rate, so it looks again.
      const { rate, source } =
        kept && kept.classTypeId === classTypeId && kept.rateSource !== 'none'
          ? { rate: kept.rateMinor, source: kept.rateSource }
          : rates.rateFor(tx, coach.id, classTypeId)
      tx.insert(coachSessionPay)
        .values({
          sessionId,
          coachId: coach.id,
          classTypeId,
          minutes,
          rateMinor: rate,
          rateSource: source,
          amountMinor: payFor(rate, minutes),
          startsAt: session.startsAt,
          createdAt: kept?.createdAt ?? at,
        })
        .run()
    }
  }

  return {
    recalculate,

    /** A session's pay rows, by coach name. */
    forSession(sessionId: string) {
      scheduling.get(sessionId) // 404 for no such session
      return db
        .select({
          coach: { id: accounts.id, name: accounts.name },
          minutes: coachSessionPay.minutes,
          rate: coachSessionPay.rateMinor,
          rateSource: coachSessionPay.rateSource,
          amount: coachSessionPay.amountMinor,
        })
        .from(coachSessionPay)
        .innerJoin(accounts, eq(accounts.id, coachSessionPay.coachId))
        .where(eq(coachSessionPay.sessionId, sessionId))
        .orderBy(asc(accounts.name))
        .all()
    },
  }
}

export type PayService = ReturnType<typeof createPayService>
