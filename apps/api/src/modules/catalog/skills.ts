import { and, asc, eq, isNull, type SQL, sql } from 'drizzle-orm'
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { AppError } from '../../platform/errors'
import { levels, skillCategories, skills } from './schema'

export type SkillInput = { name: string; categoryId: string; levelId?: string | null }

const invalid = (path: string, message: string) =>
  new AppError(422, 'validation_failed', message, [{ path, message }])
const notFound = (what: string) => new AppError(404, 'not_found', `No such ${what}`)

/** Names compare without case or extra spaces, archived rows included, so a restore never clashes. */
function cleanName(name: string) {
  const clean = name.trim().replace(/\s+/g, ' ')
  if (!clean) throw invalid('/name', 'A name is required')
  return clean
}

/**
 * Levels, skill categories and skills (CAT-4, ADR 0007): reference data for
 * member progress. Archived, never deleted, since progress history points at them.
 */
export function createSkillsService({ db, clock }: { db: Db; clock: Clock }) {
  const now = () => clock.now().toISOString()

  function checkUnique(
    table: typeof levels | typeof skillCategories | typeof skills,
    name: string,
    what: string,
    { except, scope }: { except?: string; scope?: SQL } = {},
  ) {
    const clash = db
      .select({ id: table.id })
      .from(table)
      .where(
        and(
          sql`lower(${table.name}) = lower(${name})`,
          except ? sql`${table.id} <> ${except}` : undefined,
          scope,
        ),
      )
      .get()
    if (clash)
      throw new AppError(
        409,
        'name_taken',
        `Another ${what} already has this name (archived ones count too)`,
      )
  }

  // Levels

  const levelView = (row: typeof levels.$inferSelect) => ({
    id: row.id,
    name: row.name,
    position: row.position,
    archived: row.archivedAt !== null,
  })
  const levelRow = (id: string) => db.select().from(levels).where(eq(levels.id, id)).get()
  const mustLevel = (id: string) => {
    const row = levelRow(id)
    if (!row) throw notFound('level')
    return row
  }
  const nextPosition = () =>
    (db
      .select({ max: sql<number | null>`max(${levels.position})` })
      .from(levels)
      .get()?.max ?? 0) + 1
  const listLevels = ({ includeArchived = false } = {}) =>
    db
      .select()
      .from(levels)
      .where(includeArchived ? undefined : isNull(levels.archivedAt))
      .orderBy(sql`${levels.archivedAt} is not null`, asc(levels.position))
      .all()
      .map(levelView)

  /**
   * A level or category a row may point at: an existing one, not archived
   * unless the row already points at it.
   */
  function checkRef(
    kind: 'level' | 'category',
    id: string,
    current: string | null | undefined,
    path: string,
  ) {
    const row =
      kind === 'level'
        ? levelRow(id)
        : db.select().from(skillCategories).where(eq(skillCategories.id, id)).get()
    if (!row || (row.archivedAt && id !== current))
      throw invalid(path, `Choose a ${kind} that is not archived`)
  }

  // Categories

  const categoryView = (row: typeof skillCategories.$inferSelect) => ({
    id: row.id,
    name: row.name,
    archived: row.archivedAt !== null,
  })
  const mustCategory = (id: string) => {
    const row = db.select().from(skillCategories).where(eq(skillCategories.id, id)).get()
    if (!row) throw notFound('skill category')
    return row
  }

  // Skills

  function skillViews(where?: SQL) {
    return db
      .select()
      .from(skills)
      .innerJoin(skillCategories, eq(skillCategories.id, skills.categoryId))
      .leftJoin(levels, eq(levels.id, skills.levelId))
      .where(where)
      .orderBy(asc(skillCategories.name), asc(skills.name))
      .all()
      .map((r) => ({
        id: r.skills.id,
        name: r.skills.name,
        category: categoryView(r.skill_categories),
        level: r.levels ? levelView(r.levels) : null,
        archived: r.skills.archivedAt !== null,
      }))
  }
  const mustSkill = (id: string) => {
    const [view] = skillViews(eq(skills.id, id))
    if (!view) throw notFound('skill')
    return view
  }

  /** Flips `archived_at` when it changes; `onRestore` adds fields for a restore. */
  function setArchived(
    table: typeof levels | typeof skillCategories | typeof skills,
    id: string,
    wasArchived: boolean,
    archived: boolean,
    onRestore: Record<string, unknown> = {},
  ) {
    if (wasArchived === archived) return
    db.update(table)
      .set({
        archivedAt: archived ? now() : null,
        ...(archived ? {} : onRestore),
        updatedAt: now(),
      })
      .where(eq(table.id as SQLiteColumn, id))
      .run()
  }

  return {
    listLevels,

    createLevel(input: { name: string }) {
      const name = cleanName(input.name)
      checkUnique(levels, name, 'level')
      const id = Bun.randomUUIDv7()
      const at = now()
      db.insert(levels)
        .values({ id, name, position: nextPosition(), createdAt: at, updatedAt: at })
        .run()
      return levelView(mustLevel(id))
    },

    updateLevel(id: string, input: { name: string }) {
      const before = levelView(mustLevel(id))
      const name = cleanName(input.name)
      checkUnique(levels, name, 'level', { except: id })
      db.update(levels).set({ name, updatedAt: now() }).where(eq(levels.id, id)).run()
      return { before, after: levelView(mustLevel(id)) }
    },

    /**
     * The new order of the active levels: every one exactly once. Archived
     * levels always list after the active ones, so they are left as they are.
     */
    reorderLevels(ids: string[]) {
      const active = listLevels().map((l) => l.id)
      if (
        ids.length !== active.length ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => !active.includes(id))
      )
        throw invalid('/ids', 'List every active level exactly once')
      db.transaction((tx) => {
        ids.forEach((id, i) => {
          tx.update(levels)
            .set({ position: i + 1, updatedAt: now() })
            .where(eq(levels.id, id))
            .run()
        })
      })
      return { before: active, after: ids, items: listLevels() }
    },

    /** A restored level goes to the end of the order. */
    setLevelArchived(id: string, archived: boolean) {
      const row = mustLevel(id)
      setArchived(levels, id, row.archivedAt !== null, archived, { position: nextPosition() })
      return levelView(mustLevel(id))
    },

    /** For classes (CAT-2): a level they may point at. */
    checkLevel: (id: string, current?: string | null) => checkRef('level', id, current, '/levelId'),

    listCategories({ includeArchived = false } = {}) {
      return db
        .select()
        .from(skillCategories)
        .where(includeArchived ? undefined : isNull(skillCategories.archivedAt))
        .orderBy(asc(skillCategories.name))
        .all()
        .map(categoryView)
    },

    createCategory(input: { name: string }) {
      const name = cleanName(input.name)
      checkUnique(skillCategories, name, 'skill category')
      const id = Bun.randomUUIDv7()
      const at = now()
      db.insert(skillCategories).values({ id, name, createdAt: at, updatedAt: at }).run()
      return categoryView(mustCategory(id))
    },

    updateCategory(id: string, input: { name: string }) {
      const before = categoryView(mustCategory(id))
      const name = cleanName(input.name)
      checkUnique(skillCategories, name, 'skill category', { except: id })
      db.update(skillCategories)
        .set({ name, updatedAt: now() })
        .where(eq(skillCategories.id, id))
        .run()
      return { before, after: categoryView(mustCategory(id)) }
    },

    /** Its skills stay as they are; no new skill can be put in it. */
    setCategoryArchived(id: string, archived: boolean) {
      const row = mustCategory(id)
      setArchived(skillCategories, id, row.archivedAt !== null, archived)
      return categoryView(mustCategory(id))
    },

    /** By category, then name. `levelId: 'none'` lists the skills with no level. */
    listSkills({
      includeArchived = false,
      categoryId,
      levelId,
    }: {
      includeArchived?: boolean
      categoryId?: string
      levelId?: string
    } = {}) {
      return skillViews(
        and(
          includeArchived ? undefined : isNull(skills.archivedAt),
          categoryId ? eq(skills.categoryId, categoryId) : undefined,
          levelId === 'none'
            ? isNull(skills.levelId)
            : levelId
              ? eq(skills.levelId, levelId)
              : undefined,
        ),
      )
    },

    getSkill: mustSkill,

    createSkill(input: SkillInput) {
      const name = cleanName(input.name)
      checkRef('category', input.categoryId, null, '/categoryId')
      if (input.levelId) checkRef('level', input.levelId, null, '/levelId')
      checkUnique(skills, name, 'skill in this category', {
        scope: eq(skills.categoryId, input.categoryId),
      })
      const id = Bun.randomUUIDv7()
      const at = now()
      db.insert(skills)
        .values({
          id,
          name,
          categoryId: input.categoryId,
          levelId: input.levelId ?? null,
          createdAt: at,
          updatedAt: at,
        })
        .run()
      return mustSkill(id)
    },

    /** Changes only what is given; `levelId: null` unties it from its level. */
    updateSkill(id: string, patch: Partial<SkillInput>) {
      const before = mustSkill(id)
      const name = patch.name === undefined ? before.name : cleanName(patch.name)
      const categoryId = patch.categoryId ?? before.category.id
      if (patch.categoryId !== undefined)
        checkRef('category', patch.categoryId, before.category.id, '/categoryId')
      if (patch.levelId) checkRef('level', patch.levelId, before.level?.id, '/levelId')
      if (patch.name !== undefined || patch.categoryId !== undefined)
        checkUnique(skills, name, 'skill in this category', {
          except: id,
          scope: eq(skills.categoryId, categoryId),
        })
      db.update(skills)
        .set({
          name,
          categoryId,
          ...(patch.levelId !== undefined ? { levelId: patch.levelId } : {}),
          updatedAt: now(),
        })
        .where(eq(skills.id, id))
        .run()
      return { before, after: mustSkill(id) }
    },

    setSkillArchived(id: string, archived: boolean) {
      const before = mustSkill(id)
      setArchived(skills, id, before.archived, archived)
      return mustSkill(id)
    },
  }
}

export type SkillsService = ReturnType<typeof createSkillsService>
