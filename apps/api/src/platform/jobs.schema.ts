import { integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

/** One row per job per scheduled slot (PLT-3). `slot` is the UTC instant the run was due. */
export const jobRuns = sqliteTable(
  'job_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    job: text('job').notNull(),
    slot: text('slot').notNull(),
    status: text('status', { enum: ['running', 'ok', 'error'] }).notNull(),
    attempts: integer('attempts').notNull(),
    startedAt: text('started_at').notNull(),
    finishedAt: text('finished_at'),
    error: text('error'),
  },
  (table) => [uniqueIndex('job_runs_job_slot_idx').on(table.job, table.slot)],
)
