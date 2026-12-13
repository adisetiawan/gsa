import { and, asc, eq, gt, lte } from 'drizzle-orm'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { AppError } from '../../platform/errors'
import type { DbOrTx, EventBus } from '../../platform/events'
import { accounts } from '../identity/schema'
import { members } from '../members/schema'
import type { MessagingService } from '../messaging/service'
import { classSessions, sessionCoaches, sessionMembers } from './schema'
import type { SchedulingService } from './service'

/** A cancellation reason, sent to families and coaches (SCH-7). */
export const REASON_MAX = 200

type Session = ReturnType<SchedulingService['get']>

/** Messages are in Bahasa Indonesia (ADR 0008): "Sabtu, 12 Desember". */
export const messageDate = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  })
/** "Ayu", "Ayu dan Bima", "Ayu, Bima dan Citra". */
export const nameList = (names: string[]) =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} dan ${names.at(-1)}`

/**
 * SCH-7, SCH-9: who hears about a session, and what they are sent. Every
 * message goes through the outbox with a dedupe key, so sending twice is safe.
 */
export function createSessionNotices({
  db,
  clock,
  events,
  messaging,
  scheduling,
  clubName,
  reminderHours,
}: {
  db: Db
  clock: Clock
  events: EventBus
  messaging: Pick<MessagingService, 'enqueue'>
  scheduling: Pick<SchedulingService, 'get' | 'byIds'>
  clubName: () => string
  reminderHours: () => number
}) {
  function coachesOf(sessionId: string, tx: DbOrTx = db) {
    return tx
      .select({ id: accounts.id, phone: accounts.phone })
      .from(sessionCoaches)
      .innerJoin(accounts, eq(accounts.id, sessionCoaches.accountId))
      .where(eq(sessionCoaches.sessionId, sessionId))
      .all()
  }

  /** Each holder once, with the names of their Members in the session. */
  function holdersOf(sessionId: string, tx: DbOrTx = db) {
    const byAccount = new Map<string, { id: string; phone: string; names: string[] }>()
    for (const r of tx
      .select({ id: accounts.id, phone: accounts.phone, name: members.name })
      .from(sessionMembers)
      .innerJoin(members, eq(members.id, sessionMembers.memberId))
      .innerJoin(accounts, eq(accounts.id, members.accountId))
      .where(eq(sessionMembers.sessionId, sessionId))
      .orderBy(asc(members.name))
      .all()) {
      const holder = byAccount.get(r.id) ?? { id: r.id, phone: r.phone, names: [] }
      holder.names.push(r.name)
      byAccount.set(r.id, holder)
    }
    return [...byAccount.values()]
  }

  /** The same session moved to another time is a new occasion to remind about. */
  const occasion = (s: Session) => `session:${s.id}:${s.startsAt}`

  function remindAbout(s: Session, tx: DbOrTx) {
    const common = {
      club: clubName(),
      className: s.class.name,
      date: messageDate(s.date),
      time: s.startTime,
    }
    let queued = 0
    for (const h of holdersOf(s.id, tx)) {
      const { deduped } = messaging.enqueue(
        {
          type: 'session.reminder',
          to: h.phone,
          vars: {
            ...common,
            members: nameList(h.names),
            coaches: nameList(s.coaches.map((c) => c.name)),
          },
          target: h.id,
          occurrence: occasion(s),
        },
        tx,
      )
      if (!deduped) queued++
    }
    for (const c of coachesOf(s.id, tx)) {
      const { deduped } = messaging.enqueue(
        {
          type: 'session.reminderCoach',
          to: c.phone,
          vars: { ...common, participants: s.memberCount },
          target: c.id,
          occurrence: occasion(s),
        },
        tx,
      )
      if (!deduped) queued++
    }
    return queued
  }

  return {
    /**
     * SCH-7: cancel a scheduled session. Its coaches and each holder of its
     * Members are told once, unless it has already ended. The roster stays.
     */
    cancel(sessionId: string, reason = '') {
      const before = scheduling.get(sessionId)
      if (before.status === 'cancelled')
        throw new AppError(409, 'session_cancelled', 'The session is already cancelled')
      if (before.status === 'completed')
        throw new AppError(
          409,
          'not_cancellable',
          'Attendance was taken for this session; it cannot be cancelled',
        )
      const why = reason.trim()
      if (why.length > REASON_MAX)
        throw new AppError(422, 'validation_failed', 'The reason is too long', [
          { path: '/reason', message: `At most ${REASON_MAX} characters` },
        ])
      const now = clock.now().toISOString()
      let notified = 0
      events.transaction((tx) => {
        tx.update(classSessions)
          .set({ status: 'cancelled', updatedAt: now })
          .where(eq(classSessions.id, sessionId))
          .run()
        if (before.endsAt <= now) return
        const vars = {
          club: clubName(),
          className: before.class.name,
          date: messageDate(before.date),
          time: before.startTime,
          reason: why ? `Alasan: ${why}` : '',
        }
        for (const to of [...coachesOf(sessionId, tx), ...holdersOf(sessionId, tx)]) {
          const { deduped } = messaging.enqueue(
            {
              type: 'session.cancelled',
              to: to.phone,
              vars,
              target: to.id,
              occurrence: `session:${sessionId}`,
            },
            tx,
          )
          if (!deduped) notified++
        }
      })
      return { session: scheduling.get(sessionId), before, notified }
    },

    /**
     * SCH-9: queue reminders for scheduled sessions starting within
     * `session_reminder_hours` of `at`. Safe to run again: each holder and
     * coach is reminded once per session (and once more if it moves).
     */
    remind(at: Date) {
      const until = new Date(at.getTime() + reminderHours() * 3_600_000)
      const ids = db
        .select({ id: classSessions.id })
        .from(classSessions)
        .where(
          and(
            eq(classSessions.status, 'scheduled'),
            gt(classSessions.startsAt, at.toISOString()),
            lte(classSessions.startsAt, until.toISOString()),
          ),
        )
        .all()
        .map((r) => r.id)
      return db.transaction((tx) =>
        scheduling.byIds(ids).reduce((n, s) => n + remindAbout(s, tx), 0),
      )
    },
  }
}

export type SessionNotices = ReturnType<typeof createSessionNotices>
