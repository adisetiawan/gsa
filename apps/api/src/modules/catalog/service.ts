import { and, asc, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { AppError } from '../../platform/errors'
import { accountRoles, accounts } from '../identity/schema'
import { classCoaches, classes, classTypes, levels } from './schema'
import type { SkillsService } from './skills'

export type ClassTypeInput = { name: string; defaultCapacity: number; isBillable: boolean }
export type ClassInput = {
  name: string
  classTypeId: string
  durationMinutes: number
  /** Omitted: the class type's default capacity. */
  capacity?: number
  coachIds: string[]
  /** Default level (optional); null clears it. */
  levelId?: string | null
}

/** A session runs 15 minutes to 8 hours, in 5-minute steps (checked by the operation's input schema). */
export const DURATION = { min: 15, max: 480, step: 5 }

const invalid = (path: string, message: string) =>
  new AppError(422, 'validation_failed', message, [{ path, message }])
const nameTaken = (what: string) =>
  new AppError(409, 'name_taken', `Another ${what} already has this name (archived ones count too)`)

/** Class types and classes (CAT-1, CAT-2, ADR 0005). Archived rows stay: sessions point at them. */
export function createCatalogService({
  db,
  clock,
  skills,
}: {
  db: Db
  clock: Clock
  skills: Pick<SkillsService, 'checkLevel'>
}) {
  const now = () => clock.now().toISOString()

  const typeView = (row: typeof classTypes.$inferSelect) => ({
    id: row.id,
    name: row.name,
    defaultCapacity: row.defaultCapacity,
    isBillable: row.isBillable,
    archived: row.archivedAt !== null,
  })
  const typeRow = (id: string) => db.select().from(classTypes).where(eq(classTypes.id, id)).get()
  const mustType = (id: string) => {
    const row = typeRow(id)
    if (!row) throw new AppError(404, 'not_found', 'No such class type')
    return row
  }

  /** Names compare without case and surrounding spaces, across archived rows too. */
  function cleanName(name: string) {
    const clean = name.trim().replace(/\s+/g, ' ')
    if (!clean) throw invalid('/name', 'A name is required')
    return clean
  }
  const sameName = (column: typeof classTypes.name | typeof classes.name, name: string) =>
    sql`lower(${column}) = lower(${name})`

  function checkTypeName(name: string, except?: string) {
    const clash = db
      .select({ id: classTypes.id })
      .from(classTypes)
      .where(
        and(
          sameName(classTypes.name, name),
          except ? sql`${classTypes.id} <> ${except}` : undefined,
        ),
      )
      .get()
    if (clash) throw nameTaken('class type')
  }

  // Classes

  function coachesOf(classIds: string[]) {
    const byClass = new Map<string, { id: string; name: string }[]>()
    if (classIds.length === 0) return byClass
    for (const row of db
      .select({ classId: classCoaches.classId, id: accounts.id, name: accounts.name })
      .from(classCoaches)
      .innerJoin(accounts, eq(accounts.id, classCoaches.accountId))
      .where(inArray(classCoaches.classId, classIds))
      .orderBy(asc(accounts.name))
      .all()) {
      const list = byClass.get(row.classId) ?? []
      list.push({ id: row.id, name: row.name })
      byClass.set(row.classId, list)
    }
    return byClass
  }

  function classViews(where?: SQL) {
    const rows = db
      .select()
      .from(classes)
      .innerJoin(classTypes, eq(classTypes.id, classes.classTypeId))
      .leftJoin(levels, eq(levels.id, classes.levelId))
      .where(where)
      .orderBy(asc(classes.name))
      .all()
    const coaches = coachesOf(rows.map((r) => r.classes.id))
    return rows.map((r) => ({
      id: r.classes.id,
      name: r.classes.name,
      classType: typeView(r.class_types),
      durationMinutes: r.classes.durationMinutes,
      capacity: r.classes.capacity,
      level: r.levels
        ? { id: r.levels.id, name: r.levels.name, archived: r.levels.archivedAt !== null }
        : null,
      coaches: coaches.get(r.classes.id) ?? [],
      archived: r.classes.archivedAt !== null,
    }))
  }
  const mustClass = (id: string) => {
    const [view] = classViews(eq(classes.id, id))
    if (!view) throw new AppError(404, 'not_found', 'No such class')
    return view
  }

  function checkClassName(name: string, except?: string) {
    const clash = db
      .select({ id: classes.id })
      .from(classes)
      .where(
        and(sameName(classes.name, name), except ? sql`${classes.id} <> ${except}` : undefined),
      )
      .get()
    if (clash) throw nameTaken('class')
  }

  /** Default coaches, each an Account with the coach role (the input schema asks for at least one). */
  function checkCoaches(ids: string[]) {
    const unique = [...new Set(ids)]
    const coaches = db
      .select({ id: accountRoles.accountId })
      .from(accountRoles)
      .where(and(inArray(accountRoles.accountId, unique), eq(accountRoles.role, 'coach')))
      .all()
    if (coaches.length !== unique.length)
      throw invalid('/coachIds', 'Every coach must be an account with the coach role')
    return unique
  }

  /** A class needs a live type; one it already has may stay even if archived since. */
  function checkType(id: string, current?: string) {
    const type = typeRow(id)
    if (!type || (type.archivedAt && id !== current))
      throw invalid('/classTypeId', 'Choose a class type that is not archived')
    return type
  }

  function saveCoaches(tx: Pick<Db, 'insert' | 'delete'>, classId: string, coachIds: string[]) {
    tx.delete(classCoaches).where(eq(classCoaches.classId, classId)).run()
    tx.insert(classCoaches)
      .values(coachIds.map((accountId) => ({ classId, accountId })))
      .run()
  }

  return {
    /** CAT-1. Pickers leave archived types out; the admin list can include them. */
    listTypes({ includeArchived = false } = {}) {
      return db
        .select()
        .from(classTypes)
        .where(includeArchived ? undefined : isNull(classTypes.archivedAt))
        .orderBy(asc(classTypes.createdAt), sql`rowid`)
        .all()
        .map(typeView)
    },

    createType(input: ClassTypeInput) {
      const name = cleanName(input.name)
      checkTypeName(name)
      const id = Bun.randomUUIDv7()
      const at = now()
      db.insert(classTypes)
        .values({
          id,
          name,
          defaultCapacity: input.defaultCapacity,
          isBillable: input.isBillable,
          createdAt: at,
          updatedAt: at,
        })
        .run()
      return typeView(mustType(id))
    },

    /** Changes only what is given; returns the type before and after. */
    updateType(id: string, patch: Partial<ClassTypeInput>) {
      const before = typeView(mustType(id))
      const name = patch.name === undefined ? undefined : cleanName(patch.name)
      if (name !== undefined) checkTypeName(name, id)
      db.update(classTypes)
        .set({
          ...(name !== undefined ? { name } : {}),
          ...(patch.defaultCapacity !== undefined
            ? { defaultCapacity: patch.defaultCapacity }
            : {}),
          ...(patch.isBillable !== undefined ? { isBillable: patch.isBillable } : {}),
          updatedAt: now(),
        })
        .where(eq(classTypes.id, id))
        .run()
      return { before, after: typeView(mustType(id)) }
    },

    /** Archived types leave the pickers; classes that use one keep it. */
    setTypeArchived(id: string, archived: boolean) {
      const row = mustType(id)
      if ((row.archivedAt !== null) !== archived)
        db.update(classTypes)
          .set({ archivedAt: archived ? now() : null, updatedAt: now() })
          .where(eq(classTypes.id, id))
          .run()
      return typeView(mustType(id))
    },

    /** CAT-2, by name. Archived classes only on request; optionally one type's. */
    listClasses({
      includeArchived = false,
      classTypeId,
    }: {
      includeArchived?: boolean
      classTypeId?: string
    } = {}) {
      return classViews(
        and(
          includeArchived ? undefined : isNull(classes.archivedAt),
          classTypeId ? eq(classes.classTypeId, classTypeId) : undefined,
        ),
      )
    },

    getClass: mustClass,

    /** Coaches for a class or a session: Accounts with the coach role, deduplicated. */
    checkCoaches,

    createClass(input: ClassInput) {
      const name = cleanName(input.name)
      const type = checkType(input.classTypeId)
      const coachIds = checkCoaches(input.coachIds)
      if (input.levelId) skills.checkLevel(input.levelId)
      checkClassName(name)
      const id = Bun.randomUUIDv7()
      const at = now()
      db.transaction((tx) => {
        tx.insert(classes)
          .values({
            id,
            name,
            classTypeId: type.id,
            durationMinutes: input.durationMinutes,
            capacity: input.capacity ?? type.defaultCapacity,
            levelId: input.levelId ?? null,
            createdAt: at,
            updatedAt: at,
          })
          .run()
        saveCoaches(tx, id, coachIds)
      })
      return mustClass(id)
    },

    /** Changes only what is given; returns the class before and after. Sessions keep their own copies (ADR 0005). */
    updateClass(id: string, patch: Partial<ClassInput>) {
      const before = mustClass(id)
      const name = patch.name === undefined ? undefined : cleanName(patch.name)
      if (patch.classTypeId !== undefined) checkType(patch.classTypeId, before.classType.id)
      const coachIds = patch.coachIds === undefined ? undefined : checkCoaches(patch.coachIds)
      if (patch.levelId) skills.checkLevel(patch.levelId, before.level?.id)
      if (name !== undefined) checkClassName(name, id)
      db.transaction((tx) => {
        tx.update(classes)
          .set({
            ...(name !== undefined ? { name } : {}),
            ...(patch.classTypeId !== undefined ? { classTypeId: patch.classTypeId } : {}),
            ...(patch.durationMinutes !== undefined
              ? { durationMinutes: patch.durationMinutes }
              : {}),
            ...(patch.capacity !== undefined ? { capacity: patch.capacity } : {}),
            ...(patch.levelId !== undefined ? { levelId: patch.levelId } : {}),
            updatedAt: now(),
          })
          .where(eq(classes.id, id))
          .run()
        if (coachIds) saveCoaches(tx, id, coachIds)
      })
      return { before, after: mustClass(id) }
    },

    setClassArchived(id: string, archived: boolean) {
      const before = mustClass(id)
      if (before.archived !== archived)
        db.update(classes)
          .set({ archivedAt: archived ? now() : null, updatedAt: now() })
          .where(eq(classes.id, id))
          .run()
      return mustClass(id)
    },
  }
}

export type CatalogService = ReturnType<typeof createCatalogService>
