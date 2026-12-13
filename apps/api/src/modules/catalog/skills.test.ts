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
  const built = buildApp({
    db: h.db,
    clock: new FakeClock('2026-03-04T03:00:00Z'),
    argon2: TEST_ARGON2,
  })
  const make = (phone: string, roles: ('owner' | 'staff' | 'coach' | 'holder')[]) =>
    built.identity.createAccount({ phone, name: roles[0] as string, roles, pin: '1234' })
  const staff = await make('+6281200000002', ['staff'])
  const coach = await make('+6281200000003', ['coach'])
  const call = async (
    method: string,
    path: string,
    body?: unknown,
    token = built.identity.signIn(staff.id),
  ) => {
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
  const level = async (name: string) => (await call('POST', '/admin/levels', { name })).body
  const category = async (name: string) =>
    (await call('POST', '/admin/skill-categories', { name })).body
  const names = async (query = '') =>
    (await call('GET', `/admin/levels${query}`)).body.items.map((l: { name: string }) => l.name)
  return {
    ...built,
    call,
    level,
    category,
    names,
    coach,
    staff,
    coachToken: built.identity.signIn(coach.id),
  }
}

describe('levels (CAT-4)', () => {
  test('added in order; renamed; names unique without case', async () => {
    const { call, level, names, audit } = await setup()
    const one = await level('  Pemula   1 ')
    await level('Pemula 2')
    expect(one).toEqual({ id: one.id, name: 'Pemula 1', position: 1, archived: false })
    expect(
      (await call('GET', '/admin/levels')).body.items.map((l: { position: number }) => l.position),
    ).toEqual([1, 2])
    expect((await call('POST', '/admin/levels', { name: 'PEMULA 2' })).body.code).toBe('name_taken')
    expect((await call('PATCH', '/admin/levels', { id: one.id, name: 'Dasar' })).body.name).toBe(
      'Dasar',
    )
    expect(audit.recent()[0]?.summary).toMatchObject({
      before: { name: 'Pemula 1' },
      after: { name: 'Dasar' },
    })
    expect((await call('PATCH', '/admin/levels', { id: one.id, name: 'dasar' })).status).toBe(200)
    expect((await call('PATCH', '/admin/levels', { id: one.id, name: 'pemula 2' })).status).toBe(
      409,
    )
    expect((await call('PATCH', '/admin/levels', { id: 'nope', name: 'X' })).status).toBe(404)
    expect(await names()).toEqual(['dasar', 'Pemula 2'])
  })

  test('reorder takes every active level once; archived ones go after', async () => {
    const { call, level, names, audit } = await setup()
    const [a, b, c, d] = [await level('A'), await level('B'), await level('C'), await level('D')]
    await call('POST', '/admin/levels/archive', { id: b.id, archived: true })
    const res = await call('POST', '/admin/levels/reorder', { ids: [d.id, a.id, c.id] })
    expect(res.status).toBe(200)
    expect(
      res.body.items.map((l: { name: string; position: number }) => [l.name, l.position]),
    ).toEqual([
      ['D', 1],
      ['A', 2],
      ['C', 3],
    ])
    expect(audit.recent()[0]?.summary).toMatchObject({
      before: { order: [a.id, c.id, d.id] },
      after: { order: [d.id, a.id, c.id] },
    })
    expect(await names('?includeArchived=true')).toEqual(['D', 'A', 'C', 'B'])

    for (const ids of [
      [d.id, a.id],
      [d.id, a.id, c.id, b.id],
      [d.id, a.id, a.id],
      [d.id, a.id, 'nope'],
    ]) {
      const bad = await call('POST', '/admin/levels/reorder', { ids })
      expect(bad.status).toBe(422)
      expect(bad.body.details[0].path).toBe('/ids')
    }
    expect(await names()).toEqual(['D', 'A', 'C'])
  })

  test('archived levels leave the list unless asked for; a restored one goes last', async () => {
    const { call, level, names } = await setup()
    const a = await level('A')
    await level('B')
    await level('C')
    expect(
      (await call('POST', '/admin/levels/archive', { id: a.id, archived: true })).body.archived,
    ).toBe(true)
    expect(await names()).toEqual(['B', 'C'])
    expect(await names('?includeArchived=true')).toEqual(['B', 'C', 'A'])
    await level('D')
    await call('POST', '/admin/levels/archive', { id: a.id, archived: false })
    expect(await names()).toEqual(['B', 'C', 'D', 'A'])
    // Restoring twice changes nothing.
    await call('POST', '/admin/levels/archive', { id: a.id, archived: false })
    expect(await names()).toEqual(['B', 'C', 'D', 'A'])
  })
})

describe('skill categories (CAT-4)', () => {
  test('by name; unique; renamed; archived on request', async () => {
    const { call, category } = await setup()
    const lantai = await category('Lantai')
    await category('Balok')
    expect(
      (await call('GET', '/admin/skill-categories')).body.items.map(
        (c: { name: string }) => c.name,
      ),
    ).toEqual(['Balok', 'Lantai'])
    expect((await call('POST', '/admin/skill-categories', { name: 'lantai' })).status).toBe(409)
    expect(
      (await call('PATCH', '/admin/skill-categories', { id: lantai.id, name: 'Senam lantai' })).body
        .name,
    ).toBe('Senam lantai')
    await call('POST', '/admin/skill-categories/archive', { id: lantai.id, archived: true })
    expect((await call('GET', '/admin/skill-categories')).body.items).toHaveLength(1)
    expect(
      (await call('GET', '/admin/skill-categories?includeArchived=true')).body.items,
    ).toHaveLength(2)
  })
})

describe('skills (CAT-4)', () => {
  test('in a category, optionally at a level; listed by category then name, filterable', async () => {
    const { call, level, category, audit } = await setup()
    const p1 = await level('Pemula 1')
    const lantai = await category('Lantai')
    const balok = await category('Balok')
    const roll = await call('POST', '/admin/skills', {
      name: 'Roll depan',
      categoryId: lantai.id,
      levelId: p1.id,
    })
    expect(roll.status).toBe(200)
    expect(roll.body).toMatchObject({
      name: 'Roll depan',
      category: { id: lantai.id, name: 'Lantai', archived: false },
      level: { id: p1.id, name: 'Pemula 1', position: 1 },
      archived: false,
    })
    expect(audit.recent()[0]?.summary).toMatchObject({
      after: { categoryId: lantai.id, levelId: p1.id },
    })
    await call('POST', '/admin/skills', { name: 'Kayang', categoryId: lantai.id })
    await call('POST', '/admin/skills', {
      name: 'Jalan di balok',
      categoryId: balok.id,
      levelId: null,
    })
    const list = async (q = '') =>
      (await call('GET', `/admin/skills${q}`)).body.items.map((s: { name: string }) => s.name)
    expect(await list()).toEqual(['Jalan di balok', 'Kayang', 'Roll depan'])
    expect(await list(`?categoryId=${lantai.id}`)).toEqual(['Kayang', 'Roll depan'])
    expect(await list(`?levelId=${p1.id}`)).toEqual(['Roll depan'])
    expect(await list('?levelId=none')).toEqual(['Jalan di balok', 'Kayang'])
    expect((await call('GET', '/admin/skills')).body.items[1].level).toBeNull()
  })

  test('names are unique within a category only', async () => {
    const { call, category } = await setup()
    const lantai = await category('Lantai')
    const balok = await category('Balok')
    const first = (
      await call('POST', '/admin/skills', { name: 'Handstand', categoryId: lantai.id })
    ).body
    expect(
      (await call('POST', '/admin/skills', { name: 'HANDSTAND', categoryId: lantai.id })).body.code,
    ).toBe('name_taken')
    const other = await call('POST', '/admin/skills', { name: 'Handstand', categoryId: balok.id })
    expect(other.status).toBe(200)
    // Moving it next to its namesake clashes; renaming it to itself does not.
    expect(
      (await call('PATCH', '/admin/skills', { id: other.body.id, categoryId: lantai.id })).status,
    ).toBe(409)
    expect((await call('PATCH', '/admin/skills', { id: first.id, name: 'handstand' })).status).toBe(
      200,
    )
  })

  test('edits: rename, move, set and clear the level', async () => {
    const { call, level, category, audit } = await setup()
    const p1 = await level('Pemula 1')
    const p2 = await level('Pemula 2')
    const lantai = await category('Lantai')
    const balok = await category('Balok')
    const s = (
      await call('POST', '/admin/skills', { name: 'Roll', categoryId: lantai.id, levelId: p1.id })
    ).body
    const moved = await call('PATCH', '/admin/skills', {
      id: s.id,
      name: 'Roll depan',
      categoryId: balok.id,
      levelId: p2.id,
    })
    expect(moved.body).toMatchObject({
      name: 'Roll depan',
      category: { id: balok.id },
      level: { id: p2.id },
    })
    expect(audit.recent()[0]?.summary).toMatchObject({
      before: { name: 'Roll', categoryId: lantai.id, levelId: p1.id },
      after: { name: 'Roll depan', categoryId: balok.id, levelId: p2.id },
    })
    expect((await call('PATCH', '/admin/skills', { id: s.id, name: 'Roll' })).body.level.id).toBe(
      p2.id,
    )
    expect(
      (await call('PATCH', '/admin/skills', { id: s.id, levelId: null })).body.level,
    ).toBeNull()
    expect((await call('PATCH', '/admin/skills', { id: 'nope', name: 'X' })).status).toBe(404)
  })

  test('archived categories and levels cannot be newly chosen, but a skill keeps its own', async () => {
    const { call, level, category } = await setup()
    const p1 = await level('Pemula 1')
    const lantai = await category('Lantai')
    const balok = await category('Balok')
    const s = (
      await call('POST', '/admin/skills', { name: 'Roll', categoryId: lantai.id, levelId: p1.id })
    ).body
    await call('POST', '/admin/levels/archive', { id: p1.id, archived: true })
    await call('POST', '/admin/skill-categories/archive', { id: lantai.id, archived: true })

    const refused = [
      [{ name: 'A', categoryId: lantai.id }, '/categoryId'],
      [{ name: 'A', categoryId: 'nope' }, '/categoryId'],
      [{ name: 'A', categoryId: balok.id, levelId: p1.id }, '/levelId'],
      [{ name: 'A', categoryId: balok.id, levelId: 'nope' }, '/levelId'],
    ] as const
    for (const [body, path] of refused) {
      const res = await call('POST', '/admin/skills', body)
      expect(res.status).toBe(422)
      expect(res.body.details[0].path).toBe(path)
    }
    const kept = await call('PATCH', '/admin/skills', {
      id: s.id,
      name: 'Roll depan',
      categoryId: lantai.id,
      levelId: p1.id,
    })
    expect(kept.status).toBe(200)
    expect(kept.body).toMatchObject({ category: { archived: true }, level: { archived: true } })
    const other = (await call('POST', '/admin/skills', { name: 'B', categoryId: balok.id })).body
    expect(
      (await call('PATCH', '/admin/skills', { id: other.id, categoryId: lantai.id })).status,
    ).toBe(422)
    expect((await call('PATCH', '/admin/skills', { id: other.id, levelId: p1.id })).status).toBe(
      422,
    )
  })

  test('archived skills leave the list unless asked for', async () => {
    const { call, category } = await setup()
    const lantai = await category('Lantai')
    const s = (await call('POST', '/admin/skills', { name: 'Roll', categoryId: lantai.id })).body
    expect(
      (await call('POST', '/admin/skills/archive', { id: s.id, archived: true })).body.archived,
    ).toBe(true)
    expect((await call('GET', '/admin/skills')).body.items).toEqual([])
    expect((await call('GET', '/admin/skills?includeArchived=true')).body.items).toHaveLength(1)
    await call('POST', '/admin/skills/archive', { id: s.id, archived: false })
    expect((await call('GET', '/admin/skills')).body.items).toHaveLength(1)
  })

  test('coaches cannot manage them; all thirteen are MCP tools', async () => {
    const { call, coachToken, operations } = await setup()
    expect((await call('GET', '/admin/levels', undefined, coachToken)).status).toBe(403)
    expect((await call('POST', '/admin/levels', { name: 'X' }, coachToken)).status).toBe(403)
    expect(
      (await call('POST', '/admin/skills', { name: 'X', categoryId: 'x' }, coachToken)).status,
    ).toBe(403)
    const names = operations.tools().map((t) => t.name)
    for (const n of [
      'levels_list',
      'levels_create',
      'levels_update',
      'levels_reorder',
      'levels_archive',
      'skillCategories_list',
      'skillCategories_create',
      'skillCategories_update',
      'skillCategories_archive',
      'skills_list',
      'skills_create',
      'skills_update',
      'skills_archive',
    ])
      expect(names).toContain(n)
  })
})

describe('class level (CAT-2)', () => {
  test('optional on a class; set, kept when archived, cleared', async () => {
    const { call, level, coach } = await setup()
    const p1 = await level('Pemula 1')
    const p2 = await level('Pemula 2')
    const base = {
      name: 'Balok Pemula',
      classTypeId: 'group',
      durationMinutes: 60,
      coachIds: [coach.id],
    }
    const plain = await call('POST', '/admin/classes', { ...base, name: 'Tanpa level' })
    expect(plain.body.level).toBeNull()
    const k = (await call('POST', '/admin/classes', { ...base, levelId: p1.id })).body
    expect(k.level).toEqual({ id: p1.id, name: 'Pemula 1', archived: false })

    await call('POST', '/admin/levels/archive', { id: p1.id, archived: true })
    expect(
      (await call('PATCH', '/admin/classes', { id: k.id, levelId: p1.id, capacity: 10 })).status,
    ).toBe(200)
    const refused = await call('POST', '/admin/classes', { ...base, name: 'B', levelId: p1.id })
    expect(refused.status).toBe(422)
    expect(refused.body.details[0].path).toBe('/levelId')
    expect(
      (await call('PATCH', '/admin/classes', { id: plain.body.id, levelId: p1.id })).status,
    ).toBe(422)

    const moved = await call('PATCH', '/admin/classes', { id: k.id, levelId: p2.id })
    expect(moved.body.level.id).toBe(p2.id)
    expect((await call('GET', `/admin/classes/one?id=${k.id}`)).body.capacity).toBe(10)
    expect(
      (await call('PATCH', '/admin/classes', { id: k.id, levelId: null })).body.level,
    ).toBeNull()
  })
})
