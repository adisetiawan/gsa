import { addDays, fromUtc, toUtc } from '@gsa/shared'
import { and, desc, eq } from 'drizzle-orm'
import type { Clock } from './clock'
import type { Db } from './db'
import { jobRuns } from './jobs.schema'

/**
 * When a job is due, in the club timezone. Deliberately small instead of cron
 * syntax: it covers every job in the spec without a dependency.
 * - `every`: every N minutes, counted from local midnight (N must divide 1440).
 * - `daily`: once a day at a local time.
 * - `weekly`: once a week on an ISO weekday (1 = Monday) at a local time.
 */
export type Schedule =
  | { every: number }
  | { daily: string }
  | { weekly: { weekday: number; at: string } }

const MINUTE_MS = 60_000
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

export function validateSchedule(schedule: Schedule): void {
  if ('every' in schedule) {
    const n = schedule.every
    if (!Number.isInteger(n) || n < 1 || 1440 % n !== 0) {
      throw new Error(`every: ${n} must be a whole number of minutes that divides a day`)
    }
  } else if ('daily' in schedule) {
    if (!TIME.test(schedule.daily)) throw new Error(`daily: ${schedule.daily} is not HH:mm`)
  } else {
    const { weekday, at } = schedule.weekly
    if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) {
      throw new Error(`weekly: weekday ${weekday} must be 1-7`)
    }
    if (!TIME.test(at)) throw new Error(`weekly: ${at} is not HH:mm`)
  }
}

/** The most recent instant at or before `now` when the schedule was due. */
export function latestSlot(schedule: Schedule, now: Date, tz: string): Date {
  const today = fromUtc(now, tz)

  if ('every' in schedule) {
    const midnight = toUtc(today.date, '00:00', tz).getTime()
    const step = schedule.every * MINUTE_MS
    return new Date(midnight + Math.floor((now.getTime() - midnight) / step) * step)
  }

  if ('daily' in schedule) {
    const slot = toUtc(today.date, schedule.daily, tz)
    return slot <= now ? slot : toUtc(addDays(today.date, -1), schedule.daily, tz)
  }

  const { weekday, at } = schedule.weekly
  const back = (today.weekday - weekday + 7) % 7
  const slot = toUtc(addDays(today.date, -back), at, tz)
  return slot <= now ? slot : toUtc(addDays(today.date, -back - 7), at, tz)
}

export type JobContext = {
  /** The slot being run (UTC). Jobs derive "which day/period" from it, not from the clock. */
  slot: Date
  /** The previous slot that completed successfully, if any. Lets a job catch up after downtime. */
  lastSuccess: Date | null
  now: Date
  timezone: string
}

export type JobFn = (ctx: JobContext) => void | Promise<void>

export type JobRunnerDeps = {
  db: Db
  clock: Clock
  /** Read on every tick, so a timezone change in settings applies at once. */
  timezone: () => string
  /** Attempts per slot before giving up until the next slot. */
  maxAttempts?: number
  onError?: (job: string, error: unknown) => void
}

/**
 * In-process scheduler (ADR 0001, PLT-3). Each tick runs every job whose
 * latest slot has not succeeded yet, so:
 * - a slot runs once; ticking again at the same time does nothing;
 * - after downtime only the latest missed slot runs, once (at startup);
 * - a failed slot is retried on later ticks, up to `maxAttempts`.
 * Jobs must still be idempotent themselves: a crash after the work but
 * before the `ok` row is written means the slot runs again.
 */
export function createJobRunner({
  db,
  clock,
  timezone,
  maxAttempts = 3,
  onError = (job, error) => console.error(`[jobs] ${job} failed`, error),
}: JobRunnerDeps) {
  const jobs = new Map<string, { schedule: Schedule; fn: JobFn }>()
  const running = new Set<string>()
  let timer: ReturnType<typeof setInterval> | undefined

  function registerJob(name: string, schedule: Schedule, fn: JobFn) {
    if (jobs.has(name)) throw new Error(`Job already registered: ${name}`)
    validateSchedule(schedule)
    jobs.set(name, { schedule, fn })
  }

  function lastSuccess(name: string): Date | null {
    const row = db
      .select({ slot: jobRuns.slot })
      .from(jobRuns)
      .where(and(eq(jobRuns.job, name), eq(jobRuns.status, 'ok')))
      .orderBy(desc(jobRuns.slot))
      .limit(1)
      .get()
    return row ? new Date(row.slot) : null
  }

  async function runJob(name: string, schedule: Schedule, fn: JobFn, now: Date, tz: string) {
    const slot = latestSlot(schedule, now, tz)
    const slotIso = slot.toISOString()
    const existing = db
      .select()
      .from(jobRuns)
      .where(and(eq(jobRuns.job, name), eq(jobRuns.slot, slotIso)))
      .get()
    if (existing?.status === 'ok') return
    // A `running` row we do not hold in memory is left over from a crash: retry it.
    if (existing && existing.attempts >= maxAttempts) return

    const previous = lastSuccess(name)
    const attempts = (existing?.attempts ?? 0) + 1
    const startedAt = now.toISOString()
    if (existing) {
      db.update(jobRuns)
        .set({ status: 'running', attempts, startedAt, finishedAt: null, error: null })
        .where(eq(jobRuns.id, existing.id))
        .run()
    } else {
      db.insert(jobRuns)
        .values({ job: name, slot: slotIso, status: 'running', attempts, startedAt })
        .run()
    }

    const finish = (status: 'ok' | 'error', error: string | null) =>
      db
        .update(jobRuns)
        .set({ status, error, finishedAt: clock.now().toISOString() })
        .where(and(eq(jobRuns.job, name), eq(jobRuns.slot, slotIso)))
        .run()

    try {
      await fn({ slot, lastSuccess: previous, now, timezone: tz })
      finish('ok', null)
    } catch (error) {
      finish('error', error instanceof Error ? error.message : String(error))
      onError(name, error)
    }
  }

  /** Runs every due job once. Called at startup (missed runs) and on each timer tick. */
  async function tick() {
    const now = clock.now()
    const tz = timezone()
    const due = [...jobs].filter(([name]) => !running.has(name))
    await Promise.all(
      due.map(async ([name, { schedule, fn }]) => {
        running.add(name)
        try {
          await runJob(name, schedule, fn, now, tz)
        } finally {
          running.delete(name)
        }
      }),
    )
  }

  return {
    registerJob,
    tick,
    /** Ticks now (catching up missed runs), then every `intervalMs`. */
    start(intervalMs = 30_000) {
      if (timer) return
      void tick()
      timer = setInterval(() => void tick(), intervalMs)
    },
    stop() {
      if (timer) clearInterval(timer)
      timer = undefined
    },
    lastSuccess,
  }
}

export type JobRunner = ReturnType<typeof createJobRunner>
