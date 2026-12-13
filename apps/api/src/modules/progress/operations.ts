import { SKILL_STATUSES } from '@gsa/shared'
import { Elysia, t } from 'elysia'
import type { Actor } from '../../platform/authz'
import { AppError } from '../../platform/errors'
import { defineOperation, type Operations } from '../../platform/operations'
import { MemberStatusSchema } from '../members/operations'
import type { MembersService } from '../members/service'
import type { ProgressService } from './service'

/** Who sets progress (PRG-1, PRG-2): coaches and admins. Holders only read their own. */
const EDITORS = ['owner', 'staff', 'coach'] as const

const SkillStatusSchema = t.Union([
  t.Literal(SKILL_STATUSES[0]),
  t.Literal(SKILL_STATUSES[1]),
  t.Literal(SKILL_STATUSES[2]),
])
const Ref = t.Object({ id: t.String(), name: t.String() })
const LevelSchema = t.Object({ id: t.String(), name: t.String(), archived: t.Boolean() })
const SheetSkillSchema = t.Object({
  id: t.String(),
  name: t.String(),
  category: Ref,
  level: t.Union([Ref, t.Null()]),
  status: SkillStatusSchema,
  note: t.String(),
  updatedAt: t.Union([t.String(), t.Null()]),
})
const SheetSchema = t.Object({
  member: t.Object({
    id: t.String(),
    name: t.String(),
    memberNo: t.String(),
    status: MemberStatusSchema,
  }),
  level: t.Union([LevelSchema, t.Null()]),
  levels: t.Array(Ref),
  skills: t.Array(SheetSkillSchema),
})
const EntrySchema = t.Object({
  id: t.String(),
  kind: t.Union([t.Literal('level'), t.Literal('skill')]),
  at: t.String(),
  by: Ref,
  level: t.Union([Ref, t.Null()]),
  skill: t.Union([Ref, t.Null()]),
  status: t.Union([SkillStatusSchema, t.Null()]),
  note: t.String(),
})
const MemberId = t.Object({ memberId: t.String({ minLength: 1, maxLength: 64 }) })
const Note = t.Optional(t.String({ maxLength: 500 }))

const noSuchMember = () => new AppError(404, 'not_found', 'No such Member')

export const progressOperations = (progress: ProgressService, members: MembersService) => {
  /** Coaches and admins read any Member's progress; a holder only their own Members'. */
  const mayRead = (actor: Actor, memberId: string) => {
    if (actor.roles.some((r) => (EDITORS as readonly string[]).includes(r))) return
    if (members.ownerOf(memberId) !== actor.accountId) throw noSuchMember()
  }
  return {
    members: defineOperation({
      name: 'progress.members',
      description:
        'Find Members to record progress for, by name or member number (GSA-0001). Up to 20, newest first, with their current Level.',
      method: 'GET',
      path: '/progress/members',
      roles: [...EDITORS],
      destructive: false,
      input: t.Object({ q: t.Optional(t.String({ maxLength: 100 })) }),
      response: t.Object({
        items: t.Array(
          t.Object({
            id: t.String(),
            name: t.String(),
            memberNo: t.String(),
            status: MemberStatusSchema,
            level: t.Union([Ref, t.Null()]),
          }),
        ),
      }),
      handler: ({ input }) => {
        // Name and number only: a coach does not search by a parent's phone.
        const { items } = members.search({ q: input.q, limit: 20, byPhone: false })
        const levels = progress.levelsOf(items.map((m) => m.id))
        return {
          items: items.map((m) => ({
            id: m.id,
            name: m.name,
            memberNo: m.memberNo,
            status: m.status,
            level: levels.get(m.id) ?? null,
          })),
        }
      },
    }),

    sheet: defineOperation({
      name: 'progress.get',
      description:
        'A Member’s skill sheet (PRG-1…3): current Level, the Levels to choose from, and every active Skill with the Member’s status (not_started, learning or achieved) and latest note.',
      method: 'GET',
      path: '/progress',
      roles: [...EDITORS, 'holder'],
      destructive: false,
      input: MemberId,
      response: SheetSchema,
      handler: ({ actor, input }) => {
        mayRead(actor, input.memberId)
        return progress.sheet(input.memberId)
      },
    }),

    history: defineOperation({
      name: 'progress.history',
      description:
        'A Member’s progress history, newest first: every Level change and skill status change, with who made it and the note.',
      method: 'GET',
      path: '/progress/history',
      roles: [...EDITORS, 'holder'],
      destructive: false,
      input: MemberId,
      response: t.Object({ items: t.Array(EntrySchema) }),
      handler: ({ actor, input }) => {
        mayRead(actor, input.memberId)
        return { items: progress.history(input.memberId) }
      },
    }),

    setLevel: defineOperation({
      name: 'progress.setLevel',
      description:
        'Set a Member’s current Level (PRG-1), or clear it with levelId null, with an optional note. Each change is kept in the history. Archived Levels cannot be chosen.',
      method: 'POST',
      path: '/progress/level',
      roles: [...EDITORS],
      destructive: false,
      input: t.Object({
        memberId: t.String({ minLength: 1, maxLength: 64 }),
        levelId: t.Union([t.String({ minLength: 1, maxLength: 64 }), t.Null()]),
        note: Note,
      }),
      response: t.Object({ level: t.Union([LevelSchema, t.Null()]), changed: t.Boolean() }),
      handler: ({ actor, input, audit }) => {
        const result = progress.setLevel(actor.accountId, input.memberId, input.levelId, input.note)
        audit({
          entityType: 'member',
          entityId: input.memberId,
          ...(result.changed
            ? { before: { levelId: result.before }, after: { levelId: result.after } }
            : {}),
        })
        return { level: progress.sheet(input.memberId).level, changed: result.changed }
      },
    }),

    setSkill: defineOperation({
      name: 'progress.setSkill',
      description:
        'Set a Member’s status on a Skill (PRG-2): not_started, learning or achieved, with an optional note for the family. Each change is appended to the history. Archived Skills cannot be changed.',
      method: 'POST',
      path: '/progress/skill',
      roles: [...EDITORS],
      destructive: false,
      input: t.Object({
        memberId: t.String({ minLength: 1, maxLength: 64 }),
        skillId: t.String({ minLength: 1, maxLength: 64 }),
        status: SkillStatusSchema,
        note: Note,
      }),
      response: t.Object({ skill: SheetSkillSchema, changed: t.Boolean() }),
      handler: ({ actor, input, audit }) => {
        const result = progress.setSkill(
          actor.accountId,
          input.memberId,
          input.skillId,
          input.status,
          input.note,
        )
        audit({
          entityType: 'member',
          entityId: input.memberId,
          ...(result.changed
            ? {
                before: { skillId: input.skillId, status: result.before },
                after: { skillId: input.skillId, status: result.after },
              }
            : {}),
        })
        return { skill: progress.skill(input.memberId, input.skillId), changed: result.changed }
      },
    }),
  }
}

export const progressRoutes = (
  progress: ProgressService,
  members: MembersService,
  ops: Operations,
) => {
  const op = progressOperations(progress, members)
  return new Elysia()
    .get(op.members.path, ...ops.route(op.members))
    .get(op.sheet.path, ...ops.route(op.sheet))
    .get(op.history.path, ...ops.route(op.history))
    .post(op.setLevel.path, ...ops.route(op.setLevel))
    .post(op.setSkill.path, ...ops.route(op.setSkill))
}
