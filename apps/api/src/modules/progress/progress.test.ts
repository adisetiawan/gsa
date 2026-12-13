import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { buildApp } from '../../app'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { createTestDb, TEST_ARGON2 } from '../../platform/test-utils'
import { SESSION_COOKIE } from '../identity/routes'

// biome-ignore lint/suspicious/noExplicitAny: test helper over many response shapes
type Json = any

let h: DbHandle
beforeEach(() => {
  h = createTestDb()
})
afterEach(() => h.close())

async function setup() {
  const clock = new FakeClock('2026-03-04T03:00:00Z')
  const built = buildApp({ db: h.db, clock, argon2: TEST_ARGON2 })
  const make = (phone: string, name: string, roles: ('owner' | 'staff' | 'coach' | 'holder')[]) =>
    built.identity.createAccount({ phone, name, roles, pin: '1234' })
  const staff = await make('+6281200000002', 'Staf Ani', ['staff'])
  const coach = await make('+6281200000003', 'Coach Budi', ['coach'])
  const sari = await make('+6281200000004', 'Ibu Sari', ['holder'])
  const other = await make('+6281200000005', 'Pak Dedi', ['holder'])
  const kid = (accountId: string, name: string) =>
    built.members.add(accountId, {
      name,
      dateOfBirth: '2017-05-06',
      gender: 'female',
      isKid: true,
      emergencyName: 'Sari',
      emergencyPhone: '081200000004',
    })
  const nadia = kid(sari.id, 'Nadia Putri')
  const sk = built.skills
  const l1 = sk.createLevel({ name: 'Level 1' })
  const l2 = sk.createLevel({ name: 'Level 2' })
  const floor = sk.createCategory({ name: 'Lantai' })
  const beam = sk.createCategory({ name: 'Balok' })
  const roll = sk.createSkill({ name: 'Roll depan', categoryId: floor.id, levelId: l1.id })
  const cartwheel = sk.createSkill({ name: 'Meroda', categoryId: floor.id, levelId: l2.id })
  const walk = sk.createSkill({ name: 'Jalan di balok', categoryId: beam.id })
  const as = (id: string) => built.identity.signIn(id)
  const call = async (method: string, path: string, body?: unknown, token = as(coach.id)) => {
    const headers = new Headers({ cookie: `${SESSION_COOKIE}=${token}` })
    if (body !== undefined) headers.set('content-type', 'application/json')
    const res = await built.app.handle(
      new Request(`http://club.test/api${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    )
    const json: Json = await res.json().catch(() => null)
    return { status: res.status, body: json }
  }
  const setSkill = (skillId: string, status: string, note?: string, token?: string) =>
    call(
      'POST',
      '/progress/skill',
      { memberId: nadia.id, skillId, status, ...(note ? { note } : {}) },
      token,
    )
  const setLevel = (levelId: string | null, note?: string, token?: string) =>
    call(
      'POST',
      '/progress/level',
      { memberId: nadia.id, levelId, ...(note ? { note } : {}) },
      token,
    )
  const sheet = (token?: string) => call('GET', `/progress?memberId=${nadia.id}`, undefined, token)
  const history = (token?: string) =>
    call('GET', `/progress/history?memberId=${nadia.id}`, undefined, token)
  return {
    ...built,
    clock,
    call,
    as,
    kid,
    setSkill,
    setLevel,
    sheet,
    history,
    staff,
    coach,
    sari,
    other,
    nadia,
    l1,
    l2,
    floor,
    beam,
    roll,
    cartwheel,
    walk,
  }
}

describe('the skill sheet (PRG-1, PRG-2)', () => {
  test('every active skill, not started until set, with the Member and the Levels to choose', async () => {
    const { sheet, nadia, l1, l2, skills, walk, call } = await setup()
    expect((await call('GET', '/progress?memberId=nope')).status).toBe(404)
    skills.setSkillArchived(walk.id, true)
    const res = await sheet()
    expect(res.status).toBe(200)
    expect(res.body.member).toEqual({
      id: nadia.id,
      name: 'Nadia Putri',
      memberNo: 'GSA-0001',
      status: 'pending',
    })
    expect(res.body.level).toBeNull()
    expect(res.body.levels).toEqual([
      { id: l1.id, name: 'Level 1' },
      { id: l2.id, name: 'Level 2' },
    ])
    expect(
      res.body.skills.map((s: Json) => [
        s.category.name,
        s.name,
        s.level?.name ?? null,
        s.status,
        s.updatedAt,
      ]),
    ).toEqual([
      ['Lantai', 'Meroda', 'Level 2', 'not_started', null],
      ['Lantai', 'Roll depan', 'Level 1', 'not_started', null],
    ])
    expect((await sheet()).body).toEqual(res.body)
  })

  test('a coach sets statuses; each change is appended to the history with who and the note', async () => {
    const { setSkill, sheet, history, clock, roll, audit, nadia } = await setup()
    const first = await setSkill(roll.id, 'learning', '  Masih dibantu  ')
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({
      changed: true,
      skill: {
        id: roll.id,
        status: 'learning',
        note: 'Masih dibantu',
        updatedAt: '2026-03-04T03:00:00.000Z',
      },
    })
    expect(audit.recent()[0]).toMatchObject({
      action: 'progress.setSkill',
      entityId: nadia.id,
      summary: {
        before: { skillId: roll.id, status: 'not_started' },
        after: { skillId: roll.id, status: 'learning' },
      },
    })
    clock.advance(86_400_000)
    await setSkill(roll.id, 'achieved', 'Mandiri!')
    const s = (await sheet()).body.skills.find((x: Json) => x.id === roll.id)
    expect(s).toMatchObject({
      status: 'achieved',
      note: 'Mandiri!',
      updatedAt: '2026-03-05T03:00:00.000Z',
    })
    const items = (await history()).body.items
    expect(
      items.map((e: Json) => [e.kind, e.skill.name, e.status, e.note, e.by.name, e.at]),
    ).toEqual([
      ['skill', 'Roll depan', 'achieved', 'Mandiri!', 'Coach Budi', '2026-03-05T03:00:00.000Z'],
      [
        'skill',
        'Roll depan',
        'learning',
        'Masih dibantu',
        'Coach Budi',
        '2026-03-04T03:00:00.000Z',
      ],
    ])
  })

  test('the same status without a note records nothing; with a note it is a remark', async () => {
    const { setSkill, history, roll, cartwheel, audit } = await setup()
    await setSkill(roll.id, 'learning')
    const same = await setSkill(roll.id, 'learning')
    expect(same.body).toMatchObject({ changed: false, skill: { status: 'learning' } })
    expect((await history()).body.items).toHaveLength(1)
    // Audited as a request, with no change in it.
    expect(audit.recent()[0]).toMatchObject({ action: 'progress.setSkill', entityType: 'member' })
    expect(audit.recent()[0]?.summary).not.toHaveProperty('after')
    // Setting "not started" on a never-touched skill is nothing too.
    expect((await setSkill(cartwheel.id, 'not_started')).body.changed).toBe(false)
    const remark = await setSkill(roll.id, 'learning', 'Lebih rapi hari ini')
    expect(remark.body).toMatchObject({ changed: true, skill: { note: 'Lebih rapi hari ini' } })
    expect((await history()).body.items).toHaveLength(2)
    // A blank note counts as none.
    expect((await setSkill(roll.id, 'learning', '   ')).body.changed).toBe(false)
  })

  test('archived and unknown skills are refused at skillId; unknown Members are 404', async () => {
    const { setSkill, skills, walk, call } = await setup()
    skills.setSkillArchived(walk.id, true)
    for (const id of [walk.id, 'nope']) {
      const res = await setSkill(id, 'learning')
      expect(res.status).toBe(422)
      expect(res.body.details[0].path).toBe('/skillId')
    }
    expect(
      (
        await call('POST', '/progress/skill', {
          memberId: 'nope',
          skillId: walk.id,
          status: 'learning',
        })
      ).status,
    ).toBe(404)
    expect((await setSkill(walk.id, 'mastered')).status).toBe(422)
  })
})

describe('the Level (PRG-1)', () => {
  test('set, changed and cleared, each kept in the history', async () => {
    const { setLevel, sheet, history, clock, l1, l2, audit, nadia } = await setup()
    const first = await setLevel(l1.id, 'Naik kelas')
    expect(first.body).toEqual({
      level: { id: l1.id, name: 'Level 1', archived: false },
      changed: true,
    })
    expect(audit.recent()[0]).toMatchObject({
      action: 'progress.setLevel',
      entityId: nadia.id,
      summary: { before: { levelId: null }, after: { levelId: l1.id } },
    })
    clock.advance(60_000)
    await setLevel(l2.id)
    expect((await sheet()).body.level).toMatchObject({ id: l2.id })
    clock.advance(60_000)
    expect((await setLevel(null)).body).toEqual({ level: null, changed: true })
    expect((await sheet()).body.level).toBeNull()
    const items = (await history()).body.items
    expect(items.map((e: Json) => [e.kind, e.level?.name ?? null, e.note])).toEqual([
      ['level', null, ''],
      ['level', 'Level 2', ''],
      ['level', 'Level 1', 'Naik kelas'],
    ])
  })

  test('the same Level without a note records nothing; with one, a remark', async () => {
    const { setLevel, history, l1, audit } = await setup()
    expect((await setLevel(null)).body.changed).toBe(false)
    await setLevel(l1.id)
    expect((await setLevel(l1.id)).body.changed).toBe(false)
    expect(audit.recent()[0]?.summary).not.toHaveProperty('after')
    expect((await setLevel(l1.id, 'Siap ujian')).body.changed).toBe(true)
    expect((await history()).body.items).toHaveLength(2)
  })

  test('an archived Level cannot be newly chosen, but the Member keeps theirs', async () => {
    const { setLevel, skills, sheet, l1, l2 } = await setup()
    await setLevel(l1.id)
    skills.setLevelArchived(l1.id, true)
    skills.setLevelArchived(l2.id, true)
    const refused = await setLevel(l2.id)
    expect(refused.status).toBe(422)
    expect(refused.body.details[0].path).toBe('/levelId')
    expect((await setLevel('nope')).status).toBe(422)
    const s = (await sheet()).body
    expect(s.level).toEqual({ id: l1.id, name: 'Level 1', archived: true })
    expect(s.levels).toEqual([])
    expect((await setLevel(l1.id, 'Tetap di level ini')).body.changed).toBe(true)
  })

  test('Level and skill changes share one timeline, newest first', async () => {
    const { setLevel, setSkill, history, clock, l1, roll } = await setup()
    await setSkill(roll.id, 'achieved')
    clock.advance(1000)
    await setLevel(l1.id)
    clock.advance(1000)
    await setSkill(roll.id, 'learning', 'Diulang')
    expect((await history()).body.items.map((e: Json) => e.kind)).toEqual([
      'skill',
      'level',
      'skill',
    ])
    // Within the same moment, the later change still comes first.
    await setSkill(roll.id, 'achieved')
    await setLevel(null)
    expect((await history()).body.items.slice(0, 2).map((e: Json) => e.kind)).toEqual([
      'level',
      'skill',
    ])
  })
})

describe('access (PRG-3, ADR 0007)', () => {
  test('a holder reads their own Member’s progress and history, and nothing else', async () => {
    const { setSkill, sheet, history, sari, other, as, roll, l1, setLevel, call, kid } =
      await setup()
    await setSkill(roll.id, 'achieved')
    const mine = await sheet(as(sari.id))
    expect(mine.status).toBe(200)
    expect(mine.body.skills.find((s: Json) => s.id === roll.id).status).toBe('achieved')
    expect((await history(as(sari.id))).body.items).toHaveLength(1)
    expect((await sheet(as(other.id))).status).toBe(404)
    expect((await history(as(other.id))).status).toBe(404)
    // Read-only: holders cannot change progress, not even their own Member's.
    expect((await setSkill(roll.id, 'learning', undefined, as(sari.id))).status).toBe(403)
    expect((await setLevel(l1.id, undefined, as(sari.id))).status).toBe(403)
    expect((await history()).body.items).toHaveLength(1)
    // Nor search Members.
    expect((await call('GET', '/progress/members', undefined, as(sari.id))).status).toBe(403)
    // A holder's other Account's Member is not theirs either.
    const dedi = kid(other.id, 'Dedi Junior')
    expect(
      (await call('GET', `/progress?memberId=${dedi.id}`, undefined, as(sari.id))).status,
    ).toBe(404)
  })

  test('staff set progress too; all five are MCP tools', async () => {
    const { setSkill, setLevel, as, staff, roll, l1, operations } = await setup()
    expect((await setSkill(roll.id, 'learning', undefined, as(staff.id))).status).toBe(200)
    expect((await setLevel(l1.id, undefined, as(staff.id))).status).toBe(200)
    const tools = operations.tools().map((t) => t.name)
    for (const n of [
      'progress_members',
      'progress_get',
      'progress_history',
      'progress_setLevel',
      'progress_setSkill',
    ])
      expect(tools).toContain(n)
  })

  test('coaches find Members by name or number, not by a parent’s phone, with their Level', async () => {
    const { call, kid, other, setLevel, l1, nadia } = await setup()
    const dedi = kid(other.id, 'Dedi Junior')
    await setLevel(l1.id)
    const all = await call('GET', '/progress/members')
    expect(
      all.body.items.map((m: Json) => [m.name, m.memberNo, m.status, m.level?.name ?? null]),
    ).toEqual([
      ['Dedi Junior', 'GSA-0002', 'pending', null],
      ['Nadia Putri', 'GSA-0001', 'pending', 'Level 1'],
    ])
    expect(Object.keys(all.body.items[0]).sort()).toEqual([
      'id',
      'level',
      'memberNo',
      'name',
      'status',
    ])
    expect(
      (await call('GET', '/progress/members?q=nadia')).body.items.map((m: Json) => m.id),
    ).toEqual([nadia.id])
    expect(
      (await call('GET', '/progress/members?q=0002')).body.items.map((m: Json) => m.id),
    ).toEqual([dedi.id])
    expect((await call('GET', '/progress/members?q=081200000005')).body.items).toEqual([])
  })
})
