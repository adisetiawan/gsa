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
  const dian = await make('+6281200000003', 'Coach Dian', ['coach'])
  const eko = await make('+6281200000004', 'Coach Eko', ['coach', 'holder'])
  const sari = await make('+6281255550001', 'Ibu Sari', ['holder'])
  const call = async (method: string, path: string, token?: string, body?: unknown) => {
    const headers = new Headers()
    if (token) headers.set('cookie', `${SESSION_COOKIE}=${token}`)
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
  const token = (id: string) => built.identity.signIn(id)
  return {
    ...built,
    call,
    clock,
    as: { staff: token(staff.id), coach: token(dian.id), sari: token(sari.id) },
    ids: { staff, dian, eko, sari },
  }
}

const names = (body: Json) => body.items.map((x: { name: string }) => x.name)

describe('class types (CAT-1)', () => {
  test('the four defaults are seeded, in order, with capacity and billable flag', async () => {
    const { call, as } = await setup()
    const res = await call('GET', '/admin/class-types', as.staff)
    expect(res.status).toBe(200)
    expect(res.body.items).toEqual([
      { id: 'group', name: 'Group', defaultCapacity: 12, isBillable: true, archived: false },
      {
        id: 'private',
        name: 'Private 1-on-1',
        defaultCapacity: 1,
        isBillable: true,
        archived: false,
      },
      { id: 'trial', name: 'Trial', defaultCapacity: 6, isBillable: false, archived: false },
      { id: 'free', name: 'Free', defaultCapacity: 20, isBillable: false, archived: false },
    ])
  })

  test('staff add one; names are unique without case or extra spaces, archived ones too', async () => {
    const { call, as, audit } = await setup()
    const res = await call('POST', '/admin/class-types', as.staff, {
      name: '  Semi   private ',
      defaultCapacity: 3,
      isBillable: true,
    })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ name: 'Semi private', defaultCapacity: 3, isBillable: true })
    expect(audit.recent()[0]).toMatchObject({ action: 'classTypes.create', entityId: res.body.id })

    expect(
      (
        await call('POST', '/admin/class-types', as.staff, {
          name: 'GROUP',
          defaultCapacity: 5,
          isBillable: true,
        })
      ).body.code,
    ).toBe('name_taken')
    await call('POST', '/admin/class-types/archive', as.staff, { id: 'trial', archived: true })
    expect(
      (
        await call('POST', '/admin/class-types', as.staff, {
          name: 'trial',
          defaultCapacity: 5,
          isBillable: false,
        })
      ).status,
    ).toBe(409)
    expect(
      (
        await call('POST', '/admin/class-types', as.staff, {
          name: '   ',
          defaultCapacity: 5,
          isBillable: false,
        })
      ).status,
    ).toBe(422)
  })

  test.each([0, 101, 2.5])('a default capacity of %p is refused', async (defaultCapacity) => {
    const { call, as } = await setup()
    const res = await call('POST', '/admin/class-types', as.staff, {
      name: 'X',
      defaultCapacity,
      isBillable: true,
    })
    expect(res.status).toBe(422)
  })

  test('edits change only what is given; the audit lists the changes', async () => {
    const { call, as, audit } = await setup()
    const res = await call('PATCH', '/admin/class-types', as.staff, {
      id: 'group',
      name: 'Kelas grup',
      defaultCapacity: 15,
    })
    expect(res.body).toEqual({
      id: 'group',
      name: 'Kelas grup',
      defaultCapacity: 15,
      isBillable: true,
      archived: false,
    })
    expect(audit.recent()[0]?.summary).toMatchObject({
      before: { name: 'Group', defaultCapacity: 12 },
      after: { name: 'Kelas grup', defaultCapacity: 15 },
    })
    expect(audit.recent()[0]?.summary).not.toHaveProperty('after.isBillable')
    // Its own name again is fine; another type's is not.
    expect(
      (await call('PATCH', '/admin/class-types', as.staff, { id: 'group', name: 'kelas GRUP' }))
        .status,
    ).toBe(200)
    expect(
      (await call('PATCH', '/admin/class-types', as.staff, { id: 'free', name: 'Trial' })).status,
    ).toBe(409)
    expect(
      (await call('PATCH', '/admin/class-types', as.staff, { id: 'nope', name: 'Y' })).status,
    ).toBe(404)
  })

  test('archived types leave the list unless asked for, and come back', async () => {
    const { call, as } = await setup()
    const archived = await call('POST', '/admin/class-types/archive', as.staff, {
      id: 'free',
      archived: true,
    })
    expect(archived.body.archived).toBe(true)
    expect(names((await call('GET', '/admin/class-types', as.staff)).body)).toEqual([
      'Group',
      'Private 1-on-1',
      'Trial',
    ])
    expect(
      names((await call('GET', '/admin/class-types?includeArchived=true', as.staff)).body),
    ).toContain('Free')
    await call('POST', '/admin/class-types/archive', as.staff, { id: 'free', archived: false })
    expect(names((await call('GET', '/admin/class-types', as.staff)).body)).toContain('Free')
  })

  test('coaches and holders are refused; signed out is 401', async () => {
    const { call, as } = await setup()
    expect((await call('GET', '/admin/class-types', as.coach)).status).toBe(403)
    expect(
      (
        await call('POST', '/admin/class-types', as.sari, {
          name: 'X',
          defaultCapacity: 1,
          isBillable: true,
        })
      ).status,
    ).toBe(403)
    expect((await call('GET', '/admin/class-types')).status).toBe(401)
  })
})

describe('classes (CAT-2)', () => {
  const beam = (coachIds: string[], over: Record<string, unknown> = {}) => ({
    name: 'Balok Pemula',
    classTypeId: 'group',
    durationMinutes: 60,
    coachIds,
    ...over,
  })

  test('a class takes its type’s capacity unless given one, and lists its coaches by name', async () => {
    const { call, as, ids } = await setup()
    const res = await call(
      'POST',
      '/admin/classes',
      as.staff,
      beam([ids.eko.id, ids.dian.id, ids.dian.id]),
    )
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      name: 'Balok Pemula',
      classType: { id: 'group', name: 'Group', isBillable: true },
      durationMinutes: 60,
      capacity: 12,
      coaches: [
        { id: ids.dian.id, name: 'Coach Dian' },
        { id: ids.eko.id, name: 'Coach Eko' },
      ],
      archived: false,
    })
    const own = await call(
      'POST',
      '/admin/classes',
      as.staff,
      beam([ids.dian.id], { name: 'Privat Lantai', classTypeId: 'private', capacity: 2 }),
    )
    expect(own.body.capacity).toBe(2)
    expect((await call('GET', `/admin/classes/one?id=${own.body.id}`, as.staff)).body.name).toBe(
      'Privat Lantai',
    )
    expect(names((await call('GET', '/admin/classes', as.staff)).body)).toEqual([
      'Balok Pemula',
      'Privat Lantai',
    ])
    expect(names((await call('GET', '/admin/classes?classTypeId=private', as.staff)).body)).toEqual(
      ['Privat Lantai'],
    )
  })

  test.each([
    ['no coach', () => ({ coachIds: [] }), 422],
    ['a holder as coach', (ids: Json) => ({ coachIds: [ids.sari.id] }), 422],
    ['a staff member as coach', (ids: Json) => ({ coachIds: [ids.dian.id, ids.staff.id] }), 422],
    ['an unknown type', () => ({ classTypeId: 'nope' }), 422],
    ['50 minutes and a bit', () => ({ durationMinutes: 52 }), 422],
    ['10 minutes', () => ({ durationMinutes: 10 }), 422],
    ['9 hours', () => ({ durationMinutes: 540 }), 422],
    ['capacity 0', () => ({ capacity: 0 }), 422],
  ])('%s is refused', async (_, over, status) => {
    const { call, as, ids } = await setup()
    const res = await call('POST', '/admin/classes', as.staff, beam([ids.dian.id], over(ids)))
    expect(res.status).toBe(status)
    expect((await call('GET', '/admin/classes', as.staff)).body.items).toEqual([])
  })

  test('the coach and type checks name their field', async () => {
    const { call, as, ids } = await setup()
    expect(
      (await call('POST', '/admin/classes', as.staff, beam([ids.sari.id]))).body.details[0].path,
    ).toBe('/coachIds')
    expect(
      (await call('POST', '/admin/classes', as.staff, beam([ids.dian.id], { classTypeId: 'x' })))
        .body.details[0].path,
    ).toBe('/classTypeId')
  })

  test('an archived type cannot be chosen, but a class that has it keeps it through edits', async () => {
    const { call, as, ids } = await setup()
    const made = (
      await call('POST', '/admin/classes', as.staff, beam([ids.dian.id], { classTypeId: 'trial' }))
    ).body
    await call('POST', '/admin/class-types/archive', as.staff, { id: 'trial', archived: true })

    expect(
      (
        await call(
          'POST',
          '/admin/classes',
          as.staff,
          beam([ids.dian.id], { name: 'B', classTypeId: 'trial' }),
        )
      ).status,
    ).toBe(422)
    const kept = await call('PATCH', '/admin/classes', as.staff, {
      id: made.id,
      classTypeId: 'trial',
      durationMinutes: 45,
    })
    expect(kept.status).toBe(200)
    expect(kept.body.classType).toMatchObject({ id: 'trial', archived: true })
    // Moving away and back is choosing it anew: refused.
    await call('PATCH', '/admin/classes', as.staff, { id: made.id, classTypeId: 'group' })
    expect(
      (await call('PATCH', '/admin/classes', as.staff, { id: made.id, classTypeId: 'trial' }))
        .status,
    ).toBe(422)
  })

  test('edits replace the coaches and are audited by id', async () => {
    const { call, as, ids, audit } = await setup()
    const made = (await call('POST', '/admin/classes', as.staff, beam([ids.dian.id]))).body
    expect(audit.recent()[0]?.summary).toMatchObject({
      after: { name: 'Balok Pemula', classTypeId: 'group', coachIds: [ids.dian.id] },
    })
    const res = await call('PATCH', '/admin/classes', as.staff, {
      id: made.id,
      coachIds: [ids.eko.id],
      capacity: 8,
    })
    expect(res.body.coaches).toEqual([{ id: ids.eko.id, name: 'Coach Eko' }])
    expect(res.body.capacity).toBe(8)
    expect(audit.recent()[0]?.summary).toMatchObject({
      before: { coachIds: [ids.dian.id], capacity: 12 },
      after: { coachIds: [ids.eko.id], capacity: 8 },
    })
    expect(audit.recent()[0]?.summary).not.toHaveProperty('after.name')
    expect(
      (await call('PATCH', '/admin/classes', as.staff, { id: made.id, coachIds: [ids.sari.id] }))
        .status,
    ).toBe(422)
    expect(
      (await call('GET', `/admin/classes/one?id=${made.id}`, as.staff)).body.coaches,
    ).toHaveLength(1)
  })

  test('class names are unique too; archived classes leave the list unless asked for', async () => {
    const { call, as, ids } = await setup()
    const made = (await call('POST', '/admin/classes', as.staff, beam([ids.dian.id]))).body
    expect(
      (
        await call(
          'POST',
          '/admin/classes',
          as.staff,
          beam([ids.dian.id], { name: 'balok pemula' }),
        )
      ).status,
    ).toBe(409)
    expect(
      (await call('POST', '/admin/classes/archive', as.staff, { id: made.id, archived: true })).body
        .archived,
    ).toBe(true)
    expect((await call('GET', '/admin/classes', as.staff)).body.items).toEqual([])
    expect(
      names((await call('GET', '/admin/classes?includeArchived=true', as.staff)).body),
    ).toEqual(['Balok Pemula'])
    expect(
      (await call('PATCH', '/admin/classes', as.staff, { id: 'nope', name: 'X' })).status,
    ).toBe(404)
    expect((await call('GET', '/admin/classes/one?id=nope', as.staff)).status).toBe(404)
  })

  test('holders and coaches are refused; all of it is on MCP', async () => {
    const { call, as, ids, operations } = await setup()
    expect((await call('POST', '/admin/classes', as.coach, beam([ids.dian.id]))).status).toBe(403)
    expect((await call('GET', '/admin/classes', as.sari)).status).toBe(403)
    const tools = operations.tools().map((tool) => tool.name)
    for (const name of [
      'classTypes_list',
      'classTypes_create',
      'classTypes_update',
      'classTypes_archive',
      'classes_list',
      'classes_get',
      'classes_create',
      'classes_update',
      'classes_archive',
    ])
      expect(tools).toContain(name)
  })

  test('over MCP, the same rules hold', async () => {
    const { operations, ids, identity } = await setup()
    const actor = {
      accountId: ids.staff.id,
      roles: identity.findByPhone('+6281200000002')?.roles ?? [],
    }
    const bad = await operations.callTool(
      'classes_create',
      actor,
      beam([ids.dian.id], { durationMinutes: 52 }),
    )
    expect(bad).toMatchObject({ ok: false, status: 422 })
    const good = await operations.callTool('classes_create', actor, beam([ids.dian.id]))
    expect(good).toMatchObject({ ok: true, value: { capacity: 12 } })
  })
})
