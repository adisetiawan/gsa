import type { Db } from './db'

/** A Drizzle transaction on the app database. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
/** Either the database or an open transaction: what in-transaction handlers write through. */
export type DbOrTx = Db | Tx

/**
 * Every event and its payload. Modules add theirs by declaration merging:
 *
 * ```ts
 * declare module '../../platform/events' {
 *   interface EventMap {
 *     'session.completed': { sessionId: string }
 *   }
 * }
 * ```
 */
// biome-ignore lint/suspicious/noEmptyInterface: extended by modules through declaration merging
export interface EventMap {}
export type EventName = keyof EventMap

/**
 * `inTransaction`: runs synchronously inside the emitter's transaction; a throw
 * rolls the whole change back. Use for writes that must commit together
 * (e.g. a pack Membership's invoice and credit grant).
 * `afterCommit`: runs once the transaction commits, never after a rollback;
 * errors are logged, not thrown. Use for side effects (e.g. queueing WhatsApp).
 */
export type EventPhase = 'inTransaction' | 'afterCommit'

type InTxHandler<E extends EventName> = (payload: EventMap[E], ctx: { tx: DbOrTx }) => void
type AfterCommitHandler<E extends EventName> = (payload: EventMap[E]) => unknown

type Subscription =
  | { phase: 'inTransaction'; handler: InTxHandler<never> }
  | { phase: 'afterCommit'; handler: AfterCommitHandler<never> }

type Frame = { tx: Tx; afterCommit: (() => void)[] }

export type EventBusOptions = {
  onError?: (error: unknown, event: string) => void
}

/**
 * In-process typed event bus. Modules talk through it instead of calling each
 * other's internals. Emit inside `bus.transaction(...)` to tie in-transaction
 * handlers to the caller's writes and to defer after-commit handlers.
 *
 * bun:sqlite transactions are synchronous, so the current transaction is
 * tracked on a stack without any async-context machinery.
 */
export function createEventBus(db: Db, options: EventBusOptions = {}) {
  const subscriptions = new Map<string, Subscription[]>()
  const stack: Frame[] = []
  const pending = new Set<Promise<void>>()
  const onError =
    options.onError ??
    ((error: unknown, event: string) => console.error(`[events] ${event} handler failed`, error))

  function runAfterCommit(event: string, handler: AfterCommitHandler<never>, payload: never) {
    try {
      const result = handler(payload)
      if (result instanceof Promise) {
        const tracked = result
          .catch((error) => onError(error, event))
          .finally(() => pending.delete(tracked))
        pending.add(tracked)
      }
    } catch (error) {
      onError(error, event)
    }
  }

  function on<E extends EventName>(
    event: E,
    handler: InTxHandler<E>,
    opts: { phase: 'inTransaction' },
  ): () => void
  function on<E extends EventName>(
    event: E,
    handler: AfterCommitHandler<E>,
    opts?: { phase: 'afterCommit' },
  ): () => void
  function on(event: string, handler: (...args: never[]) => unknown, opts?: { phase: EventPhase }) {
    const sub = { phase: opts?.phase ?? 'afterCommit', handler } as Subscription
    const list = subscriptions.get(event) ?? []
    list.push(sub)
    subscriptions.set(event, list)
    return () => {
      const current = subscriptions.get(event) ?? []
      subscriptions.set(
        event,
        current.filter((s) => s !== sub),
      )
    }
  }

  function emit<E extends EventName>(event: E, payload: EventMap[E]) {
    const frame = stack.at(-1)
    for (const sub of subscriptions.get(event) ?? []) {
      if (sub.phase === 'inTransaction') {
        sub.handler(payload as never, { tx: frame?.tx ?? db })
      } else if (frame) {
        frame.afterCommit.push(() => runAfterCommit(event, sub.handler, payload as never))
      } else {
        runAfterCommit(event, sub.handler, payload as never)
      }
    }
  }

  /**
   * Runs `fn` in a database transaction. After-commit handlers for events
   * emitted inside run only if it commits. A nested call joins the outer one.
   */
  function transaction<T>(fn: (tx: Tx) => T): T {
    const outer = stack.at(-1)
    if (outer) return fn(outer.tx)

    const afterCommit: (() => void)[] = []
    let result: T
    try {
      result = db.transaction((tx) => {
        stack.push({ tx, afterCommit })
        try {
          return fn(tx)
        } finally {
          stack.pop()
        }
      })
    } catch (error) {
      afterCommit.length = 0
      throw error
    }
    for (const run of afterCommit) run()
    return result
  }

  return {
    on,
    emit,
    transaction,
    /** Resolves when every async after-commit handler started so far has settled (tests, shutdown). */
    async drain() {
      while (pending.size > 0) await Promise.all(pending)
    },
  }
}

export type EventBus = ReturnType<typeof createEventBus>
