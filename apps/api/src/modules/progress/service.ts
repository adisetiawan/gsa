import type { SkillStatus } from '@gsa/shared'
import { and, desc, eq, inArray } from 'drizzle-orm'
import type { Clock } from '../../platform/clock'
import type { Db } from '../../platform/db'
import { AppError } from '../../platform/errors'
import { levels, skills } from '../catalog/schema'
import type { SkillsService } from '../catalog/skills'
import { accounts } from '../identity/schema'
import { members as memberTable } from '../members/schema'
import type { MembersService } from '../members/service'
import { memberLevelHistory, memberLevels, memberSkillHistory, memberSkills } from './schema'

const invalid = (path: string, message: string) =>
  new AppError(422, 'validation_failed', message, [{ path, message }])
const noMember = () => new AppError(404, 'not_found', 'No such Member')

/**
 * PRG-1…3 (ADR 0007): a Member's current Level and skill statuses, and the
 * history of every change. A change with the same value and no note records
 * nothing; with a note it is appended as a remark.
 */
export function createProgressService({
  db,
  clock,
  members,
  skills: catalog,
}: {
  db: Db
  clock: Clock
  members: MembersService
  skills: SkillsService
}) {
  const now = () => clock.now().toISOString()
  const mustMember = (id: string) => {
    const found = members.statusOf(id)
    if (!found) throw noMember()
    return found
  }
  const levelOf = (memberId: string) =>
    db
      .select({ id: levels.id, name: levels.name, archived: levels.archivedAt })
      .from(memberLevels)
      .innerJoin(levels, eq(levels.id, memberLevels.levelId))
      .where(eq(memberLevels.memberId, memberId))
      .get()
  const levelView = (row: { id: string; name: string; archived: string | null } | undefined) =>
    row ? { id: row.id, name: row.name, archived: row.archived !== null } : null

  type SkillView = ReturnType<SkillsService['getSkill']>
  const entry = (s: SkillView, row?: typeof memberSkills.$inferSelect) => ({
    id: s.id,
    name: s.name,
    category: { id: s.category.id, name: s.category.name },
    level: s.level ? { id: s.level.id, name: s.level.name } : null,
    status: row?.status ?? ('not_started' as SkillStatus),
    note: row?.note ?? '',
    updatedAt: row?.updatedAt ?? null,
  })

  return {
    /** One Skill as it appears on a Member's sheet. */
    skill(memberId: string, skillId: string) {
      const row = db
        .select()
        .from(memberSkills)
        .where(and(eq(memberSkills.memberId, memberId), eq(memberSkills.skillId, skillId)))
        .get()
      return entry(catalog.getSkill(skillId), row)
    },

    /** The Levels of several Members at once (for lists). */
    levelsOf(memberIds: string[]) {
      if (memberIds.length === 0) return new Map<string, { id: string; name: string }>()
      return new Map(
        db
          .select({ memberId: memberLevels.memberId, id: levels.id, name: levels.name })
          .from(memberLevels)
          .innerJoin(levels, eq(levels.id, memberLevels.levelId))
          .where(inArray(memberLevels.memberId, memberIds))
          .all()
          .map((r) => [r.memberId, { id: r.id, name: r.name }]),
      )
    },

    /**
     * The skill sheet: the current Level, the Levels to choose from, and every
     * active Skill with this Member's status (`not_started` when never set).
     */
    sheet(memberId: string) {
      const member = db
        .select({
          id: memberTable.id,
          name: memberTable.name,
          memberNo: memberTable.memberNo,
          status: memberTable.status,
        })
        .from(memberTable)
        .where(eq(memberTable.id, memberId))
        .get()
      if (!member) throw noMember()
      const level = levelView(levelOf(memberId))
      const choices = catalog.listLevels().map(({ id, name }) => ({ id, name }))
      const statuses = new Map(
        db
          .select()
          .from(memberSkills)
          .where(eq(memberSkills.memberId, memberId))
          .all()
          .map((r) => [r.skillId, r]),
      )
      return {
        member: {
          id: member.id,
          name: member.name,
          memberNo: member.memberNo,
          status: member.status,
        },
        level,
        levels: choices,
        skills: catalog.listSkills().map((s) => entry(s, statuses.get(s.id))),
      }
    },

    /** Every change, newest first: Level changes and skill status changes together. */
    history(memberId: string, limit = 200) {
      mustMember(memberId)
      const byName = { id: accounts.id, name: accounts.name }
      const levelRows = db
        .select({ h: memberLevelHistory, level: { id: levels.id, name: levels.name }, by: byName })
        .from(memberLevelHistory)
        .leftJoin(levels, eq(levels.id, memberLevelHistory.levelId))
        .innerJoin(accounts, eq(accounts.id, memberLevelHistory.changedBy))
        .where(eq(memberLevelHistory.memberId, memberId))
        .orderBy(desc(memberLevelHistory.changedAt), desc(memberLevelHistory.id))
        .limit(limit)
        .all()
        .map((r) => ({
          id: r.h.id,
          kind: 'level' as const,
          at: r.h.changedAt,
          by: r.by,
          level: r.level,
          skill: null,
          status: null,
          note: r.h.note,
        }))
      const skillRows = db
        .select({ h: memberSkillHistory, skill: { id: skills.id, name: skills.name }, by: byName })
        .from(memberSkillHistory)
        .innerJoin(skills, eq(skills.id, memberSkillHistory.skillId))
        .innerJoin(accounts, eq(accounts.id, memberSkillHistory.changedBy))
        .where(eq(memberSkillHistory.memberId, memberId))
        .orderBy(desc(memberSkillHistory.changedAt), desc(memberSkillHistory.id))
        .limit(limit)
        .all()
        .map((r) => ({
          id: r.h.id,
          kind: 'skill' as const,
          at: r.h.changedAt,
          by: r.by,
          level: null,
          skill: r.skill,
          status: r.h.status,
          note: r.h.note,
        }))
      return [...levelRows, ...skillRows]
        .sort((a, b) => (a.at === b.at ? b.id.localeCompare(a.id) : b.at.localeCompare(a.at)))
        .slice(0, limit)
    },

    /** PRG-1. `levelId: null` clears the Level. */
    setLevel(actorId: string, memberId: string, levelId: string | null, note = '') {
      mustMember(memberId)
      const before = levelOf(memberId)?.id ?? null
      if (levelId !== null) catalog.checkLevel(levelId, before)
      const text = note.trim()
      if (levelId === before && text === '') return { before, after: before, changed: false }
      const at = now()
      db.transaction((tx) => {
        if (levelId === null)
          tx.delete(memberLevels).where(eq(memberLevels.memberId, memberId)).run()
        else
          tx.insert(memberLevels)
            .values({ memberId, levelId, updatedBy: actorId, updatedAt: at })
            .onConflictDoUpdate({
              target: memberLevels.memberId,
              set: { levelId, updatedBy: actorId, updatedAt: at },
            })
            .run()
        tx.insert(memberLevelHistory)
          .values({
            id: Bun.randomUUIDv7(),
            memberId,
            levelId,
            note: text,
            changedBy: actorId,
            changedAt: at,
          })
          .run()
      })
      return { before, after: levelId, changed: true }
    },

    /** PRG-2. Only active Skills can be changed. */
    setSkill(actorId: string, memberId: string, skillId: string, status: SkillStatus, note = '') {
      mustMember(memberId)
      const skill = db.select().from(skills).where(eq(skills.id, skillId)).get()
      if (!skill || skill.archivedAt)
        throw invalid('/skillId', 'Choose a skill that is not archived')
      const current = db
        .select()
        .from(memberSkills)
        .where(and(eq(memberSkills.memberId, memberId), eq(memberSkills.skillId, skillId)))
        .get()
      const before: SkillStatus = current?.status ?? 'not_started'
      const text = note.trim()
      if (status === before && text === '') return { before, after: before, changed: false }
      const at = now()
      db.transaction((tx) => {
        tx.insert(memberSkills)
          .values({ memberId, skillId, status, note: text, updatedBy: actorId, updatedAt: at })
          .onConflictDoUpdate({
            target: [memberSkills.memberId, memberSkills.skillId],
            set: { status, note: text, updatedBy: actorId, updatedAt: at },
          })
          .run()
        tx.insert(memberSkillHistory)
          .values({
            id: Bun.randomUUIDv7(),
            memberId,
            skillId,
            status,
            note: text,
            changedBy: actorId,
            changedAt: at,
          })
          .run()
      })
      return { before, after: status, changed: true }
    },
  }
}

export type ProgressService = ReturnType<typeof createProgressService>
